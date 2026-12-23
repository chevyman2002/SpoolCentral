import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SquareClient, SquareEnvironment } from 'square';
import { pool } from './db.js';
import { computeCostPerGram } from './analytics.js';
import { validatePingTarget } from './security.js';
import { decryptAtRest } from './auth.js';
import { parseSlicerMetadata } from './preflight.js';
import { GCODE_STORAGE_DIR, buildRequiredSlotsFromParsed } from './recipes.js';

export const router = express.Router();

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[job-correlation]', e);
  res.status(e.status || 500).json({ error: e.message });
});

const httpError = (status, message) => Object.assign(new Error(message), { status });

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const VALID_JOB_SOURCES = [
  'moonraker',
  'prusalink',
  'bambu_mqtt',
  'octoprint',
  'homeassistant',
  'generic'
];

export const VALID_EVENT_STATUSES = ['started', 'completed', 'cancelled', 'failed'];

const STATUS_MAP = new Map([
  // started
  ['started', 'started'],
  ['start', 'started'],
  ['print_started', 'started'],
  ['print_start', 'started'],
  ['printing', 'started'],
  ['running', 'started'],
  ['in_progress', 'started'],
  ['active', 'started'],
  ['started_printing', 'started'],
  // completed
  ['completed', 'completed'],
  ['complete', 'completed'],
  ['print_completed', 'completed'],
  ['print_complete', 'completed'],
  ['print_done', 'completed'],
  ['done', 'completed'],
  ['finished', 'completed'],
  ['finish', 'completed'],
  ['print_finished', 'completed'],
  ['success', 'completed'],
  ['succeeded', 'completed'],
  // cancelled
  ['cancelled', 'cancelled'],
  ['canceled', 'cancelled'],
  ['print_cancelled', 'cancelled'],
  ['print_canceled', 'cancelled'],
  ['cancel', 'cancelled'],
  ['aborted', 'cancelled'],
  ['abort', 'cancelled'],
  ['stopped', 'cancelled'],
  ['stop', 'cancelled'],
  // failed
  ['failed', 'failed'],
  ['fail', 'failed'],
  ['print_failed', 'failed'],
  ['print_fail', 'failed'],
  ['error', 'failed'],
  ['print_error', 'failed'],
  ['errored', 'failed']
]);

const SOURCE_ALIASES = new Map([
  ['moonraker', 'moonraker'],
  ['klipper', 'moonraker'],
  ['mainsail', 'moonraker'],
  ['fluidd', 'moonraker'],
  ['prusalink', 'prusalink'],
  ['prusaconnect', 'prusalink'],
  ['prusa', 'prusalink'],
  ['bambu_mqtt', 'bambu_mqtt'],
  ['bambu', 'bambu_mqtt'],
  ['bambu_lan', 'bambu_mqtt'],
  ['bambulab', 'bambu_mqtt'],
  ['octoprint', 'octoprint'],
  ['homeassistant', 'homeassistant'],
  ['home_assistant', 'homeassistant'],
  ['ha', 'homeassistant'],
  ['generic', 'generic']
]);

/**
 * Additive, idempotent migration for passive printer job correlation.
 * Compatible with both MariaDB and DB_CLIENT=sqlite.
 */
export async function migrateJobCorrelation() {
  await pool.query(`CREATE TABLE IF NOT EXISTS correlated_print_jobs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    printer_id VARCHAR(50) COLLATE utf8mb4_general_ci NULL,
    printer_name VARCHAR(100) COLLATE utf8mb4_general_ci NULL,
    source VARCHAR(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'generic',
    filename VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
    status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'printing',
    slicer_estimated_g DECIMAL(8,2) NULL,
    measured_grams_used DECIMAL(8,2) NOT NULL DEFAULT 0.00,
    measured_material_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    variance_g DECIMAL(8,2) NULL,
    is_scrap TINYINT(1) NOT NULL DEFAULT 0,
    scrap_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    duration_sec INT NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMP NULL,
    notes VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
    INDEX idx_cpj_printer_status (printer_id, status),
    INDEX idx_cpj_started (started_at),
    INDEX idx_cpj_scrap (is_scrap, ended_at),
    CONSTRAINT fk_cpj_printer FOREIGN KEY (printer_id) REFERENCES printers(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  const addColIfMissing = async (table, col, ddl) => {
    const [r] = await pool.query(
      'SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
      [table, col]
    );
    if (!r.length) await pool.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  };

  await addColIfMissing('printers', 'api_type', "VARCHAR(24) NOT NULL DEFAULT 'prusalink'");
  await addColIfMissing('printers', 'api_key_enc', 'TEXT NULL');

  await addColIfMissing('correlated_print_jobs', 'remote_file_path', 'VARCHAR(512) NULL');
  await addColIfMissing('correlated_print_jobs', 'good_units', 'INT NOT NULL DEFAULT 0');
  await addColIfMissing('correlated_print_jobs', 'failed_units', 'INT NOT NULL DEFAULT 0');
  await addColIfMissing('correlated_print_jobs', 'full_sheet_failed', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColIfMissing('correlated_print_jobs', 'wasted_grams', 'DECIMAL(8,2) NOT NULL DEFAULT 0.00');
  await addColIfMissing('correlated_print_jobs', 'square_variation_id', 'VARCHAR(64) NULL');
  await addColIfMissing('correlated_print_jobs', 'square_synced_qty', 'INT NOT NULL DEFAULT 0');
  await addColIfMissing('correlated_print_jobs', 'square_synced_at', 'TIMESTAMP NULL');
  await addColIfMissing('correlated_print_jobs', 'grams_source', 'VARCHAR(24) NULL');

  await pool.query(`CREATE TABLE IF NOT EXISTS correlated_print_job_spools (
    id INT AUTO_INCREMENT PRIMARY KEY,
    job_id INT NOT NULL,
    spool_id INT NULL,
    slot_number INT NULL,
    grams_used DECIMAL(8,2) NOT NULL DEFAULT 0.00,
    cost_per_gram DECIMAL(10,6) NOT NULL DEFAULT 0.000000,
    material_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    source VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'measured',
    spool_label VARCHAR(180) COLLATE utf8mb4_general_ci NULL,
    color_hex VARCHAR(16) COLLATE utf8mb4_general_ci NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_cpjs_job (job_id),
    INDEX idx_cpjs_spool (spool_id),
    CONSTRAINT fk_cpjs_job FOREIGN KEY (job_id) REFERENCES correlated_print_jobs(id) ON DELETE CASCADE,
    CONSTRAINT fk_cpjs_spool FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
}

/**
 * Converts event-style status tokens (e.g. 'started' from normalizeStatusToken)
 * into canonical correlated_print_jobs DB row statuses.
 */
export function eventStatusToDbStatus(token) {
  if (!token) return 'printing';
  if (token === 'started') return 'printing';
  return token;
}

/**
 * Parses PrusaSlicer / OrcaSlicer / Bambu duration suffixes from filenames
 * (e.g. "_6h15m.gcode", "_2h53m[1].bgcode", "_27m.gcode", "_1d2h5m.gco").
 */
export function parseDurationFromFilename(filename) {
  const m = String(filename || '').match(/_(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?:\[[^\]]*\])?\.(?:gcode|bgcode|gco)$/i);
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  const sec = Number(m[1] || 0) * 86400
    + Number(m[2] || 0) * 3600
    + Number(m[3] || 0) * 60
    + Number(m[4] || 0);
  return sec > 0 ? sec : null;
}

function buildSpoolLabel(row) {
  const parts = [row.brand, row.color_name, row.material].map(v => String(v || '').trim()).filter(Boolean);
  const base = parts.length ? parts.join(' ') : (row.spool_id || row.id ? `Spool #${row.spool_id || row.id}` : 'Unknown Spool');
  const tag = row.qr_code_id ? String(row.qr_code_id).trim() : '';
  return (tag ? `${base} (${tag})` : base).slice(0, 180);
}

function normalizeStatusToken(raw) {
  if (raw == null) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const snake = str
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s\-.]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return STATUS_MAP.get(snake) || null;
}

function extractBasename(raw) {
  if (raw == null) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const parts = str.split(/[/\\]+/).filter(Boolean);
  const base = (parts.length ? parts[parts.length - 1] : str).trim();
  return base ? base.slice(0, 255) : null;
}

function extractRawFilename(body) {
  if (!body || typeof body !== 'object') return null;
  const candidates = [
    body.filename,
    body.gcode_file,
    body.job_name,
    typeof body.file === 'string' ? body.file : null,
    body.file?.display_name,
    body.file?.name,
    body.file?.path,
    body.print_stats?.filename,
    body.print?.gcode_file,
    body.print?.subtask_name,
    body.job?.file?.display_name,
    body.job?.file?.name,
    body.job?.file?.path,
    body.payload?.filename,
    body.payload?.name,
    body.payload?.path,
    body.name,
    body.path
  ];
  for (const c of candidates) {
    const base = extractBasename(c);
    if (base) return base;
  }
  return null;
}

function detectSource(body) {
  if (!body || typeof body !== 'object') return 'generic';
  if (body.source != null && String(body.source).trim()) {
    const key = String(body.source)
      .trim()
      .toLowerCase()
      .replace(/[\s\-]+/g, '_');
    return SOURCE_ALIASES.get(key) || 'generic';
  }
  if (body.print_stats && typeof body.print_stats === 'object') return 'moonraker';
  if (body.print && (body.print.gcode_state != null || body.print.subtask_name != null || body.print.gcode_file != null)) {
    return 'bambu_mqtt';
  }
  if (body.gcode_state != null) return 'bambu_mqtt';
  if (body.topic != null || body.deviceIdentifier != null) return 'octoprint';
  if (body.entity_id != null) return 'homeassistant';
  if (body.job?.file?.display_name != null || body.prusalink != null) return 'prusalink';
  return 'generic';
}

function parseNonNegativeNumber(candidates, decimals = null) {
  for (const val of candidates) {
    if (val === undefined || val === null || val === '') continue;
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) {
      return decimals === null ? Math.round(n) : +n.toFixed(decimals);
    }
  }
  return null;
}

/**
 * Normalizes passive print lifecycle webhook/JSON events from Moonraker/Klipper,
 * PrusaLink/PrusaConnect, Bambu LAN MQTT, Home Assistant, OctoPrint, or generic clients.
 */
export function normalizeJobEvent(body) {
  const b = (body && typeof body === 'object') ? body : {};

  const rawStatus =
    b.status ??
    b.event ??
    b.state ??
    b.topic ??
    b.event_name ??
    b.gcode_state ??
    b.print_stats?.state ??
    b.print?.gcode_state ??
    null;

  const status = normalizeStatusToken(rawStatus);
  const source = detectSource(b);

  const rawFilename = extractRawFilename(b);
  const filename = rawFilename || 'Unnamed Print';

  const rawPrinterId = b.printer_id != null ? String(b.printer_id).trim() : '';
  const printer_id = rawPrinterId ? rawPrinterId.slice(0, 50) : null;

  const rawPrinterNameCandidate =
    b.printer_name ??
    b.printer ??
    b.device_name ??
    b.deviceIdentifier ??
    b.hostname ??
    null;
  const rawPrinterName = rawPrinterNameCandidate != null ? String(rawPrinterNameCandidate).trim() : '';
  const printer_name = rawPrinterName ? rawPrinterName.slice(0, 100) : null;

  const slicer_estimated_g = parseNonNegativeNumber([
    b.slicer_estimated_g,
    b.estimated_g,
    b.filament_weight_g,
    b.estimated_filament_weight_g,
    b.metadata?.filament_weight_total,
    b.job?.estimated_filament_weight_g
  ], 2);

  const duration_sec = parseNonNegativeNumber([
    b.duration_sec,
    b.duration,
    b.print_duration,
    b.time,
    b.print_stats?.print_duration,
    b.payload?.time
  ], null);

  const rawNotesCandidate = b.notes ?? b.reason ?? b.error ?? b.message ?? null;
  const rawNotes = typeof rawNotesCandidate === 'string' ? rawNotesCandidate.trim() : '';
  const notes = rawNotes ? rawNotes.slice(0, 500) : null;

  return {
    status,
    source,
    filename,
    printer_id,
    printer_name,
    slicer_estimated_g,
    duration_sec,
    notes
  };
}

