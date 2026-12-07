import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { router as nodesRouter, computeAlert } from '../src/nodes.js';
import { _setSquareClient } from '../src/square.js';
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

test('computeAlert resolves spool override, node default, and 0-disabled state', () => {
  assert.deepEqual(computeAlert(60, null, 65), { effective_alert_g: 65, low_filament_alert: true });
  assert.deepEqual(computeAlert(70, null, 65), { effective_alert_g: 65, low_filament_alert: false });
  assert.deepEqual(computeAlert(200, 230, 65), { effective_alert_g: 230, low_filament_alert: true });
  assert.deepEqual(computeAlert(50, 15, 65), { effective_alert_g: 15, low_filament_alert: false });
  assert.deepEqual(computeAlert(0, null, 0), { effective_alert_g: 0, low_filament_alert: false });
  assert.deepEqual(computeAlert(null, null, 65), { effective_alert_g: 65, low_filament_alert: false });
});

test('Normal weight drop, +50g swap jump, and retire_empty swap-confirm with Square sync', async () => {
  await withServer(async baseUrl => {
    const podId = 'pod-swap-retire';
    const uid = '04AA11BB22CC33';
    const createdSpoolIds = [];
    let mappingId = null;

    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [uid]);

    // Seed an active spool with 120g remaining, 200g tare
    const [spRes] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, low_weight_alert_g, status)
       VALUES ('SPOOL-SWAP-R1', ?, 'Prusament', 'PLA', 'Galaxy Black', 1000.00, 120.00, 200.00, 80.00, 'active')`,
      [uid]
    );
    const oldSpoolId = spRes.insertId;
    createdSpoolIds.push(oldSpoolId);

    // Seed a Square weight-threshold mapping for this spool (threshold 40g)
    const [mapRes] = await pool.query(
      `INSERT INTO square_mappings (weight_threshold_g, square_variation_id, quantity_produced, spool_id)
       VALUES (40.00, 'VAR-SWAP-TEST', 1, ?)`,
      [oldSpoolId]
    );
    mappingId = mapRes.insertId;

    const sqCalls = [];
    const origClient = _setSquareClient({
      inventory: {
        async batchCreateChanges(params) {
          sqCalls.push(params);
          return { ok: true };
        }
      }
    });

    try {
      // 1. Normal consumption drop: gross 255g -> net 55g (delta = -65g <= -2.0g)
      // Also drops below spool's 80g override alert -> low_filament_alert = true
      const r1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 255.0, status: 'settled' })
      });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.equal(b1.swap_pending, false);
      assert.equal(b1.net_filament_g, 55);
      assert.equal(b1.effective_alert_g, 80);
      assert.equal(b1.low_filament_alert, true);

      const [[spAfterDrop]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(Number(spAfterDrop.remaining_weight_g), 55);
      assert.equal(sqCalls.length, 1, 'Square sync triggered for 65g consumption');

      // 2. Moderate positive bump (+20g, below +50g swap threshold) -> ignored, no event, not swap_pending
      const rBump = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 275.0, status: 'settled' })
      });
      assert.equal(rBump.status, 200);
      const bBump = await rBump.json();
      assert.equal(bBump.swap_pending, false);
      const [[spAfterBump]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(Number(spAfterBump.remaining_weight_g), 55);

      // 3. +50g Swap Jump: tag moved onto fresh spool -> gross 1210g (net 1010g, delta = +955g >= 50g)
      const rSwap = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 1210.0, status: 'settled' })
      });
      assert.equal(rSwap.status, 200);
      const bSwap = await rSwap.json();
      assert.equal(bSwap.swap_pending, true);
      assert.equal(bSwap.pending_swap_gross_g, 1210);
      assert.equal(bSwap.outgoing_spool.id, oldSpoolId);
      assert.equal(bSwap.outgoing_spool.brand, 'Prusament');
      assert.equal(bSwap.outgoing_spool.material, 'PLA');
      assert.equal(bSwap.outgoing_spool.color, 'Galaxy Black');
      assert.equal(bSwap.outgoing_spool.empty_spool_tare_g, 200);
      assert.equal(bSwap.outgoing_spool.remaining_g, 55);
      assert.equal(bSwap.outgoing_spool.low_weight_alert_g, 80);

      // Verify DB: outgoing spool weight untouched, no positive usage event logged, node marked swap_pending
      const [[spUnchanged]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(Number(spUnchanged.remaining_weight_g), 55);
      const [evBeforeConfirm] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [oldSpoolId]);
      assert.equal(evBeforeConfirm.length, 1); // Only the initial -65g consumption event
      const [[podPending]] = await pool.query('SELECT status, pending_swap_gross_g FROM pods WHERE pod_id = ?', [podId]);
      assert.equal(podPending.status, 'swap_pending');
      assert.equal(Number(podPending.pending_swap_gross_g), 1210);

      // 3b. Dismissing as a false alarm clears swap_pending without modifying inventory or creating a spool
      const rDismiss = await fetch(`${baseUrl}/api/nodes/${podId}/swap-dismiss`, { method: 'POST' });
      assert.equal(rDismiss.status, 200);
      const bDismiss = await rDismiss.json();
      assert.equal(bDismiss.ok, true);
      assert.equal('pod' in bDismiss, false);
      assert.equal(bDismiss.node.status, 'settled');
      assert.equal(bDismiss.node.pending_swap_gross_g, null);
      const [[spStillUnchanged]] = await pool.query('SELECT status, remaining_weight_g FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(spStillUnchanged.status, 'active');
      assert.equal(Number(spStillUnchanged.remaining_weight_g), 55);

      // Re-trigger swap jump so step 4 can test retire_empty swap-confirm
      const rSwap2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 1210.0, status: 'settled' })
      });
      assert.equal((await rSwap2.json()).swap_pending, true);

      // 4. Confirm swap as retire_empty
      const rConfirm = await fetch(`${baseUrl}/api/nodes/${podId}/swap-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'retire_empty',
          new_spool: {
            brand: 'Overture',
            material: 'PETG',
            color: 'Matte Black',
            empty_spool_tare_g: 210,
            low_weight_alert_g: 100
          }
        })
      });
      assert.equal(rConfirm.status, 200);
      const bConfirm = await rConfirm.json();
      assert.equal(bConfirm.ok, true);
      assert.equal('pod' in bConfirm, false);
      assert.equal(bConfirm.action, 'retire_empty');
      assert.equal(bConfirm.outgoing_spool.status, 'empty');
      assert.equal(bConfirm.outgoing_spool.remaining_g, 0);
      assert.equal(bConfirm.new_spool.brand, 'Overture');
      assert.equal(bConfirm.new_spool.material, 'PETG');
      assert.equal(bConfirm.new_spool.color, 'Matte Black');
      assert.equal(bConfirm.new_spool.remaining_g, 1000); // 1210 - 210
      assert.equal(bConfirm.new_spool.low_weight_alert_g, 100);
      assert.equal(bConfirm.node.status, 'settled');
      assert.equal(bConfirm.node.pending_swap_gross_g, null);
      assert.equal(bConfirm.node.last_spool_id, bConfirm.new_spool.id);
      assert.equal(bConfirm.node.effective_alert_g, 100);
      assert.equal(bConfirm.node.low_filament_alert, false);
      createdSpoolIds.push(bConfirm.new_spool.id);

      // Outgoing spool released nfc_uid, new spool holds it
      const [[outDb]] = await pool.query('SELECT status, remaining_weight_g, nfc_uid FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(outDb.status, 'empty');
      assert.equal(Number(outDb.remaining_weight_g), 0);
      assert.equal(outDb.nfc_uid, null);

      const [[newDb]] = await pool.query('SELECT status, remaining_weight_g, nfc_uid FROM spools WHERE id = ?', [bConfirm.new_spool.id]);
      assert.equal(newDb.status, 'active');
      assert.equal(Number(newDb.remaining_weight_g), 1000);
      assert.equal(newDb.nfc_uid, uid);

      // Square sync was triggered for the final 55g write-off (>= 40g mapping threshold)
      assert.equal(sqCalls.length, 2);
      assert.equal(bConfirm.square_synced.length, 1);
    } finally {
      _setSquareClient(origClient);
      if (mappingId) await pool.query('DELETE FROM square_mappings WHERE id = ?', [mappingId]);
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      if (createdSpoolIds.length) {
        await pool.query(`DELETE FROM spools WHERE id IN (${createdSpoolIds.map(() => '?').join(',')})`, createdSpoolIds);
      }
    }
  });
});

