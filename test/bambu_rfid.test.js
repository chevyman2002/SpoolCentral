import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createServer } from 'node:http';
import {
  router as nodesRouter,
  inferColorNameFromHex,
  normalizeColorHex,
  parseAutoProvisionMetadata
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

test('HKDF-SHA256 Bambu Lab MIFARE Classic 1K key derivation matches RFC 5869 extract/expand', () => {
  const uid = Buffer.from('A1B2C3D4', 'hex');
  const salt = Buffer.from('9A759CF2C4F7CAFF222CB9769B41BC96', 'hex');
  const info = Buffer.from('RFID-A\0', 'ascii');
  assert.equal(info.length, 7);

  // Reference derivation using Node's native OpenSSL HKDF-SHA256
  const nativeOkm = Buffer.from(crypto.hkdfSync('sha256', uid, salt, info, 96));

  // Manual RFC 5869 Extract + Expand mirroring firmware/spoolcentral_node/src/bambu_rfid.cpp
  const prk = crypto.createHmac('sha256', salt).update(uid).digest();
  let tPrev = Buffer.alloc(0);
  const chunks = [];
  for (let counter = 1; counter <= 3; counter++) {
    const h = crypto.createHmac('sha256', prk);
    if (tPrev.length) h.update(tPrev);
    h.update(info);
    h.update(Buffer.from([counter]));
    tPrev = h.digest();
    chunks.push(tPrev);
  }
  const manualOkm = Buffer.concat(chunks);

  assert.equal(manualOkm.length, 96); // 16 sectors * 6-byte Key A
  assert.deepEqual(manualOkm, nativeOkm);
});

test('Color hex normalization, inference, and metadata validation', () => {
  assert.equal(normalizeColorHex('ff5500ff'), '#FF5500FF');
  assert.equal(normalizeColorHex('#00aaff'), '#00AAFF');
  assert.equal(normalizeColorHex('not-hex'), null);

  assert.equal(inferColorNameFromHex('#FF5500FF'), 'Orange');
  assert.equal(inferColorNameFromHex('#161616FF'), 'Black');
  assert.equal(inferColorNameFromHex('#FFFFFFFF'), 'White');
  assert.equal(inferColorNameFromHex('#0055FFFF'), 'Blue');
  assert.equal(inferColorNameFromHex('#22AA44FF'), 'Green');
  assert.equal(inferColorNameFromHex('#EE1122FF'), 'Red');

  assert.equal(parseAutoProvisionMetadata(null), null);
  assert.equal(parseAutoProvisionMetadata({ brand: 'Bambu Lab', filament_type: 'PLA' }), null); // missing color
  const parsed = parseAutoProvisionMetadata({
    brand: 'Bambu Lab',
    filament_type: 'PLA',
    detailed_material: 'PLA Basic',
    color_hex: '#FF5500FF',
    nominal_weight_g: 1000
  });
  assert.deepEqual(parsed, {
    brand: 'Bambu Lab',
    material: 'PLA Basic',
    color_name: 'Orange',
    color_hex: '#FF5500FF',
    nominal_weight_g: 1000
  });
});

test('POST /api/nodes/telemetry auto-provisions Bambu Lab MIFARE Classic 1K spool and tracks subsequent consumption', async () => {
  const testNodeId = 'node-bambu-auto-01';
  const bambuUid = 'B1A2C3D4';
  const genericNtagUid = '04DEADBEEF0001';
  const nonBambuMifareUid = 'CAFEBABE';

  const cleanup = async () => {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?, ?)', [bambuUid, genericNtagUid, nonBambuMifareUid]);
  };

  await cleanup();
  try {
    await withApiServer(async baseUrl => {
      // 1. Unknown Bambu Lab MIFARE Classic 1K tag with parsed metadata -> auto-provision
      const res1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          bay_name: 'Drybox Bay Bambu',
          nfc_uid: bambuUid,
          tag_type: 'bambu_mifare_1k',
          gross_weight_g: 1248.5,
          humidity_pct: 19.2,
          temp_c: 23.8,
          status: 'settled',
          firmware_version: '2.1.0',
          cfg_seq: 1,
          tag_metadata: {
            brand: 'Bambu Lab',
            filament_type: 'PLA',
            detailed_material: 'PLA Basic',
            color_hex: '#FF5500FF',
            nominal_weight_g: 1000,
            nozzle_temp_min_c: 190,
            nozzle_temp_max_c: 230
          }
        })
      });

      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      assert.equal(body1.ok, true);
      assert.equal(body1.unknown_uid, false);
      assert.equal(body1.auto_provisioned, true);
      assert.equal(body1.empty_tare_grams, 250);
      assert.equal(body1.net_filament_grams, 998.5);
      assert.equal(body1.remaining_percentage, 99.9);
      assert.ok(body1.spool);
      assert.equal(body1.spool.brand, 'Bambu Lab');
      assert.equal(body1.spool.material, 'PLA Basic');
      assert.equal(body1.spool.color, 'Orange');
      assert.equal(body1.spool.color_hex, '#FF5500FF');
      assert.equal(body1.spool.remaining_g, 998.5);
      assert.ok(body1.spool.tare_profile_id > 0);

      // Verify matched tare profile is Bambu Lab Reusable 1000g (250g)
      const [[profile]] = await pool.query('SELECT * FROM spool_tare_profiles WHERE id = ?', [body1.spool.tare_profile_id]);
      assert.equal(profile.brand, 'Bambu Lab');
      assert.equal(Number(profile.empty_weight_grams), 250);

      // Verify node assignment and zero spurious usage events on auto-provision
      const [[node1]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(node1.current_nfc_uid, bambuUid);
      assert.equal(node1.last_spool_id, body1.spool.id);
      assert.equal(Number(node1.net_filament_g), 998.5);
      const [events1] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [body1.spool.id]);
      assert.equal(events1.length, 0);

      // 2. Subsequent telemetry for the same Bambu UID tracks consumption without creating duplicates
      const res2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: bambuUid,
          tag_type: 'bambu_mifare_1k',
          gross_weight_g: 1200.0,
          status: 'settled',
          tag_metadata: {
            brand: 'Bambu Lab',
            filament_type: 'PLA',
            detailed_material: 'PLA Basic',
            color_hex: '#FF5500FF',
            nominal_weight_g: 1000
          }
        })
      });

      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.equal(body2.ok, true);
      assert.equal(body2.unknown_uid, false);
      assert.equal(body2.auto_provisioned, undefined);
      assert.equal(body2.net_filament_grams, 950);

      const [matchingSpools] = await pool.query('SELECT * FROM spools WHERE nfc_uid = ?', [bambuUid]);
      assert.equal(matchingSpools.length, 1);
      assert.equal(Number(matchingSpools[0].remaining_weight_g), 950);

      const [events2] = await pool.query('SELECT * FROM spool_usage_events WHERE spool_id = ?', [body1.spool.id]);
      assert.equal(events2.length, 1);
      assert.equal(Number(events2[0].delta_g), -48.5);

      // 3. Unknown generic NTAG215 tag (no tag_metadata) preserves unknown_uid + suggested_defaults
      const res3 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: genericNtagUid,
          tag_type: 'ntag21x',
          gross_weight_g: 1050.0,
          status: 'settled'
        })
      });

      assert.equal(res3.status, 200);
      const body3 = await res3.json();
      assert.equal(body3.unknown_uid, true);
      assert.equal(body3.auto_provisioned, undefined);
      assert.equal(body3.suggested_defaults.brand, 'Bambu Lab');
      const [ntagSpools] = await pool.query('SELECT id FROM spools WHERE nfc_uid = ?', [genericNtagUid]);
      assert.equal(ntagSpools.length, 0);

      // 4. Non-Bambu MIFARE Classic auth-failure fallback (raw UID only, no tag_metadata)
      const res4 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: nonBambuMifareUid,
          tag_type: 'mifare_classic_1k',
          gross_weight_g: 980.0,
          status: 'settled'
        })
      });

      assert.equal(res4.status, 200);
      const body4 = await res4.json();
      assert.equal(body4.unknown_uid, true);
      assert.equal(body4.auto_provisioned, undefined);
      const [mifareSpools] = await pool.query('SELECT id FROM spools WHERE nfc_uid = ?', [nonBambuMifareUid]);
      assert.equal(mifareSpools.length, 0);
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
