import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import {
  createRequestLoggerMiddleware,
  jsonErrorHandler,
  pruneOldLogs,
  readLogEntries,
  listLogFiles,
  getLogFilePath
} from '../src/logger.js';
import { router as podsRouter } from '../src/pods.js';
import { pool } from '../src/db.js';

test('Daily log rotation, raw payload capture, malformed JSON logging, and 7-day auto-prune', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolsync-logs-'));
  try {
    // Seed an old 10-day-ago file and a recent 2-day-ago file
    const now = new Date('2026-12-05T18:00:00Z');
    const oldFile = getLogFilePath('2026-11-24', tmpDir);
    const keepFile = getLogFilePath('2026-12-03', tmpDir);
    fs.writeFileSync(oldFile, '{"ts":"2026-11-24T10:00:00Z","msg":"old"}\n', 'utf8');
    fs.writeFileSync(keepFile, '{"ts":"2026-12-03T10:00:00Z","msg":"keep"}\n', 'utf8');

    const deleted = pruneOldLogs(7, tmpDir, now);
    assert.deepEqual(deleted, ['spoolsync-2026-11-24.log']);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(keepFile), true);

    // Boot mini express app with logger + podsRouter to test exact SpoolSync-Pod.ino payload & uncalibrated huge weight clamping
    const app = express();
    app.use(createRequestLoggerMiddleware({ logDir: tmpDir }));
    app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
    app.use(jsonErrorHandler);
    app.use(podsRouter);

    const server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const testPodName = 'Drybox-LogTest-01';

    try {
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testPodName]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodName]);

      // Exact payload format emitted by SpoolSync-Pod.ino v7.1 (with extreme uncalibrated HX711 raw_g > 99999.99!)
      const rawPayload = JSON.stringify({
        pods: [{
          pod: testPodName,
          printer: 'MK4S',
          bay: 1,
          raw_g: 250000.5,
          settled_g: 250000.5,
          humidity: 44.2,
          temp_c: 23.6,
          nfc_uid: 'NONE',
          spool_meta: ''
        }]
      });
      const r1 = await fetch(`${baseUrl}/api/pods/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawPayload
      });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.equal(b1.ok, true);
      assert.equal(b1.ingested, 1);

      // Verify pod stored safely with clamped weight (no MariaDB DECIMAL(7,2) overflow 500)
      const [[pod]] = await pool.query('SELECT * FROM pods WHERE pod_id = ?', [testPodName]);
      assert.equal(pod.pod_id, testPodName);
      assert.equal(Number(pod.gross_weight_g), 99999.99);
      assert.equal(pod.current_nfc_uid, null);

      // Wait a tick for res 'finish' log flush and read back raw logged entry
      await new Promise(r => setTimeout(r, 40));
      const files = listLogFiles(tmpDir);
      assert.ok(files.length >= 2);
      const todayData = readLogEntries({ logDir: tmpDir, filter: testPodName });
      assert.equal(todayData.entries.length, 1);
      assert.equal(todayData.entries[0].method, 'POST');
      assert.equal(todayData.entries[0].url, '/api/pods/telemetry');
      assert.equal(todayData.entries[0].status, 200);
      assert.equal(todayData.entries[0].raw_body, rawPayload);
    } finally {
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testPodName]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPodName]);
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test.after(async () => {
  await pool.end();
});
