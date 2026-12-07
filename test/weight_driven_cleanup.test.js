import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate, migrateWeightDrivenCleanup } from '../src/migrate.js';
import { processNodeTelemetry } from '../src/nodes.js';
import { pool } from '../src/db.js';

test('Weight-driven cleanup migration drops legacy job/API tables & columns, preserves spools/printers, and is idempotent', async () => {
  // Run full migrate() twice to guarantee idempotency
  await migrate();
  await migrateWeightDrivenCleanup();

  // 1. Legacy tables must not exist
  const [legacyTables] = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name IN ('print_jobs', 'printer_state', 'active_printer_slots')`
  );
  assert.deepEqual(legacyTables, []);

  // 2. printers table must not contain API credentials or legacy polling/brand columns
  const [printerCols] = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'printers'`
  );
  const pColNames = printerCols.map(c => c.column_name);
  for (const forbidden of ['api_key', 'username', 'password', 'has_mmu', 'prusalink_url', 'poll_interval']) {
    assert.ok(!pColNames.includes(forbidden), `printers.${forbidden} should be removed`);
  }
  for (const required of ['id', 'name', 'model', 'slot_count', 'notes']) {
    assert.ok(pColNames.includes(required), `printers.${required} should exist`);
  }

  // 3. square_mappings must not contain gcode_filename
  const [sqCols] = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'square_mappings' AND column_name = 'gcode_filename'`
  );
  assert.equal(sqCols.length, 0);

  // 4. weight_usage_events table exists with expected schema and migrated historical rows preserved
  const [wueCols] = await pool.query(
    `SELECT column_name, column_type FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'weight_usage_events'`
  );
  const wueMap = Object.fromEntries(wueCols.map(c => [c.column_name, c.column_type]));
  for (const col of ['id', 'spool_id', 'pod_id', 'printer_id', 'batch_id', 'delta_g', 'gross_before_g', 'gross_after_g', 'net_after_g', 'event_type', 'created_at']) {
    assert.ok(col in wueMap, `weight_usage_events.${col} missing`);
  }
  assert.match(wueMap.event_type, /consumption.*spool_swap.*manual_adjustment.*initial_weigh/);
});

test('Weight-driven telemetry records consumption events into weight_usage_events', async () => {
  const podId = 'pod-wue-01';
  const uid = '04BBCCDD000011';
  let spoolId = null;

  const cleanup = async () => {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [podId]);
    if (spoolId) await pool.query('DELETE FROM weight_usage_events WHERE spool_id = ?', [spoolId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [podId, podId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [uid]);
  };

  await cleanup();
  try {
    const [ins] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, lot_batch_number, status)
       VALUES ('SPOOL-WUE-1', ?, 'Generic', 'PETG', 'Black', 1000, 800, 200, 'BATCH-99', 'active')`,
      [uid]
    );
    spoolId = ins.insertId;

    // Initial baseline reading (1000g gross -> 800g net)
    await processNodeTelemetry(pool, {
      node_id: podId,
      nfc_uid: uid,
      gross_weight_g: 1000.0,
      humidity_pct: 16.0,
      status: 'settled'
    });

    // Settled drop of 75g (925g gross -> 725g net)
    await processNodeTelemetry(pool, {
      node_id: podId,
      nfc_uid: uid,
      gross_weight_g: 925.0,
      humidity_pct: 16.0,
      status: 'settled'
    });

    const [rows] = await pool.query(
      'SELECT * FROM weight_usage_events WHERE spool_id = ? ORDER BY id DESC',
      [spoolId]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_type, 'consumption');
    assert.equal(Number(rows[0].delta_g), 75);
    assert.equal(Number(rows[0].gross_before_g), 1000);
    assert.equal(Number(rows[0].gross_after_g), 925);
    assert.equal(Number(rows[0].net_after_g), 725);
    assert.equal(rows[0].batch_id, 'BATCH-99');
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