function resolveSpoolCostPerGram(row) {
  if (row.cost_per_gram != null && Number.isFinite(Number(row.cost_per_gram)) && Number(row.cost_per_gram) > 0) {
    return Number(row.cost_per_gram);
  }
  const price = row.purchase_price != null && Number(row.purchase_price) > 0
    ? Number(row.purchase_price)
    : Number(row.purchase_cost || 0);
  const initialWeight = Number(row.initial_weight_g || 1000);
  return computeCostPerGram(price, initialWeight);
}

function formatJobSpoolRow(r) {
  const cpg = +(num(r.cost_per_gram) ?? 0).toFixed(6);
  const grams = +(num(r.grams_used) ?? 0).toFixed(2);
  const matCost = +(num(r.material_cost) ?? (grams * cpg)).toFixed(4);
  const label = r.spool_label || buildSpoolLabel({
    id: r.spool_id,
    brand: r.brand,
    color_name: r.color_name,
    material: r.material,
    qr_code_id: r.qr_code_id
  });
  return {
    id: r.id != null ? Number(r.id) : null,
    job_id: r.job_id != null ? Number(r.job_id) : null,
    spool_id: r.spool_id != null ? Number(r.spool_id) : null,
    slot_number: r.slot_number != null ? Number(r.slot_number) : null,
    grams_used: grams,
    cost_per_gram: cpg,
    cost_per_kg: +(cpg * 1000).toFixed(2),
    material_cost: matCost,
    source: r.source || 'measured',
    spool_label: label,
    color_hex: r.color_hex || r.live_color_hex || null,
    brand: r.brand || null,
    material: r.material || null,
    color_name: r.color_name || null,
    qr_code_id: r.qr_code_id || null,
    spool_status: r.spool_status || null,
    spool_has_price: cpg > 0
  };
}

function formatJobRow(row, spools = []) {
  if (!row) return null;
  const measuredG = +(num(row.measured_grams_used) ?? 0).toFixed(2);
  const measuredCost = +(num(row.measured_material_cost) ?? 0).toFixed(4);
  const slicerEstG = num(row.slicer_estimated_g);
  const spoolSumG = +(spools.reduce((s, sp) => s + Number(sp.grams_used || 0), 0)).toFixed(2);
  const spoolSumCost = +(spools.reduce((s, sp) => s + Number(sp.material_cost || 0), 0)).toFixed(4);
  const estSpoolCost = measuredCost > 0 ? measuredCost : spoolSumCost;
  const effectiveG = measuredG > 0 ? measuredG : (spoolSumG > 0 ? spoolSumG : (slicerEstG ?? 0));
  const inferredSource = row.grams_source
    || (measuredG > 0 ? 'measured' : (spools.length ? spools[0].source : (slicerEstG != null && slicerEstG > 0 ? 'estimated' : null)));
  const hasUnpricedSpool = spools.some(sp => Number(sp.cost_per_gram || 0) <= 0);
  const priceMissing = effectiveG > 0 && estSpoolCost <= 0;

  return {
    id: Number(row.id),
    printer_id: row.printer_id ?? null,
    printer_name: row.printer_name ?? row.resolved_printer_name ?? null,
    source: row.source || 'generic',
    filename: row.filename,
    status: row.status,
    slicer_estimated_g: slicerEstG,
    measured_grams_used: measuredG,
    measured_material_cost: measuredCost,
    effective_grams: +Number(effectiveG || 0).toFixed(2),
    effective_material_cost: +Number(estSpoolCost || 0).toFixed(4),
    grams_source: inferredSource,
    variance_g: num(row.variance_g),
    is_scrap: Number(row.is_scrap ? 1 : 0),
    scrap_cost: +(num(row.scrap_cost) ?? 0).toFixed(4),
    wasted_grams: +(num(row.wasted_grams) ?? (row.is_scrap ? measuredG : 0)).toFixed(2),
    good_units: Number(row.good_units || 0),
    failed_units: Number(row.failed_units || 0),
    full_sheet_failed: Boolean(row.full_sheet_failed),
    remote_file_path: row.remote_file_path ?? null,
    square_variation_id: row.square_variation_id ?? null,
    square_synced_qty: Number(row.square_synced_qty || 0),
    square_synced_at: row.square_synced_at instanceof Date ? row.square_synced_at.toISOString() : (row.square_synced_at ?? null),
    duration_sec: row.duration_sec != null ? Math.round(Number(row.duration_sec)) : null,
    started_at: row.started_at instanceof Date ? row.started_at.toISOString() : (row.started_at ?? null),
    ended_at: row.ended_at instanceof Date ? row.ended_at.toISOString() : (row.ended_at ?? null),
    notes: row.notes ?? null,
    spools,
    has_unpriced_spool: hasUnpricedSpool,
    price_missing: priceMissing
  };
}

async function hydrateJobsWithSpools(connOrPool, jobRows) {
  if (!jobRows || !jobRows.length) return [];
  const ids = jobRows.map(r => Number(r.id)).filter(n => Number.isInteger(n) && n > 0);
  const byJob = new Map();
  if (ids.length) {
    const [spRows] = await connOrPool.query(
      `SELECT js.*,
              s.brand, s.material, s.color_name, s.color_hex AS live_color_hex,
              s.qr_code_id, s.status AS spool_status
       FROM correlated_print_job_spools js
       LEFT JOIN spools s ON s.id = js.spool_id
       WHERE js.job_id IN (${ids.map(() => '?').join(',')})
       ORDER BY (js.slot_number IS NULL) ASC, js.slot_number ASC, js.id ASC`,
      ids
    );
    for (const r of spRows) {
      const jid = Number(r.job_id);
      if (!byJob.has(jid)) byJob.set(jid, []);
      byJob.get(jid).push(formatJobSpoolRow(r));
    }
  }
  return jobRows.map(row => formatJobRow(row, byJob.get(Number(row.id)) || []));
}

