import express from 'express';
import { pool } from './db.js';
import { computeCostPerGram } from './analytics.js';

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

function formatJobRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    printer_id: row.printer_id ?? null,
    printer_name: row.printer_name ?? row.resolved_printer_name ?? null,
    source: row.source || 'generic',
    filename: row.filename,
    status: row.status,
    slicer_estimated_g: num(row.slicer_estimated_g),
    measured_grams_used: +(num(row.measured_grams_used) ?? 0).toFixed(2),
    measured_material_cost: +(num(row.measured_material_cost) ?? 0).toFixed(4),
    variance_g: num(row.variance_g),
    is_scrap: Number(row.is_scrap ? 1 : 0),
    scrap_cost: +(num(row.scrap_cost) ?? 0).toFixed(4),
    duration_sec: row.duration_sec != null ? Math.round(Number(row.duration_sec)) : null,
    started_at: row.started_at instanceof Date ? row.started_at.toISOString() : (row.started_at ?? null),
    ended_at: row.ended_at instanceof Date ? row.ended_at.toISOString() : (row.ended_at ?? null),
    notes: row.notes ?? null
  };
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
 */
async function sumPhysicalConsumptionInWindow(connOrPool, { printerId, printerName, windowStart, windowEnd }) {
  let wueRows = [];
  if (printerId) {
    const [rows] = await connOrPool.query(
      `SELECT e.delta_g, s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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
      `SELECT e.delta_g, s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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
      `SELECT e.delta_g, s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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

  let totalGrams = 0;
  let totalCost = 0;

  if (wueRows.length > 0) {
    for (const r of wueRows) {
      const g = Number(r.delta_g || 0);
      if (!(g > 0)) continue;
      totalGrams += g;
      totalCost += g * resolveSpoolCostPerGram(r);
    }
    return {
      totalGrams,
      totalCost,
      eventCount: wueRows.length,
      sourceTable: 'weight_usage_events'
    };
  }

  // Fallback to consumption_logs only when weight_usage_events returned 0 rows (no double-counting)
  let logRows = [];
  if (printerId) {
    const [rows] = await connOrPool.query(
      `SELECT cl.grams_used, cl.estimated_cost,
              s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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
      `SELECT cl.grams_used, cl.estimated_cost,
              s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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
      `SELECT cl.grams_used, cl.estimated_cost,
              s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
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

  for (const r of logRows) {
    const g = Number(r.grams_used || 0);
    if (!(g > 0)) continue;
    totalGrams += g;
    const estCost = Number(r.estimated_cost || 0);
    totalCost += estCost > 0 ? estCost : (g * resolveSpoolCostPerGram(r));
  }

  return {
    totalGrams,
    totalCost,
    eventCount: logRows.length,
    sourceTable: logRows.length ? 'consumption_logs' : 'none'
  };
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
      return res.status(201).json({ ok: true, job: formatJobRow(created) });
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

    const { totalGrams, totalCost } = await sumPhysicalConsumptionInWindow(conn, {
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
            duration_sec, started_at, ended_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          durationSec,
          startedAt,
          endedAt,
          normalized.notes
        ]
      );
      jobId = ins.insertId;
      httpStatus = 201;
    }

    const [[saved]] = await conn.query(
      `SELECT j.*, pr.name AS resolved_printer_name
       FROM correlated_print_jobs j
       LEFT JOIN printers pr ON pr.id = j.printer_id
       WHERE j.id = ?`,
      [jobId]
    );

    await conn.commit();
    res.status(httpStatus).json({ ok: true, job: formatJobRow(saved) });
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
            COALESCE(SUM(CASE WHEN j.is_scrap = 1 THEN j.measured_grams_used ELSE 0 END), 0) AS scrap_grams,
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

  res.json({
    days,
    jobs: rows.map(formatJobRow),
    summary: {
      total_jobs: totalJobs,
      completed_jobs: completedJobs,
      failed_jobs: failedJobs,
      cancelled_jobs: cancelledJobs,
      total_measured_g: totalMeasuredG,
      total_material_cost: totalMaterialCost,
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

router.delete('/api/jobs/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'Invalid job id');
  }
  const [r] = await pool.query('DELETE FROM correlated_print_jobs WHERE id = ?', [id]);
  if (!r.affectedRows) throw httpError(404, 'print job not found');
  res.json({ ok: true, id });
}));
