import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { router as otaRouter, OTA_DIR } from '../src/ota.js';
import { router as nodesRouter } from '../src/nodes.js';
import { pool } from '../src/db.js';

async function withOtaServer(run) {
  const app = express();
  app.use(express.json());
  app.use(otaRouter);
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

test('OTA: GET /ota/manifest.json serves manifest with proper Content-Length and caching headers', async () => {
  await withOtaServer(async baseUrl => {
    const res = await fetch(`${baseUrl}/ota/manifest.json`);
    assert.equal(res.status, 200);

    const contentType = res.headers.get('content-type');
    assert.match(contentType, /application\/json/i);

    const contentLength = res.headers.get('content-length');
    assert.ok(contentLength, 'Content-Length must be present');

    const cacheControl = res.headers.get('cache-control');
    assert.match(cacheControl, /no-cache/i);

    const md5Header = res.headers.get('x-md5');
    assert.ok(md5Header, 'x-MD5 header must be present');

    const body = await res.json();
    assert.ok(body.version, 'Manifest must have version');
    assert.equal(body.target_hardware, 'esp32-c3');
  });
});

test('OTA: GET /ota/firmware.bin serves binary with ESP32 HTTPUpdate headers', async () => {
  await withOtaServer(async baseUrl => {
    const res = await fetch(`${baseUrl}/ota/firmware.bin`);
    assert.equal(res.status, 200);

    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    const contentLength = Number(res.headers.get('content-length'));
    assert.ok(contentLength > 0, 'Binary Content-Length must be greater than 0');

    const disposition = res.headers.get('content-disposition');
    assert.match(disposition, /attachment; filename="firmware.bin"/);

    const xMd5 = res.headers.get('x-md5');
    assert.ok(xMd5 && xMd5.length === 32, 'Valid 32-char hex x-MD5 must be returned');

    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(buffer.length, contentLength);

    const computedMd5 = crypto.createHash('md5').update(buffer).digest('hex');
    assert.equal(xMd5, computedMd5);

    // Verify sketch MD5 cache check (304 Not Modified when client already has this MD5)
    const resCached = await fetch(`${baseUrl}/ota/firmware.bin`, {
      headers: { 'x-ESP32-sketch-md5': xMd5 }
    });
    assert.equal(resCached.status, 304);
  });
});

test('OTA: GET /api/ota/info returns diagnostic metadata', async () => {
  await withOtaServer(async baseUrl => {
    const res = await fetch(`${baseUrl}/api/ota/info`);
    assert.equal(res.status, 200);
    const info = await res.json();

    assert.ok(info.ota_dir);
    assert.equal(info.firmware_exists, true);
    assert.ok(info.firmware_size_bytes > 0);
    assert.ok(info.firmware_md5);
    assert.ok(info.manifest);
  });
});

test('Nodes Config: GET & POST /api/nodes/config updates target_tag_url and increments cfg_seq', async () => {
  await withOtaServer(async baseUrl => {
    // 1. Initial GET /api/nodes/config
    const getRes = await fetch(`${baseUrl}/api/nodes/config`);
    assert.equal(getRes.status, 200);
    const initialConfig = await getRes.json();
    assert.ok(initialConfig.cfg_seq >= 1);
    assert.equal('pods' in initialConfig, false);

    // 2. Insert test node
    const testNodeId = 'node-cfg-test-01';
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
    await pool.query(
      `INSERT INTO pods (pod_id, bay_name, cfg_seq, status) VALUES (?, 'Config Test Bay', ?, 'settled')`,
      [testNodeId, initialConfig.cfg_seq]
    );

    const testUid = '04A9B8C7D6E5F4';
    try {
      // 3. POST /api/nodes/config to update storefront redirect URL, thermal drift coeff, and bump seq
      const newStoreUrl = 'https://mystore-test.square.site';
      const postRes = await fetch(`${baseUrl}/api/nodes/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_tag_url: newStoreUrl,
          grams_per_deg_c: 0.125
        })
      });
      assert.equal(postRes.status, 200);
      const postBody = await postRes.json();
      assert.equal(postBody.ok, true);
      assert.equal('pod_id' in postBody, false);
      assert.equal(postBody.target_tag_url, newStoreUrl);
      assert.equal(postBody.grams_per_deg_c, 0.125);
      assert.equal(postBody.cfg_seq, initialConfig.cfg_seq + 1);

      // Verify all nodes received the bumped cfg_seq and drift coeff
      const [[updatedNode]] = await pool.query('SELECT cfg_seq, grams_per_deg_c FROM pods WHERE pod_id = ?', [testNodeId]);
      assert.equal(updatedNode.cfg_seq, postBody.cfg_seq);
      assert.equal(Number(updatedNode.grams_per_deg_c), 0.125);

      // 4. Verify telemetry uses the new URL and returns grams_per_deg_c
      await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [testUid]);
      await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-OTA-CFG', ?, 'Prusament', 'PLA', 'Orange', 1000.0, 1000.0, 200.0, 'active')`,
        [testUid]
      );

      const telemRes = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: testNodeId,
          nfc_uid: testUid,
          gross_weight_g: 1000.0,
          status: 'settled',
          cfg_seq: 1
        })
      });
      assert.equal(telemRes.status, 200);
      const telemBody = await telemRes.json();
      assert.equal(telemBody.ok, true);
      assert.equal(telemBody.target_tag_url, `${newStoreUrl}/spool/SPOOL-OTA-CFG`);
      assert.equal(telemBody.cfg_seq, postBody.cfg_seq);
      assert.equal(telemBody.grams_per_deg_c, 0.125);
    } finally {
      // Restore pod_config and clean up test artifacts
      await pool.query(
        'UPDATE pod_config SET target_tag_url = ?, grams_per_deg_c = ? WHERE id = 1',
        [initialConfig.target_tag_url ?? null, initialConfig.grams_per_deg_c ?? 0]
      );
      await pool.query('UPDATE pods SET grams_per_deg_c = ?', [initialConfig.grams_per_deg_c ?? 0]);
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ? OR spool_id IN (SELECT id FROM spools WHERE nfc_uid = ?)', [testNodeId, testUid]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testNodeId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testNodeId, testNodeId]);
      await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [testUid]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [testNodeId]);
    }
  });
});

test.after(async () => {
  await pool.end();
});