test('shelve_partial preserves outgoing weight, releases NFC, and unknown_uid returns suggested_defaults', async () => {
  await withServer(async baseUrl => {
    const podId = 'pod-swap-shelve';
    const uid = '04DD44EE55FF66';
    const unknownUid = '04998877665544';
    const createdSpoolIds = [];

    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [uid, unknownUid]);

    const [spRes] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, low_weight_alert_g, status)
       VALUES ('SPOOL-SWAP-S1', ?, 'Inland', 'PLA+', 'Signal White', 1000.00, 420.50, 200.00, NULL, 'active')`,
      [uid]
    );
    const oldSpoolId = spRes.insertId;
    createdSpoolIds.push(oldSpoolId);

    try {
      // Trigger swap jump (+580g jump: gross 1200.5g -> net 1000.5g vs 420.5g)
      const rSwap = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 1200.5, status: 'settled' })
      });
      assert.equal(rSwap.status, 200);
      assert.equal((await rSwap.json()).swap_pending, true);

      // Confirm as shelve_partial
      const rConfirm = await fetch(`${baseUrl}/api/nodes/${podId}/swap-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'shelve_partial',
          new_spool: {
            brand: 'Polymaker',
            material: 'ASA',
            color: 'Red',
            empty_spool_tare_g: 215,
            low_weight_alert_g: 120
          }
        })
      });
      assert.equal(rConfirm.status, 200);
      const bConfirm = await rConfirm.json();
      createdSpoolIds.push(bConfirm.new_spool.id);

      assert.equal(bConfirm.outgoing_spool.status, 'shelved');
      assert.equal(bConfirm.outgoing_spool.remaining_g, 420.5);
      const [[outDb]] = await pool.query('SELECT status, remaining_weight_g, nfc_uid FROM spools WHERE id = ?', [oldSpoolId]);
      assert.equal(outDb.status, 'shelved');
      assert.equal(Number(outDb.remaining_weight_g), 420.5);
      assert.equal(outDb.nfc_uid, null);

      assert.equal(bConfirm.new_spool.remaining_g, 985.5); // 1200.5 - 215

      // Now send telemetry with an unregistered tag on the same bay -> must return suggested_defaults from last_spool_id
      const rUnknown = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: unknownUid, gross_weight_g: 1180.0, status: 'settled' })
      });
      assert.equal(rUnknown.status, 200);
      const bUnknown = await rUnknown.json();
      assert.equal(bUnknown.unknown_uid, true);
      assert.deepEqual(bUnknown.suggested_defaults, {
        brand: 'Polymaker',
        material: 'ASA',
        color: 'Red',
        color_hex: null,
        empty_spool_tare_g: 215,
        empty_tare_grams: null,
        tare_profile_id: null,
        low_weight_alert_g: 120,
        initial_weight_g: 1000
      });

      // Also verify GET /api/nodes/:id returns suggested_defaults for the unbound bay
      const rNode = await fetch(`${baseUrl}/api/nodes/${podId}`);
      assert.equal(rNode.status, 200);
      const nodeInfo = await rNode.json();
      assert.equal(nodeInfo.suggested_defaults.brand, 'Polymaker');
      assert.equal(nodeInfo.suggested_defaults.empty_spool_tare_g, 215);
    } finally {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      if (createdSpoolIds.length) {
        await pool.query(`DELETE FROM spools WHERE id IN (${createdSpoolIds.map(() => '?').join(',')})`, createdSpoolIds);
      }
    }
  });
});

