import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { router as nodesRouter } from '../src/nodes.js';
import { migrateTelemetryRefinement } from '../src/migrate.js';
import { pool } from '../src/db.js';

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use(nodesRouter);
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
}

test('Settled-weight filtering ignores lift/bump spikes and logs consumption once stabilized above threshold', async () => {
  await migrateTelemetryRefinement();
  await withServer(async baseUrl => {
    const podId = 'pod-filter-01';
    const uid = '04F10000000001';
    let spoolId = null;

    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [uid]);

    try {
      const [sp] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-FLT-1', ?, 'FilterTestBrand', 'ASA', 'Slate', 1000.00, 800.00, 200.00, 'active')`,
        [uid]
      );
      spoolId = sp.insertId;

      // 1. Configure threshold to 3.0g via /api/nodes/config
      const cfgRes = await fetch(`${baseUrl}/api/nodes/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ consumption_threshold_g: 3.0 })
      });
      assert.equal(cfgRes.status, 200);
      assert.equal((await cfgRes.json()).consumption_threshold_g, 3.0);

      // 2. Establish baseline settled reading at gross 1000g (net 800g)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 1000.0, temp_c: 24.0, humidity_pct: 18.0, status: 'settled' })
      });

      // 3. Transient lift spike (no status, gross drops to 12.0g for one sample) -> MUST be ignored!
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 12.0, temp_c: 24.0, humidity_pct: 18.0 })
      });

      // 4. Explicit 'lifting' / 'moving' sample -> MUST be ignored!
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 500.0, status: 'lifting' })
      });

      let [[spRow]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spRow.remaining_weight_g), 800.0);
      let [evRows] = await pool.query("SELECT * FROM weight_usage_events WHERE spool_id = ? AND event_type = 'consumption'", [spoolId]);
      assert.equal(evRows.length, 0);

      // 5. Small drop (2.5g < configured 3.0g threshold) stabilized across 2 raw readings -> ignored
      for (const g of [997.5, 997.5]) {
        await fetch(`${baseUrl}/api/nodes/telemetry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: g, temp_c: 24.1, humidity_pct: 18.1 })
        });
      }
      [[spRow]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spRow.remaining_weight_g), 800.0);

      // 6. Real drop (25g >= 3.0g threshold) stabilized across 2 consecutive raw readings (within ±1.0g) -> commits!
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 975.2, temp_c: 24.2, humidity_pct: 18.2 })
      });
      [[spRow]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spRow.remaining_weight_g), 800.0, 'First raw sample should still be stabilizing');

      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 975.0, temp_c: 24.2, humidity_pct: 18.2 })
      });
      [[spRow]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spRow.remaining_weight_g), 775.0, 'Second stable sample commits settled consumption');

      [evRows] = await pool.query("SELECT * FROM weight_usage_events WHERE spool_id = ? AND event_type = 'consumption'", [spoolId]);
      assert.equal(evRows.length, 1);
      assert.equal(Number(evRows[0].delta_g), 25.0);
      assert.equal(Number(evRows[0].net_after_g), 775.0);
    } finally {
      await pool.query('UPDATE pod_config SET consumption_threshold_g = 2.00 WHERE id = 1');
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      if (spoolId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
    }
  });
});

