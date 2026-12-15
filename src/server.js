import express from 'express';
import QRCode from 'qrcode';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './secrets.js';
import { pool } from './db.js';
import { migrate } from './migrate.js';
import { securityHeadersMiddleware, optionalApiKeyMiddleware, createRateLimiter } from './security.js';
import { router as inventory, upsertStorageLocation } from './inventory.js';
import { router as nodesRouter, NODE_SPOOL_JOIN_SQL, decorateNode } from './nodes.js';
import { router as tareRouter, resolveEffectiveTare, computeRemainingMeters, formatTareProfileLabel, getTareProfileById } from './tare.js';
import { router as otaRouter } from './ota.js';
import { router as fleetRouter } from './fleet.js';
import { router as preflightRouter } from './preflight.js';
import { router as spoolmanRouter } from './spoolman.js';
import { router as printersRouter, loadPrintersWithSlots } from './printers.js';
import { router as analyticsRouter, computeCostPerGram, checkOfflineNodesAndNotify } from './analytics.js';
import { router as batchesRouter, hydrateBatches } from './batches.js';
import { router as logsRouter, createRequestLoggerMiddleware, jsonErrorHandler, writeLogEntry, LOG_DIR, LOG_RETENTION_DAYS } from './logger.js';
import { router as updaterRouter, startBackgroundUpdateWatcher } from './updater.js';
import { router as catalogRouter } from './catalog.js';
import { router as mqttRouter, initMqttFromConfig } from './mqtt.js';
import { router as dryingRouter, computeMoistureHealth } from './drying.js';
import { router as quotesRouter } from './quotes.js';
import { router as jobCorrelationRouter, startBackgroundJobPoller } from './job-correlation.js';
import { router as authRouter, authSessionMiddleware } from './auth.js';
import { router as recipesRouter } from './recipes.js';
import { router as motionScannerRouter } from './motion-scanner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.use(securityHeadersMiddleware);
app.use(optionalApiKeyMiddleware);
app.use(createRequestLoggerMiddleware());
const sensitiveEndpointLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Rate limit exceeded on administrative endpoint. Please wait a minute and retry.'
});
app.use([
  '/api/updater/apply-web',
  '/api/updater/sync-firmware',
  '/api/firmware/upload',
  '/api/backup/export',
  '/api/printers/ping',
  '/api/printers/test'
], sensitiveEndpointLimiter);
app.use(express.json({
  limit: '16mb',
  verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); }
}));
app.use(express.text({
  type: ['text/*', 'application/x-www-form-urlencoded'],
  limit: '1mb',
  verify: (req, res, buf) => { if (req.rawBody == null) req.rawBody = buf.toString('utf8'); }
}));
app.use(jsonErrorHandler);
app.use(express.static(path.join(__dirname, '../public')));
app.use(authSessionMiddleware);
app.use(authRouter);
app.use(inventory);
app.use(fleetRouter);
app.use(nodesRouter);
app.use(tareRouter);
app.use(otaRouter);
app.use(preflightRouter);
app.use(spoolmanRouter);
app.use(printersRouter);
app.use(analyticsRouter);
app.use(batchesRouter);
app.use(logsRouter);
app.use(updaterRouter);
app.use(catalogRouter);
app.use(mqttRouter);
app.use(dryingRouter);
app.use(quotesRouter);
app.use(jobCorrelationRouter);
app.use(recipesRouter);
app.use(motionScannerRouter);
app.use('/vendor', express.static(path.join(__dirname, '../node_modules/html5-qrcode')));

