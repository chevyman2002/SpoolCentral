import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import {
  decodeCbor,
  extractOpenPrintTagPayload,
  parseOpenPrintTag
} from '../src/openprinttag.js';
import { router as nodesRouter } from '../src/nodes.js';
import { migrateRfidAndManualTracking } from '../src/migrate.js';
import { pool } from '../src/db.js';

// --- Compact CBOR & NFC Type 5 NDEF test encoders ---
function encodeCborHead(major, value) {
  const mt = major << 5;
  if (value < 24) return Buffer.from([mt | value]);
  if (value <= 0xFF) return Buffer.from([mt | 24, value]);
  if (value <= 0xFFFF) {
    const b = Buffer.alloc(3);
    b[0] = mt | 25;
    b.writeUInt16BE(value, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = mt | 26;
  b.writeUInt32BE(value, 1);
  return b;
}

function encodeCborValue(val) {
  if (val === false) return Buffer.from([0xF4]);
  if (val === true) return Buffer.from([0xF5]);
  if (val === null) return Buffer.from([0xF6]);
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return val >= 0 ? encodeCborHead(0, val) : encodeCborHead(1, -1 - val);
    }
    const b = Buffer.alloc(5);
    b[0] = 0xFA; // float32
    b.writeFloatBE(val, 1);
    return b;
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([encodeCborHead(2, val.length), val]);
  }
  if (typeof val === 'string') {
    const utf8 = Buffer.from(val, 'utf8');
    return Buffer.concat([encodeCborHead(3, utf8.length), utf8]);
  }
  if (Array.isArray(val)) {
    return Buffer.concat([encodeCborHead(4, val.length), ...val.map(encodeCborValue)]);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val);
    const parts = [encodeCborHead(5, entries.length)];
    for (const [k, v] of entries) {
      const keyVal = /^-?\d+$/.test(k) ? Number(k) : k;
      parts.push(encodeCborValue(keyVal), encodeCborValue(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported test CBOR type: ${typeof val}`);
}

function encodeFloat16(halfBits) {
  const b = Buffer.alloc(3);
  b[0] = 0xF9;
  b.writeUInt16BE(halfBits, 1);
  return b;
}

function wrapType5OpenPrintTag(cborPayload) {
  const mime = Buffer.from('application/vnd.openprinttag', 'ascii');
  // NDEF short record (MB=1, ME=1, SR=1, TNF=0x02 MIME -> 0xD2)
  const ndefHeader = cborPayload.length <= 255
    ? Buffer.from([0xD2, mime.length, cborPayload.length])
    : (() => {
        const h = Buffer.alloc(6);
        h[0] = 0xC2; // MB=1, ME=1, SR=0, TNF=0x02
        h[1] = mime.length;
        h.writeUInt32BE(cborPayload.length, 2);
        return h;
      })();
  const ndefRecord = Buffer.concat([ndefHeader, mime, cborPayload]);
  const tlvHeader = ndefRecord.length < 0xFF
    ? Buffer.from([0x03, ndefRecord.length])
    : Buffer.from([0x03, 0xFF, (ndefRecord.length >> 8) & 0xFF, ndefRecord.length & 0xFF]);
  const cc = Buffer.from([0xE1, 0x40, 0x40, 0x00]); // Standard 4-byte NFC Forum Type 5 CC
  return Buffer.concat([cc, tlvHeader, ndefRecord, Buffer.from([0xFE])]);
}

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

test('decodeCbor decodes integers, negative ints, bytes, UTF-8 text, arrays, maps, floats, bools, and null', () => {
  assert.equal(decodeCbor(encodeCborValue(0)), 0);
  assert.equal(decodeCbor(encodeCborValue(23)), 23);
  assert.equal(decodeCbor(encodeCborValue(201)), 201);
  assert.equal(decodeCbor(encodeCborValue(1000)), 1000);
  assert.equal(decodeCbor(encodeCborValue(100000)), 100000);
  assert.equal(decodeCbor(encodeCborValue(-1)), -1);
  assert.equal(decodeCbor(encodeCborValue(-25)), -25);
  assert.equal(decodeCbor(encodeCborValue(-1000)), -1000);
  assert.equal(decodeCbor(encodeCborValue(true)), true);
  assert.equal(decodeCbor(encodeCborValue(false)), false);
  assert.equal(decodeCbor(encodeCborValue(null)), null);
  assert.equal(decodeCbor(encodeCborValue('Prusament PETG °C')), 'Prusament PETG °C');
  assert.deepEqual(decodeCbor(encodeCborValue(Buffer.from([0xFF, 0x55, 0x00, 0xFF]))), Buffer.from([0xFF, 0x55, 0x00, 0xFF]));
  assert.deepEqual(decodeCbor(encodeCborValue([1, 'two', false, null])), [1, 'two', false, null]);

  // IEEE 754 float16 1.75 -> sign=0, exp=15 (01111), frac=0.75*1024=768 (1100000000) -> 0x3F00
  assert.equal(decodeCbor(encodeFloat16(0x3F00)), 1.75);
  // float32
  assert.ok(Math.abs(decodeCbor(encodeCborValue(2.85)) - 2.85) < 1e-5);

  // Map with integer + string keys
  const mapBuf = encodeCborValue({ 11: 'Prusament', 16: 1000, custom: true });
  const decoded = decodeCbor(mapBuf);
  assert.equal(decoded[11], 'Prusament');
  assert.equal(decoded[16], 1000);
  assert.equal(decoded.custom, true);
});

test('extractOpenPrintTagPayload & parseOpenPrintTag decode Type 5 NDEF + CBOR OpenPrintTag payloads', () => {
  // Build OpenPrintTag main map using official integer keys + float16 diameter (1.75mm)
  const mainCbor = Buffer.concat([
    encodeCborHead(5, 10),
    encodeCborValue(11), encodeCborValue('Prusament'),                     // brand_name
    encodeCborValue(9),  encodeCborValue(1),                               // material_type = 1 (PETG)
    encodeCborValue(10), encodeCborValue('Prusament PETG Prusa Orange'),   // material_name
    encodeCborValue(16), encodeCborValue(1000),                            // nominal_netto_full_weight
    encodeCborValue(18), encodeCborValue(201),                             // empty_container_weight
    encodeCborValue(19), encodeCborValue(Buffer.from([0xFF, 0x55, 0x00, 0xFF])), // primary_color RGBA -> #FF5500
    encodeCborValue(30), encodeFloat16(0x3F00),                            // filament_diameter = 1.75
    encodeCborValue(34), encodeCborValue(240),                             // min_print_temperature
    encodeCborValue(35), encodeCborValue(260),                             // max_print_temperature
    encodeCborValue(37), encodeCborValue(80)                               // min_bed_temperature
  ]);

  const type5Tag = wrapType5OpenPrintTag(mainCbor);
  const type5Hex = type5Tag.toString('hex').toUpperCase();

  const extracted = extractOpenPrintTagPayload(type5Hex);
  assert.ok(Buffer.isBuffer(extracted));
  assert.deepEqual(extracted, mainCbor);

  const parsed = parseOpenPrintTag(type5Hex);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.brand, 'Prusament');
  assert.equal(parsed.material, 'PETG');
  assert.equal(parsed.color_hex, '#FF5500');
  assert.equal(parsed.color_name, 'Orange');
  assert.equal(parsed.initial_weight_g, 1000);
  assert.equal(parsed.empty_spool_tare_g, 201);
  assert.match(parsed.notes, /Prusament PETG Prusa Orange/);
  assert.match(parsed.notes, /1\.75mm/);
  assert.match(parsed.notes, /Nozzle 240-260°C/);
  assert.match(parsed.notes, /Bed 80°C/);

  // Two-region OpenPrintTag (meta map + 2 bytes padding + main map at offset 8)
  const metaMap = encodeCborValue({ 0: 8, 1: 64 }); // 6 bytes
  const twoRegionMain = encodeCborValue({
    11: 'Prusament',
    52: 'PLA',
    19: Buffer.from([0x16, 0x16, 0x16]),
    16: 1000,
    18: 201
  });
  const twoRegionPayload = Buffer.concat([metaMap, Buffer.from([0x00, 0x00]), twoRegionMain]);
  const parsedTwoRegion = parseOpenPrintTag(wrapType5OpenPrintTag(twoRegionPayload));
  assert.equal(parsedTwoRegion.valid, true);
  assert.equal(parsedTwoRegion.brand, 'Prusament');
  assert.equal(parsedTwoRegion.material, 'PLA');
  assert.equal(parsedTwoRegion.color_hex, '#161616');
  assert.equal(parsedTwoRegion.color_name, 'Black');

  // Truncated 64-byte ISO15693 block read still recovers complete leading fields
  const truncatedHex = type5Tag.subarray(0, 64).toString('hex');
  const parsedTrunc = parseOpenPrintTag(truncatedHex);
  assert.equal(parsedTrunc.valid, true);
  assert.equal(parsedTrunc.brand, 'Prusament');
  assert.equal(parsedTrunc.material, 'PETG');

  // Raw CBOR map without Type 5 NDEF wrapper
  const rawCborParsed = parseOpenPrintTag(twoRegionMain);
  assert.equal(rawCborParsed.valid, true);
  assert.equal(rawCborParsed.brand, 'Prusament');
  assert.equal(rawCborParsed.material, 'PLA');

  // Friendly JSON/string-key map
  const jsonParsed = parseOpenPrintTag({
    brand: 'Polymaker',
    material: 'ASA',
    primary_color: '#0055FF',
    initial_weight_g: 750,
    empty_spool_tare_g: 145,
    filament_diameter: 1.75,
    min_print_temperature: 245,
    max_print_temperature: 260,
    min_bed_temperature: 95,
    max_bed_temperature: 105
  });
  assert.equal(jsonParsed.valid, true);
  assert.equal(jsonParsed.brand, 'Polymaker');
  assert.equal(jsonParsed.material, 'ASA');
  assert.equal(jsonParsed.color_hex, '#0055FF');
  assert.equal(jsonParsed.color_name, 'Blue');
  assert.equal(jsonParsed.initial_weight_g, 750);
  assert.equal(jsonParsed.empty_spool_tare_g, 145);
  assert.match(jsonParsed.notes, /Bed 95-105°C/);

  // Invalid / unrelated payloads
  assert.equal(extractOpenPrintTagPayload('DEADBEEF'), null);
  assert.equal(parseOpenPrintTag('DEADBEEF').valid, false);
  assert.equal(parseOpenPrintTag(null).valid, false);
});

test('POST /api/nodes/telemetry auto-provisions ISO15693 OpenPrintTag spool and persists rfid_reader=PN5180', async () => {
  await migrateRfidAndManualTracking();

  const testNodeId = 'node-pn5180-opt-01';
  const iso15693Uid1 = 'E00401089ABCDEF0'; // 8-byte (16 hex char) ISO15693 UID
  const iso15693Uid2 = 'E00401089ABCDEF1';

  const cleanup = async () => {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?)', [iso15693Uid1, iso15693Uid2]);
  };

  await cleanup();
  try {
    const optCbor = encodeCborValue({
      11: 'Prusament',
      9: 1, // PETG
      16: 1000,
      18: 201,
      19: Buffer.from([0xFF, 0x55, 0x00, 0xFF])
    });
    const optHex = wrapType5OpenPrintTag(optCbor).toString('hex').toUpperCase();

    await withApiServer(async baseUrl => {
      // 1. Unknown 16-char ISO15693 UID with openprinttag_hex + rfid_reader: "PN5180" -> auto-provision
      const res1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          bay_name: 'PN5180 Drybox Bay 1',
          nfc_uid: iso15693Uid1,
          rfid_reader: 'PN5180',
          tag_protocol: 'ISO15693',
          openprinttag_hex: optHex,
          gross_weight_g: 1201.0,
          humidity_pct: 17.5,
          temp_c: 23.0,
          status: 'settled',
          firmware_version: '8.8'
        })
      });

      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      assert.equal(body1.ok, true);
      assert.equal(body1.unknown_uid, false);
      assert.equal(body1.auto_provisioned, true);
      assert.equal(body1.empty_tare_grams, 201);
      assert.equal(body1.net_filament_grams, 1000);
      assert.equal(body1.remaining_percentage, 100);
      assert.ok(body1.spool);
      assert.equal(body1.spool.brand, 'Prusament');
      assert.equal(body1.spool.material, 'PETG');
      assert.equal(body1.spool.color, 'Orange');
      assert.equal(body1.spool.color_hex, '#FF5500');
      assert.equal(body1.spool.empty_spool_tare_g, 201);
      assert.equal(body1.spool.remaining_g, 1000);

      // Verify rfid_reader persisted in DB and exposed by GET /api/nodes/:id
      const [[podRow]] = await pool.query('SELECT rfid_reader, current_nfc_uid FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(podRow.rfid_reader, 'PN5180');
      assert.equal(podRow.current_nfc_uid, iso15693Uid1);

      const nodeRes = await fetch(`${baseUrl}/api/nodes/${testNodeId}`);
      assert.equal(nodeRes.status, 200);
      const nodeJson = await nodeRes.json();
      assert.equal(nodeJson.rfid_reader, 'PN5180');
      assert.equal(nodeJson.current_nfc_uid, iso15693Uid1);

      // 2. Subsequent settled reading tracks consumption cleanly without duplicate spools, preserving rfid_reader
      const res2 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: iso15693Uid1,
          gross_weight_g: 1151.0,
          status: 'settled'
        })
      });
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.equal(body2.ok, true);
      assert.equal(body2.auto_provisioned, undefined);
      assert.equal(body2.net_filament_grams, 950);

      const [[podAfter]] = await pool.query('SELECT rfid_reader FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(podAfter.rfid_reader, 'PN5180');

      const [spools1] = await pool.query('SELECT * FROM spools WHERE nfc_uid = ?', [iso15693Uid1]);
      assert.equal(spools1.length, 1);
      assert.equal(Number(spools1[0].remaining_weight_g), 950);

      // 3. Friendly JSON `openprinttag` payload with custom empty_spool_tare_g (185g) overrides baseline tare
      const res3 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: iso15693Uid2,
          rfid_reader: 'PN5180',
          openprinttag: {
            brand: 'Prusament',
            material: 'PLA',
            color_hex: '#22AA44',
            initial_weight_g: 1000,
            empty_spool_tare_g: 185
          },
          gross_weight_g: 1185.0,
          status: 'settled'
        })
      });
      assert.equal(res3.status, 200);
      const body3 = await res3.json();
      assert.equal(body3.auto_provisioned, true);
      assert.equal(body3.empty_tare_grams, 185);
      assert.equal(body3.net_filament_grams, 1000);
      assert.equal(body3.spool.color, 'Green');
      assert.equal(body3.spool.color_hex, '#22AA44');
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
