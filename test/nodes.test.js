import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNfcUid, resolveTargetTagUrl, processNodeTelemetry, normalizeNodeRole } from '../src/nodes.js';
import { pool } from '../src/db.js';

test('normalizeNfcUid strips delimiters, ignores NONE/short sentinels, and converts to uppercase hex', () => {
  assert.equal(normalizeNfcUid('04:a2:b3:c4:d5:e6:f7'), '04A2B3C4D5E6F7');
  assert.equal(normalizeNfcUid('04A2B3C4D5E6F7'), '04A2B3C4D5E6F7');
  assert.equal(normalizeNfcUid('  04 a2 b3 c4 d5 e6 f7  '), '04A2B3C4D5E6F7');
  assert.equal(normalizeNfcUid('NONE'), null);
  assert.equal(normalizeNfcUid('none'), null);
  assert.equal(normalizeNfcUid('N/A'), null);
  assert.equal(normalizeNfcUid(''), null);
  assert.equal(normalizeNfcUid(null), null);
  assert.equal(normalizeNfcUid(undefined), null);
});

test('resolveTargetTagUrl formats URL based on environment or returns null', () => {
  const spool = { qr_code_id: 'SPOOL-1001' };
  const origStoreUrl = process.env.SQUARE_STORE_URL;
  try {
    process.env.SQUARE_STORE_URL = 'https://mystore.square.site/';
    assert.equal(resolveTargetTagUrl(spool), 'https://mystore.square.site/spool/SPOOL-1001');

    delete process.env.SQUARE_STORE_URL;
    assert.equal(resolveTargetTagUrl(spool), null);
  } finally {
    if (origStoreUrl) process.env.SQUARE_STORE_URL = origStoreUrl;
    else delete process.env.SQUARE_STORE_URL;
  }
});

test('normalizeNodeRole accepts canonical hub/node roles and falls back cleanly', () => {
  assert.equal(normalizeNodeRole('HUB'), 'hub');
  assert.equal(normalizeNodeRole('hub'), 'hub');
  assert.equal(normalizeNodeRole('NODE'), 'node');
  assert.equal(normalizeNodeRole('node'), 'node');
  assert.equal(normalizeNodeRole('unknown', 'node'), 'node');
});

test('processNodeTelemetry rejects missing or invalid node_id', async () => {
  await assert.rejects(processNodeTelemetry(pool, {}), { status: 400 });
  await assert.rejects(processNodeTelemetry(pool, { node_id: '   ' }), { status: 400 });
});

test('processNodeTelemetry handles node with no NFC tag (empty bay)', async () => {
  try {
    const res = await processNodeTelemetry(pool, {
      node_id: 'pod-test-empty',
      bay_name: 'Test Bay Empty',
      gross_weight_g: 0,
      humidity_pct: 15.2,
      temp_c: 23.5,
      status: 'idle',
      firmware_version: '1.0.0',
      cfg_seq: 1
    });

    assert.equal(res.ok, true);
    assert.equal(res.unknown_uid, false);
    assert.equal(res.target_tag_url, null);
    assert.equal(res.net_filament_g, null);

    const [[pod]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', ['pod-test-empty']);
    assert.equal(pod.bay_name, 'Test Bay Empty');
    assert.equal(pod.current_nfc_uid, null);
    assert.equal(Number(pod.gross_weight_g), 0);
    assert.equal(Number(pod.humidity_pct), 15.2);
    assert.equal(Number(pod.temp_c), 23.5);
    assert.equal(pod.status, 'idle');
  } finally {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', ['pod-test-empty']);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', ['pod-test-empty']);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', ['pod-test-empty']);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', ['pod-test-empty', 'pod-test-empty']);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', ['pod-test-empty']);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', ['pod-test-empty']);
  }
});

test('processNodeTelemetry flags unknown NFC tag with unknown_uid: true', async () => {
  const unknownUid = '04FFEEDDCCBBAA';
  try {
    const res = await processNodeTelemetry(pool, {
      node_id: 'pod-test-unknown',
      nfc_uid: unknownUid,
      gross_weight_g: 950.0,
      status: 'settled',
      cfg_seq: 2
    });

    assert.equal(res.ok, true);
    assert.equal(res.unknown_uid, true);
    assert.equal(res.target_tag_url, null);

    const [[pod]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', ['pod-test-unknown']);
    assert.equal(pod.current_nfc_uid, unknownUid);
    assert.equal(Number(pod.gross_weight_g), 950.0);
  } finally {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', ['pod-test-unknown']);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', ['pod-test-unknown']);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', ['pod-test-unknown']);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', ['pod-test-unknown', 'pod-test-unknown']);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', ['pod-test-unknown']);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', ['pod-test-unknown']);
  }
});

