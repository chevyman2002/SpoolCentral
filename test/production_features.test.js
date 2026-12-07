import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { router as nodesRouter } from '../src/nodes.js';
import { router as printersRouter } from '../src/printers.js';
import { router as batchesRouter } from '../src/batches.js';
import { router as inventoryRouter } from '../src/inventory.js';
import { migrateProductionFeatures } from '../src/migrate.js';
import { pool } from '../src/db.js';

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use(inventoryRouter);
  app.use(printersRouter);
  app.use(nodesRouter);
  app.use(batchesRouter);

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

test('MariaDB schema verification: production_batches, bulk_stock, storage_locations FKs & indexes exist', async () => {
  await migrateProductionFeatures();

  const [tables] = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name IN ('production_batches', 'bulk_stock', 'storage_locations')`
  );
  const tSet = new Set(tables.map(r => r.table_name));
  assert.ok(tSet.has('production_batches'));
  assert.ok(tSet.has('bulk_stock'));
  assert.ok(tSet.has('storage_locations'));

  const [fks] = await pool.query(
    `SELECT constraint_name FROM information_schema.table_constraints
     WHERE table_schema = DATABASE() AND constraint_type = 'FOREIGN KEY'
       AND constraint_name IN ('fk_pb_printer', 'fk_wue_prod_batch', 'fk_bs_tare_profile', 'fk_spools_location')`
  );
  const fkSet = new Set(fks.map(r => r.constraint_name));
  assert.ok(fkSet.has('fk_pb_printer'), 'fk_pb_printer exists');
  assert.ok(fkSet.has('fk_wue_prod_batch'), 'fk_wue_prod_batch exists');
  assert.ok(fkSet.has('fk_bs_tare_profile'), 'fk_bs_tare_profile exists');
  assert.ok(fkSet.has('fk_spools_location'), 'fk_spools_location exists');

  const [idxs] = await pool.query(
    `SELECT DISTINCT index_name FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND index_name IN ('idx_pb_printer_status', 'idx_wue_prod_batch', 'idx_bs_brand_mat', 'idx_spools_storage_location')`
  );
  const idxSet = new Set(idxs.map(r => r.index_name));
  assert.ok(idxSet.has('idx_pb_printer_status'));
  assert.ok(idxSet.has('idx_wue_prod_batch'));
  assert.ok(idxSet.has('idx_bs_brand_mat'));
  assert.ok(idxSet.has('idx_spools_storage_location'));
});

test('End-to-end smoke test: active batch COGS tracking, NFC swap, bulk stock split, and shelved storage location', async () => {
  await migrateProductionFeatures();
  await withServer(async baseUrl => {
    const printerId = 'smoke_printer_batch';
    const podId = 'pod-smoke-batch';
    const uidA = '04BC0000000001';
    const uidB = '04BC0000000002';
    const locName = 'Smoke Rack A - Shelf 2';
    let batchId = null;
    let packId = null;
    let spoolAId = null;
    let spoolBId = null;

    // Clean any leftovers
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM production_batches WHERE printer_id = ?', [printerId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM printers WHERE id = ?', [printerId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [uidA, uidB]);
    await pool.query('DELETE FROM storage_locations WHERE name = ?', [locName]);

    try {
      // Create printer
      const prRes = await fetch(`${baseUrl}/api/printers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: printerId, name: 'Smoke CORE One+', slot_count: 2 })
      });
      assert.equal(prRes.status, 201);

      // (3) Create a bulk stock pack (4 sealed rolls @ $25/kg = $0.025/g) and split 1 spool out!
      const packRes = await fetch(`${baseUrl}/api/bulk-stock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'SmokeBrand',
          material: 'PETG',
          color_name: 'Signal Orange',
          color_hex: '#FF6600',
          initial_weight_g: 1000,
          default_empty_spool_tare_g: 200,
          cost_per_spool: 25.00,
          quantity_on_hand: 4,
          storage_location: locName
        })
      });
      assert.equal(packRes.status, 201);
      const pack = await packRes.json();
      packId = pack.id;
      assert.equal(pack.quantity_on_hand, 4);

      const splitRes = await fetch(`${baseUrl}/api/bulk-stock/${packId}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nfc_uid: uidA })
      });
      assert.equal(splitRes.status, 201);
      const splitBody = await splitRes.json();
      assert.equal(splitBody.ok, true);
      assert.equal(splitBody.bulk_stock.quantity_on_hand, 3, 'Bulk stock decremented from 4 to 3');
      spoolAId = splitBody.spool.id;
      assert.equal(splitBody.spool.nfc_uid, uidA);
      assert.equal(Number(splitBody.spool.purchase_price), 25.00);
      assert.equal(Number(splitBody.spool.cost_per_gram), 0.025);

      // Also seed Spool B ($40/kg = $0.04/g, shelved) for NFC swap test
      const [insB] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, purchase_cost, purchase_price, cost_per_gram, status)
         VALUES ('SPOOL-SMK-B', ?, 'SmokeBrand', 'ASA', 'Midnight Blue', '#1133AA', 1000, 600, 200, 40.00, 40.00, 0.04, 'shelved')`,
        [uidB]
      );
      spoolBId = insB.insertId;

      // Mount Spool A on node and assign node to printer
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidA, gross_weight_g: 1200.0, temp_c: 24.0, humidity_pct: 16.0, status: 'settled' })
      });
      await fetch(`${baseUrl}/api/nodes/${podId}/printer-assignment`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_printer_id: printerId, printer_label: 'Smoke CORE One+' })
      });

      // (1) Start an active production batch for this printer
      const startRes = await fetch(`${baseUrl}/api/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'SKU-WIDGET-RUN-100', printer_id: printerId, notes: '20-unit print run' })
      });
      assert.equal(startRes.status, 201);
      const batch = await startRes.json();
      batchId = batch.id;
      assert.equal(batch.status, 'active');

      // Printer hydration exposes active_batch
      const prList = await (await fetch(`${baseUrl}/api/printers`)).json();
      const targetPr = prList.find(p => p.id === printerId);
      assert.equal(targetPr.active_batch.id, batchId);

      // Post simulated node telemetry delta on Spool A: 100g consumed (1200 -> 1100g gross, $2.50 COGS)
      const tDropA = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidA, gross_weight_g: 1100.0, temp_c: 24.5, humidity_pct: 16.2, status: 'settled' })
      });
      assert.equal(tDropA.status, 200);

      // (2) Swap NFC UID on node from uidA -> uidB (auto-shelves Spool A at 900g, activates Spool B at 600g)
      const tSwap = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidB, gross_weight_g: 800.0, temp_c: 24.5, humidity_pct: 16.2, status: 'settled' })
      });
      assert.equal(tSwap.status, 200);
      const swapBody = await tSwap.json();
      assert.equal(swapBody.auto_swapped, true);
      assert.equal(swapBody.shelved_spool.id, spoolAId);
      assert.equal(swapBody.activated_spool.id, spoolBId);

      // (4) Assign storage location to shelved partial Spool A
      const locPatch = await fetch(`${baseUrl}/api/spools/${spoolAId}/location`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storage_location: locName, status: 'shelved' })
      });
      assert.equal(locPatch.status, 200);
      const shelvedSpool = await locPatch.json();
      assert.equal(shelvedSpool.status, 'shelved');
      assert.equal(shelvedSpool.storage_location, locName);
      assert.ok(shelvedSpool.location_id > 0);

      // Post simulated telemetry delta on Spool B during same active batch: 50g consumed (800 -> 750g gross, $2.00 COGS)
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: podId, nfc_uid: uidB, gross_weight_g: 750.0, temp_c: 24.5, humidity_pct: 16.2, status: 'settled' })
      });

      // End batch & verify real-world totals: 100g + 50g = 150g, $2.50 + $2.00 = $4.50 COGS, 2 materials
      const endRes = await fetch(`${baseUrl}/api/batches/${batchId}/end`, { method: 'POST' });
      assert.equal(endRes.status, 200);
      const ended = await endRes.json();
      assert.equal(ended.status, 'completed');
      assert.equal(ended.total_grams_used, 150);
      assert.equal(Number(ended.estimated_material_cost.toFixed(2)), 4.50);
      assert.equal(ended.material_breakdown.length, 2);

      // Verify weight_usage_events have production_batch_id attached
      const [wueRows] = await pool.query(
        "SELECT * FROM weight_usage_events WHERE production_batch_id = ? AND event_type = 'consumption'",
        [batchId]
      );
      assert.equal(wueRows.length, 2);

      // Verify GET /api/inventory returns bulk_stock, locations, and shelved spool location badge metadata
      const inv = await (await fetch(`${baseUrl}/api/inventory`)).json();
      assert.ok(inv.bulk_stock.some(b => b.id === packId && b.quantity_on_hand === 3));
      assert.ok(inv.locations.some(l => l.name === locName && l.qr_code_id.startsWith('LOC-')));
      const invSpoolA = inv.spools.find(s => s.id === spoolAId);
      assert.equal(invSpoolA.status, 'shelved');
      assert.equal(invSpoolA.storage_location, locName);
    } finally {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM printer_slots WHERE printer_id = ?', [printerId]);
      if (batchId) await pool.query('DELETE FROM production_batches WHERE id = ?', [batchId]);
      if (packId) await pool.query('DELETE FROM bulk_stock WHERE id = ?', [packId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
      await pool.query('DELETE FROM printers WHERE id = ?', [printerId]);
      if (spoolAId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolAId]);
      if (spoolBId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolBId]);
      await pool.query('DELETE FROM storage_locations WHERE name = ?', [locName]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
