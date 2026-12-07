import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { migrateCostingAndLedger } from '../src/migrate.js';
import {
  router as analyticsRouter,
  computeCostPerGram,
  detectLotBatchMismatches,
  formatWebhookPayload,
  dispatchWebhookEvent,
  checkOfflineNodesAndNotify
} from '../src/analytics.js';
import { router as nodesRouter } from '../src/nodes.js';
import { router as printersRouter } from '../src/printers.js';
import { router as preflightRouter } from '../src/preflight.js';
import { pool } from '../src/db.js';

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use(nodesRouter);
  app.use(printersRouter);
  app.use(preflightRouter);
  app.use(analyticsRouter);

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

test('computeCostPerGram, detectLotBatchMismatches, and webhook payload formatters', () => {
  assert.equal(computeCostPerGram(25, 1000), 0.025);
  assert.equal(computeCostPerGram(0, 1000), 0);

  const mismatches = detectLotBatchMismatches([
    { slot_label: 'Tool 1', brand: 'Prusament', material: 'PETG', color_name: 'Orange', lot_batch_number: 'LOT-A1' },
    { slot_label: 'Tool 2', brand: 'Prusament', material: 'PETG', color_name: 'Orange', lot_batch_number: 'LOT-B2' },
    { slot_label: 'Tool 3', brand: 'Overture', material: 'PLA', color_name: 'Black', lot_batch_number: 'LOT-X' }
  ]);
  assert.equal(mismatches.length, 1);
  assert.deepEqual(mismatches[0].lots, ['LOT-A1', 'LOT-B2']);
  assert.match(mismatches[0].message, /LOT-A1.*LOT-B2/);

  const disc = formatWebhookPayload('discord', 'low_filament', { node_id: 'node-1', bay_name: 'Bay 1', net_filament_grams: 22 });
  assert.equal(disc.username, 'SpoolCentral');
  assert.equal(disc.embeds.length, 1);

  const slack = formatWebhookPayload('slack', 'desiccant_recharge', { node_id: 'node-1', humidity_pct: 28 });
  assert.ok(Array.isArray(slack.blocks));

  const ha = formatWebhookPayload('home_assistant', 'node_offline', { node_id: 'node-1' });
  assert.equal(ha.event, 'spoolcentral_alert');
  assert.equal(ha.event_type, 'node_offline');
  assert.equal(ha.node_id, 'node-1');
});