const wrap = fn => (req, res) => fn(req, res).catch(e => { if (!e.status) console.error(e); res.status(e.status || 500).json({ error: e.message }); });
// ---- Spools ----
const decorateSpool = row => {
  if (!row) return row;
  const { tp_brand, tp_material, tp_size, tp_weight, ...rest } = row;
  const effectiveTare = resolveEffectiveTare({
    spoolCustomTare: row.empty_tare_grams,
    spoolProfileWeight: tp_weight,
    spoolLegacyTare: row.empty_spool_tare_g ?? row.tare_weight_g
  });
  const rem = Number(row.remaining_weight_g || 0);
  const init = Number(row.initial_weight_g || 1000);
  const price = row.purchase_price != null ? Number(row.purchase_price) : Number(row.purchase_cost || 0);
  const cpg = row.cost_per_gram != null ? Number(row.cost_per_gram) : computeCostPerGram(price, init);
  return {
    ...rest,
    purchase_price: price > 0 ? +price.toFixed(2) : (row.purchase_price != null ? Number(row.purchase_price) : null),
    cost_per_gram: cpg,
    supplier: row.supplier || null,
    lot_batch_number: row.lot_batch_number || null,
    effective_tare_grams: effectiveTare,
    tare_profile_label: row.tare_profile_id ? formatTareProfileLabel(tp_brand, tp_material, tp_size) : null,
    remaining_percentage: init > 0 ? Math.max(0, Math.min(100, +((rem / init) * 100).toFixed(1))) : 0,
    remaining_meters: computeRemainingMeters(rem, row.material),
    estimated_gross_grams: +(rem + effectiveTare).toFixed(2),
    moisture_exposure_hours: +(Number(row.moisture_exposure_hours || 0)).toFixed(2),
    last_dried_at: row.last_dried_at || null,
    drying_count: Number(row.drying_count || 0),
    moisture_health: computeMoistureHealth(row.material, row.moisture_exposure_hours, row.last_dried_at)
  };
};

const SPOOL_TARE_SELECT = `SELECT s.*, tp.brand AS tp_brand, tp.spool_material AS tp_material,
                                  tp.spool_size_grams AS tp_size, tp.empty_weight_grams AS tp_weight
                           FROM spools s LEFT JOIN spool_tare_profiles tp ON tp.id = s.tare_profile_id`;

app.get('/api/spools', wrap(async (req, res) => {
  const [rows] = await pool.query(`${SPOOL_TARE_SELECT} ORDER BY s.id DESC`);
  res.json(rows.map(decorateSpool));
}));

app.get('/api/spools/by-qr/:qr', wrap(async (req, res) => {
  const [rows] = await pool.query(`${SPOOL_TARE_SELECT} WHERE s.qr_code_id = ?`, [req.params.qr]);
  rows.length ? res.json(decorateSpool(rows[0])) : res.status(404).json({ error: 'not registered' });
}));

app.get('/api/spools/by-nfc/:nfc', wrap(async (req, res) => {
  const clean = req.params.nfc.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  const [rows] = await pool.query(`${SPOOL_TARE_SELECT} WHERE s.nfc_uid = ? AND s.status NOT IN ('archived', 'shelved', 'empty')`, [clean]);
  rows.length ? res.json(decorateSpool(rows[0])) : res.status(404).json({ error: 'not registered' });
}));

