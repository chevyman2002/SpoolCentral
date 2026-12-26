import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pool } from './db.js';

export const OTA_DIR = path.resolve(process.env.OTA_DIR || path.join(process.cwd(), 'ota'));

/**
 * Ensure the local OTA directory exists and contains starter files if missing.
 */
export function ensureOtaDirectory(otaDir = OTA_DIR) {
  if (!fs.existsSync(otaDir)) {
    fs.mkdirSync(otaDir, { recursive: true });
  }

  const manifestPath = path.join(otaDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    const defaultManifest = {
      version: '1.0.0',
      target_hardware: 'esp32-c3',
      firmware_file: 'firmware.bin',
      release_date: new Date().toISOString(),
      release_notes: 'Initial ESP32-C3 SpoolCentral Smart Drybox Node firmware release.'
    };
    fs.writeFileSync(manifestPath, JSON.stringify(defaultManifest, null, 2), 'utf-8');
  }

  const firmwarePath = path.join(otaDir, 'firmware.bin');
  if (!fs.existsSync(firmwarePath)) {
    // 64-byte starter binary placeholder for local validation
    const dummyBin = Buffer.alloc(64, 0xAA);
    fs.writeFileSync(firmwarePath, dummyBin);
  }
}

// Initialize on module load
ensureOtaDirectory();

function wrap(fn) {
  return (req, res, next) => fn(req, res, next).catch(next);
}

function calculateMd5(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

/**
 * Inspect staged OTA files (manifest.json, firmware.bin, optional merged factory.bin)
 * inside the given OTA directory without fabricating missing binaries.
 */
export async function readOtaFilesInfo(otaDir = OTA_DIR) {
  const manifestPath = path.join(otaDir, 'manifest.json');
  const firmwarePath = path.join(otaDir, 'firmware.bin');
  const factoryPath = path.join(otaDir, 'factory.bin');

  let manifest = null;
  let manifestStat = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8'));
      manifestStat = await fs.promises.stat(manifestPath);
    } catch { /* parse error ignored */ }
  }

  let firmwareStat = null;
  let firmwareMd5 = null;
  if (fs.existsSync(firmwarePath)) {
    const st = await fs.promises.stat(firmwarePath);
    if (!st.isDirectory()) {
      firmwareStat = st;
      if (st.size > 0) {
        firmwareMd5 = calculateMd5(await fs.promises.readFile(firmwarePath));
      }
    }
  }

  let factoryStat = null;
  let factoryMd5 = null;
  if (fs.existsSync(factoryPath)) {
    const st = await fs.promises.stat(factoryPath);
    if (!st.isDirectory()) {
      factoryStat = st;
      if (st.size > 0) {
        factoryMd5 = calculateMd5(await fs.promises.readFile(factoryPath));
      }
    }
  }

  const hasFactory = Boolean(factoryStat && factoryStat.size > 0);
  const hasFirmware = Boolean(firmwareStat && firmwareStat.size > 0);
  const webFlashMode = hasFactory ? 'factory' : (hasFirmware ? 'app' : 'none');

  return {
    ota_dir: otaDir,
    manifest,
    manifest_updated_at: manifestStat?.mtime || null,
    firmware_exists: hasFirmware,
    firmware_size_bytes: firmwareStat?.size || 0,
    firmware_md5: firmwareMd5,
    firmware_updated_at: firmwareStat?.mtime || null,
    factory_exists: hasFactory,
    factory_size_bytes: factoryStat?.size || 0,
    factory_md5: factoryMd5,
    factory_updated_at: factoryStat?.mtime || null,
    web_flash_ready: hasFactory || hasFirmware,
    web_flash_binary: hasFactory ? 'factory.bin' : (hasFirmware ? 'firmware.bin' : null),
    web_flash_offset: hasFactory ? 0 : (hasFirmware ? 65536 : null),
    web_flash_mode: webFlashMode
  };
}

/**
 * Build an ESP Web Tools manifest for browser USB flashing of ESP32-C3 nodes.
 * Prefers a merged factory.bin (offset 0x0) if staged; otherwise serves firmware.bin (app0 @ 0x10000).
 * Returns null if no non-empty firmware binary is staged.
 */
export async function buildWebFlasherManifest(otaDir = OTA_DIR) {
  const info = await readOtaFilesInfo(otaDir);
  if (!info.web_flash_ready) {
    return null;
  }

  const isFactory = info.web_flash_mode === 'factory';
  const version = String(info.manifest?.version || '1.0.0').trim() || '1.0.0';

  return {
    name: 'SpoolCentral Smart Drybox Node',
    version,
    home_assistant_domain: 'spoolcentral',
    improv: true,
    new_install_improv_wait_time: 15,
    new_install_prompt_erase: true,
    binary_type: isFactory ? 'factory' : 'app',
    binary_note: isFactory
      ? 'Merged factory binary (full flash at 0x0 including bootloader and partition table).'
      : 'App-only OTA binary (app0 partition at 0x10000; requires existing bootloader/partition table on chip).',
    builds: [
      {
        chipFamily: 'ESP32-C3',
        parts: [
          {
            path: isFactory ? '/ota/factory.bin' : '/ota/firmware.bin',
            offset: isFactory ? 0 : 65536
          }
        ]
      }
    ]
  };
}

