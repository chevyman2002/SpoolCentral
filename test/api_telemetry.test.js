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

test('HTTP POST /api/pods/telemetry end-to-end integration', async () => {
  await withApiServer(async baseUrl => {
    const testPodId = 'pod-e2e-01';
    const testNfcUid = '04A2B3C4D5E6F7';

    // Cleanup before test
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testPodId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testPodId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [testNfcUid]);
    try {
      await pool.query('UPDATE pod_config SET cfg_seq = 1, target_tag_url = NULL, grams_per_deg_c = 0 WHERE id = 1');
    } catch { /* unmigrated table fallback */ }

    // 1. Send telemetry when NFC tag is unknown
    const payloadUnknown = {
      pod_id: testPodId,
      nfc_uid: testNfcUid,
      gross_weight_g: 842.5,
      humidity_pct: 18.4,
      temp_c: 24.1,
      status: 'settled',
      firmware_version: '1.0.0',
      cfg_seq: 1
    };

    const res1 = await fetch(`${baseUrl}/api/pods/telemetry`, {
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

    // Verify pod was upserted in MariaDB
    const [[pod1]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [testPodId]);
    assert.equal(pod1.pod_id, testPodId);
    assert.equal(pod1.current_nfc_uid, testNfcUid);
    assert.equal(Number(pod1.gross_weight_g), 842.5);
    assert.equal(Number(pod1.humidity_pct), 18.4);
    assert.equal(Number(pod1.temp_c), 24.1);
    assert.equal(pod1.status, 'settled');

    // 2. Insert and bind a spool to this NFC UID
    const [spoolInsert] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
       VALUES (?, ?, 'Overture', 'PETG', 'Space Grey', 1000.00, 800.00, 200.00, 'active')`,
      ['SPOOL-E2E-101', testNfcUid]
    );
    const spoolId = spoolInsert.insertId;

    // Send settled telemetry with gross = 842.5g.
    // Net = 842.5 - 200.0 = 642.5g.
    // Delta = |642.5 - 800.0| = 157.5g >= 2.0g deadband.
    const res2 = await fetch(`${baseUrl}/api/pods/telemetry`, {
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
    const res3 = await fetch(`${baseUrl}/api/pods/telemetry`, {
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

    // 4. Test both canonical GET /api/nodes and legacy alias GET /api/pods
    const nodesRes = await fetch(`${baseUrl}/api/nodes`);
    assert.equal(nodesRes.status, 200);
    const nodesList = await nodesRes.json();
    const foundNode = nodesList.find(p => p.node_id === testPodId && p.pod_id === testPodId);
    assert.ok(foundNode);
    assert.equal(foundNode.spool_id, spoolId);
    assert.equal(foundNode.qr_code_id, 'SPOOL-E2E-101');
    assert.equal(Number(foundNode.net_filament_g), 643.0);

    const podsRes = await fetch(`${baseUrl}/api/pods`);
    assert.equal(podsRes.status, 200);
    const podsList = await podsRes.json();
    assert.ok(podsList.some(p => p.pod_id === testPodId));

    // Cleanup
    await pool.query('DELETE FROM spool_usage_events WHERE spool_id = ?', [spoolId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testPodId]);
    await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodId]);
  });
});

test('HTTP POST /api/pods/bind links NFC tag to existing or new spool', async () => {
  await withApiServer(async baseUrl => {
    const testPodId = 'pod-bind-01';
    const nfc1 = '04A1B2C3000001';
    const nfc2 = '04A1B2C3000002';

    // Cleanup
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [nfc1, nfc2]);

    // Create a pod with gross weight 950g
    await pool.query(
      `INSERT INTO pods (pod_id, bay_name, gross_weight_g, status) VALUES (?, 'Bay 1', 950.00, 'settled')`,
      [testPodId]
    );

    // 1. Create an existing spool without NFC
    const [existingRes] = await pool.query(
      `INSERT INTO spools (qr_code_id, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
       VALUES ('SPOOL-EXISTING-1', 'Inland', 'PLA+', 'White', 1000.00, 1000.00, 200.00, 'active')`
    );
    const existingSpoolId = existingRes.insertId;

    // Bind existing spool with tare 210g
    const bindRes1 = await fetch(`${baseUrl}/api/pods/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pod_id: testPodId,
        nfc_uid: nfc1,
        spool_id: existingSpoolId,
        empty_spool_tare_g: 210.0
      })
    });
    assert.equal(bindRes1.status, 200);
    const bindBody1 = await bindRes1.json();
    assert.equal(bindBody1.ok, true);
    assert.equal(bindBody1.spool.id, existingSpoolId);
    assert.equal(bindBody1.spool.nfc_uid, nfc1);
    assert.equal(Number(bindBody1.spool.empty_spool_tare_g), 210.0);

    // Verify pod net weight updated: gross 950 - tare 210 = 740g
    const [[podAfter1]] = await pool.query('SELECT net_filament_g, current_nfc_uid FROM pods WHERE pod_id = ?', [testPodId]);
    assert.equal(podAfter1.current_nfc_uid, nfc1);
    assert.equal(Number(podAfter1.net_filament_g), 740.0);

    // 2. Bind new spool via new_spool payload
    const bindRes2 = await fetch(`${baseUrl}/api/pods/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pod_id: testPodId,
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
    const newSpool = bindBody2.spool;
    assert.equal(newSpool.brand, 'Sunlu');
    assert.equal(newSpool.nfc_uid, nfc2);
    assert.equal(Number(newSpool.empty_spool_tare_g), 140.0);

    // Verify pod net weight updated: gross 950 - tare 140 = 810g
    const [[podAfter2]] = await pool.query('SELECT net_filament_g, current_nfc_uid FROM pods WHERE pod_id = ?', [testPodId]);
    assert.equal(podAfter2.current_nfc_uid, nfc2);
    assert.equal(Number(podAfter2.net_filament_g), 810.0);

    // 3. Duplicate binding should fail with 409
    const bindResDup = await fetch(`${baseUrl}/api/pods/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nfc_uid: nfc2,
        spool_id: existingSpoolId
      })
    });
    assert.equal(bindResDup.status, 409);

    // Cleanup
    await pool.query('DELETE FROM spools WHERE id IN (?, ?)', [existingSpoolId, newSpool.id]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodId]);
  });
});