app.post('/api/spools', wrap(async (req, res) => {
  const b = req.body;
  const initial = b.initial_weight_g ?? 1000;
  const remaining = b.remaining_weight_g ?? initial;
  const rawPrice = b.purchase_price !== undefined ? b.purchase_price : b.purchase_cost;
  const purchaseCost = rawPrice == null || rawPrice === '' ? 0 : Number(rawPrice);
  if (!Number.isFinite(purchaseCost) || purchaseCost < 0 || purchaseCost > 9999999.99)
    return res.status(400).json({ error: 'purchase_price must be between 0 and 9999999.99' });
  const purchasePrice = rawPrice == null || rawPrice === '' ? null : +purchaseCost.toFixed(2);
  const costPerGram = computeCostPerGram(purchaseCost, initial);
  const supplier = b.supplier != null && String(b.supplier).trim() ? String(b.supplier).trim().slice(0, 100) : null;
  const lotBatch = b.lot_batch_number != null && String(b.lot_batch_number).trim() ? String(b.lot_batch_number).trim().slice(0, 64) : null;
  const cleanNfc = b.nfc_uid && typeof b.nfc_uid === 'string' ? b.nfc_uid.replace(/[^a-fA-F0-9]/g, '').toUpperCase() : null;
  const tareProfileId = b.tare_profile_id != null && b.tare_profile_id !== '' ? Number(b.tare_profile_id) : null;
  let profileWeight = null;
  if (tareProfileId != null) {
    const prof = await getTareProfileById(pool, tareProfileId);
    profileWeight = Number(prof.empty_weight_grams);
  }
  const customTare = b.empty_tare_grams != null && b.empty_tare_grams !== '' ? Number(b.empty_tare_grams) : null;
  if (customTare !== null && (!Number.isFinite(customTare) || customTare <= 0 || customTare > 5000))
    return res.status(400).json({ error: 'empty_tare_grams must be a positive number' });
  const tareWeight = b.tare_weight_g ?? profileWeight ?? 210;
  const emptyTare = customTare ?? profileWeight ?? (b.empty_spool_tare_g != null ? Number(b.empty_spool_tare_g) : tareWeight);
  const lowAlert = b.low_weight_alert_g == null || b.low_weight_alert_g === '' ? null : Number(b.low_weight_alert_g);
  if (lowAlert !== null && (!Number.isFinite(lowAlert) || lowAlert < 0 || lowAlert > 99999.99))
    return res.status(400).json({ error: 'low_weight_alert_g must be between 0 and 99999.99' });
  const locObj = b.storage_location ? await upsertStorageLocation(pool, b.storage_location) : null;
  const spoolStatus = ['unopened', 'sealed', 'active', 'shelved', 'empty', 'depleted', 'archived'].includes(b.status) ? b.status : 'active';
  const [r] = await pool.query(
    `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, low_weight_alert_g, purchase_cost, purchase_price, cost_per_gram, supplier, lot_batch_number, storage_location, location_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [b.qr_code_id, cleanNfc, b.brand || 'Overture', b.material, b.color_name, b.color_hex || null, initial, remaining, tareWeight, emptyTare, tareProfileId, customTare, lowAlert, purchaseCost, purchasePrice, costPerGram || null, supplier, lotBatch, locObj ? locObj.name : null, locObj ? locObj.id : null, spoolStatus]);
  const [[row]] = await pool.query(`${SPOOL_TARE_SELECT} WHERE s.id = ?`, [r.insertId]);
  res.status(201).json(decorateSpool(row));
}));

app.patch('/api/spools/:id', wrap(async (req, res) => {
  const allowed = ['brand', 'material', 'color_name', 'color_hex', 'initial_weight_g', 'tare_weight_g', 'empty_spool_tare_g', 'tare_profile_id', 'empty_tare_grams', 'low_weight_alert_g', 'purchase_cost', 'purchase_price', 'supplier', 'lot_batch_number', 'storage_location', 'status', 'nfc_uid'];
  const sets = Object.keys(req.body).filter(k => allowed.includes(k));
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  for (const key of ['brand', 'material', 'color_name']) {
    if (sets.includes(key) && !String(req.body[key] || '').trim()) return res.status(400).json({ error: `${key} is required` });
  }
  for (const [key, max] of Object.entries({ brand: 100, material: 50, color_name: 50, supplier: 100, lot_batch_number: 64 })) {
    if (sets.includes(key) && req.body[key] != null && String(req.body[key]).trim().length > max)
      return res.status(400).json({ error: `${key} must be ${max} characters or fewer` });
  }
  if (sets.includes('color_hex') && req.body.color_hex && !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(req.body.color_hex))
    return res.status(400).json({ error: 'color_hex must be #RRGGBB or #RRGGBBAA' });
  for (const key of ['initial_weight_g', 'tare_weight_g', 'empty_spool_tare_g']) {
    if (sets.includes(key) && (!Number.isFinite(Number(req.body[key])) || Number(req.body[key]) <= 0))
      return res.status(400).json({ error: `${key} must be a positive number` });
  }
  if (sets.includes('empty_tare_grams') && req.body.empty_tare_grams !== null && req.body.empty_tare_grams !== '') {
    const v = Number(req.body.empty_tare_grams);
    if (!Number.isFinite(v) || v <= 0 || v > 5000)
      return res.status(400).json({ error: 'empty_tare_grams must be null or between 0.01 and 5000' });
  }
  let profileWeight = null;
  if (sets.includes('tare_profile_id') && req.body.tare_profile_id !== null && req.body.tare_profile_id !== '') {
    const prof = await getTareProfileById(pool, req.body.tare_profile_id);
    profileWeight = Number(prof.empty_weight_grams);
  }
  if (sets.includes('low_weight_alert_g') && req.body.low_weight_alert_g !== null && req.body.low_weight_alert_g !== '') {
    const v = Number(req.body.low_weight_alert_g);
    if (!Number.isFinite(v) || v < 0 || v > 99999.99)
      return res.status(400).json({ error: 'low_weight_alert_g must be null or between 0 and 99999.99' });
  }
  for (const pKey of ['purchase_cost', 'purchase_price']) {
    if (sets.includes(pKey) && req.body[pKey] !== null && req.body[pKey] !== '') {
      const pv = Number(req.body[pKey]);
      if (!Number.isFinite(pv) || pv < 0 || pv > 9999999.99)
        return res.status(400).json({ error: `${pKey} must be between 0 and 9999999.99` });
    }
  }
  if (sets.includes('status') && !['unopened', 'sealed', 'active', 'shelved', 'empty', 'depleted', 'archived'].includes(req.body.status))
    return res.status(400).json({ error: 'invalid status' });

  let resolvedLoc = undefined;
  if (sets.includes('storage_location')) {
    resolvedLoc = req.body.storage_location ? await upsertStorageLocation(pool, req.body.storage_location) : null;
  }

  const values = sets.map(k => {
    if (k === 'color_hex') return !req.body[k] ? null : req.body[k];
    if (k === 'tare_profile_id') return req.body[k] === null || req.body[k] === '' ? null : Number(req.body[k]);
    if (k === 'empty_tare_grams') return req.body[k] === null || req.body[k] === '' ? null : +Number(req.body[k]).toFixed(2);
    if (k === 'low_weight_alert_g') return req.body[k] === null || req.body[k] === '' ? null : +Number(req.body[k]).toFixed(2);
    if (k === 'purchase_price') return req.body[k] === null || req.body[k] === '' ? null : +Number(req.body[k]).toFixed(2);
    if (k === 'purchase_cost') return req.body[k] === null || req.body[k] === '' ? 0 : +Number(req.body[k]).toFixed(2);
    if (k === 'supplier' || k === 'lot_batch_number') return req.body[k] ? String(req.body[k]).trim() : null;
    if (k === 'storage_location') return resolvedLoc ? resolvedLoc.name : null;
    if (k === 'nfc_uid') return req.body[k] ? String(req.body[k]).replace(/[^a-fA-F0-9]/g, '').toUpperCase() : null;
    if (['brand', 'material', 'color_name'].includes(k)) return String(req.body[k]).trim();
    return req.body[k];
  });
  if (resolvedLoc !== undefined) {
    sets.push('location_id');
    values.push(resolvedLoc ? resolvedLoc.id : null);
  }

  // Keep purchase_price and purchase_cost synchronized & recalculate cost_per_gram
  if (sets.includes('purchase_price') && !sets.includes('purchase_cost')) {
    const pv = values[sets.indexOf('purchase_price')];
    sets.push('purchase_cost');
    values.push(pv ?? 0);
  } else if (sets.includes('purchase_cost') && !sets.includes('purchase_price')) {
    const pv = values[sets.indexOf('purchase_cost')];
    sets.push('purchase_price');
    values.push(pv > 0 ? pv : null);
  }
  if (sets.includes('purchase_price') || sets.includes('purchase_cost') || sets.includes('initial_weight_g')) {
    const [[curSpool]] = await pool.query('SELECT initial_weight_g, purchase_price, purchase_cost FROM spools WHERE id = ?', [req.params.id]);
    if (curSpool) {
      const nextInit = sets.includes('initial_weight_g') ? Number(values[sets.indexOf('initial_weight_g')]) : Number(curSpool.initial_weight_g || 1000);
      const nextPrice = sets.includes('purchase_price')
        ? (values[sets.indexOf('purchase_price')] ?? 0)
        : Number(curSpool.purchase_price ?? curSpool.purchase_cost ?? 0);
      const cpg = computeCostPerGram(nextPrice, nextInit);
      sets.push('cost_per_gram');
      values.push(cpg || null);
    }
  }

  // Sync legacy empty_spool_tare_g & custom override when tare profile is assigned
  if (profileWeight !== null) {
    if (!sets.includes('empty_tare_grams')) {
      sets.push('empty_tare_grams');
      values.push(null);
    }
    if (!sets.includes('empty_spool_tare_g')) {
      sets.push('empty_spool_tare_g');
      values.push(profileWeight);
    }
  } else if (sets.includes('empty_tare_grams') && req.body.empty_tare_grams != null && req.body.empty_tare_grams !== '' && !sets.includes('empty_spool_tare_g')) {
    sets.push('empty_spool_tare_g');
    values.push(+Number(req.body.empty_tare_grams).toFixed(2));
  }

  if (sets.includes('status') && req.body.status === 'empty') {
    if (!sets.includes('nfc_uid')) { sets.push('nfc_uid'); values.push(null); }
    sets.push('remaining_weight_g');
    values.push(0);
  }
  await pool.query(`UPDATE spools SET ${sets.map(k => `${k} = ?`).join(', ')} WHERE id = ?`,
    [...values, req.params.id]);
  const [[row]] = await pool.query(`${SPOOL_TARE_SELECT} WHERE s.id = ?`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'spool not found' });

  const decorated = decorateSpool(row);
  // If this spool is currently sitting on a pod, recalculate both the pod's live net weight and spool remaining weight
  if (decorated.nfc_uid && (sets.includes('tare_profile_id') || sets.includes('empty_tare_grams') || sets.includes('empty_spool_tare_g'))) {
    const [[livePod]] = await pool.query(
      `SELECT pod_id, gross_weight_g FROM pods
       WHERE current_nfc_uid = ? AND gross_weight_g IS NOT NULL AND status <> 'swap_pending'
       LIMIT 1`,
      [decorated.nfc_uid]
    );
    if (livePod) {
      const recalcNet = Math.max(0, +(Number(livePod.gross_weight_g) - decorated.effective_tare_grams).toFixed(2));
      await pool.query('UPDATE pods SET net_filament_g = ? WHERE pod_id = ?', [recalcNet, livePod.pod_id]);
      await pool.query('UPDATE spools SET remaining_weight_g = ? WHERE id = ?', [recalcNet, decorated.id]);
      decorated.remaining_weight_g = recalcNet;
      const init = Number(decorated.initial_weight_g || 1000);
      decorated.remaining_percentage = init > 0 ? Math.max(0, Math.min(100, +((recalcNet / init) * 100).toFixed(1))) : 0;
    }
  }
  res.json(decorated);
}));

// Manual override: send remaining_weight_g directly, or gross_weight_g (spool on a scale; tare is subtracted).
app.patch('/api/spools/:id/weight', wrap(async (req, res) => {
  const { remaining_weight_g, gross_weight_g } = req.body;
  const [[spool]] = await pool.query(`${SPOOL_TARE_SELECT} WHERE s.id = ?`, [req.params.id]);
  if (!spool || spool.status === 'archived') return res.status(404).json({ error: 'spool not found' });
  let remaining;
  if (remaining_weight_g != null) remaining = Number(remaining_weight_g);
  else if (gross_weight_g != null) {
    const gross = Number(gross_weight_g);
    if (!Number.isFinite(gross) || gross < 0)
      return res.status(400).json({ error: 'gross_weight_g must be a non-negative number' });
    const tare = resolveEffectiveTare({
      spoolCustomTare: spool.empty_tare_grams,
      spoolProfileWeight: spool.tp_weight,
      spoolLegacyTare: spool.empty_spool_tare_g ?? spool.tare_weight_g
    });
    remaining = Math.max(0, +(gross - tare).toFixed(2));
  } else return res.status(400).json({ error: 'remaining_weight_g or gross_weight_g required' });
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > Number(spool.initial_weight_g))
    return res.status(400).json({ error: `remaining weight must be between 0 and ${spool.initial_weight_g} g` });
  const prevRemaining = Number(spool.remaining_weight_g || 0);
  const nextStatus = remaining === 0 ? 'depleted' : (spool.status === 'shelved' ? 'shelved' : 'active');
  await pool.query(
    "UPDATE spools SET remaining_weight_g = ?, status = ? WHERE id = ?",
    [remaining, nextStatus, req.params.id]);
  const deltaG = +(prevRemaining - remaining).toFixed(2);
  if (deltaG !== 0) {
    try {
      await pool.query(
        `INSERT INTO weight_usage_events (spool_id, pod_id, printer_id, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, NULL, ?, ?, NULL, ?, ?, 'manual_adjustment')`,
        [spool.id, spool.lot_batch_number || null, deltaG, gross_weight_g != null ? Number(gross_weight_g) : null, remaining]
      );
    } catch { /* ignore if unmigrated */ }
  }
  res.json({ ok: true, remaining_weight_g: remaining });
}));

app.delete('/api/spools/:id', wrap(async (req, res) => {
  await pool.query("UPDATE spools SET status = 'archived' WHERE id = ?", [req.params.id]);
  res.json({ ok: true });
}));

// ---- Dashboard (100% weight-driven: Nodes, Printers/Slots, Active Batches, and Weight Usage Events) ----
app.get('/api/dashboard', wrap(async (req, res) => {
  const [printers, [nodeRows], [usageEvents], [activeBatchRows], [cfgRows]] = await Promise.all([
    loadPrintersWithSlots(pool),
    pool.query(`${NODE_SPOOL_JOIN_SQL} ORDER BY p.pod_id`),
    pool.query(
      `SELECT e.*, s.qr_code_id, s.brand, s.material, s.color_name,
              COALESCE(NULLIF(e.printer_label, ''), pr.name, p.printer_label) AS printer_name,
              p.bay_name AS node_bay_name
       FROM weight_usage_events e
       LEFT JOIN spools s ON s.id = e.spool_id
       LEFT JOIN printers pr ON pr.id = e.printer_id
       LEFT JOIN pods p ON p.pod_id = e.pod_id
       ORDER BY e.created_at DESC, e.id DESC LIMIT 12`
    ),
    pool.query(
      `SELECT b.*, pr.name AS printer_name
       FROM production_batches b
       LEFT JOIN printers pr ON pr.id = b.printer_id
       WHERE b.status = 'active'
       ORDER BY b.started_at DESC, b.id DESC`
    ).catch(() => [[]]),
    pool.query('SELECT temp_unit, rfid_enabled FROM pod_config WHERE id = 1').catch(() => [[]])
  ]);
  const activeBatches = await hydrateBatches(pool, activeBatchRows || []);
  const tempUnit = (cfgRows && cfgRows[0]?.temp_unit === 'C') ? 'C' : 'F';
  const rfidEnabled = cfgRows && cfgRows[0]?.rfid_enabled != null ? Boolean(Number(cfgRows[0].rfid_enabled)) : true;
  const decoratedNodes = nodeRows.map(decorateNode);
  const cleanUsageEvents = usageEvents.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null }));
  res.json({
    lowPct: Number(process.env.LOW_SPOOL_PCT || 15),
    temp_unit: tempUnit,
    rfid_enabled: rfidEnabled,
    printers,
    nodes: decoratedNodes,
    active_batches: activeBatches,
    usage_events: cleanUsageEvents
  });
}));

// ---- Weight Usage Events API ----
app.get('/api/usage-events', wrap(async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const [rows] = await pool.query(
    `SELECT e.*, s.qr_code_id, s.brand, s.material, s.color_name,
            COALESCE(NULLIF(e.printer_label, ''), pr.name, p.printer_label) AS printer_name,
            p.bay_name AS node_bay_name
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     LEFT JOIN printers pr ON pr.id = e.printer_id
     LEFT JOIN pods p ON p.pod_id = e.pod_id
     ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?`,
    [limit, offset]
  );
  res.json(rows.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null })));
}));

app.get('/api/usage-events/summary', wrap(async (req, res) => {
  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS event_count,
            COALESCE(SUM(CASE WHEN delta_g > 0 THEN delta_g ELSE 0 END), 0) AS total_consumed_g
     FROM weight_usage_events`
  );
  res.json({
    event_count: Number(summary?.event_count || 0),
    total_consumed_g: +Number(summary?.total_consumed_g || 0).toFixed(2)
  });
}));