const rawFirmwareUpload = express.raw({
  type: ['application/octet-stream', 'application/macbinary', 'application/x-binary'],
  limit: '16mb'
});

/**
 * Create an Express router serving OTA binaries, firmware management APIs,
 * and the ESP Web Tools USB flasher manifest from a configurable OTA directory.
 */
export function createOtaRouter(otaDirOverride) {
  const r = Router();
  const otaDir = otaDirOverride ? path.resolve(otaDirOverride) : OTA_DIR;

  async function serveOtaFile(req, res, requestedFileName) {
    const fileName = path.basename(requestedFileName);
    const filePath = path.join(otaDir, fileName);

    // Security check: ensure path stays within otaDir
    if (!filePath.startsWith(otaDir) || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: `File ${fileName} not found in /ota directory` });
    }

    const stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) {
      return res.status(400).json({ error: 'Invalid file request' });
    }

    const content = await fs.promises.readFile(filePath);
    const md5 = calculateMd5(content);

    // Check if client sent matching MD5
    const clientSketchMd5 = req.get('x-ESP32-sketch-md5');
    if (clientSketchMd5 && clientSketchMd5.toLowerCase() === md5.toLowerCase()) {
      return res.status(304).end();
    }

    const isJson = fileName.endsWith('.json');
    const contentType = isJson ? 'application/json; charset=utf-8' : 'application/octet-stream';

    res.set({
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'x-MD5': md5,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });

    res.send(content);
  }

  /**
   * GET /ota/manifest.json
   * Delivers firmware manifest with no-cache and exact Content-Length headers.
   */
  r.get('/ota/manifest.json', wrap(async (req, res) => {
    const manifestPath = path.join(otaDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return res.status(404).json({ error: 'manifest.json not found in /ota directory' });
    }

    const content = await fs.promises.readFile(manifestPath);
    const md5 = calculateMd5(content);

    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': content.length,
      'x-MD5': md5,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });

    res.send(content);
  }));

  /**
   * GET /ota/factory.bin
   * Serves optional merged ESP32-C3 factory binary (flash offset 0x0) for 1-click USB flashing.
   */
  r.get('/ota/factory.bin', wrap(async (req, res) => {
    return serveOtaFile(req, res, 'factory.bin');
  }));

  /**
   * GET /ota/firmware.bin (and GET /ota/:filename)
   * Serves compiled ESP32-C3 firmware binaries with binary headers, exact Content-Length,
   * and x-MD5 checksums compatible with ESP32 HTTPUpdate.
   */
  r.get('/ota/:file', wrap(async (req, res) => {
    return serveOtaFile(req, res, req.params.file);
  }));

  /**
   * GET /api/ota/info
   * Returns diagnostic metadata about current files in /ota for web admin dashboard and USB flasher.
   */
  r.get('/api/ota/info', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await readOtaFilesInfo(otaDir));
  }));

  /**
   * GET /api/ota/web-manifest.json
   * Serves an ESP Web Tools compatible manifest for 1-click browser USB flashing of ESP32-C3 nodes.
   */
  r.get('/api/ota/web-manifest.json', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const webManifest = await buildWebFlasherManifest(otaDir);
    if (!webManifest) {
      return res.status(404).json({
        error: 'No ESP32-C3 firmware binary is currently staged in /ota. Sync a release in Settings or upload firmware.bin first.'
      });
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.json(webManifest);
  }));

  async function readFirmwareSummary() {
    const info = await readOtaFilesInfo(otaDir);

    let cfgSeq = 1;
    let nodes = [];
    try {
      const [[gc]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1');
      if (gc?.cfg_seq) cfgSeq = Number(gc.cfg_seq);
      const [rows] = await pool.query(
        'SELECT pod_id, bay_name, zone_name, role, firmware_version, pending_ota_version, cfg_seq, status, last_seen FROM pods ORDER BY pod_id'
      );
      nodes = rows.map(({ pod_id, role, ...rest }) => {
        const rawRole = String(role || '').trim().toLowerCase();
        const normRole = rawRole === 'hub' ? 'hub' : 'node';
        return { node_id: pod_id, ...rest, role: normRole };
      });
    } catch { /* fallback if DB not migrated yet */ }

    return {
      manifest: info.manifest,
      firmware_exists: info.firmware_exists,
      firmware_size_bytes: info.firmware_size_bytes,
      firmware_md5: info.firmware_md5,
      firmware_updated_at: info.firmware_updated_at,
      factory_exists: info.factory_exists,
      factory_size_bytes: info.factory_size_bytes,
      factory_md5: info.factory_md5,
      factory_updated_at: info.factory_updated_at,
      web_flash_ready: info.web_flash_ready,
      web_flash_mode: info.web_flash_mode,
      cfg_seq: cfgSeq,
      nodes
    };
  }

  /**
   * GET /api/firmware
   * Returns current staged ESP32-C3 firmware binary metadata and fleet version status.
   */
  r.get('/api/firmware', wrap(async (req, res) => {
    res.json(await readFirmwareSummary());
  }));

  /**
   * POST /api/firmware (and POST /api/firmware/upload)
   * Uploads a compiled ESP32-C3 .bin binary (raw octet-stream or JSON firmware_base64)
   * and atomically updates /ota/firmware.bin + /ota/manifest.json.
   */
  async function handleFirmwareUpload(req, res) {
    let binBuf = null;
    let version = '';
    let releaseNotes = '';
    let targetHardware = 'esp32-c3';
    let filename = 'firmware.bin';

    if (Buffer.isBuffer(req.body) && req.body.length > 0) {
      binBuf = req.body;
      version = String(req.query.version || req.get('x-firmware-version') || '').trim();
      releaseNotes = String(req.query.notes || req.get('x-release-notes') || '').trim();
      targetHardware = String(req.query.hardware || req.get('x-target-hardware') || 'esp32-c3').trim();
      filename = String(req.query.filename || req.get('x-filename') || 'firmware.bin').trim();
    } else if (req.body && typeof req.body === 'object') {
      version = String(req.body.version || '').trim();
      releaseNotes = String(req.body.release_notes || req.body.notes || '').trim();
      targetHardware = String(req.body.target_hardware || 'esp32-c3').trim();
      filename = String(req.body.filename || 'firmware.bin').trim();
      if (typeof req.body.firmware_base64 === 'string' && req.body.firmware_base64.length > 0) {
        binBuf = Buffer.from(req.body.firmware_base64, 'base64');
      }
    }

    if (!binBuf || binBuf.length === 0) {
      return res.status(400).json({ error: 'Compiled firmware .bin payload is required' });
    }
    if (!version) {
      return res.status(400).json({ error: 'Firmware version string (e.g. 1.2.0) is required' });
    }
    if (version.length > 24) {
      return res.status(400).json({ error: 'Firmware version must be 24 characters or fewer' });
    }

    ensureOtaDirectory(otaDir);
    const firmwarePath = path.join(otaDir, 'firmware.bin');
    const tmpFirmwarePath = path.join(otaDir, `.firmware.${Date.now()}.tmp`);
    const manifestPath = path.join(otaDir, 'manifest.json');
    const md5 = calculateMd5(binBuf);

    await fs.promises.writeFile(tmpFirmwarePath, binBuf);
    await fs.promises.rename(tmpFirmwarePath, firmwarePath);

    const manifest = {
      version,
      target_hardware: targetHardware || 'esp32-c3',
      firmware_file: 'firmware.bin',
      original_filename: path.basename(filename || 'firmware.bin'),
      size_bytes: binBuf.length,
      md5,
      esp32_magic_valid: binBuf[0] === 0xE9,
      release_date: new Date().toISOString(),
      release_notes: releaseNotes || `Uploaded ${path.basename(filename || 'firmware.bin')} (${version})`
    };
    await fs.promises.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

    res.status(201).json({
      ok: true,
      ...(await readFirmwareSummary())
    });
  }

  r.post('/api/firmware', rawFirmwareUpload, wrap(handleFirmwareUpload));
  r.post('/api/firmware/upload', rawFirmwareUpload, wrap(handleFirmwareUpload));

  /**
   * POST /api/firmware/rollout
   * Triggers an OTA update rollout for a single node ({ target: '<node_id>' }) or all nodes ({ target: 'all' })
   * by bumping cfg_seq and recording pending_ota_version so idle ESP32-C3 nodes pull /ota/firmware.bin.
   */
  r.post('/api/firmware/rollout', wrap(async (req, res) => {
    const target = String(req.body?.target || req.body?.node_id || 'all').trim();
    const manifestPath = path.join(otaDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return res.status(404).json({ error: 'No firmware manifest staged in /ota' });
    }
    const manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8'));
    const targetVersion = String(manifest.version || '1.0.0').slice(0, 24);

    let curSeq = 1;
    try {
      const [[cur]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1');
      if (cur?.cfg_seq) curSeq = Number(cur.cfg_seq);
    } catch { /* ignore */ }
    const nextSeq = curSeq + 1;

    let affected = 0;
    if (target === 'all') {
      await pool.query(
        'INSERT INTO pod_config (id, cfg_seq) VALUES (1, ?) ON DUPLICATE KEY UPDATE cfg_seq = VALUES(cfg_seq)',
        [nextSeq]
      );
      const [rUpd] = await pool.query('UPDATE pods SET cfg_seq = ?, pending_ota_version = ?', [nextSeq, targetVersion]);
      affected = rUpd.affectedRows;
    } else {
      const [rUpd] = await pool.query(
        'UPDATE pods SET cfg_seq = GREATEST(cfg_seq + 1, ?), pending_ota_version = ? WHERE pod_id = ?',
        [nextSeq, targetVersion, target]
      );
      if (!rUpd.affectedRows) {
        return res.status(404).json({ error: `Node ${target} not found` });
      }
      affected = rUpd.affectedRows;
    }

    res.json({
      ok: true,
      target,
      version: targetVersion,
      cfg_seq: nextSeq,
      updated_nodes: affected
    });
  }));

  return r;
}

export const router = createOtaRouter();