async function replaceJobSpools(connOrPool, jobId, spoolLines) {
  await connOrPool.query('DELETE FROM correlated_print_job_spools WHERE job_id = ?', [jobId]);
  for (const sp of spoolLines) {
    const g = +(Number(sp.grams_used || 0)).toFixed(2);
    const cpg = +(Math.max(0, Number(sp.cost_per_gram || 0))).toFixed(6);
    const matCost = +(sp.material_cost != null ? Number(sp.material_cost) : (g * cpg)).toFixed(4);
    await connOrPool.query(
      `INSERT INTO correlated_print_job_spools
         (job_id, spool_id, slot_number, grams_used, cost_per_gram, material_cost, source, spool_label, color_hex)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        jobId,
        sp.spool_id != null ? Number(sp.spool_id) : null,
        sp.slot_number != null ? Number(sp.slot_number) : null,
        g,
        cpg,
        matCost,
        sp.source || 'measured',
        sp.spool_label ? String(sp.spool_label).slice(0, 180) : null,
        sp.color_hex ? String(sp.color_hex).slice(0, 16) : null
      ]
    );
  }
}

/**
 * Recomputes job grams, material cost, variance vs slicer estimate, and scrap/wasted figures
 * from correlated_print_job_spools rows without mutating spool inventory weights.
 */
async function syncJobTotalsFromSpools(connOrPool, jobId, { forceSource = null } = {}) {
  const [[job]] = await connOrPool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [jobId]);
  if (!job) return null;
  const [spRows] = await connOrPool.query(
    'SELECT grams_used, cost_per_gram, material_cost, source FROM correlated_print_job_spools WHERE job_id = ?',
    [jobId]
  );

  let totalG = 0;
  let totalCost = 0;
  for (const r of spRows) {
    const g = Number(r.grams_used || 0);
    const c = r.material_cost != null ? Number(r.material_cost) : (g * Number(r.cost_per_gram || 0));
    totalG += g;
    totalCost += c;
  }
  totalG = +totalG.toFixed(2);
  totalCost = +totalCost.toFixed(4);

  const source = forceSource || (spRows.length ? spRows[0].source : (job.slicer_estimated_g != null && Number(job.slicer_estimated_g) > 0 ? 'estimated' : null));
  const isEstimateOnly = source === 'estimated';
  const measuredG = isEstimateOnly ? 0 : totalG;
  const measuredCost = isEstimateOnly ? 0 : totalCost;
  const slicerEst = num(job.slicer_estimated_g);
  const varianceG = (!isEstimateOnly && slicerEst != null && measuredG > 0)
    ? +(measuredG - slicerEst).toFixed(2)
    : null;

  const isFailedStatus = job.status === 'failed' || job.status === 'cancelled';
  const fullSheetFailed = Boolean(job.full_sheet_failed);
  const failedUnits = Number(job.failed_units || 0);
  const goodUnits = Number(job.good_units || 0);
  const wasteBaseG = measuredG > 0 ? measuredG : (slicerEst ?? totalG);
  const wasteBaseCost = measuredCost > 0 ? measuredCost : totalCost;

  let isScrap = isFailedStatus ? 1 : 0;
  let wastedG = isFailedStatus ? wasteBaseG : 0;
  let scrapCost = isFailedStatus ? wasteBaseCost : 0;

  if (fullSheetFailed || failedUnits > 0) {
    const out = computeJobOutcomeWaste({
      totalGrams: wasteBaseG,
      totalCost: wasteBaseCost,
      goodUnits,
      failedUnits,
      fullSheetFailed
    });
    isScrap = out.is_scrap;
    wastedG = out.wasted_grams;
    scrapCost = out.scrap_cost;
  }

  await connOrPool.query(
    `UPDATE correlated_print_jobs
     SET measured_grams_used = ?,
         measured_material_cost = ?,
         variance_g = ?,
         is_scrap = ?,
         wasted_grams = ?,
         scrap_cost = ?,
         grams_source = ?
     WHERE id = ?`,
    [measuredG, measuredCost, varianceG, isScrap, wastedG, scrapCost, source, jobId]
  );
  return { measuredG, measuredCost, source, totalG, totalCost };
}

/**
 * Resolves printer_id against printers.id or case-insensitive printers.name.
 * Unknown printers are preserved via printer_name with printer_id = NULL so FK constraints never fail.
 */
async function resolvePrinterIdentity(connOrPool, printerId, printerName) {
  if (printerId) {
    const [[byId]] = await connOrPool.query(
      'SELECT id, name FROM printers WHERE id = ? LIMIT 1',
      [printerId]
    );
    if (byId) {
      return {
        printerId: byId.id,
        printerName: printerName || byId.name
      };
    }
  }

  const lookupName = printerName || printerId;
  if (lookupName) {
    const [[byName]] = await connOrPool.query(
      'SELECT id, name FROM printers WHERE LOWER(name) = LOWER(?) LIMIT 1',
      [lookupName]
    );
    if (byName) {
      return {
        printerId: byName.id,
        printerName: byName.name
      };
    }
    return {
      printerId: null,
      printerName: String(lookupName).slice(0, 100)
    };
  }

  return { printerId: null, printerName: null };
}

/**
 * Sums authoritative physical load-cell consumption during [windowStart, windowEnd]
 * from weight_usage_events, falling back to consumption_logs only when no
 * weight_usage_events matched (preventing double-counting).
 * Returns exact per-spool attribution alongside totals so jobs link directly to spools.
 */
async function sumPhysicalConsumptionInWindow(connOrPool, { printerId, printerName, windowStart, windowEnd }) {
  const selectCols = `e.spool_id, e.delta_g,
                      s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
                      s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g`;
  let wueRows = [];
  if (printerId) {
    const [rows] = await connOrPool.query(
      `SELECT ${selectCols}
       FROM weight_usage_events e
       LEFT JOIN spools s ON s.id = e.spool_id
       WHERE e.event_type = 'consumption'
         AND e.delta_g > 0
         AND e.created_at >= ?
         AND e.created_at <= ?
         AND (
           e.printer_id = ?
           OR (e.printer_id IS NULL AND ? IS NOT NULL AND LOWER(e.printer_label) = LOWER(?))
         )`,
      [windowStart, windowEnd, printerId, printerName, printerName]
    );
    wueRows = rows;
  } else if (printerName) {
    const [rows] = await connOrPool.query(
      `SELECT ${selectCols}
       FROM weight_usage_events e
       LEFT JOIN spools s ON s.id = e.spool_id
       WHERE e.event_type = 'consumption'
         AND e.delta_g > 0
         AND e.created_at >= ?
         AND e.created_at <= ?
         AND LOWER(e.printer_label) = LOWER(?)`,
      [windowStart, windowEnd, printerName]
    );
    wueRows = rows;
  } else {
    const [rows] = await connOrPool.query(
      `SELECT ${selectCols}
       FROM weight_usage_events e
       LEFT JOIN spools s ON s.id = e.spool_id
       WHERE e.event_type = 'consumption'
         AND e.delta_g > 0
         AND e.created_at >= ?
         AND e.created_at <= ?
         AND e.printer_id IS NULL
         AND (e.printer_label IS NULL OR e.printer_label = '')`,
      [windowStart, windowEnd]
    );
    wueRows = rows;
  }

  const aggregateBySpool = (rows, isFallbackLog) => {
    let totalGrams = 0;
    let totalCost = 0;
    const bySpool = new Map();
    for (const r of rows) {
      const g = Number(isFallbackLog ? r.grams_used : r.delta_g) || 0;
      if (!(g > 0)) continue;
      const cpg = resolveSpoolCostPerGram(r);
      const estCost = isFallbackLog ? Number(r.estimated_cost || 0) : 0;
      const rowCost = estCost > 0 ? estCost : (g * cpg);
      totalGrams += g;
      totalCost += rowCost;

      const key = r.spool_id != null ? `s:${r.spool_id}` : 's:unknown';
      if (!bySpool.has(key)) {
        bySpool.set(key, {
          spool_id: r.spool_id != null ? Number(r.spool_id) : null,
          slot_number: null,
          grams_used: 0,
          cost_per_gram: cpg,
          material_cost: 0,
          source: 'measured',
          spool_label: buildSpoolLabel(r),
          color_hex: r.color_hex || null
        });
      }
      const acc = bySpool.get(key);
      acc.grams_used = +(acc.grams_used + g).toFixed(2);
      acc.material_cost = +(acc.material_cost + rowCost).toFixed(4);
      if (acc.grams_used > 0 && acc.material_cost > 0) {
        acc.cost_per_gram = +(acc.material_cost / acc.grams_used).toFixed(6);
      }
    }
    return { totalGrams, totalCost, spools: [...bySpool.values()] };
  };

  if (wueRows.length > 0) {
    const agg = aggregateBySpool(wueRows, false);
    return {
      totalGrams: agg.totalGrams,
      totalCost: agg.totalCost,
      spools: agg.spools,
      eventCount: wueRows.length,
      sourceTable: 'weight_usage_events'
    };
  }

  // Fallback to consumption_logs only when weight_usage_events returned 0 rows (no double-counting)
  const logSelect = `cl.spool_id, cl.grams_used, cl.estimated_cost,
                     s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
                     s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g`;
  let logRows = [];
  if (printerId) {
    const [rows] = await connOrPool.query(
      `SELECT ${logSelect}
       FROM consumption_logs cl
       LEFT JOIN spools s ON s.id = cl.spool_id
       WHERE cl.grams_used > 0
         AND cl.ended_at >= ?
         AND cl.ended_at <= ?
         AND cl.printer_id = ?`,
      [windowStart, windowEnd, printerId]
    );
    logRows = rows;
  } else if (printerName) {
    const [rows] = await connOrPool.query(
      `SELECT ${logSelect}
       FROM consumption_logs cl
       LEFT JOIN pods p ON p.pod_id = cl.pod_id
       LEFT JOIN spools s ON s.id = cl.spool_id
       WHERE cl.grams_used > 0
         AND cl.ended_at >= ?
         AND cl.ended_at <= ?
         AND cl.printer_id IS NULL
         AND LOWER(p.printer_label) = LOWER(?)`,
      [windowStart, windowEnd, printerName]
    );
    logRows = rows;
  } else {
    const [rows] = await connOrPool.query(
      `SELECT ${logSelect}
       FROM consumption_logs cl
       LEFT JOIN spools s ON s.id = cl.spool_id
       WHERE cl.grams_used > 0
         AND cl.ended_at >= ?
         AND cl.ended_at <= ?
         AND cl.printer_id IS NULL`,
      [windowStart, windowEnd]
    );
    logRows = rows;
  }

  const agg = aggregateBySpool(logRows, true);
  return {
    totalGrams: agg.totalGrams,
    totalCost: agg.totalCost,
    spools: agg.spools,
    eventCount: logRows.length,
    sourceTable: logRows.length ? 'consumption_logs' : 'none'
  };
}

/**
 * Maps slicer per-tool filament estimates (or a single-spool printer's active slot/node)
 * into estimated spool rows when no physical scale consumption events matched.
 */
async function inferSlotSpoolsForEstimate(connOrPool, { printerId, totalGrams = null, parsedTools = null }) {
  if (!printerId) return [];
  const [slotRows] = await connOrPool.query(
    `SELECT ps.slot_number, ps.assigned_spool_id, ps.assigned_pod_id,
            pod_cur.id AS cur_spool_id, pod_cur.qr_code_id AS cur_qr, pod_cur.brand AS cur_brand,
            pod_cur.material AS cur_material, pod_cur.color_name AS cur_color_name, pod_cur.color_hex AS cur_color_hex,
            pod_cur.cost_per_gram AS cur_cpg, pod_cur.purchase_price AS cur_price,
            pod_cur.purchase_cost AS cur_cost, pod_cur.initial_weight_g AS cur_init,
            pod_last.id AS last_spool_id, pod_last.qr_code_id AS last_qr, pod_last.brand AS last_brand,
            pod_last.material AS last_material, pod_last.color_name AS last_color_name, pod_last.color_hex AS last_color_hex,
            pod_last.cost_per_gram AS last_cpg, pod_last.purchase_price AS last_price,
            pod_last.purchase_cost AS last_cost, pod_last.initial_weight_g AS last_init,
            s.id AS direct_spool_id, s.qr_code_id AS direct_qr, s.brand AS direct_brand,
            s.material AS direct_material, s.color_name AS direct_color_name, s.color_hex AS direct_color_hex,
            s.cost_per_gram AS direct_cpg, s.purchase_price AS direct_price,
            s.purchase_cost AS direct_cost, s.initial_weight_g AS direct_init
     FROM printer_slots ps
     LEFT JOIN pods p ON p.pod_id = ps.assigned_pod_id
     LEFT JOIN spools pod_cur ON p.current_nfc_uid IS NOT NULL AND pod_cur.nfc_uid = p.current_nfc_uid
     LEFT JOIN spools pod_last ON pod_last.id = p.last_spool_id
     LEFT JOIN spools s ON s.id = ps.assigned_spool_id
     WHERE ps.printer_id = ?
     ORDER BY ps.slot_number ASC`,
    [printerId]
  );

  const bySlot = new Map();
  for (const r of slotRows) {
    let spoolObj = null;
    if (r.assigned_pod_id && r.cur_spool_id) {
      spoolObj = {
        id: r.cur_spool_id, qr_code_id: r.cur_qr, brand: r.cur_brand, material: r.cur_material,
        color_name: r.cur_color_name, color_hex: r.cur_color_hex,
        cost_per_gram: r.cur_cpg, purchase_price: r.cur_price, purchase_cost: r.cur_cost, initial_weight_g: r.cur_init
      };
    } else if (r.assigned_pod_id && r.last_spool_id) {
      spoolObj = {
        id: r.last_spool_id, qr_code_id: r.last_qr, brand: r.last_brand, material: r.last_material,
        color_name: r.last_color_name, color_hex: r.last_color_hex,
        cost_per_gram: r.last_cpg, purchase_price: r.last_price, purchase_cost: r.last_cost, initial_weight_g: r.last_init
      };
    } else if (r.direct_spool_id) {
      spoolObj = {
        id: r.direct_spool_id, qr_code_id: r.direct_qr, brand: r.direct_brand, material: r.direct_material,
        color_name: r.direct_color_name, color_hex: r.direct_color_hex,
        cost_per_gram: r.direct_cpg, purchase_price: r.direct_price, purchase_cost: r.direct_cost, initial_weight_g: r.direct_init
      };
    }
    if (spoolObj) bySlot.set(Number(r.slot_number), spoolObj);
  }

  if (Array.isArray(parsedTools) && parsedTools.length > 0) {
    const matched = [];
    for (const t of parsedTools) {
      const g = Number(t.required_grams || 0);
      if (!(g > 0)) continue;
      const sp = bySlot.get(Number(t.tool));
      if (!sp) continue;
      const cpg = resolveSpoolCostPerGram(sp);
      matched.push({
        spool_id: Number(sp.id),
        slot_number: Number(t.tool),
        grams_used: +g.toFixed(2),
        cost_per_gram: cpg,
        material_cost: +(g * cpg).toFixed(4),
        source: 'estimated',
        spool_label: buildSpoolLabel(sp),
        color_hex: sp.color_hex || t.color_hex || null
      });
    }
    return matched;
  }

  // Single-spool printer fallback: only assign automatically when unambiguous (1 spool configured)
  const est = Number(totalGrams || 0);
  if (est > 0 && bySlot.size === 1) {
    const [[slotNum, sp]] = [...bySlot.entries()];
    const cpg = resolveSpoolCostPerGram(sp);
    return [{
      spool_id: Number(sp.id),
      slot_number: slotNum,
      grams_used: +est.toFixed(2),
      cost_per_gram: cpg,
      material_cost: +(est * cpg).toFixed(4),
      source: 'estimated',
      spool_label: buildSpoolLabel(sp),
      color_hex: sp.color_hex || null
    }];
  }
  return [];
}

function buildOpenJobMatcher(printerId, printerName) {
  if (printerId) {
    return {
      sql: "status = 'printing' AND printer_id = ?",
      params: [printerId]
    };
  }
  if (printerName) {
    return {
      sql: "status = 'printing' AND printer_id IS NULL AND LOWER(printer_name) = LOWER(?)",
      params: [printerName]
    };
  }
  return {
    sql: "status = 'printing' AND printer_id IS NULL AND printer_name IS NULL",
    params: []
  };
}

// ============================================================================
// Routes: Passive Printer Job Correlation
// ============================================================================

router.post('/api/jobs/event', wrap(async (req, res) => {
  const body = req.body || {};
  const normalized = normalizeJobEvent(body);
  if (!normalized.status || !VALID_EVENT_STATUSES.includes(normalized.status)) {
    throw httpError(
      400,
      `Invalid or missing job status/event. Expected one of: ${VALID_EVENT_STATUSES.join(', ')}`
    );
  }

  const hasExplicitFilename = Boolean(extractRawFilename(body));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const { printerId, printerName } = await resolvePrinterIdentity(
      conn,
      normalized.printer_id,
      normalized.printer_name
    );

    const openMatcher = buildOpenJobMatcher(printerId, printerName);

    if (normalized.status === 'started') {
      // Mark any prior open printing job on this printer as interrupted
      await conn.query(
        `UPDATE correlated_print_jobs
         SET status = 'interrupted', ended_at = NOW()
         WHERE ${openMatcher.sql}`,
        openMatcher.params
      );

      const [ins] = await conn.query(
        `INSERT INTO correlated_print_jobs
           (printer_id, printer_name, source, filename, status, slicer_estimated_g,
            measured_grams_used, measured_material_cost, variance_g, is_scrap, scrap_cost,
            duration_sec, started_at, ended_at, notes)
         VALUES (?, ?, ?, ?, 'printing', ?, 0.00, 0.0000, NULL, 0, 0.0000, ?, NOW(), NULL, ?)`,
        [
          printerId,
          printerName,
          normalized.source,
          normalized.filename,
          normalized.slicer_estimated_g,
          normalized.duration_sec,
          normalized.notes
        ]
      );

      const [[created]] = await conn.query(
        `SELECT j.*, pr.name AS resolved_printer_name
         FROM correlated_print_jobs j
         LEFT JOIN printers pr ON pr.id = j.printer_id
         WHERE j.id = ?`,
        [ins.insertId]
      );

      await conn.commit();
      return res.status(201).json({ ok: true, job: formatJobRow(created, []) });
    }

    // Terminal event: completed | cancelled | failed
    const [[openJob]] = await conn.query(
      `SELECT * FROM correlated_print_jobs
       WHERE ${openMatcher.sql}
       ORDER BY started_at DESC, id DESC
       LIMIT 1`,
      openMatcher.params
    );

    const endedAt = new Date();
    const startedAt = openJob
      ? new Date(openJob.started_at)
      : (normalized.duration_sec != null
        ? new Date(endedAt.getTime() - normalized.duration_sec * 1000)
        : endedAt);

    const minMs = Math.min(startedAt.getTime(), endedAt.getTime());
    const maxMs = Math.max(startedAt.getTime(), endedAt.getTime());
    const windowStart = new Date(minMs - 60_000);
    const windowEnd = new Date(maxMs + 15_000);

    const { totalGrams, totalCost, spools: matchedSpools } = await sumPhysicalConsumptionInWindow(conn, {
      printerId,
      printerName,
      windowStart,
      windowEnd
    });

    const effectiveSlicerEst = normalized.slicer_estimated_g != null
      ? normalized.slicer_estimated_g
      : (openJob && openJob.slicer_estimated_g != null ? Number(openJob.slicer_estimated_g) : null);

    const measuredGramsUsed = +totalGrams.toFixed(2);
    const measuredMaterialCost = +totalCost.toFixed(4);
    const varianceG = effectiveSlicerEst != null
      ? +(measuredGramsUsed - effectiveSlicerEst).toFixed(2)
      : null;
    const isScrap = (normalized.status === 'cancelled' || normalized.status === 'failed') ? 1 : 0;
    const scrapCost = isScrap ? measuredMaterialCost : 0;
    const gramsSource = matchedSpools.length > 0
      ? 'measured'
      : (effectiveSlicerEst != null && effectiveSlicerEst > 0 ? 'estimated' : null);
    const durationSec = normalized.duration_sec != null
      ? normalized.duration_sec
      : Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000));

    let jobId;
    let httpStatus;

    if (openJob) {
      const effectiveFilename = hasExplicitFilename
        ? normalized.filename
        : (openJob.filename || normalized.filename);
      const effectiveSource = (normalized.source !== 'generic' || !openJob.source)
        ? normalized.source
        : openJob.source;
      const effectiveNotes = normalized.notes != null ? normalized.notes : openJob.notes;

      await conn.query(
        `UPDATE correlated_print_jobs
         SET printer_id = COALESCE(?, printer_id),
             printer_name = COALESCE(?, printer_name),
             source = ?,
             filename = ?,
             status = ?,
             slicer_estimated_g = ?,
             measured_grams_used = ?,
             measured_material_cost = ?,
             variance_g = ?,
             is_scrap = ?,
             scrap_cost = ?,
             grams_source = ?,
             duration_sec = ?,
             ended_at = ?,
             notes = ?
         WHERE id = ?`,
        [
          printerId,
          printerName,
          effectiveSource,
          effectiveFilename,
          normalized.status,
          effectiveSlicerEst,
          measuredGramsUsed,
          measuredMaterialCost,
          varianceG,
          isScrap,
          scrapCost,
          gramsSource,
          durationSec,
          endedAt,
          effectiveNotes,
          openJob.id
        ]
      );
      jobId = openJob.id;
      httpStatus = 200;
    } else {
      const [ins] = await conn.query(
        `INSERT INTO correlated_print_jobs
           (printer_id, printer_name, source, filename, status, slicer_estimated_g,
            measured_grams_used, measured_material_cost, variance_g, is_scrap, scrap_cost,
            grams_source, duration_sec, started_at, ended_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          printerId,
          printerName,
          normalized.source,
          normalized.filename,
          normalized.status,
          effectiveSlicerEst,
          measuredGramsUsed,
          measuredMaterialCost,
          varianceG,
          isScrap,
          scrapCost,
          gramsSource,
          durationSec,
          startedAt,
          endedAt,
          normalized.notes
        ]
      );
      jobId = ins.insertId;
      httpStatus = 201;
    }

    if (matchedSpools.length > 0) {
      await replaceJobSpools(conn, jobId, matchedSpools);
    } else if (effectiveSlicerEst != null && effectiveSlicerEst > 0 && printerId) {
      const inferred = await inferSlotSpoolsForEstimate(conn, { printerId, totalGrams: effectiveSlicerEst });
      if (inferred.length > 0) await replaceJobSpools(conn, jobId, inferred);
    }

    const [[saved]] = await conn.query(
      `SELECT j.*, pr.name AS resolved_printer_name
       FROM correlated_print_jobs j
       LEFT JOIN printers pr ON pr.id = j.printer_id
       WHERE j.id = ?`,
      [jobId]
    );

    const [hydrated] = await hydrateJobsWithSpools(conn, [saved]);
    await conn.commit();
    res.status(httpStatus).json({ ok: true, job: hydrated });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

function parseDaysParam(raw, defaultDays = 30) {
  if (raw === undefined || raw === null || raw === '') return defaultDays;
  if (String(raw).trim().toLowerCase() === 'all') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return defaultDays;
  return Math.max(1, Math.min(3650, Math.floor(n)));
}

router.get('/api/jobs/history', wrap(async (req, res) => {
  const days = parseDaysParam(req.query.days, 30);
  const rawLimit = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
    : 50;

  const where = [];
  const params = [];

  if (days !== null) {
    where.push('COALESCE(j.ended_at, j.started_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)');
    params.push(days);
  }
  if (req.query.printer_id && String(req.query.printer_id).trim()) {
    where.push('j.printer_id = ?');
    params.push(String(req.query.printer_id).trim());
  }
  if (req.query.status && String(req.query.status).trim()) {
    where.push('j.status = ?');
    params.push(String(req.query.status).trim().toLowerCase());
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [rows] = await pool.query(
    `SELECT j.*, pr.name AS resolved_printer_name
     FROM correlated_print_jobs j
     LEFT JOIN printers pr ON pr.id = j.printer_id
     ${whereSql}
     ORDER BY COALESCE(j.ended_at, j.started_at) DESC, j.id DESC
     LIMIT ?`,
    [...params, limit]
  );

  const [[agg]] = await pool.query(
    `SELECT COUNT(*) AS total_jobs,
            SUM(CASE WHEN j.status = 'completed' THEN 1 ELSE 0 END) AS completed_jobs,
            SUM(CASE WHEN j.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
            SUM(CASE WHEN j.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_jobs,
            COALESCE(SUM(j.measured_grams_used), 0) AS total_measured_g,
            COALESCE(SUM(j.measured_material_cost), 0) AS total_material_cost,
            COALESCE(SUM(CASE WHEN j.is_scrap = 1 THEN (CASE WHEN j.wasted_grams > 0 THEN j.wasted_grams ELSE j.measured_grams_used END) ELSE 0 END), 0) AS scrap_grams,
            COALESCE(SUM(CASE WHEN j.is_scrap = 1 THEN j.scrap_cost ELSE 0 END), 0) AS scrap_cost
     FROM correlated_print_jobs j
     ${whereSql}`,
    params
  );

  const totalJobs = Number(agg?.total_jobs || 0);
  const completedJobs = Number(agg?.completed_jobs || 0);
  const failedJobs = Number(agg?.failed_jobs || 0);
  const cancelledJobs = Number(agg?.cancelled_jobs || 0);
  const totalMeasuredG = +Number(agg?.total_measured_g || 0).toFixed(2);
  const totalMaterialCost = +Number(agg?.total_material_cost || 0).toFixed(4);
  const scrapGrams = +Number(agg?.scrap_grams || 0).toFixed(2);
  const scrapCost = +Number(agg?.scrap_cost || 0).toFixed(4);
  const terminalJobs = completedJobs + failedJobs + cancelledJobs;
  const scrapJobs = failedJobs + cancelledJobs;
  const scrapRatePct = terminalJobs > 0 ? +((scrapJobs / terminalJobs) * 100).toFixed(1) : 0;

  const hydratedJobs = await hydrateJobsWithSpools(pool, rows);
  const totalEstimatedOnlyG = +hydratedJobs
    .filter(j => !(j.measured_grams_used > 0) && j.slicer_estimated_g != null && j.slicer_estimated_g > 0)
    .reduce((s, j) => s + Number(j.slicer_estimated_g || 0), 0)
    .toFixed(2);
  const totalEstimatedCost = +hydratedJobs
    .reduce((s, j) => s + Number(j.effective_material_cost || 0), 0)
    .toFixed(4);
  const untaggedJobs = hydratedJobs.filter(j => !j.spools || j.spools.length === 0).length;
  const manualJobs = hydratedJobs.filter(j => j.grams_source === 'manual').length;

  res.json({
    days,
    jobs: hydratedJobs,
    poller: getJobPollerStatus(),
    summary: {
      total_jobs: totalJobs,
      completed_jobs: completedJobs,
      failed_jobs: failedJobs,
      cancelled_jobs: cancelledJobs,
      total_measured_g: totalMeasuredG,
      total_material_cost: totalMaterialCost,
      total_estimated_g: totalEstimatedOnlyG,
      total_estimated_cost: totalEstimatedCost,
      untagged_jobs: untaggedJobs,
      manual_jobs: manualJobs,
      scrap_grams: scrapGrams,
      scrap_cost: scrapCost,
      scrap_rate_pct: scrapRatePct
    }
  });
}));

router.get('/api/jobs/waste-summary', wrap(async (req, res) => {
  const days = parseDaysParam(req.query.days, 30);
  const where = ['j.is_scrap = 1'];
  const params = [];

  if (days !== null) {
    where.push('COALESCE(j.ended_at, j.started_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)');
    params.push(days);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const [[tot]] = await pool.query(
    `SELECT COUNT(*) AS scrap_jobs,
            SUM(CASE WHEN j.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
            SUM(CASE WHEN j.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_jobs,
            COALESCE(SUM(j.measured_grams_used), 0) AS scrap_grams,
            COALESCE(SUM(j.scrap_cost), 0) AS scrap_cost
     FROM correlated_print_jobs j
     ${whereSql}`,
    params
  );

  const [byPrinterRows] = await pool.query(
    `SELECT j.printer_id,
            COALESCE(NULLIF(j.printer_name, ''), pr.name, j.printer_id, 'Unassigned Printer') AS printer_name,
            COUNT(*) AS scrap_jobs,
            SUM(CASE WHEN j.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
            SUM(CASE WHEN j.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_jobs,
            COALESCE(SUM(j.measured_grams_used), 0) AS scrap_grams,
            COALESCE(SUM(j.scrap_cost), 0) AS scrap_cost
     FROM correlated_print_jobs j
     LEFT JOIN printers pr ON pr.id = j.printer_id
     ${whereSql}
     GROUP BY j.printer_id, COALESCE(NULLIF(j.printer_name, ''), pr.name, j.printer_id, 'Unassigned Printer')
     ORDER BY scrap_cost DESC, scrap_grams DESC, scrap_jobs DESC`,
    params
  );

  const [topFileRows] = await pool.query(
    `SELECT j.filename,
            COUNT(*) AS scrap_jobs,
            SUM(CASE WHEN j.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
            SUM(CASE WHEN j.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_jobs,
            COALESCE(SUM(j.measured_grams_used), 0) AS scrap_grams,
            COALESCE(SUM(j.scrap_cost), 0) AS scrap_cost
     FROM correlated_print_jobs j
     ${whereSql}
     GROUP BY j.filename
     ORDER BY scrap_grams DESC, scrap_cost DESC, scrap_jobs DESC
     LIMIT 20`,
    params
  );

  res.json({
    days,
    totals: {
      scrap_jobs: Number(tot?.scrap_jobs || 0),
      failed_jobs: Number(tot?.failed_jobs || 0),
      cancelled_jobs: Number(tot?.cancelled_jobs || 0),
      scrap_grams: +Number(tot?.scrap_grams || 0).toFixed(2),
      scrap_cost: +Number(tot?.scrap_cost || 0).toFixed(4)
    },
    by_printer: byPrinterRows.map(r => ({
      printer_id: r.printer_id ?? null,
      printer_name: r.printer_name,
      scrap_jobs: Number(r.scrap_jobs || 0),
      failed_jobs: Number(r.failed_jobs || 0),
      cancelled_jobs: Number(r.cancelled_jobs || 0),
      scrap_grams: +Number(r.scrap_grams || 0).toFixed(2),
      scrap_cost: +Number(r.scrap_cost || 0).toFixed(4)
    })),
    top_wasted_files: topFileRows.map(r => ({
      filename: r.filename,
      scrap_jobs: Number(r.scrap_jobs || 0),
      failed_jobs: Number(r.failed_jobs || 0),
      cancelled_jobs: Number(r.cancelled_jobs || 0),
      scrap_grams: +Number(r.scrap_grams || 0).toFixed(2),
      scrap_cost: +Number(r.scrap_cost || 0).toFixed(4)
    }))
  });
}));

router.get('/api/jobs/poller-status', (_req, res) => {
  res.json({ ok: true, poller: getJobPollerStatus() });
});

router.get('/api/jobs/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid job id');
  const [[row]] = await pool.query(
    `SELECT j.*, pr.name AS resolved_printer_name
     FROM correlated_print_jobs j
     LEFT JOIN printers pr ON pr.id = j.printer_id
     WHERE j.id = ?`,
    [id]
  );
  if (!row) throw httpError(404, 'print job not found');
  const [hydrated] = await hydrateJobsWithSpools(pool, [row]);
  res.json({ ok: true, job: hydrated });
}));