test('Costing, Lot Mismatch warnings (Printers + Pre-Flight), Automatic Consumption Ledger, Thermal Labels, CSV Export, and Outbound Webhooks', async () => {
  await migrateCostingAndLedger();

  const printerId = 'test_ledger_printer';
  const pod1 = 'pod-led-01';
  const pod2 = 'pod-led-02';
  const uid1 = '0499AA00000001';
  const uid2 = '0499AA00000002';
  let spool1Id = null;
  let spool2Id = null;
  let webhookId = null;

  // Local mock webhook receiver to verify real outbound HTTP delivery
  const receivedHooks = [];
  const hookApp = express();
  hookApp.use(express.json());
  hookApp.post('/hook', (req, res) => {
    receivedHooks.push(req.body);
    res.json({ received: true });
  });
  const hookServer = createServer(hookApp);
  await new Promise(resolve => hookServer.listen(0, '127.0.0.1', resolve));
  const hookUrl = `http://127.0.0.1:${hookServer.address().port}/hook`;

  const cleanup = async () => {
    if (webhookId) await pool.query('DELETE FROM webhook_endpoints WHERE id = ?', [webhookId]);
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id IN (?, ?) OR printer_id = ?', [pod1, pod2, printerId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id IN (?, ?) OR printer_id = ?', [pod1, pod2, printerId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id IN (?, ?)', [pod1, pod2]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [pod1, pod2]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id IN (?, ?) OR master_pod_id IN (?, ?)', [pod1, pod2, pod1, pod2]);
    await pool.query('DELETE FROM printer_slots WHERE printer_id = ?', [printerId]);
    try { await pool.query('DELETE FROM active_printer_slots WHERE printer_id = ?', [printerId]); } catch { /* ignore */ }
    await pool.query('DELETE FROM printers WHERE id = ?', [printerId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [pod1, pod2]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [uid1, uid2]);
  };

  await cleanup();
  try {
    await withServer(async baseUrl => {
      // 1. Seed 2 spools of same brand/material/color with DIFFERENT lot_batch_number + $30/kg ($0.03/g) costing
      const [s1] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, purchase_cost, purchase_price, cost_per_gram, supplier, lot_batch_number, status)
         VALUES ('SPOOL-LOT-1', ?, 'Prusament', 'PETG', 'Prusa Orange', '#FF5500', 1000, 500, 200, 30.00, 30.00, 0.030000, 'Prusa Research', 'LOT-2026-A', 'active')`,
        [uid1]
      );
      spool1Id = s1.insertId;

      const [s2] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, purchase_cost, purchase_price, cost_per_gram, supplier, lot_batch_number, status)
         VALUES ('SPOOL-LOT-2', ?, 'Prusament', 'PETG', 'Prusa Orange', '#FF5500', 1000, 600, 200, 30.00, 30.00, 0.030000, 'Prusa Research', 'LOT-2026-B', 'active')`,
        [uid2]
      );
      spool2Id = s2.insertId;

      // Seed printer with 2 slots linked to pod1 & pod2
      await fetch(`${baseUrl}/api/printers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: printerId, name: 'CORE One LotTest', slot_count: 2 })
      });

      // Seed node1 (printing -> then settled drop of 100g) and node2 (settled 600g)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: pod1, bay_name: 'Bay Lot 1', nfc_uid: uid1, gross_weight_g: 700, humidity_pct: 15, status: 'printing' })
      });
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: pod2, bay_name: 'Bay Lot 2', nfc_uid: uid2, gross_weight_g: 800, humidity_pct: 15, status: 'settled' })
      });

      await fetch(`${baseUrl}/api/printers/${printerId}/slots/1`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_node_id: pod1 })
      });
      await fetch(`${baseUrl}/api/printers/${printerId}/slots/2`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_node_id: pod2 })
      });

      // 2. Verify Printer Slot view flags Lot/Batch mismatch between Tool 1 (LOT-2026-A) and Tool 2 (LOT-2026-B)
      const prRes = await fetch(`${baseUrl}/api/printers`);
      const printers = await prRes.json();
      const targetPr = printers.find(p => p.id === printerId);
      assert.equal(targetPr.lot_mismatches.length, 1);
      assert.match(targetPr.lot_mismatches[0].message, /LOT-2026-A.*LOT-2026-B/);

      // 3. Verify Pre-Flight check escalates to WARN when multi-tool print uses mismatched lots
      const pfRes = await fetch(`${baseUrl}/api/preflight-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'dual_orange.gcode',
          content: '; filament used [g] = 50, 50\n; filament_type = PETG;PETG\n',
          tool_node_map: { 1: pod1, 2: pod2 }
        })
      });
      const pfBody = await pfRes.json();
      assert.equal(pfBody.overall_status, 'WARN');
      assert.equal(pfBody.lot_mismatches.length, 1);

      // 4. Register a Discord webhook targeting our local mock server
      const whRes = await fetch(`${baseUrl}/api/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Local Discord Mock',
          url: hookUrl,
          format: 'discord',
          events: ['low_filament', 'desiccant_recharge', 'node_offline']
        })
      });
      assert.equal(whRes.status, 201);
      webhookId = (await whRes.json()).id;

      // 5. Complete an Active Consumption cycle on node1: gross drops 700 -> 600 (100g consumed @ $0.03/g = $3.00!)
      const dropRes = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: pod1, nfc_uid: uid1, gross_weight_g: 600, humidity_pct: 15, status: 'settled' })
      });
      assert.equal(dropRes.status, 200);

      // Verify automatic consumption_logs entry & Analytics endpoint
      const anRes = await fetch(`${baseUrl}/api/analytics/consumption?timeframe=7d&printer_id=${printerId}`);
      assert.equal(anRes.status, 200);
      const anBody = await anRes.json();
      assert.equal(anBody.summary.total_grams, 100);
      assert.equal(anBody.summary.total_cost, 3);
      assert.equal(anBody.by_printer[0].printer_id, printerId);
      assert.equal(anBody.by_spool[0].spool_id, spool1Id);
      assert.equal(anBody.logs.length, 1);
      assert.equal(anBody.logs[0].node_id, pod1);
      assert.equal('pod_id' in anBody.logs[0], false);
      assert.equal('pod_bay_name' in anBody.logs[0], false);

      // 5b. Verify Environment Trends endpoint returns bucketed temp/humidity series with no legacy keys
      const envRes = await fetch(`${baseUrl}/api/analytics/environment?timeframe=7d&node_id=${pod1}`);
      assert.equal(envRes.status, 200);
      const envBody = await envRes.json();
      assert.equal(envBody.timeframe, '7d');
      assert.ok(envBody.total_readings >= 1);
      assert.equal(envBody.series.length, 1);
      assert.equal(envBody.series[0].node_id, pod1);
      assert.equal('pod_id' in envBody.series[0], false);
      assert.equal(envBody.series[0].avg_rh, 15);
      assert.ok(envBody.series[0].points.length >= 1);

      // 6. Thermal QR Labels (2x1 SVG & 2.25x1.25 printable HTML)
      const svgRes = await fetch(`${baseUrl}/api/spools/${spool1Id}/label?size=2x1&format=svg`);
      assert.equal(svgRes.status, 200);
      assert.match(svgRes.headers.get('content-type'), /image\/svg\+xml/);
      const svgText = await svgRes.text();
      assert.match(svgText, /width="2in" height="1in"/);
      assert.match(svgText, /Prusament/);
      assert.match(svgText, /Tare: 200 g/);
      assert.match(svgText, /SPOOL-LOT-1/);

      const htmlRes = await fetch(`${baseUrl}/api/spools/${spool1Id}/label?size=2.25x1.25&format=html`);
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.match(htmlText, /size: 2\.25in 1\.25in/);

      // 7. CSV Export endpoints
      const invCsvRes = await fetch(`${baseUrl}/api/export/inventory.csv`);
      assert.equal(invCsvRes.status, 200);
      assert.match(invCsvRes.headers.get('content-type'), /text\/csv/);
      const invCsv = await invCsvRes.text();
      assert.match(invCsv, /SPOOL-LOT-1.*Prusament.*30\.00.*0\.030000.*Prusa Research.*LOT-2026-A/);

      const conCsvRes = await fetch(`${baseUrl}/api/export/consumption.csv?timeframe=7d`);
      assert.equal(conCsvRes.status, 200);
      const conCsv = await conCsvRes.text();
      assert.match(conCsv.split('\r\n')[0], /\bnode_id\b/);
      assert.doesNotMatch(conCsv.split('\r\n')[0], /\bpod_id\b/);
      assert.match(conCsv, /SPOOL-LOT-1.*100\.00.*3\.0000/);

      // 8. Outbound webhook delivery test (test endpoint + node_offline sweep)
      const testWhRes = await fetch(`${baseUrl}/api/webhooks/${webhookId}/test`, { method: 'POST' });
      assert.equal(testWhRes.status, 200);
      const testWhBody = await testWhRes.json();
      assert.equal(testWhBody.ok, true);
      assert.ok(receivedHooks.some(h => h.username === 'SpoolCentral' && h.embeds?.[0]?.title.includes('Test')));

      // Mark node2 stale (15m ago) and trigger node_offline webhook check
      await pool.query('UPDATE pods SET last_seen = DATE_SUB(NOW(), INTERVAL 15 MINUTE), offline_alerted_at = NULL WHERE pod_id = ?', [pod2]);
      const offlineAlerts = await checkOfflineNodesAndNotify(5);
      assert.ok(offlineAlerts.some(a => a.node_id === pod2 && !('pod_id' in a)));
      assert.ok(receivedHooks.some(h => h.embeds?.[0]?.title.includes('Node Offline')));
    });
  } finally {
    await cleanup();
    const closed = new Promise(resolve => hookServer.close(resolve));
    hookServer.closeAllConnections();
    await closed;
  }
});

test('GET /api/analytics/environment ignores orphaned pod_env_readings and DELETE /api/nodes/:id cleans up readings & commands', async () => {
  const orphanNodeId = 'node-orphan-ghost-99';
  const tempNodeId = 'node-del-cleanup-99';

  const cleanup = async () => {
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [orphanNodeId, tempNodeId]);
    await pool.query(
      'DELETE FROM pod_commands WHERE target_pod_id IN (?, ?) OR master_pod_id IN (?, ?)',
      [orphanNodeId, tempNodeId, orphanNodeId, tempNodeId]
    );
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id IN (?, ?)', [orphanNodeId, tempNodeId]);
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id IN (?, ?)', [orphanNodeId, tempNodeId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id IN (?, ?)', [orphanNodeId, tempNodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [orphanNodeId, tempNodeId]);
  };

  await cleanup();
  try {
    await withServer(async baseUrl => {
      // 1. Insert an orphaned pod_env_readings row with NO matching row in pods
      await pool.query(
        'INSERT INTO pod_env_readings (pod_id, humidity_pct, temp_c, recorded_at) VALUES (?, 33.3, 25.5, NOW())',
        [orphanNodeId]
      );

      // Query environment analytics overall AND filtered to the orphan node
      const allEnvRes = await fetch(`${baseUrl}/api/analytics/environment?timeframe=7d`);
      assert.equal(allEnvRes.status, 200);
      const allEnv = await allEnvRes.json();
      assert.equal(allEnv.series.some(s => s.node_id === orphanNodeId), false, 'Orphaned readings must never appear on charts');

      const filtEnvRes = await fetch(`${baseUrl}/api/analytics/environment?timeframe=7d&node_id=${encodeURIComponent(orphanNodeId)}`);
      assert.equal(filtEnvRes.status, 200);
      const filtEnv = await filtEnvRes.json();
      assert.equal(filtEnv.count, 0);
      assert.equal(filtEnv.total_readings, 0);
      assert.deepEqual(filtEnv.series, []);
      assert.equal(filtEnv.summary.total_readings, 0);

      // 2. Create a node via telemetry (creating pods + pod_env_readings) + queue a command, then DELETE /api/nodes/:id
      const tRes = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: tempNodeId, bay_name: 'Temp Cleanup Bay', humidity_pct: 19.5, temp_c: 23.0, status: 'idle' })
      });
      assert.equal(tRes.status, 200);
      await pool.query(
        "INSERT INTO pod_commands (master_pod_id, target_pod_id, command_type, payload_json, status) VALUES (?, ?, 'TARE', '{}', 'pending')",
        [tempNodeId, tempNodeId]
      );

      const delRes = await fetch(`${baseUrl}/api/nodes/${encodeURIComponent(tempNodeId)}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.ok, true);
      assert.equal(delBody.deleted_node_id, tempNodeId);

      // Verify zero ghost rows remain in pods, pod_env_readings, or pod_commands
      const [remPods] = await pool.query('SELECT pod_id FROM pods WHERE pod_id = ?', [tempNodeId]);
      const [remReadings] = await pool.query('SELECT id FROM pod_env_readings WHERE pod_id = ?', [tempNodeId]);
      const [remCmds] = await pool.query('SELECT id FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [tempNodeId, tempNodeId]);
      assert.equal(remPods.length, 0);
      assert.equal(remReadings.length, 0);
      assert.equal(remCmds.length, 0);

      // Deleting an already-gone node returns 404
      const del404 = await fetch(`${baseUrl}/api/nodes/${encodeURIComponent(tempNodeId)}`, { method: 'DELETE' });
      assert.equal(del404.status, 404);
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
