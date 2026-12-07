import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { migrateEnvironmentalHealth } from '../src/migrate.js';
import {
  router as nodesRouter,
  resolveEffectiveMaxRh,
  compute24hHumidityTrend
} from '../src/nodes.js';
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

test('resolveEffectiveMaxRh applies 20% default and 15% cap for hygroscopic materials (Nylon/TPU/PC/PVA)', () => {
  assert.deepEqual(resolveEffectiveMaxRh(null, 'PLA'), {
    node_max_rh_threshold: 20,
    material_rh_override: null,
    effective_max_rh_threshold: 20
  });
  assert.deepEqual(resolveEffectiveMaxRh(20, 'Nylon'), {
    node_max_rh_threshold: 20,
    material_rh_override: 15,
    effective_max_rh_threshold: 15
  });
  assert.deepEqual(resolveEffectiveMaxRh(20, 'TPU 95A'), {
    node_max_rh_threshold: 20,
    material_rh_override: 15,
    effective_max_rh_threshold: 15
  });
  assert.deepEqual(resolveEffectiveMaxRh(20, 'PC-CF'), {
    node_max_rh_threshold: 20,
    material_rh_override: 15,
    effective_max_rh_threshold: 15
  });
  // Stricter custom node threshold (12%) wins over 15% material cap
  assert.deepEqual(resolveEffectiveMaxRh(12, 'PA6-CF'), {
    node_max_rh_threshold: 12,
    material_rh_override: 15,
    effective_max_rh_threshold: 12
  });
  // Custom higher node threshold (25%) applies to non-hygroscopic PLA
  assert.deepEqual(resolveEffectiveMaxRh(25, 'PLA Basic'), {
    node_max_rh_threshold: 25,
    material_rh_override: null,
    effective_max_rh_threshold: 25
  });
});

test('Desiccant saturation: ignores brief lid-open spikes (<30m), flags RECHARGE_DESICCANT (>30m), computes 24h trend, and resets on refresh', async () => {
  await migrateEnvironmentalHealth();

  const testNodeId = 'node-env-health-01';
  const nylonUid = '04EE1122334455';

  const cleanup = async () => {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [nylonUid]);
  };

  await cleanup();
  try {
    await withApiServer(async baseUrl => {
      // Create an active Nylon spool (triggers 15% RH material override vs 20% node default)
      await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-ENV-NYLON', ?, 'Prusament', 'Nylon', 'Jet Black', 1000.00, 900.00, 200.00, 'active')`,
        [nylonUid]
      );

      const baseTime = Date.now() - (4 * 3600 * 1000); // 4 hours ago
      const isoAt = offsetMinutes => new Date(baseTime + offsetMinutes * 60000).toISOString();

      // 1. Healthy baseline reading for Nylon (12.0% RH <= 15% override)
      const r1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          bay_name: 'Nylon Drybox',
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 12.0,
          temp_c: 24.0,
          status: 'settled',
          observed_at: isoAt(0)
        })
      });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.equal(b1.effective_max_rh_threshold, 15);
      assert.equal(b1.desiccant_alert, false);
      assert.equal(b1.env_status, 'OK');

      // 2. Brief lid-open spike to 32% RH for 10 minutes -> HIGH_RH, NOT RECHARGE_DESICCANT
      const rSpike1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 32.0,
          temp_c: 24.0,
          status: 'settled',
          observed_at: isoAt(60)
        })
      });
      const bSpike1 = await rSpike1.json();
      assert.equal(bSpike1.desiccant_alert, false);
      assert.equal(bSpike1.env_status, 'HIGH_RH');

      const rSpike2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 28.0,
          temp_c: 24.0,
          status: 'settled',
          observed_at: isoAt(70)
        })
      });
      const bSpike2 = await rSpike2.json();
      assert.equal(bSpike2.desiccant_alert, false);
      assert.equal(bSpike2.env_status, 'HIGH_RH');

      // 3. Lid closed -> RH recovers to 14.0% (<= 15%) -> timer resets cleanly
      const rRecov = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 14.0,
          temp_c: 24.0,
          status: 'settled',
          observed_at: isoAt(75)
        })
      });
      const bRecov = await rRecov.json();
      assert.equal(bRecov.desiccant_alert, false);
      assert.equal(bRecov.env_status, 'OK');

      // 4. Sustained saturation above 15% Nylon threshold: t=120m (17.5%) and t=155m (18.5%, 35m > 30m)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 17.5,
          temp_c: 24.1,
          status: 'settled',
          observed_at: isoAt(120)
        })
      });

      const rSat = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 18.5,
          temp_c: 24.2,
          status: 'settled',
          observed_at: isoAt(155)
        })
      });
      assert.equal(rSat.status, 200);
      const bSat = await rSat.json();
      assert.equal(bSat.desiccant_alert, true);
      assert.equal(bSat.env_status, 'RECHARGE_DESICCANT');
      assert.ok(bSat.rh_24h_trend !== null && Number.isFinite(bSat.rh_24h_trend));

      // Verify GET /api/nodes/:id exposes RECHARGE_DESICCANT status, material override, and alert flags
      const nodeRes = await fetch(`${baseUrl}/api/nodes/${testNodeId}`);
      assert.equal(nodeRes.status, 200);
      const nodeJson = await nodeRes.json();
      assert.equal(nodeJson.status, 'RECHARGE_DESICCANT');
      assert.equal(nodeJson.env_status, 'RECHARGE_DESICCANT');
      assert.equal(nodeJson.desiccant_alert, true);
      assert.equal(nodeJson.recharge_desiccant, true);
      assert.equal(nodeJson.max_rh_threshold, 20);
      assert.equal(nodeJson.material_rh_override, 15);
      assert.equal(nodeJson.effective_max_rh_threshold, 15);

      // Verify 24h trend calculation directly
      const trend = await compute24hHumidityTrend(pool, testNodeId, new Date(isoAt(155)));
      assert.ok(trend.reading_count_24h >= 5);
      assert.ok(Number.isFinite(trend.rh_24h_trend));

      // 5. PATCH /api/nodes/:nodeId/env-threshold updates per-node max_rh_threshold
      const thrRes = await fetch(`${baseUrl}/api/nodes/${testNodeId}/env-threshold`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_rh_threshold: 18 })
      });
      assert.equal(thrRes.status, 200);
      const thrNode = await thrRes.json();
      assert.equal(thrNode.max_rh_threshold, 18);
      assert.equal(thrNode.effective_max_rh_threshold, 15); // Nylon 15% cap still enforced

      // 6. POST /api/nodes/:nodeId/desiccant-refreshed resets alert, status, and sets timestamp
      const refRes = await fetch(`${baseUrl}/api/nodes/${testNodeId}/desiccant-refreshed`, {
        method: 'POST'
      });
      assert.equal(refRes.status, 200);
      const refBody = await refRes.json();
      assert.equal(refBody.ok, true);
      assert.equal('pod' in refBody, false);
      assert.equal(refBody.node.desiccant_alert, false);
      assert.equal(refBody.node.env_status, 'OK');
      assert.equal(refBody.node.status, 'settled');
      assert.ok(refBody.node.desiccant_last_recharged_at);
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