test('HTTP POST /api/drybox/telemetry ingests SpoolSync-Pod.ino v7.1 fleet batch payload cleanly', async () => {
  await withApiServer(async baseUrl => {
    const masterId = 'Drybox-V7-Master';
    const slaveId = 'Drybox-V7-Slave2';
    const uidSlave = '04D70011223344';

    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [masterId, slaveId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [masterId, slaveId]);

    try {
      const v7Payload = {
        pods: [
          {
            pod: masterId,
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
            pod: slaveId,
            printer: 'MK3.9S',
            bay: 2,
            raw_g: 985.4,
            settled_g: 985.2,
            humidity: 16.8,
            temp_c: 24.0,
            nfc_uid: uidSlave,
            spool_meta: 'Prusament|PETG|Orange|201'
          }
        ]
      };

      const res = await fetch(`${baseUrl}/api/drybox/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(v7Payload)
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.ingested, 2);

      const [[mPod]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [masterId]);
      assert.equal(mPod.bay_name, masterId);
      assert.equal(mPod.printer_label, 'MK4S - Bay 1');
      assert.equal(mPod.current_nfc_uid, null, '"NONE" must normalize to null, not "E"');
      assert.equal(mPod.role, 'hub');
      assert.equal(Number(mPod.humidity_pct), 19.2);

      const [[sPod]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [slaveId]);
      assert.equal(sPod.printer_label, 'MK3.9S - Bay 2');
      assert.equal(sPod.current_nfc_uid, uidSlave);
      assert.equal(sPod.role, 'node');
      assert.equal(sPod.master_pod_id, masterId);
      assert.equal(sPod.status, 'settled');
      assert.equal(Number(sPod.gross_weight_g), 985.2);

      // Verify queued IDENTIFY + TARE commands are returned inside canonical /api/nodes/telemetry fleet batch response
      await pool.query(
        `INSERT INTO pod_commands (master_pod_id, target_pod_id, command_type, payload_json, status)
         VALUES (?, ?, 'IDENTIFY', '{"duration_sec":12}', 'pending'),
                (?, ?, 'TARE', '{}', 'pending')`,
        [masterId, masterId, masterId, slaveId]
      );
      const resCmd = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(v7Payload)
      });
      assert.equal(resCmd.status, 200);
      const cmdBody = await resCmd.json();
      const masterResp = cmdBody.nodes.find(p => p.node_id === masterId);
      const slaveResp = cmdBody.pods.find(p => p.pod_id === slaveId);
      assert.equal(masterResp.identify, true);
      assert.equal(masterResp.identify_seconds, 12);
      assert.equal(slaveResp.tare_now, true);
      assert.equal(cmdBody.temp_unit, 'F');

      // Verify tag removal (nfc_uid: 'NONE') clears pod's current_nfc_uid cleanly
      const removePayload = {
        pods: [{ ...v7Payload.pods[1], nfc_uid: 'NONE', raw_g: 0.0, settled_g: 0.0 }]
      };
      const resRm = await fetch(`${baseUrl}/api/pods/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(removePayload)
      });
      assert.equal(resRm.status, 200);
      const [[clearedSlave]] = await pool.query('SELECT current_nfc_uid, status FROM pods WHERE pod_id = ?', [slaveId]);
      assert.equal(clearedSlave.current_nfc_uid, null);
      assert.equal(clearedSlave.status, 'idle');
    } finally {
      await pool.query('DELETE FROM pod_commands WHERE master_pod_id = ?', [masterId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [masterId, slaveId]);
      await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [masterId, slaveId]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