// ---- Square POS Weight-Threshold Mappings ----
app.get('/api/mappings', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT m.*, s.qr_code_id, s.brand, s.material, s.color_name
     FROM square_mappings m
     LEFT JOIN spools s ON s.id = m.spool_id
     ORDER BY m.id DESC`
  );
  res.json(rows);
}));

app.post('/api/mappings', wrap(async (req, res) => {
  const { id, square_variation_id, quantity_produced = 1, weight_threshold_g, spool_id } = req.body || {};
  if (!square_variation_id || !String(square_variation_id).trim()) {
    return res.status(400).json({ error: 'Square variation ID is required' });
  }
  const threshold = weight_threshold_g != null && Number.isFinite(Number(weight_threshold_g)) && Number(weight_threshold_g) > 0
    ? +Number(weight_threshold_g).toFixed(2) : null;
  if (!threshold) {
    return res.status(400).json({ error: 'Positive weight_threshold_g is required' });
  }
  const spoolId = spool_id ? Number(spool_id) : null;
  const qty = Math.max(1, parseInt(quantity_produced) || 1);

  if (id) {
    await pool.query(
      `UPDATE square_mappings SET square_variation_id = ?, quantity_produced = ?, weight_threshold_g = ?, spool_id = ? WHERE id = ?`,
      [square_variation_id.trim(), qty, threshold, spoolId, id]
    );
  } else {
    await pool.query(
      `INSERT INTO square_mappings (square_variation_id, quantity_produced, weight_threshold_g, spool_id)
       VALUES (?, ?, ?, ?)`,
      [square_variation_id.trim(), qty, threshold, spoolId]
    );
  }
  res.status(201).json({ ok: true });
}));

app.delete('/api/mappings/:id', wrap(async (req, res) => {
  await pool.query('DELETE FROM square_mappings WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---- QR codes ----
app.get('/api/qr/:id.svg', wrap(async (req, res) => {
  res.type('image/svg+xml').send(await QRCode.toString(req.params.id, { type: 'svg', margin: 1 }));
}));

const port = Number(process.env.PORT || 3000);
await migrate();
app.listen(port, '0.0.0.0', () => {
  console.log(`SpoolCentral on :${port}`);
  console.log(`Smart Drybox Nodes telemetry active on POST /api/nodes/telemetry`);
  console.log(`Local OTA firmware hosting active on GET /ota/manifest.json and GET /ota/firmware.bin`);
  console.log(`Daily rotating request logs active in ${LOG_DIR} (retention: ${LOG_RETENTION_DAYS} days)`);
  writeLogEntry({ level: 'info', event: 'server_started', port, log_dir: LOG_DIR, retention_days: LOG_RETENTION_DAYS });
  // Lightweight node-offline webhook watcher (no network scanning; DB timestamp check only)
  setInterval(() => checkOfflineNodesAndNotify(5).catch(() => {}), 60000).unref();
  // Periodic GitHub release / main branch update checker (respects auto_update_web & auto_update_nodes settings)
  startBackgroundUpdateWatcher();
  // Optional Home Assistant MQTT auto-discovery client (no-op if MQTT broker URL is unset)
  initMqttFromConfig().catch(e => console.error('[mqtt] Startup init error:', e.message));
  // Passive recent print job poller for configured printers (never mutates spool weights)
  startBackgroundJobPoller();
});
