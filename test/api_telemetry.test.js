import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { router as nodesRouter } from '../src/nodes.js';
import { pool } from '../src/db.js';

async function withApiServer(run) {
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

test('HTTP POST /api/nodes/telemetry end-to-end integration', async () => {
  await withApiServer(async baseUrl => {
    const testNodeId = 'node-e2e-01';
    const testNfcUid = '04A2B3C4D5E6F7';
    let spoolId = null;

    const cleanup = async () => {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testNodeId]);
      if (spoolId) await pool.query('DELETE FROM spool_usage_events WHERE spool_id = ?', [spoolId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
      if (spoolId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
      await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [testNfcUid]);
    };

    // Cleanup before test
    await cleanup();
    let origCfg = null;
    try {
      const [[gc]] = await pool.query('SELECT cfg_seq, target_tag_url, grams_per_deg_c FROM pod_config WHERE id = 1');
      origCfg = gc;
      await pool.query('UPDATE pod_config SET cfg_seq = 1, target_tag_url = NULL, grams_per_deg_c = 0 WHERE id = 1');
    } catch { /* unmigrated table fallback */ }

    try {
      // 1. Send telemetry when NFC tag is unknown
      const payloadUnknown = {
        node_id: testNodeId,
        nfc_uid: testNfcUid,
        gross_weight_g: 842.5,
        humidity_pct: 18.4,
        temp_c: 24.1,
        status: 'settled',
        firmware_version: '1.0.0',
        cfg_seq: 1
      };

      const res1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadUnknown)
      });

      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      assert.equal(typeof body1.fw_update_available, 'boolean');
      const { latest_fw: _lfw, fw_update_available: _fwAvail, ...body1Core } = body1;
      assert.deepEqual(body1Core, {
        ok: true,
        unknown_uid: true,
        target_tag_url: null,
        cfg_seq: 1,
        grams_per_deg_c: 0,
        swap_pending: false,
        net_filament_g: null,
        net_filament_grams: null,
        empty_tare_grams: 200,
        remaining_percentage: null,
        effective_alert_g: 65,
        low_filament_alert: false,
        env_status: 'OK',
        desiccant_alert: false,
        effective_max_rh_threshold: 20,
        rh_24h_trend: null,
        suggested_defaults: null
      });

      // Verify node was upserted in MariaDB
      const [[node1]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(node1.pod_id, testNodeId);
      assert.equal(node1.current_nfc_uid, testNfcUid);
      assert.equal(Number(node1.gross_weight_g), 842.5);
      assert.equal(Number(node1.humidity_pct), 18.4);
      assert.equal(Number(node1.temp_c), 24.1);
      assert.equal(node1.status, 'settled');

      // 2. Insert and bind a spool to this NFC UID
      const [spoolInsert] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES (?, ?, 'Overture', 'PETG', 'Space Grey', 1000.00, 800.00, 200.00, 'active')`,
        ['SPOOL-E2E-101', testNfcUid]
      );
      spoolId = spoolInsert.insertId;

      // Send settled telemetry with gross = 842.5g.
      // Net = 842.5 - 200.0 = 642.5g.
      // Delta = |642.5 - 800.0| = 157.5g >= 2.0g deadband.
      const res2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadUnknown)
      });
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.equal(body2.ok, true);
      assert.equal(body2.unknown_uid, false);
      assert.equal(body2.cfg_seq, 1);

      // Verify spool weight updated to 642.50
      const [[spoolAfter]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spoolAfter.remaining_weight_g), 642.5);

      // Verify event inserted
      const [events] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [spoolId]);
      assert.equal(events.length, 1);
      assert.equal(Number(events[0].previous_net_g), 800.0);
      assert.equal(Number(events[0].new_net_g), 642.5);
      assert.equal(Number(events[0].delta_g), -157.5);

      // 3. Send noise within 2.0g deadband (gross = 843.0g -> net 643.0g, diff = 0.5g < 2.0g)
      const payloadNoise = {
        ...payloadUnknown,
        gross_weight_g: 843.0
      };
      const res3 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadNoise)
      });
      assert.equal(res3.status, 200);
      const body3 = await res3.json();
      assert.equal(body3.ok, true);
      assert.equal(body3.unknown_uid, false);

      // Spool remaining weight and events count should be unchanged
      const [[spoolNoise]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(spoolNoise.remaining_weight_g), 642.5);
      const [eventsNoise] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [spoolId]);
      assert.equal(eventsNoise.length, 1);

      // 4. Test canonical GET /api/nodes (and confirm legacy /api/pods is removed and no pod_id/master_pod_id leaks)
      const nodesRes = await fetch(`${baseUrl}/api/nodes`);
      assert.equal(nodesRes.status, 200);
      const nodesList = await nodesRes.json();
      const foundNode = nodesList.find(n => n.node_id === testNodeId);
      assert.ok(foundNode);
      assert.equal('pod_id' in foundNode, false);
      assert.equal('master_pod_id' in foundNode, false);
      assert.equal(foundNode.spool_id, spoolId);
      assert.equal(foundNode.qr_code_id, 'SPOOL-E2E-101');
      assert.equal(Number(foundNode.net_filament_g), 643.0);

      const legacyRes = await fetch(`${baseUrl}/api/pods`);
      assert.equal(legacyRes.status, 404);
    } finally {
      if (origCfg) {
        try {
          await pool.query(
            'UPDATE pod_config SET cfg_seq = ?, target_tag_url = ?, grams_per_deg_c = ? WHERE id = 1',
            [origCfg.cfg_seq, origCfg.target_tag_url, origCfg.grams_per_deg_c]
          );
        } catch { /* ignore */ }
      }
      await cleanup();
    }
  });
});

test('HTTP POST /api/nodes/bind links NFC tag to existing or new spool', async () => {
  await withApiServer(async baseUrl => {
    const testNodeId = 'node-bind-01';
    const nfc1 = '04A1B2C3000001';
    const nfc2 = '04A1B2C3000002';
    let existingSpoolId = null;
    let newSpoolId = null;

    const cleanup = async () => {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
      const ids = [existingSpoolId, newSpoolId].filter(Boolean);
      if (ids.length) {
        await pool.query(`DELETE FROM spools WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
      }
      await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [nfc1, nfc2]);
    };

    await cleanup();
    try {
      // Create a node with gross weight 950g
      await pool.query(
        `INSERT INTO pods (pod_id, bay_name, gross_weight_g, status) VALUES (?, 'Bay 1', 950.00, 'settled')`,
        [testNodeId]
      );

      // 1. Create an existing spool without NFC
      const [existingRes] = await pool.query(
        `INSERT INTO spools (qr_code_id, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-EXISTING-1', 'Inland', 'PLA+', 'White', 1000.00, 1000.00, 200.00, 'active')`
      );
      existingSpoolId = existingRes.insertId;

      // Bind existing spool with tare 210g
      const bindRes1 = await fetch(`${baseUrl}/api/nodes/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nfc1,
          spool_id: existingSpoolId,
          empty_spool_tare_g: 210.0
        })
      });
      assert.equal(bindRes1.status, 200);
      const bindBody1 = await bindRes1.json();
      assert.equal(bindBody1.ok, true);
      assert.equal(bindBody1.node.node_id, testNodeId);
      assert.equal('pod' in bindBody1, false);
      assert.equal(bindBody1.spool.id, existingSpoolId);
      assert.equal(bindBody1.spool.nfc_uid, nfc1);
      assert.equal(Number(bindBody1.spool.empty_spool_tare_g), 210.0);

      // Verify node net weight updated: gross 950 - tare 210 = 740g
      const [[nodeAfter1]] = await pool.query('SELECT net_filament_g, current_nfc_uid FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(nodeAfter1.current_nfc_uid, nfc1);
      assert.equal(Number(nodeAfter1.net_filament_g), 740.0);

      // 2. Bind new spool via new_spool payload
      const bindRes2 = await fetch(`${baseUrl}/api/nodes/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nfc2,
          empty_spool_tare_g: 140.0,
          new_spool: {
            brand: 'Sunlu',
            material: 'PETG',
            color_name: 'Clear',
            initial_weight_g: 1000.0,
            empty_spool_tare_g: 140.0
          }
        })
      });
      assert.equal(bindRes2.status, 200);
      const bindBody2 = await bindRes2.json();
      assert.equal(bindBody2.ok, true);
      assert.equal(bindBody2.node.node_id, testNodeId);
      const newSpool = bindBody2.spool;
      newSpoolId = newSpool.id;
      assert.equal(newSpool.brand, 'Sunlu');
      assert.equal(newSpool.nfc_uid, nfc2);
      assert.equal(Number(newSpool.empty_spool_tare_g), 140.0);

      // Verify node net weight updated: gross 950 - tare 140 = 810g
      const [[nodeAfter2]] = await pool.query('SELECT net_filament_g, current_nfc_uid FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(nodeAfter2.current_nfc_uid, nfc2);
      assert.equal(Number(nodeAfter2.net_filament_g), 810.0);

      // 3. Duplicate binding should fail with 409
      const bindResDup = await fetch(`${baseUrl}/api/nodes/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nfc_uid: nfc2,
          spool_id: existingSpoolId
        })
      });
      assert.equal(bindResDup.status, 409);
    } finally {
      await cleanup();
    }
  });
});

test('HTTP POST /api/nodes/telemetry ingests fleet batch payload (and v8.6 OTA handoff pods[] key) cleanly', async () => {
  await withApiServer(async baseUrl => {
    const hubId = 'Node-V8-Hub';
    const childId = 'Node-V8-Child2';
    const uidChild = '04D70011223344';

    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [hubId, childId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [hubId, childId]);

    try {
      const fleetPayload = {
        nodes: [
          {
            node_id: hubId,
            printer: 'MK4S',
            bay: 1,
            raw_g: 0.0,
            settled_g: 0.0,
            humidity: 19.2,
            temp_c: 23.4,
            nfc_uid: 'NONE',
            spool_meta: ''
          },
          {
            node_id: childId,
            printer: 'MK3.9S',
            bay: 2,
            raw_g: 985.4,
            settled_g: 985.2,
            humidity: 16.8,
            temp_c: 24.0,
            nfc_uid: uidChild,
            spool_meta: 'Prusament|PETG|Orange|201'
          }
        ]
      };

      const res = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fleetPayload)
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.ingested, 2);
      assert.equal('pods' in body, false);
      assert.equal('pod_id' in body.nodes[0], false);

      const [[hNode]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [hubId]);
      assert.equal(hNode.bay_name, hubId);
      assert.equal(hNode.printer_label, 'MK4S - Bay 1');
      assert.equal(hNode.current_nfc_uid, null, '"NONE" must normalize to null, not "E"');
      assert.equal(hNode.role, 'hub');
      assert.equal(Number(hNode.humidity_pct), 19.2);

      const [[cNode]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [childId]);
      assert.equal(cNode.printer_label, 'MK3.9S - Bay 2');
      assert.equal(cNode.current_nfc_uid, uidChild);
      assert.equal(cNode.role, 'node');
      assert.equal(cNode.master_pod_id, hubId);
      assert.equal(cNode.status, 'settled');
      assert.equal(Number(cNode.gross_weight_g), 985.2);

      // Verify queued IDENTIFY + TARE commands are returned inside canonical /api/nodes/telemetry fleet batch response
      // Also verify the single temporary v8.6 -> v8.7 handoff tolerance for inbound payload.pods[]
      await pool.query(
        `INSERT INTO pod_commands (master_pod_id, target_pod_id, command_type, payload_json, status)
         VALUES (?, ?, 'IDENTIFY', '{"duration_sec":12}', 'pending'),
                (?, ?, 'TARE', '{}', 'pending')`,
        [hubId, hubId, hubId, childId]
      );
      const resCmd = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pods: fleetPayload.nodes })
      });
      assert.equal(resCmd.status, 200);
      const cmdBody = await resCmd.json();
      assert.equal('pods' in cmdBody, false);
      const hubResp = cmdBody.nodes.find(n => n.node_id === hubId);
      const childResp = cmdBody.nodes.find(n => n.node_id === childId);
      assert.equal(hubResp.identify, true);
      assert.equal(hubResp.identify_seconds, 12);
      assert.equal(childResp.tare_now, true);
      assert.equal(cmdBody.temp_unit, 'F');

      // Verify tag removal (nfc_uid: 'NONE') clears node's current_nfc_uid cleanly
      const removePayload = {
        nodes: [{ ...fleetPayload.nodes[1], nfc_uid: 'NONE', raw_g: 0.0, settled_g: 0.0 }]
      };
      const resRm = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(removePayload)
      });
      assert.equal(resRm.status, 200);
      const [[clearedChild]] = await pool.query('SELECT current_nfc_uid, status FROM pods WHERE pod_id = ?', [childId]);
      assert.equal(clearedChild.current_nfc_uid, null);
      assert.equal(clearedChild.status, 'idle');
    } finally {
      await pool.query('DELETE FROM pod_commands WHERE master_pod_id IN (?, ?) OR target_pod_id IN (?, ?)', [hubId, childId, hubId, childId]);
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id IN (?, ?)', [hubId, childId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id IN (?, ?)', [hubId, childId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id IN (?, ?)', [hubId, childId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [hubId, childId]);
      await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [hubId, childId]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