/**
 * Edit historical print job details and/or tag exact filament spool(s) from inventory.
 * Never mutates spools.remaining_weight_g (scale telemetry remains authoritative).
 * Optionally updates spools.purchase_price/cost_per_gram only when update_spool_prices=true.
 */
router.patch('/api/jobs/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid job id');

  const b = req.body || {};
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[job]] = await conn.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [id]);
    if (!job) throw httpError(404, 'print job not found');

    const fields = [];
    const params = [];

    if (b.filename !== undefined) {
      const fn = extractBasename(b.filename);
      if (!fn) throw httpError(400, 'filename cannot be empty');
      fields.push('filename = ?');
      params.push(fn);
    }

    if (b.status !== undefined) {
      const validDbStatuses = ['printing', 'completed', 'failed', 'cancelled', 'interrupted'];
      const stRaw = String(b.status || '').trim().toLowerCase();
      const st = stRaw === 'started' ? 'printing' : stRaw;
      if (!validDbStatuses.includes(st)) {
        throw httpError(400, `Invalid status. Expected one of: ${validDbStatuses.join(', ')}`);
      }
      fields.push('status = ?');
      params.push(st);
    }

    if (b.printer_id !== undefined || b.printer_name !== undefined) {
      const resolved = await resolvePrinterIdentity(conn, b.printer_id ?? job.printer_id, b.printer_name ?? null);
      fields.push('printer_id = ?', 'printer_name = ?');
      params.push(resolved.printerId, resolved.printerName);
    }

    if (b.slicer_estimated_g !== undefined) {
      const est = b.slicer_estimated_g === null || b.slicer_estimated_g === '' ? null : Number(b.slicer_estimated_g);
      if (est !== null && (!Number.isFinite(est) || est < 0)) throw httpError(400, 'slicer_estimated_g must be >= 0');
      fields.push('slicer_estimated_g = ?');
      params.push(est === null ? null : +est.toFixed(2));
    }

    if (b.duration_sec !== undefined) {
      const dur = b.duration_sec === null || b.duration_sec === '' ? null : Math.round(Number(b.duration_sec));
      if (dur !== null && (!Number.isFinite(dur) || dur < 0)) throw httpError(400, 'duration_sec must be >= 0');
      fields.push('duration_sec = ?');
      params.push(dur);
    }

    if (b.notes !== undefined) {
      const notes = b.notes === null ? null : String(b.notes).trim().slice(0, 500) || null;
      fields.push('notes = ?');
      params.push(notes);
    }

    if (fields.length > 0) {
      await conn.query(`UPDATE correlated_print_jobs SET ${fields.join(', ')} WHERE id = ?`, [...params, id]);
    }

    const updateSpoolPricesGlobal = Boolean(b.update_spool_prices);

    if (b.recalculate_from_events === true) {
      const [[fresh]] = await conn.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [id]);
      await correlateSingleJobFromEvents(conn, fresh, { respectManual: false });
    } else if (Array.isArray(b.spools)) {
      const normalizedLines = [];
      for (const raw of b.spools) {
        if (!raw || typeof raw !== 'object') continue;
        const grams = raw.grams_used == null || raw.grams_used === '' ? 0 : Number(raw.grams_used);
        if (!Number.isFinite(grams) || grams < 0) throw httpError(400, 'spool grams_used must be >= 0');
        const spoolId = raw.spool_id != null && raw.spool_id !== '' ? Number(raw.spool_id) : null;
        if (spoolId !== null && (!Number.isInteger(spoolId) || spoolId <= 0)) {
          throw httpError(400, 'Invalid spool_id');
        }
        const slotNum = raw.slot_number != null && raw.slot_number !== '' ? Math.trunc(Number(raw.slot_number)) : null;
        if (slotNum !== null && (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > 32)) {
          throw httpError(400, 'slot_number must be between 1 and 32');
        }

        let spRow = null;
        if (spoolId !== null) {
          const [[found]] = await conn.query(
            'SELECT id, qr_code_id, brand, material, color_name, color_hex, initial_weight_g, purchase_price, purchase_cost, cost_per_gram FROM spools WHERE id = ?',
            [spoolId]
          );
          if (!found) throw httpError(400, `Spool #${spoolId} not found in inventory`);
          spRow = found;
        }

        let cpg = 0;
        const hasExplicitCpg = raw.cost_per_gram != null && raw.cost_per_gram !== '';
        const hasExplicitPerKg = raw.cost_per_kg != null && raw.cost_per_kg !== '';
        if (hasExplicitCpg) {
          const v = Number(raw.cost_per_gram);
          if (!Number.isFinite(v) || v < 0) throw httpError(400, 'cost_per_gram must be >= 0');
          cpg = v;
        } else if (hasExplicitPerKg) {
          const v = Number(raw.cost_per_kg);
          if (!Number.isFinite(v) || v < 0) throw httpError(400, 'cost_per_kg must be >= 0');
          cpg = v / 1000;
        } else if (spRow) {
          cpg = resolveSpoolCostPerGram(spRow);
        }

        if (spRow && cpg > 0 && (updateSpoolPricesGlobal || Boolean(raw.update_spool_price))) {
          const initG = Number(spRow.initial_weight_g || 1000) || 1000;
          const newPrice = +(cpg * initG).toFixed(2);
          await conn.query(
            'UPDATE spools SET purchase_price = ?, purchase_cost = ?, cost_per_gram = ? WHERE id = ?',
            [newPrice, newPrice, +cpg.toFixed(6), spRow.id]
          );
        }

        const lineSource = ['measured', 'estimated', 'manual'].includes(String(raw.source || '').toLowerCase())
          ? String(raw.source).toLowerCase()
          : 'manual';

        if (grams <= 0 && spoolId === null) continue;
        normalizedLines.push({
          spool_id: spRow ? spRow.id : null,
          slot_number: slotNum,
          grams_used: +grams.toFixed(2),
          cost_per_gram: +cpg.toFixed(6),
          material_cost: +(grams * cpg).toFixed(4),
          source: lineSource,
          spool_label: spRow ? buildSpoolLabel(spRow) : (raw.spool_label ? String(raw.spool_label).slice(0, 180) : 'Custom Filament'),
          color_hex: spRow?.color_hex || raw.color_hex || null
        });
      }

      await replaceJobSpools(conn, id, normalizedLines);
      const nextSource = normalizedLines.length > 0 ? (normalizedLines.every(l => l.source === 'measured') ? 'measured' : (normalizedLines.every(l => l.source === 'estimated') ? 'estimated' : 'manual')) : null;
      await syncJobTotalsFromSpools(conn, id, { forceSource: nextSource });
    } else if (fields.length > 0) {
      // Status or slicer_estimated_g changed without touching spools -> keep variance/scrap consistent
      await syncJobTotalsFromSpools(conn, id);
    }

    const [[saved]] = await conn.query(
      `SELECT j.*, pr.name AS resolved_printer_name
       FROM correlated_print_jobs j
       LEFT JOIN printers pr ON pr.id = j.printer_id
       WHERE j.id = ?`,
      [id]
    );
    const [hydrated] = await hydrateJobsWithSpools(conn, [saved]);
    await conn.commit();
    res.json({ ok: true, job: hydrated });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