test('PATCH /api/nodes/:nodeId/alert-threshold configures per-bay alert threshold and 0 disables alert', async () => {
  await withServer(async baseUrl => {
    const podId = 'node-alert-cfg';
    const uid = '041234567890AB';

    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [uid]);

    const [spRes] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, low_weight_alert_g, status)
       VALUES ('SPOOL-ALERT-1', ?, 'Sunlu', 'PLA', 'Blue', 1000.00, 150.00, 140.00, NULL, 'active')`,
      [uid]
    );
    const spoolId = spRes.insertId;

    try {
      // Initial reading: gross 290g -> net 150g, default node alert 65g -> low_filament_alert = false
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uid, gross_weight_g: 290.0, status: 'settled' })
      });

      // Raise bay threshold to 230g (large print bay) -> 150g <= 230g -> alert true
      const r1 = await fetch(`${baseUrl}/api/nodes/${podId}/alert-threshold`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ low_weight_alert_g: 230 })
      });
      assert.equal(r1.status, 200);
      const p1 = await r1.json();
      assert.equal(Number(p1.low_weight_alert_g), 230);
      assert.equal(p1.effective_alert_g, 230);
      assert.equal(p1.low_filament_alert, true);

      // Set bay threshold to 0 (disabled) -> alert false
      const r0 = await fetch(`${baseUrl}/api/nodes/${podId}/alert-threshold`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ low_weight_alert_g: 0 })
      });
      assert.equal(r0.status, 200);
      const p0 = await r0.json();
      assert.equal(Number(p0.low_weight_alert_g), 0);
      assert.equal(p0.effective_alert_g, 0);
      assert.equal(p0.low_filament_alert, false);

      // Invalid negative value rejected with 400
      const rBad = await fetch(`${baseUrl}/api/nodes/${podId}/alert-threshold`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ low_weight_alert_g: -5 })
      });
      assert.equal(rBad.status, 400);
    } finally {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
