import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pool } from './db.js';

export const router = Router();

export const OTA_DIR = path.resolve(process.env.OTA_DIR || path.join(process.cwd(), 'ota'));

/**
 * Ensure the local OTA directory exists and contains starter files if missing.
 */
export function ensureOtaDirectory() {
  if (!fs.existsSync(OTA_DIR)) {
    fs.mkdirSync(OTA_DIR, { recursive: true });
  }

  const manifestPath = path.join(OTA_DIR, 'manifest.json');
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

  const firmwarePath = path.join(OTA_DIR, 'firmware.bin');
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
 * GET /ota/manifest.json
 * Delivers firmware manifest with no-cache and exact Content-Length headers.
 */
router.get('/ota/manifest.json', wrap(async (req, res) => {
  const manifestPath = path.join(OTA_DIR, 'manifest.json');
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
 * GET /ota/firmware.bin (and GET /ota/:filename)
 * Serves compiled ESP32-C3 firmware binaries with binary headers, exact Content-Length,
 * and x-MD5 checksums compatible with ESP32 HTTPUpdate.
 */
router.get('/ota/:file', wrap(async (req, res) => {
  const fileName = path.basename(req.params.file);
  const filePath = path.join(OTA_DIR, fileName);

  // Security check: ensure path stays within OTA_DIR
  if (!filePath.startsWith(OTA_DIR) || !fs.existsSync(filePath)) {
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
}));

/**
 * GET /api/ota/info
 * Returns diagnostic metadata about current files in /ota for web admin dashboard.
 */
router.get('/api/ota/info', wrap(async (req, res) => {
  const manifestPath = path.join(OTA_DIR, 'manifest.json');
  const firmwarePath = path.join(OTA_DIR, 'firmware.bin');

  let manifestData = null;
  let manifestStat = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifestData = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8'));
      manifestStat = await fs.promises.stat(manifestPath);
    } catch { /* parse error ignored */ }
  }

  let firmwareStat = null;
  let firmwareMd5 = null;
  if (fs.existsSync(firmwarePath)) {
    firmwareStat = await fs.promises.stat(firmwarePath);
    const content = await fs.promises.readFile(firmwarePath);
    firmwareMd5 = calculateMd5(content);
  }

  res.json({
    ota_dir: OTA_DIR,
    manifest: manifestData,
    manifest_updated_at: manifestStat?.mtime || null,
    firmware_exists: Boolean(firmwareStat),
    firmware_size_bytes: firmwareStat?.size || 0,
    firmware_md5: firmwareMd5,
    firmware_updated_at: firmwareStat?.mtime || null
  });
}));

async function readFirmwareSummary() {
  const manifestPath = path.join(OTA_DIR, 'manifest.json');
  const firmwarePath = path.join(OTA_DIR, 'firmware.bin');
  let manifest = null;
  let firmwareStat = null;
  let firmwareMd5 = null;

  if (fs.existsSync(manifestPath)) {
    try { manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8')); } catch { /* ignore */ }
  }
  if (fs.existsSync(firmwarePath)) {
    firmwareStat = await fs.promises.stat(firmwarePath);
    firmwareMd5 = calculateMd5(await fs.promises.readFile(firmwarePath));
  }

  let cfgSeq = 1;
  let pods = [];
  try {
    const [[gc]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1');
    if (gc?.cfg_seq) cfgSeq = Number(gc.cfg_seq);
    const [rows] = await pool.query(
      'SELECT pod_id, bay_name, zone_name, role, firmware_version, pending_ota_version, cfg_seq, status, last_seen FROM pods ORDER BY pod_id'
    );
    pods = rows.map(r => {
      const rawRole = String(r.role || '').trim().toLowerCase();
      const normRole = (rawRole === 'hub' || rawRole === 'master') ? 'hub' : 'node';
      return { ...r, node_id: r.pod_id, role: normRole };
    });
  } catch { /* fallback if DB not migrated yet */ }

  return {
    manifest,
    firmware_exists: Boolean(firmwareStat),
    firmware_size_bytes: firmwareStat?.size || 0,
    firmware_md5: firmwareMd5,
    firmware_updated_at: firmwareStat?.mtime || null,
    cfg_seq: cfgSeq,
    nodes: pods,
    pods
  };
}

/**
 * GET /api/firmware
 * Returns current staged ESP32-C3 firmware binary metadata and fleet version status.
 */
router.get('/api/firmware', wrap(async (req, res) => {
  res.json(await readFirmwareSummary());
}));

const rawFirmwareUpload = express.raw({
  type: ['application/octet-stream', 'application/macbinary', 'application/x-binary'],
  limit: '16mb'
});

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

  ensureOtaDirectory();
  const firmwarePath = path.join(OTA_DIR, 'firmware.bin');
  const tmpFirmwarePath = path.join(OTA_DIR, `.firmware.${Date.now()}.tmp`);
  const manifestPath = path.join(OTA_DIR, 'manifest.json');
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

router.post('/api/firmware', rawFirmwareUpload, wrap(handleFirmwareUpload));
router.post('/api/firmware/upload', rawFirmwareUpload, wrap(handleFirmwareUpload));

/**
 * POST /api/firmware/rollout
 * Triggers an OTA update rollout for a single pod ({ target: '<pod_id>' }) or all pods ({ target: 'all' })
 * by bumping cfg_seq and recording pending_ota_version so idle ESP32-C3 pods pull /ota/firmware.bin.
 */
router.post('/api/firmware/rollout', wrap(async (req, res) => {
  const target = String(req.body?.target || req.body?.node_id || req.body?.pod_id || 'all').trim();
  const manifestPath = path.join(OTA_DIR, 'manifest.json');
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
    const [r] = await pool.query('UPDATE pods SET cfg_seq = ?, pending_ota_version = ?', [nextSeq, targetVersion]);
    affected = r.affectedRows;
  } else {
    const [r] = await pool.query(
      'UPDATE pods SET cfg_seq = GREATEST(cfg_seq + 1, ?), pending_ota_version = ? WHERE pod_id = ?',
      [nextSeq, targetVersion, target]
    );
    if (!r.affectedRows) {
      return res.status(404).json({ error: `Node ${target} not found` });
    }
    affected = r.affectedRows;
  }

  res.json({
    ok: true,
    target,
    version: targetVersion,
    cfg_seq: nextSeq,
    updated_nodes: affected,
    updated_pods: affected
  });
}));