router.delete('/api/jobs/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'Invalid job id');
  }
  const [r] = await pool.query('DELETE FROM correlated_print_jobs WHERE id = ?', [id]);
  if (!r.affectedRows) throw httpError(404, 'print job not found');
  res.json({ ok: true, id });
}));

// ============================================================================
// Job Outcome (Good Stock -> Square POS + Partial / Full-Sheet Failure Scrap)
// ============================================================================
export function computeJobOutcomeWaste({ totalGrams, totalCost, goodUnits = 0, failedUnits = 0, fullSheetFailed = false }) {
  const g = Math.max(0, Number(totalGrams || 0));
  const c = Math.max(0, Number(totalCost || 0));
  const good = Math.max(0, Math.trunc(Number(goodUnits || 0)));
  const failed = Math.max(0, Math.trunc(Number(failedUnits || 0)));

  if (fullSheetFailed) {
    return {
      status: 'failed',
      is_scrap: 1,
      good_units: 0,
      failed_units: failed || Math.max(1, good),
      full_sheet_failed: 1,
      wasted_grams: +g.toFixed(2),
      scrap_cost: +c.toFixed(4)
    };
  }
  if (failed > 0) {
    const denom = good + failed;
    const ratio = denom > 0 ? (failed / denom) : 1;
    return {
      status: good > 0 ? 'completed' : 'failed',
      is_scrap: 1,
      good_units: good,
      failed_units: failed,
      full_sheet_failed: 0,
      wasted_grams: +(g * ratio).toFixed(2),
      scrap_cost: +(c * ratio).toFixed(4)
    };
  }
  return {
    status: 'completed',
    is_scrap: 0,
    good_units: good,
    failed_units: 0,
    full_sheet_failed: 0,
    wasted_grams: 0,
    scrap_cost: 0
  };
}

let _jobsSquareClientOverride = null;
export function _setJobsSquareClient(c) {
  const prev = _jobsSquareClientOverride;
  _jobsSquareClientOverride = c;
  return prev;
}
function getJobsSquareClient() {
  if (_jobsSquareClientOverride) return _jobsSquareClientOverride;
  if (!process.env.SQUARE_ACCESS_TOKEN) return null;
  return new SquareClient({
    token: process.env.SQUARE_ACCESS_TOKEN,
    environment: process.env.SQUARE_ENV === 'sandbox' ? SquareEnvironment.Sandbox : SquareEnvironment.Production
  });
}