test('Automatic NFC UID swap shelves outgoing spool, reactivates incoming spool, and tracks printer label timelines', async () => {
  await migrateTelemetryRefinement();
  await withServer(async baseUrl => {
    const podId = 'pod-autoswap-01';
    const uidA = '04AA000000000A';
    const uidB = '04BB000000000B';
    let spoolAId = null;
    let spoolBId = null;

    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [uidA, uidB]);

    try {
      const [insA] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-AS-A', ?, 'Overture', 'PLA', 'Matte Black', 1000.00, 620.00, 140.00, 'active')`,
        [uidA]
      );
      spoolAId = insA.insertId;

      const [insB] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-AS-B', ?, 'SwapTestBrand', 'ASA', 'Cobalt', 1000.00, 450.00, 200.00, 'shelved')`,
        [uidB]
      );
      spoolBId = insB.insertId;

      // 1. Spool A active on node -> settled at gross 760g (net 620g)
      const r1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidA, gross_weight_g: 760.0, temp_c: 25.0, humidity_pct: 22.5, status: 'settled' })
      });
      assert.equal(r1.status, 200);

      // 2. Assign brand-agnostic printer/slot label directly to node (no printer API required)
      const rAssign = await fetch(`${baseUrl}/api/nodes/${podId}/printer-assignment`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ printer_label: 'MK3.9S - MMU3 Slot 2' })
      });
      assert.equal(rAssign.status, 200);
      const assignedNode = await rAssign.json();
      assert.equal(assignedNode.printer_label, 'MK3.9S - MMU3 Slot 2');
      assert.equal(assignedNode.high_humidity_alert, true);

      // 3. Spool A prints 30g -> gross 730g (net 590g)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidA, gross_weight_g: 730.0, temp_c: 25.0, humidity_pct: 17.0, status: 'settled' })
      });

      // 4. Operator swaps in Spool B (UID changes from uidA -> uidB, gross 650g -> net 450g)
      const rSwap = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidB, gross_weight_g: 650.0, temp_c: 24.5, humidity_pct: 16.5, status: 'settled' })
      });
      assert.equal(rSwap.status, 200);
      const swapBody = await rSwap.json();
      assert.equal(swapBody.auto_swapped, true);
      assert.equal(swapBody.shelved_spool.id, spoolAId);
      assert.equal(swapBody.shelved_spool.status, 'shelved');
      assert.equal(swapBody.activated_spool.id, spoolBId);
      assert.equal(swapBody.activated_spool.status, 'active');

      // Verify DB state: Spool A is shelved with 590g & intact nfc_uid; Spool B is active with 450g
      const [[dbA]] = await pool.query('SELECT status, remaining_weight_g, nfc_uid FROM spools WHERE id = ?', [spoolAId]);
      assert.equal(dbA.status, 'shelved');
      assert.equal(Number(dbA.remaining_weight_g), 590.0);
      assert.equal(dbA.nfc_uid, uidA);

      const [[dbB]] = await pool.query('SELECT status, remaining_weight_g, nfc_uid FROM spools WHERE id = ?', [spoolBId]);
      assert.equal(dbB.status, 'active');
      assert.equal(Number(dbB.remaining_weight_g), 450.0);

      // 5. Spool B prints 18.5g -> gross 631.5g (net 431.5g)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidB, gross_weight_g: 631.5, temp_c: 24.5, humidity_pct: 16.5, status: 'settled' })
      });

      // 6. Verify Node Timeline API
      const rNodeTl = await fetch(`${baseUrl}/api/nodes/${podId}/timeline`);
      assert.equal(rNodeTl.status, 200);
      const nodeTl = await rNodeTl.json();
      assert.equal('pod' in nodeTl, false);
      assert.equal(nodeTl.node.printer_label, 'MK3.9S - MMU3 Slot 2');
      assert.equal(nodeTl.node.net_filament_grams, 431.5);
      assert.equal(nodeTl.node.effective_tare_grams, 200);
      assert.equal(nodeTl.summary.total_consumed_g, 48.5); // 30g + 18.5g
      assert.equal(nodeTl.summary.consumption_sessions, 2);
      assert.equal(nodeTl.by_printer[0].printer, 'MK3.9S - MMU3 Slot 2');
      assert.equal(nodeTl.by_printer[0].grams_used, 48.5);
      assert.ok(nodeTl.by_day.length >= 1);
      assert.ok(nodeTl.events.some(e => e.event_type === 'spool_swap'));
      assert.ok(nodeTl.events.some(e => e.event_type === 'consumption' && Number(e.delta_g) === 18.5 && e.node_id === podId && !('pod_id' in e)));

      // 7. Verify Spool B Timeline API includes live mounted node temp/RH & consumption rollups
      const rSpoolTl = await fetch(`${baseUrl}/api/spools/${spoolBId}/timeline`);
      assert.equal(rSpoolTl.status, 200);
      const spoolTl = await rSpoolTl.json();
      assert.equal('mounted_pod' in spoolTl, false);
      assert.equal(Number(spoolTl.spool.remaining_weight_g), 431.5);
      assert.equal(spoolTl.mounted_node.node_id, podId);
      assert.equal(Number(spoolTl.mounted_node.humidity_pct), 16.5);
      assert.equal(spoolTl.summary.total_consumed_g, 18.5);
      assert.equal(spoolTl.by_printer[0].printer, 'MK3.9S - MMU3 Slot 2');
    } finally {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      if (spoolAId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolAId]);
      if (spoolBId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolBId]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
