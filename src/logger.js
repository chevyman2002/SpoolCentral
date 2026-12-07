import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSensitivePayload } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LOG_DIR = path.resolve(process.env.LOG_DIR || path.join(__dirname, '../logs'));
export const LOG_RETENTION_DAYS = Math.max(1, Number(process.env.LOG_RETENTION_DAYS || 7));
const LOG_FILE_RE = /^(?:spoolcentral|spoolsync)-(\d{4}-\d{2}-\d{2})\.log$/;

// High-frequency UI polling GET endpoints skipped from raw request logs unless they return an error (>= 400).
const QUIET_POLL_PATHS = new Set([
  '/api/dashboard',
  '/api/nodes/discovered',
  '/api/nodes/config',
  '/api/pods/discovered',
  '/api/pods/config',
  '/api/firmware',
  '/api/ota/info',
  '/api/tare-profiles',
  '/api/logs',
  '/api/logs/files',
  '/api/updater/status'
]);

function localDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getLogFilePath(dateKey = localDateKey(), logDir = LOG_DIR) {
  return path.join(logDir, `spoolcentral-${dateKey}.log`);
}

function resolveExistingLogFilePath(dateKey = localDateKey(), logDir = LOG_DIR) {
  const primary = path.join(logDir, `spoolcentral-${dateKey}.log`);
  if (fs.existsSync(primary)) return primary;
  const legacy = path.join(logDir, `spoolsync-${dateKey}.log`);
  if (fs.existsSync(legacy)) return legacy;
  return primary;
}

function ensureLogDir(logDir = LOG_DIR) {
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
}

/**
 * Deletes daily spoolcentral-YYYY-MM-DD.log (and legacy spoolsync-YYYY-MM-DD.log) files older than retentionDays.
 */
export function pruneOldLogs(retentionDays = LOG_RETENTION_DAYS, logDir = LOG_DIR, nowDate = new Date()) {
  ensureLogDir(logDir);
  const cutoffMs = nowDate.getTime() - (Math.max(1, retentionDays) * 86400 * 1000);
  const deleted = [];
  for (const name of fs.readdirSync(logDir)) {
    const m = name.match(LOG_FILE_RE);
    if (!m) continue;
    const fileDateMs = Date.parse(`${m[1]}T23:59:59Z`);
    if (Number.isFinite(fileDateMs) && fileDateMs < cutoffMs) {
      try {
        fs.unlinkSync(path.join(logDir, name));
        deleted.push(name);
      } catch { /* ignore */ }
    }
  }
  return deleted;
}

let lastPruneDay = '';

/**
 * Appends a single structured JSONL entry to today's rotating log file.
 * Triggers automatic 7-day pruning once per calendar day.
 */
export function writeLogEntry(entry, logDir = LOG_DIR, nowDate = new Date()) {
  try {
    ensureLogDir(logDir);
    const dayKey = localDateKey(nowDate);
    if (dayKey !== lastPruneDay) {
      lastPruneDay = dayKey;
      pruneOldLogs(LOG_RETENTION_DAYS, logDir, nowDate);
    }
    const record = {
      ts: nowDate.toISOString(),
      ...entry
    };
    fs.appendFileSync(getLogFilePath(dayKey, logDir), `${JSON.stringify(record)}\n`, 'utf8');
  } catch (err) {
    console.error('[logger] write failed:', err.message);
  }
}

/**
 * Express middleware that logs inbound API & device requests with exact raw payload,
 * client IP, HTTP status, duration, and response/error summary.
 */