router.post('/api/jobs/:id/outcome', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid job id');
  const [[job]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [id]);
  if (!job) throw httpError(404, 'Print job not found');

  const b = req.body || {};
  const fullSheetFailed = Boolean(b.full_sheet_failed);
  const goodUnits = fullSheetFailed ? 0 : Math.max(0, Math.trunc(Number(b.good_units || 0)));
  const failedUnits = Math.max(0, Math.trunc(Number(b.failed_units || 0)));
  const squareVarId = b.square_variation_id ? String(b.square_variation_id).trim().slice(0, 64) : (job.square_variation_id || null);

  const baseGrams = Number(job.measured_grams_used || 0) > 0
    ? Number(job.measured_grams_used)
    : Number(job.slicer_estimated_g || 0);
  let baseCost = Number(job.measured_material_cost || 0);
  if (!(baseCost > 0)) {
    const [[spAgg]] = await pool.query(
      'SELECT COALESCE(SUM(material_cost), 0) AS est_cost FROM correlated_print_job_spools WHERE job_id = ?',
      [id]
    );
    const linkedCost = Number(spAgg?.est_cost || 0);
    baseCost = linkedCost > 0 ? +linkedCost.toFixed(4) : Number((baseGrams * 0.02).toFixed(4));
  }

  const outcome = computeJobOutcomeWaste({
    totalGrams: baseGrams,
    totalCost: baseCost,
    goodUnits,
    failedUnits,
    fullSheetFailed
  });

  let squareSyncedQty = Number(job.square_synced_qty || 0);
  let squareSyncedAt = job.square_synced_at || null;
  let squareSyncResult = null;

  const delta = outcome.good_units - squareSyncedQty;
  if (squareVarId && delta > 0 && b.sync_square !== false) {
    const sq = getJobsSquareClient();
    if (sq && process.env.SQUARE_LOCATION_ID) {
      await sq.inventory.batchCreateChanges({
        idempotencyKey: `spoolcentral-job-${id}-var-${squareVarId}-qty-${outcome.good_units}`,
        changes: [{
          type: 'ADJUSTMENT',
          adjustment: {
            catalogObjectId: squareVarId,
            locationId: process.env.SQUARE_LOCATION_ID,
            fromState: 'NONE',
            toState: 'IN_STOCK',
            quantity: String(delta),
            occurredAt: new Date().toISOString()
          }
        }]
      });
      squareSyncedQty = outcome.good_units;
      squareSyncedAt = new Date();
      squareSyncResult = { synced: true, added: delta, total_synced: squareSyncedQty, square_variation_id: squareVarId };
    } else {
      squareSyncResult = { synced: false, reason: 'Square token or SQUARE_LOCATION_ID not configured' };
    }
  }

  await pool.query(
    `UPDATE correlated_print_jobs
     SET status = ?, is_scrap = ?, scrap_cost = ?, wasted_grams = ?,
         good_units = ?, failed_units = ?, full_sheet_failed = ?,
         square_variation_id = ?, square_synced_qty = ?, square_synced_at = ?,
         ended_at = COALESCE(ended_at, NOW())
     WHERE id = ?`,
    [
      outcome.status,
      outcome.is_scrap,
      outcome.scrap_cost,
      outcome.wasted_grams,
      outcome.good_units,
      outcome.failed_units,
      outcome.full_sheet_failed,
      squareVarId,
      squareSyncedQty,
      squareSyncedAt,
      id
    ]
  );

  const [[updated]] = await pool.query(
    `SELECT j.*, pr.name AS resolved_printer_name
     FROM correlated_print_jobs j
     LEFT JOIN printers pr ON pr.id = j.printer_id
     WHERE j.id = ?`,
    [id]
  );
  const [hydrated] = await hydrateJobsWithSpools(pool, [updated]);
  res.json({ ok: true, job: hydrated, square_sync: squareSyncResult });
}));

// ============================================================================
// Passive Printer Recent Job Poller, Slicer Metadata Fetch & Backfill Engine
// (Never mutates spool weights — scale telemetry remains source of truth!)
// ============================================================================

const FILAMENT_DENSITY_G_CM3 = {
  PLA: 1.24, 'PLA+': 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07,
  TPU: 1.21, PC: 1.20, PA: 1.14, NYLON: 1.14, PVA: 1.23, HIPS: 1.04
};

function mmToGrams(mm, material = 'PLA', diameterMm = 1.75) {
  const len = Number(mm || 0);
  if (!(len > 0)) return null;
  const key = String(material || 'PLA').toUpperCase().split(/[\s_-]+/)[0];
  const density = FILAMENT_DENSITY_G_CM3[key] || 1.24;
  const radiusCm = (diameterMm / 2) / 10;
  const lenCm = len / 10;
  const volCm3 = Math.PI * radiusCm * radiusCm * lenCm;
  return +(volCm3 * density).toFixed(2);
}

function cm3ToGrams(cm3, material = 'PLA') {
  const vol = Number(cm3 || 0);
  if (!(vol > 0)) return null;
  const key = String(material || 'PLA').toUpperCase().split(/[\s_-]+/)[0];
  const density = FILAMENT_DENSITY_G_CM3[key] || 1.24;
  return +(vol * density).toFixed(2);
}

async function readStreamWithHeadOrTailCap(res, { mode = 'head', maxBytes = 262144, maxTotalBytes = 24 * 1024 * 1024 } = {}) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let totalRead = 0;
  try {
    if (mode === 'head') {
      while (totalRead < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        const remaining = maxBytes - totalRead;
        chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf);
        totalRead += Math.min(buf.length, remaining);
      }
      await reader.cancel().catch(() => {});
      return Buffer.concat(chunks);
    }
    // Tail rolling window (keeps last maxBytes safely without unbounded RAM growth)
    while (totalRead < maxTotalBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      totalRead += buf.length;
      while (chunks.length > 2) {
        const combinedLen = chunks.reduce((s, c) => s + c.length, 0);
        if (combinedLen - chunks[0].length >= maxBytes) chunks.shift();
        else break;
      }
    }
    const merged = Buffer.concat(chunks);
    return merged.length > maxBytes ? merged.subarray(merged.length - maxBytes) : merged;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Fetches slicer metadata (total filament grams, per-tool weights, colors, print time)
 * from a reachable printer URL using bounded HTTP Range requests so large G-code
 * files are never pulled fully into memory.
 */
