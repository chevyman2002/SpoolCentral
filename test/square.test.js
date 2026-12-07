import test from 'node:test';
import assert from 'node:assert/strict';
import { syncSettledWeight, _setSquareClient } from '../src/square.js';
import { pool } from '../src/db.js';

test('syncSettledWeight ignores invalid consumed weight or missing spool', async () => {
  assert.deepEqual(await syncSettledWeight(null, 50), []);
  assert.deepEqual(await syncSettledWeight({ id: 1 }, 0), []);
  assert.deepEqual(await syncSettledWeight({ id: 1 }, -10), []);
  assert.deepEqual(await syncSettledWeight({ id: 1 }, NaN), []);
});

test('syncSettledWeight triggers Square adjustments based on settled weight thresholds', async () => {
  // 1. Insert temporary spool
  const [spoolRes] = await pool.query(
    `INSERT INTO spools (qr_code_id, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
     VALUES ('SPOOL-SQ-TEST', 'Prusament', 'PLA', 'Jet Black', 1000.00, 950.00, 200.00, 'active')`
  );
  const testSpoolId = spoolRes.insertId;

  // 2. Insert mappings:
  // - map1: threshold 25g, quantity 1, matching testSpoolId
  // - map2: threshold 100g, quantity 2, matching testSpoolId (consumed 50g < 100g -> should not trigger)
  // - map3: threshold 20g, quantity 2, spool_id NULL (global -> should trigger: 50g/20g = 2 * 2 = 4 units)
  // - map4: threshold 10g, quantity 1, for DIFFERENT spool ID (should not trigger)
  const [m1] = await pool.query(
    `INSERT INTO square_mappings (weight_threshold_g, square_variation_id, quantity_produced, spool_id)
     VALUES (25.00, 'VAR-TEST-01', 1, ?)`,
    [testSpoolId]
  );
  const [m2] = await pool.query(
    `INSERT INTO square_mappings (weight_threshold_g, square_variation_id, quantity_produced, spool_id)
     VALUES (100.00, 'VAR-TEST-02', 2, ?)`,
    [testSpoolId]
  );
  const [m3] = await pool.query(
    `INSERT INTO square_mappings (weight_threshold_g, square_variation_id, quantity_produced, spool_id)
     VALUES (20.00, 'VAR-TEST-03', 2, NULL)`
  );
  const [m4] = await pool.query(
    `INSERT INTO square_mappings (weight_threshold_g, square_variation_id, quantity_produced, spool_id)
     VALUES (10.00, 'VAR-TEST-OTHER', 1, 9999999)`
  );

  const mockCalls = [];
  const mockClient = {
    inventory: {
      async batchCreateChanges(params) {
        mockCalls.push(params);
        return { ok: true };
      }
    }
  };

  const origClient = _setSquareClient(mockClient);
  try {
    const testSpool = { id: testSpoolId, qr_code_id: 'SPOOL-SQ-TEST' };
    const synced = await syncSettledWeight(testSpool, 50.0, 'evt-1234');

    // Should have triggered map1 (25g threshold -> floor(50/25)*1 = 2 units)
    // and map3 (20g threshold -> floor(50/20)*2 = 4 units)
    // Ordered by weight_threshold_g DESC: map1 (25g), then map3 (20g)
    assert.equal(synced.length, 2);
    assert.equal(synced[0].square_variation_id, 'VAR-TEST-01');
    assert.equal(synced[0].units_produced, 2);
    assert.equal(synced[1].square_variation_id, 'VAR-TEST-03');
    assert.equal(synced[1].units_produced, 4);

    assert.equal(mockCalls.length, 2);
    assert.equal(mockCalls[0].idempotencyKey, `spoolcentral-event-evt-1234-map-${m1.insertId}`);
    assert.equal(mockCalls[0].changes[0].adjustment.catalogObjectId, 'VAR-TEST-01');
    assert.equal(mockCalls[0].changes[0].adjustment.quantity, '2');

    assert.equal(mockCalls[1].idempotencyKey, `spoolcentral-event-evt-1234-map-${m3.insertId}`);
    assert.equal(mockCalls[1].changes[0].adjustment.catalogObjectId, 'VAR-TEST-03');
    assert.equal(mockCalls[1].changes[0].adjustment.quantity, '4');
  } finally {
    _setSquareClient(origClient);
    await pool.query('DELETE FROM square_mappings WHERE id IN (?, ?, ?, ?)', [m1.insertId, m2.insertId, m3.insertId, m4.insertId]);
    await pool.query('DELETE FROM spools WHERE id = ?', [testSpoolId]);
  }
});

test.after(async () => {
  await pool.end();
});