test('processNodeTelemetry settled telemetry: calculates net, enforces 2.0g deadband, records events', async () => {
  const testUid = '04A1B2C3D4E5F6';
  // Clean up any test records
  await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [testUid]);
  await pool.query('DELETE FROM pods WHERE pod_id = ?', ['pod-test-active']);

  // Insert a test spool with 800g remaining and empty_spool_tare_g = 200.00
  const [insertRes] = await pool.query(
    `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
     VALUES (?, ?, 'TestBrand', 'PLA', 'Signal Red', 1000.00, 800.00, 200.00, 'active')`,
    ['SPOOL-TEST-999', testUid]
  );
  const spoolId = insertRes.insertId;

  try {
    // 1. Send settled telemetry with gross_weight_g = 999.00
    // Net = 999.00 - 200.00 = 799.00 g.
    // Difference from remaining (800.00) is 1.00 g (< 2.0 g deadband).
    // Should NOT update spool remaining weight and should NOT insert an event.
    const res1 = await processNodeTelemetry(pool, {
      node_id: 'pod-test-active',
      nfc_uid: testUid,
      gross_weight_g: 999.0,
      humidity_pct: 17.5,
      temp_c: 24.0,
      status: 'settled',
      cfg_seq: 1
    });

    assert.equal(res1.ok, true);
    assert.equal(res1.unknown_uid, false);
    assert.equal(res1.net_filament_g, 799.0);
    assert.equal(res1.spool_updated, false);
    assert.equal(res1.event_inserted, false);

    let [[spool]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
    assert.equal(Number(spool.remaining_weight_g), 800.0); // Unchanged

    let [events] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [spoolId]);
    assert.equal(events.length, 0);

    // 2. Send unsettled (e.g. 'reading') telemetry with gross_weight_g = 950.00 (Net = 750.00)
    // Diff is 50.0g, but status is NOT settled.
    // Should NOT update spool remaining weight.
    const res2 = await processNodeTelemetry(pool, {
      node_id: 'pod-test-active',
      nfc_uid: testUid,
      gross_weight_g: 950.0,
      status: 'reading'
    });
    assert.equal(res2.spool_updated, false);
    [[spool]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [spoolId]);
    assert.equal(Number(spool.remaining_weight_g), 800.0); // Unchanged

    // 3. Send settled telemetry with gross_weight_g = 950.00
    // Net = 950.00 - 200.00 = 750.00 g.
    // Diff = |750 - 800| = 50.00 g >= 2.0 g deadband.
    // MUST update spool remaining weight to 750.00 g and insert spool_usage_events row.
    const res3 = await processNodeTelemetry(pool, {
      node_id: 'pod-test-active',
      nfc_uid: testUid,
      gross_weight_g: 950.0,
      status: 'settled'
    });
    assert.equal(res3.spool_updated, true);
    assert.equal(res3.event_inserted, true);

    [[spool]] = await pool.query('SELECT remaining_weight_g, status FROM spools WHERE id = ?', [spoolId]);
    assert.equal(Number(spool.remaining_weight_g), 750.0);
    assert.equal(spool.status, 'active');

    [events] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ? ORDER BY id DESC', [spoolId]);
    assert.equal(events.length, 1);
    assert.equal(Number(events[0].previous_net_g), 800.0);
    assert.equal(Number(events[0].new_net_g), 750.0);
    assert.equal(Number(events[0].delta_g), -50.0);
    assert.equal(events[0].pod_id, 'pod-test-active');

  } finally {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ? OR spool_id = ?', ['pod-test-active', spoolId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ? OR spool_id = ?', ['pod-test-active', spoolId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ? OR spool_id = ?', ['pod-test-active', spoolId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', ['pod-test-active', 'pod-test-active']);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', ['pod-test-active']);
    await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', ['pod-test-active']);
  }
});

test.after(async () => {
  await pool.end();
});

