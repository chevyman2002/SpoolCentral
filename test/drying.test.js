import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { migrateDryingAndIntegrations, migrateEnvironmentalHealth } from '../src/migrate.js';
import { router as dryingRouter, MATERIAL_DRYING_PROFILES, computeMoistureHealth } from '../src/drying.js';
import { router as nodesRouter } from '../src/nodes.js';
import { pool } from '../src/db.js';

async function withApiServer(run) {
  const app = express();
  app.use(express.json());
  app.use(nodesRouter);
  app.use(dryingRouter);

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

test('computeMoistureHealth applies material-specific drying profiles and status thresholds across PLA, PETG, TPU, and Nylon', () => {
  // Verify canonical profile definitions
  assert.equal(MATERIAL_DRYING_PROFILES.NYLON.max_safe_exposure_hours, 6);
  assert.equal(MATERIAL_DRYING_PROFILES.NYLON.hygroscopic, true);
  assert.equal(MATERIAL_DRYING_PROFILES.TPU.max_safe_exposure_hours, 12);
  assert.equal(MATERIAL_DRYING_PROFILES.TPU.hygroscopic, true);
  assert.equal(MATERIAL_DRYING_PROFILES.PETG.max_safe_exposure_hours, 36);
  assert.equal(MATERIAL_DRYING_PROFILES.PETG.hygroscopic, false);
  assert.equal(MATERIAL_DRYING_PROFILES.PLA.max_safe_exposure_hours, 72);
  assert.equal(MATERIAL_DRYING_PROFILES.PLA.hygroscopic, false);

  // PLA (default): 50C / 4h, 72h budget
  const plaDry = computeMoistureHealth('PLA+', 10, null);
  assert.equal(plaDry.status, 'DRY');
  assert.equal(plaDry.dry_temp_c, 50);
  assert.equal(plaDry.dry_hours, 4);
  assert.equal(plaDry.max_safe_exposure_hours, 72);
  assert.equal(plaDry.hygroscopic, false);

  const plaExposed = computeMoistureHealth('PLA', 36, null);
  assert.equal(plaExposed.status, 'EXPOSED');
  assert.equal(plaExposed.needs_drying, false);

  const plaRec = computeMoistureHealth('UnknownMaterial', 72, '2026-01-01T00:00:00.000Z');
  assert.equal(plaRec.status, 'DRY_RECOMMENDED');
  assert.equal(plaRec.needs_drying, true);
  assert.equal(plaRec.last_dried_at, '2026-01-01T00:00:00.000Z');

  // PETG / PCTG: 65C / 6h, 36h budget (ensure PCTG does not match PC)
  const petgDry = computeMoistureHealth('PETG', 17.5, null);
  assert.equal(petgDry.status, 'DRY');
  assert.equal(petgDry.dry_temp_c, 65);
  assert.equal(petgDry.dry_hours, 6);
  assert.equal(petgDry.max_safe_exposure_hours, 36);
  assert.equal(petgDry.hygroscopic, false);

  const pctgExposed = computeMoistureHealth('PCTG', 18, null);
  assert.equal(pctgExposed.status, 'EXPOSED');
  assert.equal(pctgExposed.max_safe_exposure_hours, 36);
  assert.equal(pctgExposed.hygroscopic, false);

  const petgRec = computeMoistureHealth('PETG-CF', 40, null);
  assert.equal(petgRec.status, 'DRY_RECOMMENDED');

  // TPU / TPE: 55C / 6h, 12h budget
  const tpuDry = computeMoistureHealth('TPU 95A', 5.5, null);
  assert.equal(tpuDry.status, 'DRY');
  assert.equal(tpuDry.dry_temp_c, 55);
  assert.equal(tpuDry.dry_hours, 6);
  assert.equal(tpuDry.max_safe_exposure_hours, 12);
  assert.equal(tpuDry.hygroscopic, true);

  const tpuExposed = computeMoistureHealth('TPE', 6, null);
  assert.equal(tpuExposed.status, 'EXPOSED');

  const tpuRec = computeMoistureHealth('TPU', 12, null);
  assert.equal(tpuRec.status, 'DRY_RECOMMENDED');

  // Nylon / PA / PA6 / PA12 / PA-CF: 75C / 8h, 6h budget
  const nylonDry = computeMoistureHealth('PA6-CF', 2.5, null);
  assert.equal(nylonDry.status, 'DRY');
  assert.equal(nylonDry.dry_temp_c, 75);
  assert.equal(nylonDry.dry_hours, 8);
  assert.equal(nylonDry.max_safe_exposure_hours, 6);
  assert.equal(nylonDry.hygroscopic, true);

  const nylonExposed = computeMoistureHealth('PA12', 3, null);
  assert.equal(nylonExposed.status, 'EXPOSED');

  const nylonRec = computeMoistureHealth('Nylon', 6.2, null);
  assert.equal(nylonRec.status, 'DRY_RECOMMENDED');

  // Additional profiles: PVA, PC, ABS/ASA
  assert.equal(computeMoistureHealth('PVA', 6).status, 'DRY_RECOMMENDED');
  assert.equal(computeMoistureHealth('Polycarbonate', 12).dry_temp_c, 80);
  assert.equal(computeMoistureHealth('ASA', 18).status, 'EXPOSED');
});

test('End-to-end moisture accumulation caps offline gaps, exposes node health, logs drying, and resets exposure', async () => {
  await migrateEnvironmentalHealth();
  await migrateDryingAndIntegrations();

  const testNodeId = 'node-drying-e2e-01';
  const nylonUid = '04DD5566778899';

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
    const [ins] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
       VALUES ('SPOOL-DRY-E2E', ?, 'Prusament', 'PA6-CF', 'Carbon Black', 1000.00, 900.00, 200.00, 'active')`,
      [nylonUid]
    );
    const spoolId = ins.insertId;

    await withApiServer(async baseUrl => {
      // 1. Baseline telemetry under threshold (12% <= 15% Nylon override) -> 0h exposure
      const r1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          bay_name: 'Nylon Bay',
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 12.0,
          temp_c: 24.0,
          status: 'settled'
        })
      });
      assert.equal(r1.status, 200);

      let [[sp]] = await pool.query('SELECT moisture_exposure_hours, drying_count, last_dried_at FROM spools WHERE id = ?', [spoolId]);
      assert.equal(Number(sp.moisture_exposure_hours), 0);
      assert.equal(Number(sp.drying_count), 0);
      assert.equal(sp.last_dried_at, null);

      // 2. Simulate 15 minutes elapsed at high humidity (24% > 15% effective threshold) -> adds ~0.25h
      await pool.query(
        'UPDATE pods SET last_seen = DATE_SUB(NOW(), INTERVAL 15 MINUTE), last_seen_at = DATE_SUB(NOW(), INTERVAL 15 MINUTE) WHERE pod_id = ?',
        [testNodeId]
      );
      const r2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 24.0,
          temp_c: 24.0,
          status: 'settled'
        })
      });
      assert.equal(r2.status, 200);

      [[sp]] = await pool.query('SELECT moisture_exposure_hours FROM spools WHERE id = ?', [spoolId]);
      const after15m = Number(sp.moisture_exposure_hours);
      assert.ok(after15m >= 0.24 && after15m <= 0.26, `expected ~0.25h after 15m, got ${after15m}`);

      // 3. Simulate a 6-hour offline gap at high humidity -> must clamp delta to <= 0.50h!
      await pool.query(
        'UPDATE pods SET last_seen = DATE_SUB(NOW(), INTERVAL 6 HOUR), last_seen_at = DATE_SUB(NOW(), INTERVAL 6 HOUR) WHERE pod_id = ?',
        [testNodeId]
      );
      const r3 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nylonUid,
          gross_weight_g: 1100.0,
          humidity_pct: 28.0,
          temp_c: 24.0,
          status: 'settled'
        })
      });
      assert.equal(r3.status, 200);

      [[sp]] = await pool.query('SELECT moisture_exposure_hours FROM spools WHERE id = ?', [spoolId]);
      const afterGap = Number(sp.moisture_exposure_hours);
      assert.ok(afterGap >= 0.73 && afterGap <= 0.77, `expected ~0.75h after clamped 6h gap, got ${afterGap}`);

      // 4. Verify GET /api/nodes/:id exposes spool moisture fields via decorateNode + NODE_SPOOL_JOIN_SQL
      const nodeRes = await fetch(`${baseUrl}/api/nodes/${testNodeId}`);
      assert.equal(nodeRes.status, 200);
      const nodeJson = await nodeRes.json();
      assert.equal(nodeJson.spool_moisture_exposure_hours, afterGap);
      assert.equal(nodeJson.spool_last_dried_at, null);
      assert.equal(nodeJson.spool_drying_count, 0);
      assert.equal(nodeJson.spool_moisture_health.status, 'DRY');
      assert.equal(nodeJson.spool_moisture_health.max_safe_exposure_hours, 6);

      // Push exposure to 6.5h and confirm DRY_RECOMMENDED on node inspection
      await pool.query('UPDATE spools SET moisture_exposure_hours = 6.50 WHERE id = ?', [spoolId]);
      const nodeWet = await (await fetch(`${baseUrl}/api/nodes/${testNodeId}`)).json();
      assert.equal(nodeWet.spool_moisture_exposure_hours, 6.5);
      assert.equal(nodeWet.spool_moisture_health.status, 'DRY_RECOMMENDED');

      // 5. POST /api/spools/:id/dry logs drying session, resets exposure to 0, increments drying_count, updates weight
      const dryRes = await fetch(`${baseUrl}/api/spools/${spoolId}/dry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          temp_c: 75,
          duration_hours: 8,
          weight_before_g: 896.5,
          weight_after_g: 884.0,
          notes: 'Dried in Sunlu S4 before printing'
        })
      });
      assert.equal(dryRes.status, 201);
      const dryBody = await dryRes.json();
      assert.equal(dryBody.ok, true);
      assert.equal(dryBody.log.temp_c, 75);
      assert.equal(dryBody.log.duration_hours, 8);
      assert.equal(dryBody.log.weight_before_g, 896.5);
      assert.equal(dryBody.log.weight_after_g, 884);
      assert.equal(dryBody.log.moisture_loss_g, 12.5);
      assert.equal(dryBody.log.notes, 'Dried in Sunlu S4 before printing');
      assert.equal(dryBody.spool.moisture_exposure_hours, 0);
      assert.equal(dryBody.spool.drying_count, 1);
      assert.equal(dryBody.spool.remaining_weight_g, 884);
      assert.ok(dryBody.spool.last_dried_at);
      assert.equal(dryBody.moisture_health.status, 'DRY');
      assert.equal(dryBody.moisture_health.exposure_hours, 0);

      // 6. GET /api/spools/:id/drying-logs returns updated moisture health summary and logs
      const logsRes = await fetch(`${baseUrl}/api/spools/${spoolId}/drying-logs`);
      assert.equal(logsRes.status, 200);
      const logsBody = await logsRes.json();
      assert.equal(logsBody.spool_id, spoolId);
      assert.equal(logsBody.drying_count, 1);
      assert.equal(logsBody.moisture_exposure_hours, 0);
      assert.ok(logsBody.last_dried_at);
      assert.equal(logsBody.moisture_health.status, 'DRY');
      assert.equal(logsBody.logs.length, 1);
      assert.equal(logsBody.logs[0].id, dryBody.log.id);
      assert.equal(logsBody.logs[0].temp_c, 75);
      assert.equal(logsBody.logs[0].moisture_loss_g, 12.5);

      // 7. Second drying session without weight_after_g keeps remaining_weight_g unchanged and increments drying_count
      const dryRes2 = await fetch(`${baseUrl}/api/spools/${spoolId}/dry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          temp_c: 75,
          duration_hours: 4,
          notes: 'Quick refresh'
        })
      });
      assert.equal(dryRes2.status, 201);
      const dryBody2 = await dryRes2.json();
      assert.equal(dryBody2.spool.drying_count, 2);
      assert.equal(dryBody2.spool.remaining_weight_g, 884);

      const logsBody2 = await (await fetch(`${baseUrl}/api/spools/${spoolId}/drying-logs`)).json();
      assert.equal(logsBody2.logs.length, 2);
      assert.equal(logsBody2.drying_count, 2);
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