async function fetchRemoteGcodeMetadata(host, remotePath, filename, headers = {}) {
  if (!host || !remotePath) return null;
  const relPath = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
  const url = `http://${host}${relPath}`;
  const isBgcode = /\.bgcode$/i.test(filename || relPath);

  try {
    const res = await fetch(url, {
      headers: {
        ...headers,
        Range: isBgcode ? 'bytes=0-65535' : 'bytes=-131072'
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;

    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
      const info = await res.json().catch(() => null);
      if (!info) return null;
      // PrusaLink PrintFileInfo JSON format
      const meta = info.meta || info['print specs'] || {};
      const directG = parseNonNegativeNumber([
        meta['filament used [g]'],
        meta.filament_used_g,
        meta['total filament used [g]'],
        info.filament_used_g
      ], 2);
      if (directG != null && directG > 0) {
        return {
          filename,
          total_filament_g: directG,
          estimated_time: meta['estimated printing time (normal mode)'] || null,
          tools: []
        };
      }
      if (Array.isArray(meta.filament) && meta.filament.length > 0) {
        const tools = [];
        meta.filament.forEach((f, idx) => {
          const wg = Number(f?.weight || 0) || mmToGrams(f?.length, f?.material);
          if (wg > 0) {
            tools.push({ tool: idx + 1, required_grams: +wg.toFixed(2), material: f?.material || 'Unknown', color_hex: null });
          }
        });
        const total = +(tools.reduce((s, t) => s + t.required_grams, 0)).toFixed(2);
        if (total > 0) return { filename, total_filament_g: total, tools };
      }
      return null;
    }

    const buf = isBgcode
      ? await readStreamWithHeadOrTailCap(res, { mode: 'head', maxBytes: 262144 })
      : await readStreamWithHeadOrTailCap(res, { mode: 'tail', maxBytes: 131072 });
    if (!buf.length) return null;
    const parsed = parseSlicerMetadata(buf, filename || relPath);
    if (parsed && (parsed.total_filament_g > 0 || parsed.tools?.length > 0)) return parsed;
    return null;
  } catch {
    return null;
  }
}

async function correlateSingleJobFromEvents(connOrPool, job, { parsedMeta = null, respectManual = true } = {}) {
  if (!job) return { action: 'skipped' };
  if (respectManual && job.grams_source === 'manual') return { action: 'skipped_manual' };

  const durSec = job.duration_sec != null && Number(job.duration_sec) > 0
    ? Number(job.duration_sec)
    : parseDurationFromFilename(job.filename);
  const endedAt = job.ended_at ? new Date(job.ended_at) : (job.started_at ? new Date(job.started_at) : new Date());
  let startedAt = job.started_at ? new Date(job.started_at) : endedAt;
  if (startedAt.getTime() >= endedAt.getTime() - 10_000 && durSec && durSec > 0) {
    startedAt = new Date(endedAt.getTime() - durSec * 1000);
  }
  const minMs = Math.min(startedAt.getTime(), endedAt.getTime());
  const maxMs = Math.max(startedAt.getTime(), endedAt.getTime());
  const windowStart = new Date(minMs - 60_000);
  const windowEnd = new Date(maxMs + 15_000);

  const printerName = job.printer_name || null;
  const { totalGrams, totalCost, spools: matchedSpools } = await sumPhysicalConsumptionInWindow(connOrPool, {
    printerId: job.printer_id || null,
    printerName,
    windowStart,
    windowEnd
  });

  const slicerEstG = parsedMeta?.total_filament_g > 0
    ? +Number(parsedMeta.total_filament_g).toFixed(2)
    : num(job.slicer_estimated_g);

  if (durSec && !job.duration_sec) {
    await connOrPool.query('UPDATE correlated_print_jobs SET duration_sec = ? WHERE id = ?', [durSec, job.id]);
  }
  if (startedAt.getTime() < endedAt.getTime() && new Date(job.started_at).getTime() >= endedAt.getTime()) {
    await connOrPool.query('UPDATE correlated_print_jobs SET started_at = ? WHERE id = ?', [startedAt, job.id]);
  }
  if (slicerEstG != null && job.slicer_estimated_g == null) {
    await connOrPool.query('UPDATE correlated_print_jobs SET slicer_estimated_g = ? WHERE id = ?', [slicerEstG, job.id]);
  }

  if (matchedSpools.length > 0 && totalGrams > 0) {
    await replaceJobSpools(connOrPool, job.id, matchedSpools);
    await syncJobTotalsFromSpools(connOrPool, job.id, { forceSource: 'measured' });
    return { action: 'matched_measured', grams: +totalGrams.toFixed(2), cost: +totalCost.toFixed(4), spools: matchedSpools.length };
  }

  if (slicerEstG != null && slicerEstG > 0) {
    const [existingSpools] = await connOrPool.query(
      'SELECT COUNT(*) AS cnt, MAX(source) AS src FROM correlated_print_job_spools WHERE job_id = ?',
      [job.id]
    );
    const curCnt = Number(existingSpools[0]?.cnt || 0);
    const curSrc = existingSpools[0]?.src || null;
    if (curCnt === 0 || curSrc === 'estimated') {
      const inferred = await inferSlotSpoolsForEstimate(connOrPool, {
        printerId: job.printer_id || null,
        totalGrams: slicerEstG,
        parsedTools: parsedMeta?.tools || null
      });
      if (inferred.length > 0) {
        await replaceJobSpools(connOrPool, job.id, inferred);
      }
      await syncJobTotalsFromSpools(connOrPool, job.id, { forceSource: 'estimated' });
      return { action: 'matched_estimated', grams: slicerEstG, spools: inferred.length };
    }
  }

  return { action: 'unchanged' };
}

async function upsertPolledJob({ printerId, printerName, source, filename, status, remoteFilePath = null, slicerEstG = null, durationSec = null, startedAt = null, endedAt = null, parsedMeta = null }) {
  const cleanFile = extractBasename(filename);
  if (!cleanFile) return { action: 'skipped' };

  const dbStatus = eventStatusToDbStatus(status);
  const effDurSec = durationSec != null && Number(durationSec) > 0
    ? Math.round(Number(durationSec))
    : parseDurationFromFilename(cleanFile);
  const effEndedAt = dbStatus === 'printing' ? null : (endedAt || new Date());
  let effStartedAt = startedAt || (effEndedAt && effDurSec ? new Date(effEndedAt.getTime() - effDurSec * 1000) : (effEndedAt || new Date()));
  if (effEndedAt && effStartedAt.getTime() > effEndedAt.getTime()) {
    effStartedAt = effDurSec ? new Date(effEndedAt.getTime() - effDurSec * 1000) : effEndedAt;
  }

  const [[existing]] = await pool.query(
    `SELECT * FROM correlated_print_jobs
     WHERE printer_id = ? AND filename = ?
     ORDER BY id DESC LIMIT 1`,
    [printerId, cleanFile]
  );

  if (existing) {
    const isExistingActive = existing.status === 'printing' || existing.status === 'started';
    const nextRemote = remoteFilePath || existing.remote_file_path;
    const nextEst = slicerEstG != null ? slicerEstG : (parsedMeta?.total_filament_g > 0 ? +Number(parsedMeta.total_filament_g).toFixed(2) : num(existing.slicer_estimated_g));
    const nextDur = effDurSec || existing.duration_sec || null;

    if (isExistingActive && dbStatus !== 'printing') {
      await pool.query(
        `UPDATE correlated_print_jobs
         SET status = ?, remote_file_path = COALESCE(?, remote_file_path),
             slicer_estimated_g = COALESCE(?, slicer_estimated_g),
             duration_sec = COALESCE(?, duration_sec),
             ended_at = COALESCE(?, NOW())
         WHERE id = ?`,
        [dbStatus, nextRemote, nextEst, nextDur, endedAt, existing.id]
      );
      const [[refreshed]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [existing.id]);
      await correlateSingleJobFromEvents(pool, refreshed, { parsedMeta });
      return { action: 'updated', id: existing.id };
    }
    if (existing.status === 'started' && dbStatus === 'printing') {
      await pool.query("UPDATE correlated_print_jobs SET status = 'printing' WHERE id = ?", [existing.id]);
    }
    if (remoteFilePath && !existing.remote_file_path) {
      await pool.query('UPDATE correlated_print_jobs SET remote_file_path = ? WHERE id = ?', [remoteFilePath, existing.id]);
    }
    if ((nextEst != null && existing.slicer_estimated_g == null) || (nextDur != null && existing.duration_sec == null)) {
      await pool.query(
        'UPDATE correlated_print_jobs SET slicer_estimated_g = COALESCE(slicer_estimated_g, ?), duration_sec = COALESCE(duration_sec, ?) WHERE id = ?',
        [nextEst, nextDur, existing.id]
      );
    }
    if (dbStatus !== 'printing' && existing.grams_source !== 'manual' && !(Number(existing.measured_grams_used || 0) > 0)) {
      const [[refreshed]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [existing.id]);
      await correlateSingleJobFromEvents(pool, refreshed, { parsedMeta });
    }
    return { action: 'unchanged', id: existing.id };
  }

  const isScrap = (dbStatus === 'failed' || dbStatus === 'cancelled') ? 1 : 0;
  const effEst = slicerEstG != null ? slicerEstG : (parsedMeta?.total_filament_g > 0 ? +Number(parsedMeta.total_filament_g).toFixed(2) : null);
  const [ins] = await pool.query(
    `INSERT INTO correlated_print_jobs
      (printer_id, printer_name, source, filename, remote_file_path, status, slicer_estimated_g, is_scrap, duration_sec, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [printerId, printerName, source, cleanFile, remoteFilePath, dbStatus, effEst, isScrap, effDurSec, effStartedAt, effEndedAt]
  );

  if (dbStatus !== 'printing') {
    const [[created]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [ins.insertId]);
    await correlateSingleJobFromEvents(pool, created, { parsedMeta });
  } else if (effEst != null && effEst > 0) {
    const inferred = await inferSlotSpoolsForEstimate(pool, {
      printerId,
      totalGrams: effEst,
      parsedTools: parsedMeta?.tools || null
    });
    if (inferred.length > 0) {
      await replaceJobSpools(pool, ins.insertId, inferred);
      await syncJobTotalsFromSpools(pool, ins.insertId, { forceSource: 'estimated' });
    }
  }
  return { action: 'inserted', id: ins.insertId };
}

/**
 * Repairs legacy rows stuck at 'started', attempts to hydrate missing slicer estimates
 * from reachable printers, and re-correlates non-manual jobs against physical weight events.
 */
export async function recalculateHistoricalJobs({ fetchRemote = false, reachablePrinterIds = null } = {}) {
  // 1. Any historical row literally stuck at 'started' (old poller bug) older than 2 hours
  //    or superseded by a newer job is marked 'completed'.
  const [stuckRows] = await pool.query(
    `SELECT id, printer_id, filename, status, remote_file_path, started_at, ended_at, duration_sec
     FROM correlated_print_jobs
     WHERE status = 'started'`
  );
  let fixedStatuses = 0;
  for (const row of stuckRows) {
    const dur = row.duration_sec || parseDurationFromFilename(row.filename) || 0;
    const refMs = new Date(row.ended_at || row.started_at).getTime();
    if (Date.now() - refMs > Math.max(2 * 3600_000, dur * 1000)) {
      await pool.query(
        "UPDATE correlated_print_jobs SET status = 'completed', ended_at = COALESCE(ended_at, started_at) WHERE id = ?",
        [row.id]
      );
      fixedStatuses++;
    }
  }

  let fetchedMeta = 0;
  let printerMap = new Map();
  const failedPrinterIds = new Set();
  const allowedIds = Array.isArray(reachablePrinterIds) ? new Set(reachablePrinterIds.map(String)) : null;
  if (fetchRemote) {
    const [printers] = await pool.query(
      `SELECT id, name, ip_address, api_type, api_key_enc
       FROM printers
       WHERE ip_address IS NOT NULL AND ip_address != '' AND COALESCE(api_type, 'prusalink') != 'none'`
    );
    printerMap = new Map(printers.map(p => [String(p.id), p]));
  }

  const [candidates] = await pool.query(
    `SELECT * FROM correlated_print_jobs
     WHERE COALESCE(grams_source, '') != 'manual'
     ORDER BY id DESC
     LIMIT 200`
  );

  let matchedMeasured = 0;
  let matchedEstimated = 0;
  for (const job of candidates) {
    let parsedMeta = null;
    const pid = job.printer_id != null ? String(job.printer_id) : null;
    if (
      fetchRemote &&
      job.slicer_estimated_g == null &&
      job.remote_file_path &&
      pid &&
      (!allowedIds || allowedIds.has(pid)) &&
      !failedPrinterIds.has(pid)
    ) {
      const p = printerMap.get(pid);
      if (p) {
        const check = validatePingTarget(p.ip_address);
        if (check.ok) {
          let apiKey = '';
          try {
            apiKey = p.api_key_enc ? decryptAtRest(p.api_key_enc) : '';
          } catch {
            failedPrinterIds.add(pid);
            apiKey = null;
          }
          if (apiKey !== null) {
            const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
            parsedMeta = await fetchRemoteGcodeMetadata(check.host, job.remote_file_path, job.filename, headers);
            if (parsedMeta?.total_filament_g > 0) {
              fetchedMeta++;
            } else {
              // Avoid stalling on repeated timeouts if printer went offline or doesn't expose file bytes
              const probeOk = await fetch(`http://${check.host}/api/v1/job`, { headers, signal: AbortSignal.timeout(1500) })
                .then(() => true)
                .catch(() => false);
              if (!probeOk) failedPrinterIds.add(pid);
            }
          }
        }
      }
    }
    const res = await correlateSingleJobFromEvents(pool, job, { parsedMeta, respectManual: true });
    if (res.action === 'matched_measured') matchedMeasured++;
    else if (res.action === 'matched_estimated') matchedEstimated++;
  }

  return { fixed_statuses: fixedStatuses, fetched_metadata: fetchedMeta, matched_measured: matchedMeasured, matched_estimated: matchedEstimated, checked: candidates.length };
}

