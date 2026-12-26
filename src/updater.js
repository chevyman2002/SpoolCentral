import { Router } from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pool } from './db.js';
import { OTA_DIR, ensureOtaDirectory } from './ota.js';
import { writeLogEntry } from './logger.js';

const execFileAsync = promisify(execFile);

export const router = Router();
export const DEFAULT_GITHUB_REPO = process.env.GITHUB_REPO || 'chevyman2002/SpoolCentral';

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[updater]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

/**
 * Compares dotted version strings (e.g. "8.3" vs "8.2", "1.10.0" vs "1.9.5").
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareVersions(a, b) {
  const parse = v => String(v || '')
    .trim()
    .replace(/^(fw-)?v/i, '')
    .split('.')
    .map(p => parseInt(p, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

const RUNTIME_OTA_FILES = new Set(['ota/firmware.bin', 'ota/manifest.json', 'ota/factory.bin']);

/**
 * Returns true if git status --porcelain reports modified tracked files
 * OTHER than runtime-downloaded OTA binaries in ota/.
 */
export function hasNonOtaDirtyFiles(porcelainOut) {
  return String(porcelainOut || '')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .some(line => {
      // Handle both raw " M ota/..." and trimmed "M ota/..." porcelain lines
      const m = line.match(/^\s*[A-Z?!]{1,2}\s+(.*)$/i);
      const rawPath = m ? m[1] : line.slice(3);
      const filePart = rawPath.trim().replace(/^"|"$/g, '').replace(/\\/g, '/');
      return !RUNTIME_OTA_FILES.has(filePart);
    });
}

function defaultRunGit(args, cwd = process.cwd()) {
  // Always pass safe.directory=* so Windows services running as NT AUTHORITY\SYSTEM
  // never hit "dubious ownership" errors on user-owned git folders.
  const prefix = ['-c', 'safe.directory=*'];
  if (process.env.GITHUB_TOKEN) {
    const basic = Buffer.from(`x-access-token:${process.env.GITHUB_TOKEN}`).toString('base64');
    prefix.push('-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  return execFileAsync('git', [...prefix, ...args], {
    cwd,
    timeout: 25000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  }).then(r => String(r.stdout || '').trim());
}

function defaultRunNpm(args, cwd = process.cwd()) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return execFileAsync(npmCmd, args, {
    cwd,
    timeout: 120000,
    shell: process.platform === 'win32'
  }).then(r => String(r.stdout || '').trim());
}

function readLocalOtaManifest(otaDir = OTA_DIR) {
  try {
    const manifestPath = path.join(otaDir, 'manifest.json');
    const fwPath = path.join(otaDir, 'firmware.bin');
    const manifest = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : null;
    const sizeBytes = fs.existsSync(fwPath) ? fs.statSync(fwPath).size : 0;
    return {
      version: manifest?.version || null,
      md5: manifest?.md5 || null,
      size_bytes: sizeBytes,
      is_real_binary: sizeBytes > 10000,
      published_at: manifest?.published_at || manifest?.release_date || null,
      release_notes: manifest?.release_notes || ''
    };
  } catch {
    return { version: null, md5: null, size_bytes: 0, is_real_binary: false, published_at: null, release_notes: '' };
  }
}

export async function getUpdaterSettings(dbPool = pool) {
  try {
    const [[row]] = await dbPool.query(
      'SELECT auto_update_web, auto_update_pods, update_check_minutes FROM pod_config WHERE id = 1'
    );
    const autoNodes = Boolean(Number(row?.auto_update_pods ?? 0));
    return {
      auto_update_web: Boolean(Number(row?.auto_update_web ?? 0)),
      auto_update_nodes: autoNodes,
      update_check_minutes: Math.max(5, Math.min(1440, Number(row?.update_check_minutes ?? 30) || 30))
    };
  } catch {
    return { auto_update_web: false, auto_update_nodes: false, update_check_minutes: 30 };
  }
}