export function createRequestLoggerMiddleware({ logDir = LOG_DIR } = {}) {
  return (req, res, next) => {
    const reqPath = (req.originalUrl || req.url || '').split('?')[0];
    // Only log API, OTA, and label endpoints (skip static HTML/CSS/JS asset requests)
    const isApiOrDevice = reqPath.startsWith('/api/') || reqPath.startsWith('/ota/');
    if (!isApiOrDevice) return next();

    const startedAt = Date.now();
    let responsePreview = null;

    const origJson = res.json.bind(res);
    res.json = body => {
      try {
        const s = JSON.stringify(body);
        responsePreview = s.length > 1000 ? `${s.slice(0, 1000)}…` : s;
      } catch { /* ignore */ }
      return origJson(body);
    };

    const origSend = res.send.bind(res);
    res.send = body => {
      if (responsePreview === null && typeof body === 'string') {
        responsePreview = body.length > 500 ? `${body.slice(0, 500)}…` : body;
      }
      return origSend(body);
    };

    res.on('finish', () => {
      if (req._jsonErrorLogged) return;
      const status = res.statusCode;
      const isQuietPoll = req.method === 'GET' && QUIET_POLL_PATHS.has(reqPath) && status < 400;
      if (isQuietPoll) return;

      const rawIp = req.ip || req.socket?.remoteAddress || '';
      const clientIp = rawIp.replace(/^::ffff:/, '');
      const rawBodyUnredacted = typeof req.rawBody === 'string'
        ? (req.rawBody.length > 4000 ? `${req.rawBody.slice(0, 4000)}…` : req.rawBody)
        : (req.body && Object.keys(req.body).length ? JSON.stringify(req.body).slice(0, 4000) : null);
      const rawBodyStr = rawBodyUnredacted ? redactSensitivePayload(rawBodyUnredacted) : null;
      const safeResponsePreview = responsePreview ? redactSensitivePayload(responsePreview) : null;

      writeLogEntry({
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        ip: clientIp,
        method: req.method,
        url: req.originalUrl || req.url,
        status,
        ms: Date.now() - startedAt,
        content_type: req.headers['content-type'] || null,
        user_agent: req.headers['user-agent'] || null,
        raw_body: rawBodyStr,
        response: safeResponsePreview
      }, logDir);
    });

    next();
  };
}

/**
 * Express JSON parse error handler so malformed device payloads are logged visibly instead of silent 400s.
 */
export function jsonErrorHandler(err, req, res, next) {
  if (err && err.type === 'entity.parse.failed') {
    req._jsonErrorLogged = true;
    const clientIp = (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    writeLogEntry({
      level: 'warn',
      ip: clientIp,
      method: req.method,
      url: req.originalUrl || req.url,
      status: 400,
      content_type: req.headers['content-type'] || null,
      raw_body: typeof req.rawBody === 'string' ? redactSensitivePayload(req.rawBody.slice(0, 4000)) : null,
      error: `Malformed JSON: ${err.message}`
    });
    return res.status(400).json({ error: `Invalid JSON payload: ${err.message}` });
  }
  next(err);
}

// ---- Log Inspection Routes ----
export const router = express.Router();

export function listLogFiles(logDir = LOG_DIR) {
  ensureLogDir(logDir);
  return fs.readdirSync(logDir)
    .filter(name => LOG_FILE_RE.test(name))
    .map(name => {
      const m = name.match(LOG_FILE_RE);
      const stat = fs.statSync(path.join(logDir, name));
      return { date: m[1], filename: name, size_bytes: stat.size, modified_at: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function readLogEntries({ date = localDateKey(), limit = 200, filter = '', logDir = LOG_DIR } = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : localDateKey();
  const filePath = resolveExistingLogFilePath(safeDate, logDir);
  if (!fs.existsSync(filePath)) return { date: safeDate, file_exists: false, entries: [] };
  const raw = fs.readFileSync(filePath, 'utf8');
  const needle = String(filter || '').trim().toLowerCase();
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const parsed = [];
  for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i--) {
    const line = lines[i];
    if (needle && !line.toLowerCase().includes(needle)) continue;
    try {
      parsed.push(JSON.parse(line));
    } catch {
      parsed.push({ ts: null, level: 'info', raw: line });
    }
  }
  return { date: safeDate, file_exists: true, total_lines: lines.length, entries: parsed };
}

router.get('/api/logs/files', (req, res) => {
  res.json({
    log_dir: LOG_DIR,
    retention_days: LOG_RETENTION_DAYS,
    files: listLogFiles()
  });
});

router.get('/api/logs', (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 150));
  const date = req.query.date || localDateKey();
  const filter = req.query.filter || '';
  const data = readLogEntries({ date, limit, filter });
  res.json({
    log_dir: LOG_DIR,
    retention_days: LOG_RETENTION_DAYS,
    files: listLogFiles(),
    ...data
  });
});

router.get('/api/logs/download', (req, res) => {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : localDateKey();
  const filePath = resolveExistingLogFilePath(safeDate);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: `No log file found for ${safeDate}` });
  res.download(filePath, `spoolcentral-${safeDate}.log`);
});

// Prune old logs on boot & every 6 hours while running
try { pruneOldLogs(); } catch { /* ignore */ }
setInterval(() => { try { pruneOldLogs(); } catch { /* ignore */ } }, 6 * 3600 * 1000).unref();