export async function syncRecentJobsFromPrinters() {
  const [printers] = await pool.query(
    `SELECT id, name, ip_address, api_type, api_key_enc
     FROM printers
     WHERE ip_address IS NOT NULL AND ip_address != '' AND COALESCE(api_type, 'prusalink') != 'none'`
  );

  const summary = [];
  for (const p of printers) {
    const check = validatePingTarget(p.ip_address);
    if (!check.ok) {
      summary.push({ printer_id: p.id, printer_name: p.name, ok: false, error: check.error });
      continue;
    }
    const host = check.host;
    const apiType = String(p.api_type || 'prusalink').toLowerCase();

    try {
      const apiKey = p.api_key_enc ? decryptAtRest(p.api_key_enc) : '';
      const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
      let imported = 0;
      if (apiType === 'prusalink') {
        // 1. Check active/current job
        const jobRes = await fetch(`http://${host}/api/v1/job`, { headers, signal: AbortSignal.timeout(4000) });
        if (jobRes.status === 200) {
          const j = await jobRes.json().catch(() => null);
          const fn = j?.file?.display_name || j?.file?.name;
          const refPath = j?.file?.refs?.download || (j?.file?.name ? `/api/v1/files/usb/${encodeURIComponent(j.file.name)}` : null);
          const st = eventStatusToDbStatus(normalizeStatusToken(j?.state) || 'printing');
          const durSec = j?.time_printing ? Math.round(Number(j.time_printing)) : parseDurationFromFilename(fn);
          let parsedMeta = null;
          const [[existingJob]] = fn
            ? await pool.query('SELECT slicer_estimated_g FROM correlated_print_jobs WHERE printer_id = ? AND filename = ? ORDER BY id DESC LIMIT 1', [p.id, extractBasename(fn)])
            : [[]];
          if (refPath && (!existingJob || existingJob.slicer_estimated_g == null)) {
            parsedMeta = await fetchRemoteGcodeMetadata(host, refPath, fn, headers);
          }
          if (fn) {
            const r = await upsertPolledJob({
              printerId: p.id,
              printerName: p.name,
              source: 'prusalink',
              filename: fn,
              status: st,
              remoteFilePath: refPath,
              slicerEstG: parsedMeta?.total_filament_g || null,
              durationSec: durSec,
              startedAt: durSec && st === 'printing' ? new Date(Date.now() - durSec * 1000) : null,
              parsedMeta
            });
            if (r.action !== 'unchanged') imported++;
          }
        } else if (jobRes.status === 204) {
          // Printer idle -> close any open 'printing' or legacy 'started' job on this printer as completed & correlate!
          const [openRows] = await pool.query(
            "SELECT * FROM correlated_print_jobs WHERE printer_id = ? AND status IN ('printing', 'started')",
            [p.id]
          );
          for (const row of openRows) {
            await pool.query(
              "UPDATE correlated_print_jobs SET status = 'completed', ended_at = NOW() WHERE id = ?",
              [row.id]
            );
            const [[refreshed]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [row.id]);
            await correlateSingleJobFromEvents(pool, refreshed);
          }
        }

        // 2. Also list recent G-code/BGCode files on USB storage so user can link & track them!
        const filesRes = await fetch(`http://${host}/api/v1/files/usb`, { headers, signal: AbortSignal.timeout(4000) });
        if (filesRes.ok) {
          const fl = await filesRes.json().catch(() => null);
          const children = (fl?.children || [])
            .filter(c => c.type === 'PRINT_FILE' && /\.(bgcode|gcode|gco)$/i.test(c.name || ''))
            .sort((a, b) => Number(b.m_timestamp || 0) - Number(a.m_timestamp || 0))
            .slice(0, 10);
          for (const f of children) {
            const fname = f.display_name || f.name;
            const dl = f.refs?.download || `/api/v1/files/usb/${encodeURIComponent(f.name)}`;
            const endedAt = f.m_timestamp ? new Date(Number(f.m_timestamp) * 1000) : null;
            const [[existingFile]] = await pool.query(
              'SELECT slicer_estimated_g FROM correlated_print_jobs WHERE printer_id = ? AND filename = ? ORDER BY id DESC LIMIT 1',
              [p.id, extractBasename(fname)]
            );
            let parsedMeta = null;
            if (!existingFile || existingFile.slicer_estimated_g == null) {
              parsedMeta = await fetchRemoteGcodeMetadata(host, dl, fname, headers);
            }
            const r = await upsertPolledJob({
              printerId: p.id,
              printerName: p.name,
              source: 'prusalink',
              filename: fname,
              status: 'completed',
              remoteFilePath: dl,
              slicerEstG: parsedMeta?.total_filament_g || null,
              durationSec: parseDurationFromFilename(fname),
              endedAt,
              parsedMeta
            });
            if (r.action === 'inserted') imported++;
          }
        }
      } else if (apiType === 'moonraker') {
        const histRes = await fetch(`http://${host}/server/history/list?limit=15`, { headers, signal: AbortSignal.timeout(4000) });
        if (histRes.ok) {
          const data = await histRes.json().catch(() => null);
          for (const j of (data?.result?.jobs || [])) {
            const st = eventStatusToDbStatus(normalizeStatusToken(j.status) || 'completed');
            const estG = parseNonNegativeNumber([
              j.metadata?.filament_weight_total,
              j.metadata?.filament_used_g
            ], 2) ?? (j.filament_used ? mmToGrams(j.filament_used, j.metadata?.filament_type) : null);
            const r = await upsertPolledJob({
              printerId: p.id,
              printerName: p.name,
              source: 'moonraker',
              filename: j.filename,
              status: st,
              remoteFilePath: `/server/files/gcodes/${encodeURIComponent(j.filename)}`,
              slicerEstG: estG,
              durationSec: j.total_duration ? Math.round(Number(j.total_duration)) : null,
              startedAt: j.start_time ? new Date(Number(j.start_time) * 1000) : null,
              endedAt: j.end_time ? new Date(Number(j.end_time) * 1000) : null
            });
            if (r.action !== 'unchanged') imported++;
          }
        }
      } else if (apiType === 'octoprint') {
        const jobRes = await fetch(`http://${host}/api/job`, { headers, signal: AbortSignal.timeout(4000) });
        if (jobRes.ok) {
          const j = await jobRes.json().catch(() => null);
          const fn = j?.job?.file?.display || j?.job?.file?.name;
          if (fn) {
            const st = eventStatusToDbStatus(normalizeStatusToken(j?.state) || 'completed');
            let estG = null;
            if (j?.job?.filament && typeof j.job.filament === 'object') {
              let sum = 0;
              for (const tool of Object.values(j.job.filament)) {
                if (!tool || typeof tool !== 'object') continue;
                const g = tool.weight ? Number(tool.weight) : (tool.volume ? cm3ToGrams(tool.volume) : (tool.length ? mmToGrams(tool.length) : 0));
                if (Number.isFinite(g) && g > 0) sum += g;
              }
              if (sum > 0) estG = +sum.toFixed(2);
            }
            const r = await upsertPolledJob({
              printerId: p.id,
              printerName: p.name,
              source: 'octoprint',
              filename: fn,
              status: st,
              remoteFilePath: j?.job?.file?.path ? `/downloads/files/local/${encodeURIComponent(j.job.file.path)}` : null,
              slicerEstG: estG,
              durationSec: j?.job?.estimatedPrintTime ? Math.round(Number(j.job.estimatedPrintTime)) : parseDurationFromFilename(fn)
            });
            if (r.action !== 'unchanged') imported++;
          }
        }
      }
      summary.push({ printer_id: p.id, printer_name: p.name, api_type: apiType, ok: true, imported });
    } catch (e) {
      summary.push({ printer_id: p.id, printer_name: p.name, api_type: apiType, ok: false, error: e.message });
    }
  }
  return summary;
}

const DEFAULT_JOB_POLL_INTERVAL_MS = 60_000;
const MIN_JOB_POLL_INTERVAL_MS = 15_000;

let _activeSyncPromise = null;
let _pollerTimer = null;
let _pollerInitTimer = null;
const _pollerState = {
  enabled: false,
  interval_ms: DEFAULT_JOB_POLL_INTERVAL_MS,
  running: false,
  last_run_at: null,
  last_finished_at: null,
  last_duration_ms: null,
  last_error: null,
  last_summary: null
};

export function getJobPollerStatus() {
  return {
    ..._pollerState,
    last_summary: _pollerState.last_summary ? { ..._pollerState.last_summary } : null
  };
}

/**
 * Runs a single serialized sync + recalculate cycle across all configured printers.
 * Concurrent callers (background timer + manual UI clicks) share the in-flight promise
 * so printers are never hammered with overlapping HTTP requests.
 */
export async function runJobSyncAndRecalculateCycle({ fetchRemote = true } = {}) {
  if (_activeSyncPromise) return _activeSyncPromise;

  _pollerState.running = true;
  _pollerState.last_run_at = new Date().toISOString();
  _pollerState.last_error = null;
  const startedMs = Date.now();

  _activeSyncPromise = (async () => {
    try {
      const results = await syncRecentJobsFromPrinters();
      const reachablePrinterIds = results.filter(r => r.ok).map(r => r.printer_id);
      const recalculated = await recalculateHistoricalJobs({
        fetchRemote: fetchRemote && reachablePrinterIds.length > 0,
        reachablePrinterIds
      });
      _pollerState.last_summary = {
        printers_polled: results.length,
        printers_reachable: reachablePrinterIds.length,
        imported: results.reduce((s, r) => s + Number(r.imported || 0), 0),
        fixed_statuses: Number(recalculated.fixed_statuses || 0),
        fetched_metadata: Number(recalculated.fetched_metadata || 0),
        matched_measured: Number(recalculated.matched_measured || 0),
        matched_estimated: Number(recalculated.matched_estimated || 0)
      };
      return { results, recalculated };
    } catch (e) {
      _pollerState.last_error = e?.message || String(e);
      throw e;
    } finally {
      _pollerState.running = false;
      _pollerState.last_finished_at = new Date().toISOString();
      _pollerState.last_duration_ms = Math.max(0, Date.now() - startedMs);
      _activeSyncPromise = null;
    }
  })();

  return _activeSyncPromise;
}

router.post('/api/jobs/sync-printers', wrap(async (_req, res) => {
  const { results, recalculated } = await runJobSyncAndRecalculateCycle({ fetchRemote: true });
  res.json({ ok: true, results, recalculated, poller: getJobPollerStatus() });
}));

router.post('/api/jobs/recalculate', wrap(async (req, res) => {
  const fetchRemote = Boolean(req.body?.fetch_remote);
  const recalculated = await recalculateHistoricalJobs({ fetchRemote });
  res.json({ ok: true, recalculated });
}));

/**
 * Downloads the .gcode/.bgcode file directly from the printer (if reachable),
 * auto-parses its slot colors/materials, and links it as a Square Print Recipe!
 */
router.post('/api/jobs/:id/link-recipe', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const [[job]] = await pool.query('SELECT * FROM correlated_print_jobs WHERE id = ?', [id]);
  if (!job) throw httpError(404, 'Print job not found');

  const b = req.body || {};
  let storagePath = null;
  let parsedMeta = null;
  let downloaded = false;

  if (job.printer_id && job.remote_file_path) {
    const [[printer]] = await pool.query('SELECT ip_address, api_type, api_key_enc FROM printers WHERE id = ?', [job.printer_id]);
    if (printer?.ip_address) {
      const check = validatePingTarget(printer.ip_address);
      if (check.ok) {
        try {
          const apiKey = printer.api_key_enc ? decryptAtRest(printer.api_key_enc) : '';
          const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
          const relPath = job.remote_file_path.startsWith('http')
            ? job.remote_file_path
            : `http://${check.host}${job.remote_file_path.startsWith('/') ? '' : '/'}${job.remote_file_path}`;
          const dlRes = await fetch(relPath, { headers, signal: AbortSignal.timeout(15_000) });
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            if (buf.length > 0 && buf.length <= 64 * 1024 * 1024) {
              fs.mkdirSync(GCODE_STORAGE_DIR, { recursive: true });
              const safeName = `${Date.now()}-${job.filename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 140)}`;
              storagePath = path.join(GCODE_STORAGE_DIR, safeName);
              fs.writeFileSync(storagePath, buf);
              downloaded = true;
              parsedMeta = parseSlicerMetadata(buf, job.filename);
            }
          }
        } catch (e) {
          console.warn('[jobs] G-code download skipped:', e.message);
        }
      }
    }
  }

  const reqSlots = parsedMeta ? buildRequiredSlotsFromParsed(parsedMeta) : [];
  const name = String(b.name || b.square_item_name || job.filename.replace(/\.(bgcode|gcode|gco)$/i, '')).trim().slice(0, 160);
  const estGrams = parsedMeta?.total_filament_g || job.slicer_estimated_g || (job.measured_grams_used > 0 ? job.measured_grams_used : null);

  const [ins] = await pool.query(
    `INSERT INTO print_recipes
      (name, square_item_id, square_variation_id, square_item_name, low_stock_threshold, batch_yield,
       printer_id, gcode_filename, gcode_storage_path, printer_dispatch_type, required_slots_json, estimated_grams, estimated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      name,
      b.square_item_id || null,
      b.square_variation_id || null,
      b.square_item_name || null,
      Number.isFinite(Number(b.low_stock_threshold)) ? Math.max(0, Math.trunc(Number(b.low_stock_threshold))) : 3,
      Number.isFinite(Number(b.batch_yield)) ? Math.max(1, Math.trunc(Number(b.batch_yield))) : 1,
      job.printer_id || null,
      job.filename,
      storagePath,
      job.source === 'moonraker' ? 'moonraker' : 'prusalink',
      JSON.stringify(reqSlots),
      estGrams,
      parsedMeta?.estimated_time || null
    ]
  );

  res.status(201).json({
    ok: true,
    recipe_id: ins.insertId,
    downloaded_gcode: downloaded,
    parsed_slots: reqSlots.length,
    filename: job.filename
  });
}));

export function stopBackgroundJobPoller() {
  if (_pollerInitTimer) {
    clearTimeout(_pollerInitTimer);
    _pollerInitTimer = null;
  }
  if (_pollerTimer) {
    clearInterval(_pollerTimer);
    _pollerTimer = null;
  }
  _pollerState.enabled = false;
}

export function startBackgroundJobPoller(intervalMs = null) {
  stopBackgroundJobPoller();

  const envSec = Number(process.env.JOB_POLL_INTERVAL_SEC);
  const resolvedMs = intervalMs != null
    ? Number(intervalMs)
    : (Number.isFinite(envSec) && envSec >= 0 ? envSec * 1000 : DEFAULT_JOB_POLL_INTERVAL_MS);

  if (!(resolvedMs > 0)) {
    _pollerState.enabled = false;
    _pollerState.interval_ms = 0;
    return;
  }

  const effectiveMs = Math.max(MIN_JOB_POLL_INTERVAL_MS, Math.round(resolvedMs));
  _pollerState.enabled = true;
  _pollerState.interval_ms = effectiveMs;

  const runSafe = () => {
    runJobSyncAndRecalculateCycle({ fetchRemote: true }).catch(e => {
      console.warn('[job-poller] Periodic sync error:', e?.message || e);
    });
  };

  // Run an initial pass shortly after startup so fresh boots sync & recalculate immediately
  _pollerInitTimer = setTimeout(() => {
    _pollerInitTimer = null;
    runSafe();
  }, 5_000);
  _pollerInitTimer.unref();

  _pollerTimer = setInterval(runSafe, effectiveMs);
  _pollerTimer.unref();
}