export async function getRecentUpdateNotice(dbPool = pool) {
  try {
    const [[row]] = await dbPool.query('SELECT last_applied_update_json FROM pod_config WHERE id = 1');
    if (!row?.last_applied_update_json) return null;
    const parsed = JSON.parse(row.last_applied_update_json);
    if (!parsed || parsed.dismissed) return null;
    // Normalize any legacy persisted fields stored before the SpoolCentral node rename
    for (const kind of ['web', 'firmware']) {
      if (typeof parsed[kind]?.github_url === 'string') {
        parsed[kind].github_url = parsed[kind].github_url.replace(
          /github\.com\/chevyman2002\/SpoolSync\b/i,
          'github.com/chevyman2002/SpoolCentral'
        );
      }
    }
    if (parsed.firmware) {
      if (parsed.firmware.queued_nodes === undefined && parsed.firmware.queued_pods !== undefined) {
        parsed.firmware.queued_nodes = parsed.firmware.queued_pods;
      }
      delete parsed.firmware.queued_pods;
    }
    if (parsed.firmware?.version) {
      parsed.firmware.rollout = await computeLiveFirmwareRollout(parsed.firmware.version, {
        isRollback: Boolean(parsed.firmware.rollback),
        dbPool
      });
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Computes real-time firmware rollout progress from live MariaDB node rows
 * so dashboard banners immediately reflect completed upgrades and offline nodes.
 */
export async function computeLiveFirmwareRollout(targetVersion, { isRollback = false, dbPool = pool } = {}) {
  if (!targetVersion) {
    return {
      target_version: null,
      total_nodes: 0,
      upgraded_nodes: 0,
      pending_nodes: 0,
      offline_outdated_nodes: 0,
      offline_outdated_names: [],
      all_upgraded: false,
      outdated: []
    };
  }
  const offlineThresholdMs = Math.max(10, Number(process.env.NODE_OFFLINE_THRESHOLD_SEC || 60)) * 1000;
  try {
    const [rows] = await dbPool.query(
      'SELECT pod_id, bay_name, firmware_version, pending_ota_version, last_seen, last_seen_at FROM pods ORDER BY pod_id'
    );
    const nowMs = Date.now();
    const outdated = [];
    const offlineOutdated = [];
    let upgradedCount = 0;

    for (const p of rows) {
      const hasFw = Boolean(p.firmware_version);
      const isUpToTarget = isRollback
        ? (hasFw && compareVersions(p.firmware_version, targetVersion) === 0)
        : (hasFw && compareVersions(p.firmware_version, targetVersion) >= 0);
      if (isUpToTarget) {
        upgradedCount++;
        continue;
      }
      const hb = p.last_seen_at || p.last_seen;
      const hbMs = hb ? new Date(hb).getTime() : 0;
      const online = Number.isFinite(hbMs) && hbMs > 0 && (nowMs - hbMs) <= offlineThresholdMs;
      const entry = {
        node_id: p.pod_id,
        bay_name: p.bay_name,
        current_version: p.firmware_version || 'unknown',
        target_version: targetVersion,
        pending_ota_version: p.pending_ota_version || null,
        online
      };
      outdated.push(entry);
      if (!online) offlineOutdated.push(entry);
    }

    return {
      target_version: targetVersion,
      total_nodes: rows.length,
      upgraded_nodes: upgradedCount,
      pending_nodes: outdated.length,
      offline_outdated_nodes: offlineOutdated.length,
      offline_outdated_names: offlineOutdated.map(p => p.bay_name || p.node_id),
      all_upgraded: rows.length > 0 && outdated.length === 0,
      outdated
    };
  } catch {
    return {
      target_version: targetVersion,
      total_nodes: 0,
      upgraded_nodes: 0,
      pending_nodes: 0,
      offline_outdated_nodes: 0,
      offline_outdated_names: [],
      all_upgraded: false,
      outdated: []
    };
  }
}

/**
 * Returns the highest known ESP32-C3 firmware version across local /ota and the
 * latest cached GitHub Release so nodes can display an "Update available" indicator.
 */
export function getLatestKnownFirmwareVersion(otaDir = OTA_DIR) {
  const localOta = readLocalOtaManifest(otaDir);
  const localVer = localOta.is_real_binary ? localOta.version : null;
  const remoteVer = cachedStatus?.firmware?.remote_version || null;
  if (localVer && remoteVer) {
    return compareVersions(remoteVer, localVer) >= 0 ? remoteVer : localVer;
  }
  return remoteVer || localVer || null;
}

export async function recordAppliedUpdate(kind, details, dbPool = pool) {
  try {
    let existing = null;
    const [[row]] = await dbPool.query('SELECT last_applied_update_json FROM pod_config WHERE id = 1');
    if (row?.last_applied_update_json) {
      try {
        const p = JSON.parse(row.last_applied_update_json);
        if (p && !p.dismissed) existing = p;
      } catch { /* ignore */ }
    }
    const nowIso = new Date().toISOString();
    const next = {
      ...(existing || {}),
      [kind]: { ...details, applied_at: nowIso },
      updated_at: nowIso,
      dismissed: false
    };
    await dbPool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
    await dbPool.query('UPDATE pod_config SET last_applied_update_json = ? WHERE id = 1', [JSON.stringify(next)]);
    return next;
  } catch (e) {
    console.error('[updater] recordAppliedUpdate failed:', e.message);
    return null;
  }
}

export async function dismissRecentUpdateNotice(dbPool = pool) {
  try {
    const [[row]] = await dbPool.query('SELECT last_applied_update_json FROM pod_config WHERE id = 1');
    let next = { dismissed: true, dismissed_at: new Date().toISOString() };
    if (row?.last_applied_update_json) {
      try {
        next = { ...JSON.parse(row.last_applied_update_json), dismissed: true, dismissed_at: new Date().toISOString() };
      } catch { /* ignore */ }
    }
    await dbPool.query('UPDATE pod_config SET last_applied_update_json = ? WHERE id = 1', [JSON.stringify(next)]);
  } catch { /* ignore */ }
}

let cachedStatus = null;
let updateInProgress = false;

function githubHeaders(accept = 'application/vnd.github+json') {
  const headers = {
    'Accept': accept,
    'User-Agent': 'SpoolCentral-Updater/1.0'
  };
  if (process.env.GITHUB_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

function parseReleaseEntry(rel) {
  const assets = Array.isArray(rel?.assets) ? rel.assets : [];
  const binAsset = assets.find(a => a.name === 'firmware.bin');
  const factoryAsset = assets.find(a => a.name === 'factory.bin');
  const manAsset = assets.find(a => a.name === 'manifest.json');
  const tagVer = String(rel?.tag_name || '').replace(/^(fw-)?v/i, '').trim() || null;
  if (!binAsset || !tagVer) return null;
  return {
    tag: rel.tag_name,
    version: tagVer,
    name: rel.name || `v${tagVer}`,
    published_at: rel.published_at || rel.created_at || null,
    notes: rel.body || '',
    bin_url: binAsset.browser_download_url || null,
    bin_api_url: binAsset.url || null,
    bin_size_bytes: binAsset.size || null,
    factory_url: factoryAsset?.browser_download_url || null,
    factory_api_url: factoryAsset?.url || null,
    factory_size_bytes: factoryAsset?.size || null,
    has_factory: Boolean(factoryAsset),
    manifest_url: manAsset?.browser_download_url || null,
    manifest_api_url: manAsset?.url || null
  };
}

/**
 * Checks GitHub for both newer SpoolCentral web commits on origin/main and newer
 * compiled ESP32-C3 firmware releases.
 */
export async function checkForUpdates({
  repo = DEFAULT_GITHUB_REPO,
  cwd = process.cwd(),
  otaDir = OTA_DIR,
  fetchImpl = globalThis.fetch,
  runGit = defaultRunGit,
  skipFetch = false
} = {}) {
  const settings = await getUpdaterSettings();
  const checkedAt = new Date().toISOString();

  // 1. Check Web App (Git origin/main)
  const web = {
    repo,
    branch: null,
    local_commit: null,
    remote_commit: null,
    behind_count: 0,
    dirty: false,
    update_available: false,
    can_auto_apply: false,
    commits: [],
    error: null
  };
  try {
    if (!skipFetch) {
      await runGit(['fetch', 'origin', 'main', '--quiet'], cwd);
    }
    web.branch = await runGit(['branch', '--show-current'], cwd);
    web.local_commit = await runGit(['rev-parse', '--short', 'HEAD'], cwd);
    web.remote_commit = await runGit(['rev-parse', '--short', 'origin/main'], cwd);
    const behindStr = await runGit(['rev-list', '--count', 'HEAD..origin/main'], cwd);
    web.behind_count = Math.max(0, parseInt(behindStr, 10) || 0);
    const dirtyOut = await runGit(['status', '--porcelain', '--untracked-files=no'], cwd);
    web.dirty = hasNonOtaDirtyFiles(dirtyOut);
    web.update_available = web.behind_count > 0;
    web.can_auto_apply = web.update_available && !web.dirty && web.branch === 'main';
    if (web.behind_count > 0) {
      const logOut = await runGit(['log', 'HEAD..origin/main', '--pretty=format:%h|%s|%cr', '-n', '8'], cwd);
      web.commits = logOut ? logOut.split('\n').filter(Boolean).map(line => {
        const [hash, subject, when] = line.split('|');
        return { hash, subject, when };
      }) : [];
    }
  } catch (e) {
    web.error = e.message;
  }

  // 2. Check ESP32-C3 Firmware Releases on GitHub (latest 5 for easy install/rollback)
  const localOta = readLocalOtaManifest(otaDir);
  const firmware = {
    local_version: localOta.version,
    local_is_real_binary: localOta.is_real_binary,
    local_size_bytes: localOta.size_bytes,
    remote_version: null,
    remote_tag: null,
    remote_published_at: null,
    remote_notes: '',
    remote_bin_url: null,
    remote_manifest_url: null,
    available_releases: [],
    release_update_available: false,
    nodes_needing_update: 0,
    outdated_nodes: [],
    total_nodes: 0,
    upgraded_nodes: 0,
    error: null
  };

  try {
    const r = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=6`, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(8000)
    });
    if (r.status === 404) {
      firmware.error = `GitHub returned 404 for ${repo}. If the repo is private, make it public or add a read-only GITHUB_TOKEN in .env.`;
    } else if (r.status === 401 || r.status === 403) {
      firmware.error = `GitHub API access denied (HTTP ${r.status}). Check GITHUB_TOKEN or rate limit.`;
    } else if (!r.ok) {
      firmware.error = `GitHub Releases HTTP ${r.status}`;
    } else {
      const rawList = await r.json();
      const relList = Array.isArray(rawList)
        ? rawList.filter(rel => !rel.draft).map(parseReleaseEntry).filter(Boolean).slice(0, 5)
        : [];
      firmware.available_releases = relList;
      if (relList.length) {
        const latest = relList[0];
        firmware.remote_tag = latest.tag;
        firmware.remote_version = latest.version;
        firmware.remote_published_at = latest.published_at;
        firmware.remote_notes = latest.notes;
        firmware.remote_bin_url = latest.bin_url;
        firmware.remote_manifest_url = latest.manifest_url;
        const newerThanLocal = !localOta.is_real_binary
          || !localOta.version
          || compareVersions(latest.version, localOta.version) > 0;
        firmware.release_update_available = newerThanLocal;
      }
    }
  } catch (e) {
    firmware.error = e.message;
  }

  // Count connected nodes running an older firmware than target version
  const targetFwVer = (firmware.remote_bin_url && firmware.remote_version && (!localOta.version || compareVersions(firmware.remote_version, localOta.version) >= 0))
    ? firmware.remote_version
    : (localOta.is_real_binary ? localOta.version : null);
  try {
    const [nodeRows] = await pool.query('SELECT pod_id, bay_name, firmware_version, pending_ota_version FROM pods ORDER BY pod_id');
    firmware.total_nodes = nodeRows.length;
    if (targetFwVer) {
      const outdated = nodeRows
        .filter(p => !p.firmware_version || compareVersions(targetFwVer, p.firmware_version) > 0)
        .map(p => ({
          node_id: p.pod_id,
          bay_name: p.bay_name,
          current_version: p.firmware_version || 'unknown',
          target_version: targetFwVer,
          pending_ota_version: p.pending_ota_version || null
        }));
      firmware.outdated_nodes = outdated;
      firmware.nodes_needing_update = outdated.length;
      firmware.upgraded_nodes = nodeRows.length - outdated.length;
    }
  } catch { /* ignore */ }

  cachedStatus = {
    checked_at: checkedAt,
    updating: updateInProgress,
    settings,
    web,
    firmware
  };
  return cachedStatus;
}

/**
 * Downloads the latest (or a specific tag for install/rollback) GitHub Release
 * firmware.bin + manifest.json into local /ota, verifies MD5 integrity, and
 * optionally queues pending_ota_version rollout for pods.
 */
export async function syncFirmwareFromRelease({
  tag = null,
  rollout = true,
  automatic = false,
  repo = DEFAULT_GITHUB_REPO,
  otaDir = OTA_DIR,
  fetchImpl = globalThis.fetch
} = {}) {
  ensureOtaDirectory();
  const status = await checkForUpdates({ repo, otaDir, fetchImpl, skipFetch: true });
  const fw = status.firmware;
  const list = Array.isArray(fw.available_releases) ? fw.available_releases : [];
  const chosen = tag
    ? list.find(r => r.tag === tag || r.version === String(tag).replace(/^(fw-)?v/i, ''))
    : list[0];
  if (!chosen || (!chosen.bin_url && !chosen.bin_api_url)) {
    throw httpError(404, tag
      ? `Firmware release "${tag}" not found on GitHub.`
      : (fw.error || 'No compiled ESP32-C3 firmware release found on GitHub yet.'));
  }

  const fetchAsset = (apiUrl, browserUrl, timeoutMs) => {
    // Private repo release assets MUST be fetched via the GitHub API asset endpoint with Accept: application/octet-stream
    if (process.env.GITHUB_TOKEN && apiUrl) {
      return fetchImpl(apiUrl, { headers: githubHeaders('application/octet-stream'), signal: AbortSignal.timeout(timeoutMs) });
    }
    return fetchImpl(browserUrl || apiUrl, { headers: githubHeaders('application/octet-stream'), signal: AbortSignal.timeout(timeoutMs) });
  };

  let remoteManifest = null;
  if (chosen.manifest_url || chosen.manifest_api_url) {
    const mr = await fetchAsset(chosen.manifest_api_url, chosen.manifest_url, 15000);
    if (mr.ok) {
      remoteManifest = await mr.json().catch(() => null);
    }
  }

  const br = await fetchAsset(chosen.bin_api_url, chosen.bin_url, 30000);
  if (!br.ok) throw httpError(502, `Failed to download firmware.bin from GitHub (HTTP ${br.status})`);
  const binBuf = Buffer.from(await br.arrayBuffer());
  if (binBuf.length < 10000) {
    throw httpError(502, `Downloaded firmware.bin is unexpectedly small (${binBuf.length} bytes) — aborting OTA update.`);
  }
  const actualMd5 = crypto.createHash('md5').update(binBuf).digest('hex');
  if (remoteManifest?.md5 && remoteManifest.md5.toLowerCase() !== actualMd5.toLowerCase()) {
    throw httpError(502, `firmware.bin MD5 mismatch (expected ${remoteManifest.md5}, got ${actualMd5})`);
  }

  const finalVersion = remoteManifest?.version || chosen.version;
  const isRollback = Boolean(tag && fw.local_is_real_binary && fw.local_version && compareVersions(finalVersion, fw.local_version) < 0);

  // Also download & verify merged factory.bin (0x0 full-chip flash image for blank ESP32-C3 chips)
  let factoryMd5 = null;
  let factorySize = 0;
  const factoryDest = path.join(otaDir, 'factory.bin');
  if (chosen.factory_url || chosen.factory_api_url) {
    try {
      const fr = await fetchAsset(chosen.factory_api_url, chosen.factory_url, 45000);
      if (fr.ok) {
        const fBuf = Buffer.from(await fr.arrayBuffer());
        if (fBuf.length > 10000) {
          const fMd5 = crypto.createHash('md5').update(fBuf).digest('hex');
          if (!remoteManifest?.factory_md5 || remoteManifest.factory_md5.toLowerCase() === fMd5.toLowerCase()) {
            const tmpFactory = path.join(otaDir, 'factory.bin.tmp');
            await fs.promises.writeFile(tmpFactory, fBuf);
            await fs.promises.rename(tmpFactory, factoryDest);
            factoryMd5 = fMd5;
            factorySize = fBuf.length;
          } else {
            console.warn(`[updater] factory.bin MD5 mismatch (expected ${remoteManifest.factory_md5}, got ${fMd5}) — skipping factory.bin`);
          }
        }
      }
    } catch (e) {
      console.warn('[updater] factory.bin download skipped:', e.message);
    }
  } else if (fs.existsSync(factoryDest) && fw.local_version && compareVersions(finalVersion, fw.local_version) !== 0) {
    // Avoid serving a stale factory.bin from a different firmware version on /flash.html
    await fs.promises.unlink(factoryDest).catch(() => {});
  }

  const finalManifest = {
    version: finalVersion,
    target_hardware: 'esp32-c3',
    filename: 'firmware.bin',
    firmware_file: 'firmware.bin',
    md5: actualMd5,
    size_bytes: binBuf.length,
    ...(factorySize > 0 ? {
      factory_filename: 'factory.bin',
      factory_md5: factoryMd5,
      factory_size_bytes: factorySize
    } : {}),
    improv: remoteManifest?.improv ?? Boolean(factorySize > 0),
    release_notes: remoteManifest?.release_notes || chosen.notes || `GitHub Release ${chosen.tag}`,
    published_at: remoteManifest?.published_at || chosen.published_at || new Date().toISOString()
  };

  const tmpBin = path.join(otaDir, 'firmware.bin.tmp');
  const tmpMan = path.join(otaDir, 'manifest.json.tmp');
  await fs.promises.writeFile(tmpBin, binBuf);
  await fs.promises.writeFile(tmpMan, JSON.stringify(finalManifest, null, 2), 'utf8');
  await fs.promises.rename(tmpBin, path.join(otaDir, 'firmware.bin'));
  await fs.promises.rename(tmpMan, path.join(otaDir, 'manifest.json'));

  let queuedNodes = 0;
  let nextSeq = 1;
  if (rollout) {
    const [[cur]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1').catch(() => [[null]]);
    const [nodes] = await pool.query('SELECT pod_id, firmware_version, cfg_seq FROM pods');
    const maxPodSeq = nodes.reduce((m, n) => Math.max(m, Number(n.cfg_seq) || 0), 0);
    nextSeq = Math.max(Number(cur?.cfg_seq) || 1, maxPodSeq) + 1;
    await pool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
    await pool.query('UPDATE pod_config SET cfg_seq = ? WHERE id = 1', [nextSeq]);
    for (const p of nodes) {
      // Explicit tag selection allows both upgrades AND rollbacks (any version != target);
      // automatic/latest mode only upgrades strictly older nodes.
      const shouldQueue = tag
        ? (!p.firmware_version || compareVersions(finalVersion, p.firmware_version) !== 0)
        : (!p.firmware_version || compareVersions(finalVersion, p.firmware_version) > 0);
      if (shouldQueue) {
        await pool.query('UPDATE pods SET pending_ota_version = ?, cfg_seq = ? WHERE pod_id = ?', [finalVersion, nextSeq, p.pod_id]);
        queuedNodes++;
      }
    }
  }

  writeLogEntry({ level: 'info', event: 'ota_firmware_synced', version: finalVersion, tag: chosen.tag, rollback: isRollback, size_bytes: binBuf.length, md5: actualMd5, queued_nodes: queuedNodes, automatic });
  const releaseTag = chosen.tag || `fw-v${finalVersion}`;
  const notesFirstLine = String(finalManifest.release_notes || '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || `ESP32-C3 node firmware v${finalVersion}`;
  await recordAppliedUpdate('firmware', {
    version: finalVersion,
    tag: releaseTag,
    rollback: isRollback,
    queued_nodes: queuedNodes,
    automatic: Boolean(automatic),
    summary: notesFirstLine.slice(0, 220),
    github_url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(releaseTag)}`
  });
  await checkForUpdates({ repo, otaDir, fetchImpl, skipFetch: true });
  return {
    ok: true,
    version: finalVersion,
    tag: releaseTag,
    rollback: isRollback,
    size_bytes: binBuf.length,
    md5: actualMd5,
    factory_staged: factorySize > 0,
    factory_size_bytes: factorySize,
    cfg_seq: nextSeq,
    queued_nodes: queuedNodes
  };
}

/**
 * Queues any nodes running firmware strictly older than the currently staged local
 * /ota/firmware.bin (e.g. when a release was staged with rollout=false, or a node
 * reconnects on older firmware while auto-update is enabled). Never downgrades nodes.
 */
export async function queueOutdatedNodesForLocalOta({
  otaDir = OTA_DIR,
  dbPool = pool,
  automatic = true
} = {}) {
  const localOta = readLocalOtaManifest(otaDir);
  if (!localOta.is_real_binary || !localOta.version) {
    return { ok: true, version: null, queued_nodes: 0, cfg_seq: null };
  }
  const [nodes] = await dbPool.query(
    'SELECT pod_id, firmware_version, pending_ota_version, cfg_seq FROM pods ORDER BY pod_id'
  );
  const toQueue = nodes.filter(p => {
    const olderThanLocal = !p.firmware_version || compareVersions(localOta.version, p.firmware_version) > 0;
    const notAlreadyQueued = !p.pending_ota_version || compareVersions(p.pending_ota_version, localOta.version) < 0;
    return olderThanLocal && notAlreadyQueued;
  });
  if (!toQueue.length) {
    return { ok: true, version: localOta.version, queued_nodes: 0, cfg_seq: null };
  }
  const [[cur]] = await dbPool.query('SELECT cfg_seq, last_applied_update_json FROM pod_config WHERE id = 1').catch(() => [[null]]);
  const maxPodSeq = nodes.reduce((m, n) => Math.max(m, Number(n.cfg_seq) || 0), 0);
  const nextSeq = Math.max(Number(cur?.cfg_seq) || 1, maxPodSeq) + 1;
  await dbPool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
  await dbPool.query('UPDATE pod_config SET cfg_seq = ? WHERE id = 1', [nextSeq]);
  for (const p of toQueue) {
    await dbPool.query(
      'UPDATE pods SET pending_ota_version = ?, cfg_seq = ? WHERE pod_id = ?',
      [localOta.version, nextSeq, p.pod_id]
    );
  }
  if (cur?.last_applied_update_json) {
    try {
      const parsed = JSON.parse(cur.last_applied_update_json);
      if (
        parsed &&
        !parsed.dismissed &&
        parsed.firmware?.version &&
        compareVersions(parsed.firmware.version, localOta.version) === 0 &&
        !parsed.firmware.queued_nodes
      ) {
        parsed.firmware.queued_nodes = toQueue.length;
        if (automatic) parsed.firmware.automatic = true;
        await dbPool.query('UPDATE pod_config SET last_applied_update_json = ? WHERE id = 1', [JSON.stringify(parsed)]);
      }
    } catch { /* ignore */ }
  }
  writeLogEntry({
    level: 'info',
    event: 'ota_outdated_nodes_queued',
    version: localOta.version,
    queued_nodes: toQueue.length,
    cfg_seq: nextSeq,
    automatic: Boolean(automatic)
  });
  return { ok: true, version: localOta.version, queued_nodes: toQueue.length, cfg_seq: nextSeq };
}

/**
 * Pulls latest origin/main cleanly via fast-forward, runs npm install if package files changed,
 * persists a changelog banner for the web UI, and triggers a graceful exit so NSSM restarts Node.js.
 */
export async function applyWebUpdate({
  automatic = false,
  repo = DEFAULT_GITHUB_REPO,
  cwd = process.cwd(),
  runGit = defaultRunGit,
  runNpm = defaultRunNpm,
  exitFn = code => setTimeout(() => process.exit(code), 900)
} = {}) {
  if (updateInProgress) throw httpError(409, 'An update is already in progress');
  updateInProgress = true;
  try {
    await runGit(['fetch', 'origin', 'main', '--quiet'], cwd);
    const branch = await runGit(['branch', '--show-current'], cwd);
    if (branch !== 'main') {
      throw httpError(409, `Cannot auto-update while checked out on branch "${branch}". Switch to "main" first.`);
    }
    const dirtyOut = await runGit(['status', '--porcelain', '--untracked-files=no'], cwd);
    if (hasNonOtaDirtyFiles(dirtyOut)) {
      throw httpError(409, 'Local tracked files have uncommitted edits. Commit or stash changes before applying web update.');
    }
    const beforeSha = await runGit(['rev-parse', '--short', 'HEAD'], cwd);
    const behind = parseInt(await runGit(['rev-list', '--count', 'HEAD..origin/main'], cwd), 10) || 0;
    if (behind === 0) {
      updateInProgress = false;
      return { ok: true, updated: false, message: 'Already up to date on main.', commit: beforeSha };
    }

    const diffFiles = await runGit(['diff', '--name-only', 'HEAD..origin/main'], cwd);
    const needsNpmInstall = /\bpackage(-lock)?\.json\b/.test(diffFiles);
    const rawLog = await runGit(['log', 'HEAD..origin/main', '--pretty=format:%h|%s', '-n', '6'], cwd).catch(() => '');
    const changes = rawLog
      ? rawLog.split('\n').filter(Boolean).map(l => {
        const idx = l.indexOf('|');
        return idx >= 0 ? { hash: l.slice(0, idx), subject: l.slice(idx + 1) } : { hash: '', subject: l };
      })
      : [];

    await runGit(['pull', '--ff-only', 'origin', 'main'], cwd);
    const afterSha = await runGit(['rev-parse', '--short', 'HEAD'], cwd);

    if (needsNpmInstall) {
      await runNpm(['install', '--omit=dev'], cwd);
    }

    const githubUrl = (beforeSha && afterSha && beforeSha !== afterSha)
      ? `https://github.com/${repo}/compare/${beforeSha}...${afterSha}`
      : `https://github.com/${repo}/commits/main`;
    await recordAppliedUpdate('web', {
      from_commit: beforeSha,
      to_commit: afterSha,
      commit_count: behind,
      automatic: Boolean(automatic),
      changes,
      github_url: githubUrl
    });

    writeLogEntry({ level: 'info', event: 'web_update_applied', from_commit: beforeSha, to_commit: afterSha, npm_install: needsNpmInstall, automatic });
    if (typeof exitFn === 'function') exitFn(0);
    return {
      ok: true,
      updated: true,
      from_commit: beforeSha,
      to_commit: afterSha,
      changes,
      github_url: githubUrl,
      npm_install: needsNpmInstall,
      restarting: true
    };
  } catch (e) {
    updateInProgress = false;
    throw e;
  }
}

async function runScheduledCheckAndAutoApply() {
  try {
    const status = await checkForUpdates();
    if (status.settings.auto_update_nodes) {
      if (status.firmware.release_update_available) {
        console.log(`[updater] Auto-syncing ESP32 firmware v${status.firmware.remote_version} to /ota and queuing node rollout...`);
        await syncFirmwareFromRelease({ rollout: true, automatic: true }).catch(e => console.error('[updater] Auto firmware sync failed:', e.message));
      } else if (status.firmware.local_is_real_binary && status.firmware.local_version) {
        await queueOutdatedNodesForLocalOta({ automatic: true })
          .then(r => {
            if (r.queued_nodes > 0) {
              console.log(`[updater] Auto-queued ${r.queued_nodes} outdated node(s) for staged local firmware v${r.version}`);
            }
          })
          .catch(e => console.error('[updater] Auto local OTA queue failed:', e.message));
      }
    }
    if (status.settings.auto_update_web && status.web.can_auto_apply) {
      console.log(`[updater] Auto-applying SpoolCentral web update (${status.web.local_commit} -> ${status.web.remote_commit})...`);
      await applyWebUpdate({ automatic: true }).catch(e => console.error('[updater] Auto web update failed:', e.message));
    }
  } catch (e) {
    console.error('[updater] Background update check error:', e.message);
  }
}

let watcherTimer = null;
export function startBackgroundUpdateWatcher() {
  if (watcherTimer) return;
  // Initial non-blocking check 20s after boot, then periodic checks
  setTimeout(() => {
    runScheduledCheckAndAutoApply();
  }, 20000).unref();
  watcherTimer = setInterval(async () => {
    const cfg = await getUpdaterSettings();
    const lastMs = cachedStatus?.checked_at ? Date.parse(cachedStatus.checked_at) : 0;
    if (Date.now() - lastMs >= cfg.update_check_minutes * 60000) {
      await runScheduledCheckAndAutoApply();
    }
  }, 60000);
  watcherTimer.unref();
}

// ---- Express Routes ----

router.get('/api/updater/status', wrap(async (req, res) => {
  const [settings, recent_update] = await Promise.all([getUpdaterSettings(), getRecentUpdateNotice()]);
  const localOta = readLocalOtaManifest();
  if (!cachedStatus) {
    // Fast initial response without blocking on network fetch
    const rollout = localOta.is_real_binary && localOta.version
      ? await computeLiveFirmwareRollout(localOta.version)
      : { outdated: [] };
    return res.json({
      checked_at: null,
      updating: updateInProgress,
      settings,
      recent_update,
      web: { repo: DEFAULT_GITHUB_REPO, update_available: false, behind_count: 0, commits: [] },
      firmware: {
        local_version: localOta.version,
        local_is_real_binary: localOta.is_real_binary,
        local_size_bytes: localOta.size_bytes,
        release_update_available: false,
        nodes_needing_update: rollout.outdated.length,
        outdated_nodes: rollout.outdated,
        total_nodes: rollout.total_nodes ?? 0,
        upgraded_nodes: rollout.upgraded_nodes ?? 0
      }
    });
  }
  // Always refresh live node firmware counts from MariaDB so banners update immediately after OTA completes
  const fw = { ...cachedStatus.firmware };
  fw.local_version = localOta.version;
  fw.local_is_real_binary = localOta.is_real_binary;
  fw.local_size_bytes = localOta.size_bytes;
  if (fw.remote_version) {
    fw.release_update_available = !localOta.is_real_binary || !localOta.version || compareVersions(fw.remote_version, localOta.version) > 0;
  }
  const targetFwVer = (fw.remote_bin_url && fw.remote_version && (!localOta.version || compareVersions(fw.remote_version, localOta.version) >= 0))
    ? fw.remote_version
    : (localOta.is_real_binary ? localOta.version : null);
  const liveRollout = await computeLiveFirmwareRollout(targetFwVer);
  fw.outdated_nodes = liveRollout.outdated;
  fw.nodes_needing_update = liveRollout.outdated.length;
  fw.total_nodes = liveRollout.total_nodes;
  fw.upgraded_nodes = liveRollout.upgraded_nodes;

  res.json({ ...cachedStatus, firmware: fw, updating: updateInProgress, settings, recent_update });
}));

router.post('/api/updater/check', wrap(async (req, res) => {
  const status = await checkForUpdates();
  const autoTriggered = { web: false, firmware: false };
  if (status.settings.auto_update_nodes) {
    if (status.firmware.release_update_available) {
      autoTriggered.firmware = true;
      syncFirmwareFromRelease({ rollout: true, automatic: true })
        .catch(e => console.error('[updater] Auto firmware sync failed:', e.message));
    } else if (status.firmware.local_is_real_binary && status.firmware.local_version) {
      const qRes = await queueOutdatedNodesForLocalOta({ automatic: true })
        .catch(e => { console.error('[updater] Auto local OTA queue failed:', e.message); return { queued_nodes: 0 }; });
      if (qRes.queued_nodes > 0) {
        autoTriggered.firmware = true;
        const liveRollout = await computeLiveFirmwareRollout(status.firmware.local_version);
        status.firmware.outdated_nodes = liveRollout.outdated;
        status.firmware.nodes_needing_update = liveRollout.outdated.length;
        status.firmware.total_nodes = liveRollout.total_nodes;
        status.firmware.upgraded_nodes = liveRollout.upgraded_nodes;
      }
    }
  }
  if (status.settings.auto_update_web && status.web.can_auto_apply) {
    autoTriggered.web = true;
    applyWebUpdate({ automatic: true })
      .catch(e => console.error('[updater] Auto web update failed:', e.message));
  }
  const recent_update = await getRecentUpdateNotice();
  res.json({ ...status, recent_update, auto_triggered: autoTriggered });
}));

router.post('/api/updater/dismiss-notice', wrap(async (req, res) => {
  await dismissRecentUpdateNotice();
  res.json({ ok: true });
}));

router.post('/api/updater/settings', wrap(async (req, res) => {
  const { auto_update_web, auto_update_nodes, update_check_minutes } = req.body || {};
  const cols = [];
  const params = [];
  if (auto_update_web !== undefined) {
    cols.push('auto_update_web = ?');
    params.push(auto_update_web ? 1 : 0);
  }
  if (auto_update_nodes !== undefined) {
    cols.push('auto_update_pods = ?');
    params.push(auto_update_nodes ? 1 : 0);
  }
  if (update_check_minutes !== undefined) {
    const mins = Math.max(5, Math.min(1440, Math.round(Number(update_check_minutes) || 30)));
    cols.push('update_check_minutes = ?');
    params.push(mins);
  }
  if (cols.length) {
    await pool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
    await pool.query(`UPDATE pod_config SET ${cols.join(', ')} WHERE id = 1`, params);
  }
  const settings = await getUpdaterSettings();
  if (cachedStatus) cachedStatus.settings = settings;
  res.json({ ok: true, settings });
}));

router.post('/api/updater/apply-web', wrap(async (req, res) => {
  const result = await applyWebUpdate();
  res.json(result);
}));

router.post('/api/updater/sync-firmware', wrap(async (req, res) => {
  const rollout = req.body?.rollout !== false;
  const tag = req.body?.tag ? String(req.body.tag).trim() : null;
  const result = await syncFirmwareFromRelease({ tag, rollout });
  res.json(result);
}));
