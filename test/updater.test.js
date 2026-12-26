import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { createServer } from 'node:http';
import {
  compareVersions,
  checkForUpdates,
  syncFirmwareFromRelease,
  queueOutdatedNodesForLocalOta,
  applyWebUpdate,
  router as updaterRouter
} from '../src/updater.js';
import { migrateUpdaterSettings } from '../src/migrate.js';
import { pool } from '../src/db.js';

test('compareVersions compares dotted and prefixed firmware versions accurately', () => {
  assert.ok(compareVersions('8.3', '8.2') > 0);
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('fw-v8.3', '8.3.0'), 0);
  assert.ok(compareVersions('8.1', '8.2') < 0);
});

test('Updater: checkForUpdates, MD5-verified syncFirmwareFromRelease, applyWebUpdate, and settings route', async () => {
  await migrateUpdaterSettings();
  const tmpOta = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-ota-upd-'));
  const fakeBin = Buffer.alloc(16384, 0x5A);
  const fakeMd5 = crypto.createHash('md5').update(fakeBin).digest('hex');
  const testPod = 'pod-upd-test-01';

  const mockGit = async args => {
    const cmd = args.join(' ');
    if (cmd.startsWith('fetch')) return '';
    if (cmd === 'branch --show-current') return 'main';
    if (cmd === 'rev-parse --short HEAD') return 'aaa1111';
    if (cmd === 'rev-parse --short origin/main') return 'bbb2222';
    if (cmd === 'rev-list --count HEAD..origin/main') return '2';
    if (cmd.startsWith('status --porcelain')) return '';
    if (cmd.startsWith('log HEAD..origin/main')) return 'bbb2222|Add OTA pull|2 minutes ago';
    if (cmd.startsWith('diff --name-only')) return 'package.json\nsrc/server.js';
    if (cmd.startsWith('pull --ff-only')) return 'Fast-forward';
    return '';
  };

  const mockFetch = async url => {
    if (url.includes('/releases?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          {
            tag_name: 'fw-v9.9',
            name: 'SpoolCentral Node Firmware v9.9',
            published_at: '2026-12-06T18:00:00Z',
            body: 'Test automated firmware release v9.9',
            assets: [
              { name: 'firmware.bin', browser_download_url: 'https://example.test/v9.9/firmware.bin', url: 'https://api.github.com/assets/1' },
              { name: 'manifest.json', browser_download_url: 'https://example.test/v9.9/manifest.json', url: 'https://api.github.com/assets/2' }
            ]
          },
          {
            tag_name: 'fw-v9.8',
            name: 'SpoolCentral Node Firmware v9.8',
            published_at: '2026-12-05T18:00:00Z',
            body: 'Previous stable release v9.8',
            assets: [
              { name: 'firmware.bin', browser_download_url: 'https://example.test/v9.8/firmware.bin', url: 'https://api.github.com/assets/3' },
              { name: 'manifest.json', browser_download_url: 'https://example.test/v9.8/manifest.json', url: 'https://api.github.com/assets/4' }
            ]
          }
        ])
      };
    }
    if (url.endsWith('/v9.9/manifest.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: '9.9', md5: fakeMd5, size_bytes: fakeBin.length })
      };
    }
    if (url.endsWith('/v9.8/manifest.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: '9.8', md5: fakeMd5, size_bytes: fakeBin.length })
      };
    }
    if (url.endsWith('/firmware.bin')) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => fakeBin.buffer.slice(fakeBin.byteOffset, fakeBin.byteOffset + fakeBin.byteLength)
      };
    }
    return { ok: false, status: 404 };
  };

  const [[origCfg]] = await pool.query('SELECT auto_update_web, auto_update_pods, update_check_minutes, cfg_seq, last_applied_update_json FROM pod_config WHERE id = 1');

  try {
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPod]);
    await pool.query(
      "INSERT INTO pods (pod_id, bay_name, firmware_version, status) VALUES (?, 'Updater Test Pod', '8.2', 'idle')",
      [testPod]
    );

    // 1. Detect web & firmware updates
    const st = await checkForUpdates({ otaDir: tmpOta, fetchImpl: mockFetch, runGit: mockGit });
    assert.equal(st.web.update_available, true);
    assert.equal(st.web.behind_count, 2);
    assert.equal(st.web.can_auto_apply, true);
    assert.equal(st.firmware.remote_version, '9.9');
    assert.equal(st.firmware.available_releases.length, 2);
    assert.equal(st.firmware.release_update_available, true);
    assert.ok(st.firmware.outdated_nodes.some(n => n.node_id === testPod && !('pod_id' in n)));
    assert.equal('outdated_pods' in st.firmware, false);
    assert.equal('pods_needing_update' in st.firmware, false);

    // 2. Sync latest release -> verifies MD5, writes to tmpOta, queues node, records update notice
    const syncRes = await syncFirmwareFromRelease({ rollout: true, automatic: true, otaDir: tmpOta, fetchImpl: mockFetch });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.version, '9.9');
    assert.equal(syncRes.rollback, false);
    assert.equal(syncRes.md5, fakeMd5);
    assert.equal(syncRes.size_bytes, fakeBin.length);
    assert.equal('queued_pods' in syncRes, false);
    assert.ok(fs.existsSync(path.join(tmpOta, 'firmware.bin')));
    const [[podAfter]] = await pool.query('SELECT pending_ota_version FROM pods WHERE pod_id = ?', [testPod]);
    assert.equal(podAfter.pending_ota_version, '9.9');

    // 2b. Rollback to previous release fw-v9.8 even when pod reports v9.9
    await pool.query('UPDATE pods SET firmware_version = ? WHERE pod_id = ?', ['9.9', testPod]);
    const rbRes = await syncFirmwareFromRelease({ tag: 'fw-v9.8', rollout: true, otaDir: tmpOta, fetchImpl: mockFetch });
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.version, '9.8');
    assert.equal(rbRes.rollback, true);
    const [[podRb]] = await pool.query('SELECT pending_ota_version FROM pods WHERE pod_id = ?', [testPod]);
    assert.equal(podRb.pending_ota_version, '9.8');
    // Re-sync v9.9 so subsequent notice assertions verify v9.9
    await syncFirmwareFromRelease({ tag: 'fw-v9.9', rollout: true, automatic: true, otaDir: tmpOta, fetchImpl: mockFetch });

    // 2c. Outdated node with pending_ota_version=NULL when firmware is already staged locally (rollout=false)
    //     gets auto-queued and cfg_seq advances past any higher per-node cfg_seq without downgrading newer nodes.
    await pool.query("UPDATE pods SET firmware_version = '8.8', pending_ota_version = NULL, cfg_seq = 12 WHERE pod_id = ?", [testPod]);
    await pool.query('UPDATE pod_config SET cfg_seq = 6, last_applied_update_json = ? WHERE id = 1', [
      JSON.stringify({ firmware: { version: '9.9', queued_nodes: 0, automatic: false }, dismissed: false })
    ]);
    const qRes = await queueOutdatedNodesForLocalOta({ otaDir: tmpOta, automatic: true });
    assert.equal(qRes.ok, true);
    assert.equal(qRes.version, '9.9');
    assert.ok(qRes.queued_nodes >= 1, 'Expected outdated node to be queued for local staged firmware');
    assert.ok(qRes.cfg_seq >= 13, `Expected cfg_seq >= 13 (past node cfg_seq=12), got ${qRes.cfg_seq}`);
    const [[podQueued]] = await pool.query('SELECT pending_ota_version, cfg_seq FROM pods WHERE pod_id = ?', [testPod]);
    assert.equal(podQueued.pending_ota_version, '9.9');
    assert.equal(Number(podQueued.cfg_seq), qRes.cfg_seq);
    const [[cfgAfterQ]] = await pool.query('SELECT cfg_seq, last_applied_update_json FROM pod_config WHERE id = 1');
    assert.equal(Number(cfgAfterQ.cfg_seq), qRes.cfg_seq);
    const updatedNotice = JSON.parse(cfgAfterQ.last_applied_update_json);
    assert.equal(updatedNotice.firmware.queued_nodes, qRes.queued_nodes);
    assert.equal(updatedNotice.firmware.automatic, true);
    // Calling again is idempotent (no duplicate queue)
    const qRes2 = await queueOutdatedNodesForLocalOta({ otaDir: tmpOta, automatic: true });
    assert.equal(qRes2.queued_nodes, 0);
    // Node running newer firmware (10.0 > 9.9) is NEVER downgraded by queueOutdatedNodesForLocalOta
    await pool.query("UPDATE pods SET firmware_version = '10.0', pending_ota_version = NULL WHERE pod_id = ?", [testPod]);
    const qRes3 = await queueOutdatedNodesForLocalOta({ otaDir: tmpOta, automatic: true });
    assert.equal(qRes3.queued_nodes, 0);
    const [[podNewer]] = await pool.query('SELECT pending_ota_version FROM pods WHERE pod_id = ?', [testPod]);
    assert.equal(podNewer.pending_ota_version, null);
    // Restore testPod to v9.9 and re-sync notice for step 4 assertions
    await pool.query("UPDATE pods SET firmware_version = '9.9', pending_ota_version = NULL WHERE pod_id = ?", [testPod]);
    await syncFirmwareFromRelease({ tag: 'fw-v9.9', rollout: true, automatic: true, otaDir: tmpOta, fetchImpl: mockFetch });

    // 3. Apply web update (automatic, fast-forward + npm install + exit callback + changelog notice)
    let npmCalled = false;
    let exitCode = null;
    const webRes = await applyWebUpdate({
      automatic: true,
      runGit: mockGit,
      runNpm: async () => { npmCalled = true; return ''; },
      exitFn: code => { exitCode = code; }
    });
    assert.equal(webRes.ok, true);
    assert.equal(webRes.updated, true);
    assert.equal(npmCalled, true);
    assert.equal(exitCode, 0);
    assert.ok(webRes.changes.some(c => c.subject.includes('Add OTA pull')));

    // 4. Settings route, GET /api/updater/status recent_update notice, and POST /api/updater/dismiss-notice
    const app = express();
    app.use(express.json());
    app.use(updaterRouter);
    const srv = createServer(app);
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      const rStat = await (await fetch(`${base}/api/updater/status`)).json();
      assert.ok(rStat.recent_update, 'Expected persisted recent_update notice');
      assert.equal(rStat.recent_update.web.automatic, true);
      assert.ok(rStat.recent_update.web.github_url.includes('github.com/'));
      assert.equal(rStat.recent_update.firmware.version, '9.9');
      assert.equal('queued_pods' in rStat.recent_update.firmware, false);
      assert.ok(rStat.recent_update.firmware.github_url.includes('/releases/tag/fw-v9.9'));
      assert.ok(rStat.recent_update.firmware.rollout, 'Expected live rollout progress on recent_update.firmware');
      assert.ok(rStat.recent_update.firmware.rollout.upgraded_nodes >= 1, 'Expected test node on v9.9 to count as upgraded');
      assert.equal('outdated_pods' in rStat.firmware, false);
      assert.equal('pods_needing_update' in rStat.firmware, false);
      assert.equal(
        rStat.firmware.outdated_nodes.some(p => p.node_id === testPod),
        false,
        'Live /api/updater/status should immediately drop test node from outdated_nodes once upgraded to v9.9'
      );

      const rDismiss = await fetch(`${base}/api/updater/dismiss-notice`, { method: 'POST' });
      assert.equal(rDismiss.status, 200);
      const rStatAfter = await (await fetch(`${base}/api/updater/status`)).json();
      assert.equal(rStatAfter.recent_update, null, 'Expected recent_update to be null after dismiss');

      const rSet = await fetch(`${base}/api/updater/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_update_web: true, auto_update_nodes: true, update_check_minutes: 15 })
      });
      assert.equal(rSet.status, 200);
      const jSet = await rSet.json();
      assert.equal(jSet.settings.auto_update_web, true);
      assert.equal(jSet.settings.auto_update_nodes, true);
      assert.equal('auto_update_pods' in jSet.settings, false);
      assert.equal(jSet.settings.update_check_minutes, 15);
    } finally {
      srv.closeAllConnections();
      await new Promise(r => srv.close(r));
    }
  } finally {
    await pool.query(
      'UPDATE pod_config SET auto_update_web = ?, auto_update_pods = ?, update_check_minutes = ?, cfg_seq = ?, last_applied_update_json = ? WHERE id = 1',
      [origCfg?.auto_update_web ?? 0, origCfg?.auto_update_pods ?? 0, origCfg?.update_check_minutes ?? 30, origCfg?.cfg_seq ?? 1, origCfg?.last_applied_update_json ?? null]
    );
    await pool.query('UPDATE pods SET pending_ota_version = NULL WHERE pending_ota_version IN (?, ?)', ['9.9', '9.8']);
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [testPod]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [testPod]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [testPod]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [testPod]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [testPod, testPod]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [testPod]);
    fs.rmSync(tmpOta, { recursive: true, force: true });
  }
});

test.after(async () => {
  await pool.end();
});
