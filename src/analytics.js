import express from 'express';
import QRCode from 'qrcode';
import { pool } from './db.js';
import { resolveEffectiveTare } from './tare.js';
import { validateWebhookUrl } from './security.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[analytics]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const VALID_WEBHOOK_FORMATS = ['discord', 'slack', 'home_assistant', 'generic'];
export const VALID_WEBHOOK_EVENTS = ['low_filament', 'desiccant_recharge', 'node_offline'];

// ============================================================================
// Costing & Lot/Batch Mismatch Helpers
// ============================================================================
export function computeCostPerGram(purchasePrice, initialWeightG) {
  const price = Number(purchasePrice);
  const init = Number(initialWeightG);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(init) || init <= 0) return 0;
  return +(price / init).toFixed(6);
}

/**
 * Detects lot/batch mismatches among a list of slots or toolheads sharing the same
 * (brand, material, color_name) when their lot_batch_number values disagree.
 */
export function detectLotBatchMismatches(entries) {
  const groups = new Map();
  for (const item of entries || []) {
    if (!item || !item.brand || !item.material || !item.color_name) continue;
    const key = [
      String(item.brand).trim().toLowerCase(),
      String(item.material).trim().toLowerCase(),
      String(item.color_name).trim().toLowerCase()
    ].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const warnings = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const distinctLots = new Set(
      list.map(x => String(x.lot_batch_number || '').trim()).filter(Boolean)
    );
    const hasUnlabeled = list.some(x => !String(x.lot_batch_number || '').trim());
    // Flag mismatch if 2+ distinct lot numbers exist, or a labeled lot is mixed with an unlabeled spool
    if (distinctLots.size >= 2 || (distinctLots.size === 1 && hasUnlabeled)) {
      const sample = list[0];
      const details = list.map(x => `${x.slot_label || `Tool ${x.tool}`}: ${x.lot_batch_number ? x.lot_batch_number : 'No Lot'}`);
      warnings.push({
        brand: sample.brand,
        material: sample.material,
        color_name: sample.color_name,
        lots: [...distinctLots],
        slots: list.map(x => ({
          label: x.slot_label || `Tool ${x.tool}`,
          lot_batch_number: x.lot_batch_number || null,
          spool_id: x.spool_id ?? null
        })),
        message: `Lot/Batch mismatch for ${sample.brand} ${sample.color_name} ${sample.material} (${details.join(' vs ')}) — color shade or finish may vary.`
      });
    }
  }
  return warnings;
}

// ============================================================================
// CSV Serialization Helper (RFC 4180)
// ============================================================================
export function toCsv(headers, rows) {
  const cell = v => {
    if (v == null) return '';
    const s = v instanceof Date ? v.toISOString() : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.map(cell).join(','), ...rows.map(r => r.map(cell).join(','))].join('\r\n') + '\r\n';
}

// ============================================================================
// Thermal Spool Label SVG & Print HTML Generator (2"x1" and 2.25"x1.25")
// ============================================================================
export const THERMAL_LABEL_PRESETS = {
  '2x1':       { wIn: 2.0,  hIn: 1.0,  wPx: 400, hPx: 200, qrPx: 164, titlePx: 24, subPx: 18, metaPx: 15, label: '2" × 1" Thermal' },
  '2.25x1.25': { wIn: 2.25, hIn: 1.25, wPx: 450, hPx: 250, qrPx: 206, titlePx: 28, subPx: 21, metaPx: 17, label: '2.25" × 1.25" Thermal' }
};

export async function generateThermalLabelSvg(spool, deepLinkUrl, sizeKey = '2x1') {
  const preset = THERMAL_LABEL_PRESETS[sizeKey] || THERMAL_LABEL_PRESETS['2x1'];
  const qrDataUri = await QRCode.toDataURL(deepLinkUrl, {
    width: preset.qrPx,
    margin: 1,
    errorCorrectionLevel: 'M'
  });

  const tareG = Number(spool.effective_tare_grams ?? spool.empty_tare_grams ?? spool.empty_spool_tare_g ?? 200);
  const textX = preset.qrPx + 24;
  const maxChars = sizeKey === '2.25x1.25' ? 19 : 17;
  const clip = s => {
    const str = String(s || '');
    return str.length > maxChars ? `${str.slice(0, maxChars - 1)}…` : str;
  };
  const qrY = Math.round((preset.hPx - preset.qrPx) / 2);
  const swatchHex = /^#[0-9a-f]{6}/i.test(String(spool.color_hex || '')) ? spool.color_hex.slice(0, 7) : '#333333';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${preset.wIn}in" height="${preset.hIn}in" viewBox="0 0 ${preset.wPx} ${preset.hPx}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="4" y="4" width="${preset.wPx - 8}" height="${preset.hPx - 8}" rx="8" fill="none" stroke="#111111" stroke-width="2"/>
  <image x="14" y="${qrY}" width="${preset.qrPx}" height="${preset.qrPx}" href="${qrDataUri}"/>
  <text x="${textX}" y="${Math.round(preset.hPx * 0.22)}" font-family="Arial,Helvetica,sans-serif" font-size="${preset.titlePx}" font-weight="700" fill="#000000">${esc(clip(spool.brand))}</text>
  <text x="${textX}" y="${Math.round(preset.hPx * 0.40)}" font-family="Arial,Helvetica,sans-serif" font-size="${preset.subPx}" font-weight="700" fill="#111111">${esc(clip(spool.material))}</text>
  <circle cx="${textX + 7}" cy="${Math.round(preset.hPx * 0.54) - 5}" r="6" fill="${esc(swatchHex)}" stroke="#111111" stroke-width="1"/>
  <text x="${textX + 18}" y="${Math.round(preset.hPx * 0.54)}" font-family="Arial,Helvetica,sans-serif" font-size="${preset.subPx}" fill="#111111">${esc(clip(spool.color_name))}</text>
  <text x="${textX}" y="${Math.round(preset.hPx * 0.72)}" font-family="Arial,Helvetica,sans-serif" font-size="${preset.metaPx}" font-weight="700" fill="#000000">Tare: ${tareG.toFixed(0)} g${spool.lot_batch_number ? ` · Lot ${esc(clip(spool.lot_batch_number))}` : ''}</text>
  <text x="${textX}" y="${Math.round(preset.hPx * 0.88)}" font-family="monospace" font-size="${preset.metaPx}" font-weight="700" fill="#333333">${esc(spool.qr_code_id)}</text>
</svg>`;
}

// ============================================================================
// Outbound Webhook Formatter & Dispatcher (Discord / Slack / Home Assistant)
// ============================================================================
export function formatWebhookPayload(format, eventType, data = {}) {
  const ts = new Date().toISOString();
  const nodeLabel = data.bay_name || data.node_id || 'Node';
  const nodeId = data.node_id || null;
  const titleMap = {
    low_filament: `⚠️ Low Filament Alert: ${nodeLabel}`,
    desiccant_recharge: `💧 Recharge Desiccant Needed: ${nodeLabel}`,
    node_offline: `🔴 Node Offline: ${nodeLabel}`,
    test: `✅ SpoolCentral Webhook Test`
  };
  const title = titleMap[eventType] || `SpoolCentral Alert: ${eventType}`;
  const summary = data.message || (
    eventType === 'low_filament'
      ? `${data.brand || ''} ${data.color_name || ''} ${data.material || ''} has ${data.net_filament_grams ?? '--'}g left (threshold ${data.effective_alert_g ?? '--'}g).`.trim()
      : eventType === 'desiccant_recharge'
        ? `Sustained humidity ${data.humidity_pct ?? '--'}% RH exceeded ${data.effective_max_rh_threshold ?? 20}% threshold for >30m.`
        : eventType === 'node_offline'
          ? `No telemetry received from ${nodeLabel} since ${data.last_seen || 'unknown'}.`
          : 'SpoolCentral outbound webhook connectivity verified.'
  );

  if (format === 'discord') {
    const colorMap = { low_filament: 0xE8A04A, desiccant_recharge: 0xD32F2F, node_offline: 0x8E24AA, test: 0x2F8F4E };
    const fields = [];
    if (nodeId) fields.push({ name: 'Node', value: `${data.bay_name || nodeId} (${nodeId})`, inline: true });
    if (data.net_filament_grams != null) fields.push({ name: 'Net Filament', value: `${Number(data.net_filament_grams).toFixed(1)} g`, inline: true });
    if (data.humidity_pct != null) fields.push({ name: 'Humidity', value: `${Number(data.humidity_pct).toFixed(1)}% RH`, inline: true });
    return {
      username: 'SpoolCentral',
      embeds: [{ title, description: summary, color: colorMap[eventType] || 0x0B6E5F, fields, timestamp: ts }]
    };
  }

  if (format === 'slack') {
    const fields = [];
    if (nodeId) fields.push({ type: 'mrkdwn', text: `*Node:*\n${data.bay_name || nodeId}` });
    if (data.net_filament_grams != null) fields.push({ type: 'mrkdwn', text: `*Net Filament:*\n${Number(data.net_filament_grams).toFixed(1)} g` });
    if (data.humidity_pct != null) fields.push({ type: 'mrkdwn', text: `*Humidity:*\n${Number(data.humidity_pct).toFixed(1)}% RH` });
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150) } },
      { type: 'section', text: { type: 'mrkdwn', text: summary } }
    ];
    if (fields.length) blocks.push({ type: 'section', fields });
    return { text: `${title} — ${summary}`, blocks };
  }

  if (format === 'home_assistant') {
    return {
      event: 'spoolcentral_alert',
      event_type: eventType,
      title,
      message: summary,
      timestamp: ts,
      ...data
    };
  }

  return {
    source: 'spoolcentral',
    event_type: eventType,
    title,
    message: summary,
    timestamp: ts,
    data
  };
}

export async function dispatchWebhookEvent(eventType, data, { fetchImpl = globalThis.fetch, connOrPool = pool } = {}) {
  let hooks = [];
  try {
    const [rows] = await connOrPool.query('SELECT * FROM webhook_endpoints WHERE enabled = 1');
    hooks = rows;
  } catch {
    return [];
  }

  const results = [];
  for (const hook of hooks) {
    const allowedEvents = String(hook.events || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    if (eventType !== 'test' && !allowedEvents.includes(eventType)) continue;

    const payload = formatWebhookPayload(hook.format, eventType, data);
    let statusCode = 0;
    let ok = false;
    let errMsg = null;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 4000);
      const r = await fetchImpl(hook.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'SpoolCentral-Webhook/1.0' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(t);
      statusCode = r.status;
      ok = r.ok;
    } catch (e) {
      errMsg = e.message;
    }

    try {
      await connOrPool.query(
        'UPDATE webhook_endpoints SET last_triggered_at = NOW(), last_status_code = ? WHERE id = ?',
        [statusCode || null, hook.id]
      );
    } catch { /* ignore */ }
    results.push({ id: hook.id, name: hook.name, format: hook.format, ok, status_code: statusCode, error: errMsg });
  }
  return results;
}

/**
 * Checks for nodes that have gone offline (> offlineMinutes without telemetry) and dispatches
 * 'node_offline' webhooks once per outage until the node comes back online.
 */
export async function checkOfflineNodesAndNotify(offlineMinutes = 5, { fetchImpl = globalThis.fetch } = {}) {
  let stale = [];
  try {
    const [rows] = await pool.query(
      `SELECT pod_id, bay_name, zone_name,
              LEAST(COALESCE(last_seen_at, last_seen), last_seen) AS last_seen,
              offline_alerted_at
       FROM pods
       WHERE COALESCE(last_seen_at, last_seen) IS NOT NULL
         AND LEAST(COALESCE(last_seen_at, last_seen), last_seen) < DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (offline_alerted_at IS NULL OR offline_alerted_at < LEAST(COALESCE(last_seen_at, last_seen), last_seen))`,
      [Math.max(1, Number(offlineMinutes) || 5)]
    );
    stale = rows;
  } catch {
    return [];
  }

  const dispatched = [];
  for (const node of stale) {
    await pool.query('UPDATE pods SET offline_alerted_at = NOW() WHERE pod_id = ?', [node.pod_id]);
    const res = await dispatchWebhookEvent('node_offline', {
      node_id: node.pod_id,
      bay_name: node.bay_name,
      zone_name: node.zone_name,
      last_seen: node.last_seen instanceof Date ? node.last_seen.toISOString() : String(node.last_seen)
    }, { fetchImpl });
    dispatched.push({ node_id: node.pod_id, webhooks: res });
  }
  return dispatched;
}

// ============================================================================
// Routes: Analytics & Consumption Ledger
// ============================================================================
router.get('/api/analytics/consumption', wrap(async (req, res) => {
  const tf = String(req.query.timeframe || '30d').toLowerCase();
  const daysMap = { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '365d': 365 };
  const days = daysMap[tf] || null;
  const where = [];
  const params = [];

  if (days) {
    where.push('cl.ended_at >= DATE_SUB(NOW(), INTERVAL ? DAY)');
    params.push(days);
  }
  if (req.query.printer_id) {
    where.push('cl.printer_id = ?');
    params.push(String(req.query.printer_id));
  }
  if (req.query.spool_id) {
    where.push('cl.spool_id = ?');
    params.push(Number(req.query.spool_id));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS event_count,
            COALESCE(SUM(cl.grams_used), 0) AS total_grams,
            COALESCE(SUM(cl.estimated_cost), 0) AS total_cost
     FROM consumption_logs cl ${whereSql}`,
    params
  );

  const [bySpool] = await pool.query(
    `SELECT cl.spool_id, s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
            s.lot_batch_number, s.supplier, s.purchase_price, s.cost_per_gram,
            COUNT(*) AS event_count,
            ROUND(SUM(cl.grams_used), 2) AS total_grams,
            ROUND(SUM(cl.estimated_cost), 4) AS total_cost
     FROM consumption_logs cl
     JOIN spools s ON s.id = cl.spool_id
     ${whereSql}
     GROUP BY cl.spool_id
     ORDER BY total_grams DESC`,
    params
  );

  const [byPrinter] = await pool.query(
    `SELECT COALESCE(cl.printer_id, 'unassigned') AS printer_id,
            COALESCE(pr.name, IF(cl.printer_id IS NULL, 'Unassigned / Node Only', cl.printer_id)) AS printer_name,
            COUNT(*) AS event_count,
            ROUND(SUM(cl.grams_used), 2) AS total_grams,
            ROUND(SUM(cl.estimated_cost), 4) AS total_cost
     FROM consumption_logs cl
     LEFT JOIN printers pr ON pr.id = cl.printer_id
     ${whereSql}
     GROUP BY COALESCE(cl.printer_id, 'unassigned'), printer_name
     ORDER BY total_grams DESC`,
    params
  );

  const [byDay] = await pool.query(
    `SELECT DATE_FORMAT(cl.ended_at, '%Y-%m-%d') AS day,
            COUNT(*) AS event_count,
            ROUND(SUM(cl.grams_used), 2) AS total_grams,
            ROUND(SUM(cl.estimated_cost), 4) AS total_cost
     FROM consumption_logs cl
     ${whereSql}
     GROUP BY DATE_FORMAT(cl.ended_at, '%Y-%m-%d')
     ORDER BY day DESC
     LIMIT 90`,
    params
  );

  const [logs] = await pool.query(
    `SELECT cl.*, s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex, s.lot_batch_number,
            pr.name AS printer_name, p.bay_name AS node_bay_name
     FROM consumption_logs cl
     JOIN spools s ON s.id = cl.spool_id
     LEFT JOIN printers pr ON pr.id = cl.printer_id
     LEFT JOIN pods p ON p.pod_id = cl.pod_id
     ${whereSql}
     ORDER BY cl.ended_at DESC, cl.id DESC
     LIMIT 200`,
    params
  );

  const cleanLogs = logs.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null }));
  const totalGrams = +Number(summary?.total_grams || 0).toFixed(2);
  const totalCost = +Number(summary?.total_cost || 0).toFixed(4);
  res.json({
    timeframe: tf,
    summary: {
      event_count: Number(summary?.event_count || 0),
      total_grams: totalGrams,
      total_cost: totalCost,
      avg_cost_per_gram: totalGrams > 0 ? +(totalCost / totalGrams).toFixed(6) : 0
    },
    by_spool: bySpool,
    by_printer: byPrinter,
    by_day: byDay,
    logs: cleanLogs
  });
}));

// ============================================================================
// Routes: Environmental Trends (Drybox Temperature & Humidity History)
// ============================================================================
router.get('/api/analytics/environment', wrap(async (req, res) => {
  const tf = String(req.query.timeframe || '7d').toLowerCase();
  const hoursMap = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30, '90d': 24 * 90, '365d': 24 * 365 };
  const hours = hoursMap[tf] || null;
  const nodeFilter = req.query.node_id ? String(req.query.node_id).trim() : null;
  const maxPoints = Math.max(20, Math.min(240, Number(req.query.max_points || 120) || 120));

  const [nodeRows] = await pool.query(
    `SELECT pod_id, bay_name, zone_name, humidity_pct, temp_c, max_rh_threshold, desiccant_alert, rh_24h_trend
     FROM pods
     ORDER BY bay_name, pod_id`
  );
  const nodeMap = new Map(nodeRows.map(n => [n.pod_id, n]));

  const where = [];
  const params = [];
  if (hours) {
    where.push('r.recorded_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)');
    params.push(hours);
  }
  if (nodeFilter && nodeFilter !== 'all') {
    where.push('r.pod_id = ?');
    params.push(nodeFilter);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [rows] = await pool.query(
    `SELECT r.pod_id, r.humidity_pct, r.temp_c, r.recorded_at
     FROM pod_env_readings r
     INNER JOIN pods p ON p.pod_id = r.pod_id
     ${whereSql}
     ORDER BY r.pod_id ASC, r.recorded_at ASC`,
    params
  );

  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.pod_id)) grouped.set(r.pod_id, []);
    grouped.get(r.pod_id).push(r);
  }

  const series = [];
  let totalReadings = 0;

  for (const [nodeId, list] of grouped.entries()) {
    const meta = nodeMap.get(nodeId) || {};
    const maxRhThresh = Number(meta.max_rh_threshold ?? 20);
    let rhSum = 0, rhMin = Infinity, rhMax = -Infinity, rhCnt = 0, aboveCnt = 0;
    let tSum = 0, tMin = Infinity, tMax = -Infinity, tCnt = 0;

    for (const r of list) {
      if (r.humidity_pct != null) {
        const h = Number(r.humidity_pct);
        if (Number.isFinite(h)) {
          rhSum += h; rhCnt++;
          if (h < rhMin) rhMin = h;
          if (h > rhMax) rhMax = h;
          if (h > maxRhThresh) aboveCnt++;
        }
      }
      if (r.temp_c != null) {
        const t = Number(r.temp_c);
        if (Number.isFinite(t)) {
          tSum += t; tCnt++;
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
    }
    totalReadings += list.length;

    // Evenly bucket/downsample readings to keep SVG charts crisp & fast
    let points = [];
    if (list.length <= maxPoints) {
      points = list.map(r => ({
        ts: r.recorded_at instanceof Date ? r.recorded_at.toISOString() : String(r.recorded_at),
        humidity_pct: r.humidity_pct != null ? +Number(r.humidity_pct).toFixed(1) : null,
        temp_c: r.temp_c != null ? +Number(r.temp_c).toFixed(1) : null
      }));
    } else {
      const bucketSize = list.length / maxPoints;
      for (let i = 0; i < maxPoints; i++) {
        const start = Math.floor(i * bucketSize);
        const end = Math.min(list.length, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
        let bh = 0, bhc = 0, bt = 0, btc = 0;
        for (let j = start; j < end; j++) {
          if (list[j].humidity_pct != null) { bh += Number(list[j].humidity_pct); bhc++; }
          if (list[j].temp_c != null) { bt += Number(list[j].temp_c); btc++; }
        }
        const mid = list[Math.floor((start + end - 1) / 2)];
        points.push({
          ts: mid.recorded_at instanceof Date ? mid.recorded_at.toISOString() : String(mid.recorded_at),
          humidity_pct: bhc ? +(bh / bhc).toFixed(1) : null,
          temp_c: btc ? +(bt / btc).toFixed(1) : null
        });
      }
    }

    const last = list[list.length - 1];
    series.push({
      node_id: nodeId,
      bay_name: meta.bay_name || nodeId,
      zone_name: meta.zone_name || null,
      max_rh_threshold: +maxRhThresh.toFixed(1),
      desiccant_alert: Boolean(meta.desiccant_alert),
      rh_24h_trend: meta.rh_24h_trend != null ? +Number(meta.rh_24h_trend).toFixed(2) : null,
      reading_count: list.length,
      current_rh: meta.humidity_pct != null ? +Number(meta.humidity_pct).toFixed(1) : (last?.humidity_pct != null ? +Number(last.humidity_pct).toFixed(1) : null),
      avg_rh: rhCnt ? +(rhSum / rhCnt).toFixed(1) : null,
      min_rh: rhCnt ? +rhMin.toFixed(1) : null,
      max_rh: rhCnt ? +rhMax.toFixed(1) : null,
      pct_time_above_threshold: rhCnt ? +((aboveCnt / rhCnt) * 100).toFixed(1) : 0,
      current_temp_c: meta.temp_c != null ? +Number(meta.temp_c).toFixed(1) : (last?.temp_c != null ? +Number(last.temp_c).toFixed(1) : null),
      avg_temp_c: tCnt ? +(tSum / tCnt).toFixed(1) : null,
      min_temp_c: tCnt ? +tMin.toFixed(1) : null,
      max_temp_c: tCnt ? +tMax.toFixed(1) : null,
      points
    });
  }

  res.json({
    timeframe: tf,
    hours,
    count: totalReadings,
    total_readings: totalReadings,
    nodes: nodeRows.map(n => ({ node_id: n.pod_id, bay_name: n.bay_name || n.pod_id, zone_name: n.zone_name || null })),
    series,
    summary: {
      node_count: series.length,
      total_readings: totalReadings
    }
  });
}));

// ============================================================================
// Routes: Printable Thermal Spool Label (2"x1" & 2.25"x1.25", SVG / Print HTML)
// ============================================================================
router.get('/api/spools/:id/label', wrap(async (req, res) => {
  const [[row]] = await pool.query(
    `SELECT s.*, tp.empty_weight_grams AS tp_weight
     FROM spools s
     LEFT JOIN spool_tare_profiles tp ON tp.id = s.tare_profile_id
     WHERE s.id = ?`,
    [req.params.id]
  );
  if (!row) throw httpError(404, 'spool not found');

  const sizeKey = THERMAL_LABEL_PRESETS[req.query.size] ? String(req.query.size) : '2x1';
  const preset = THERMAL_LABEL_PRESETS[sizeKey];
  const effectiveTare = resolveEffectiveTare({
    spoolCustomTare: row.empty_tare_grams,
    spoolProfileWeight: row.tp_weight,
    spoolLegacyTare: row.empty_spool_tare_g ?? row.tare_weight_g
  });
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const deepLink = `${baseUrl}/?spool=${encodeURIComponent(row.qr_code_id)}`;

  const svg = await generateThermalLabelSvg({ ...row, effective_tare_grams: effectiveTare }, deepLink, sizeKey);
  const format = String(req.query.format || 'html').toLowerCase();

  if (format === 'svg') {
    res.set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Disposition': `inline; filename="${row.qr_code_id}-${sizeKey}.svg"`,
      'Cache-Control': 'no-cache'
    });
    return res.send(svg);
  }

  const autoPrint = req.query.autoprint === '1' ? '<script>window.onload=()=>window.print();</script>' : '';
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Spool Label ${esc(row.qr_code_id)} (${esc(sizeKey)})</title>
<style>
  @page { size: ${preset.wIn}in ${preset.hIn}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #e8e8e6; font-family: system-ui, sans-serif; }
  .toolbar { padding: 10px 16px; background: #1c2226; color: #fff; display: flex; gap: 10px; align-items: center; }
  .toolbar button, .toolbar a { padding: 7px 12px; border-radius: 6px; border: 1px solid #4cc3ae; background: #0b6e5f; color: #fff; text-decoration: none; cursor: pointer; font: inherit; font-size: .88rem; }
  .toolbar a.alt { background: transparent; color: #4cc3ae; }
  .stage { display: flex; justify-content: center; padding: 24px; }
  .label-wrap { width: ${preset.wIn}in; height: ${preset.hIn}in; background: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.2); }
  .label-wrap svg { display: block; width: 100%; height: 100%; }
  @media print { .toolbar { display: none; } .stage { padding: 0; } .label-wrap { box-shadow: none; } body { background: #fff; } }
</style></head><body>
  <div class="toolbar">
    <b>${esc(row.qr_code_id)} · ${esc(preset.label)}</b>
    <button onclick="window.print()">🖨️ Print / Save PDF</button>
    <a class="alt" href="/api/spools/${row.id}/label?size=${encodeURIComponent(sizeKey)}&format=svg" download="${esc(row.qr_code_id)}-${esc(sizeKey)}.svg">⬇️ Download SVG</a>
    <a class="alt" href="/api/spools/${row.id}/label?size=${sizeKey === '2x1' ? '2.25x1.25' : '2x1'}">Switch to ${sizeKey === '2x1' ? '2.25"×1.25"' : '2"×1"'}</a>
  </div>
  <div class="stage"><div class="label-wrap">${svg}</div></div>
  ${autoPrint}
</body></html>`);
}));

// ============================================================================
// Routes: CSV Exports (Inventory & Consumption Ledger)
// ============================================================================
router.get('/api/export/inventory.csv', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT s.*, tp.empty_weight_grams AS tp_weight,
            CONCAT(tp.brand, ' ', tp.spool_material, ' (', tp.spool_size_grams, 'g)') AS tare_profile_label
     FROM spools s
     LEFT JOIN spool_tare_profiles tp ON tp.id = s.tare_profile_id
     ORDER BY s.id DESC`
  );
  const headers = [
    'id', 'qr_code_id', 'nfc_uid', 'brand', 'material', 'color_name', 'color_hex', 'status',
    'initial_weight_g', 'remaining_weight_g', 'empty_tare_grams', 'tare_profile',
    'purchase_price', 'cost_per_gram', 'supplier', 'lot_batch_number', 'created_at'
  ];
  const csvRows = rows.map(r => {
    const tare = resolveEffectiveTare({
      spoolCustomTare: r.empty_tare_grams,
      spoolProfileWeight: r.tp_weight,
      spoolLegacyTare: r.empty_spool_tare_g ?? r.tare_weight_g
    });
    const price = r.purchase_price != null ? Number(r.purchase_price) : Number(r.purchase_cost || 0);
    const cpg = r.cost_per_gram != null ? Number(r.cost_per_gram) : computeCostPerGram(price, r.initial_weight_g);
    return [
      r.id, r.qr_code_id, r.nfc_uid || '', r.brand, r.material, r.color_name, r.color_hex || '', r.status,
      r.initial_weight_g, r.remaining_weight_g, tare, r.tare_profile_label || '',
      price.toFixed(2), cpg.toFixed(6), r.supplier || '', r.lot_batch_number || '', r.created_at
    ];
  });
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="spoolcentral-inventory.csv"'
  });
  res.send(toCsv(headers, csvRows));
}));

router.get('/api/export/consumption.csv', wrap(async (req, res) => {
  const tf = String(req.query.timeframe || 'all').toLowerCase();
  const daysMap = { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '365d': 365 };
  const days = daysMap[tf] || null;
  const whereSql = days ? 'WHERE cl.ended_at >= DATE_SUB(NOW(), INTERVAL ? DAY)' : '';
  const params = days ? [days] : [];

  const [rows] = await pool.query(
    `SELECT cl.*, s.qr_code_id, s.brand, s.material, s.color_name, s.lot_batch_number,
            pr.name AS printer_name
     FROM consumption_logs cl
     JOIN spools s ON s.id = cl.spool_id
     LEFT JOIN printers pr ON pr.id = cl.printer_id
     ${whereSql}
     ORDER BY cl.ended_at DESC, cl.id DESC`,
    params
  );

  const headers = [
    'id', 'started_at', 'ended_at', 'spool_id', 'spool_qr_code', 'brand', 'material',
    'color_name', 'lot_batch_number', 'node_id', 'printer_id', 'printer_name',
    'grams_used', 'estimated_cost', 'notes'
  ];
  const csvRows = rows.map(r => [
    r.id, r.started_at, r.ended_at, r.spool_id, r.qr_code_id, r.brand, r.material,
    r.color_name, r.lot_batch_number || '', r.pod_id || '', r.printer_id || '', r.printer_name || '',
    Number(r.grams_used).toFixed(2), Number(r.estimated_cost).toFixed(4), r.notes || ''
  ]);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="spoolcentral-consumption.csv"'
  });
  res.send(toCsv(headers, csvRows));
}));

// ============================================================================
// Routes: Outbound Webhooks CRUD & Test
// ============================================================================
function normalizeEvents(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const cleaned = [...new Set(
    arr
      .map(s => String(s).trim().toLowerCase())
      .filter(e => VALID_WEBHOOK_EVENTS.includes(e))
  )];
  return cleaned.length ? cleaned.join(',') : VALID_WEBHOOK_EVENTS.join(',');
}

router.get('/api/webhooks', wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM webhook_endpoints ORDER BY id DESC');
  res.json(rows.map(r => ({
    ...r,
    enabled: Boolean(r.enabled),
    events_list: String(r.events || '').split(',').filter(Boolean)
  })));
}));

router.post('/api/webhooks', wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const url = String(b.url || '').trim();
  const format = String(b.format || 'generic').trim().toLowerCase();
  if (!name) throw httpError(400, 'Webhook name is required');
  const urlCheck = validateWebhookUrl(url);
  if (!urlCheck.ok) throw httpError(400, urlCheck.error);
  if (!VALID_WEBHOOK_FORMATS.includes(format)) {
    throw httpError(400, `format must be one of: ${VALID_WEBHOOK_FORMATS.join(', ')}`);
  }
  const events = normalizeEvents(b.events);
  const enabled = b.enabled === false ? 0 : 1;

  const [ins] = await pool.query(
    'INSERT INTO webhook_endpoints (name, url, format, events, enabled) VALUES (?, ?, ?, ?, ?)',
    [name.slice(0, 100), url.slice(0, 512), format, events, enabled]
  );
  const [[created]] = await pool.query('SELECT * FROM webhook_endpoints WHERE id = ?', [ins.insertId]);
  res.status(201).json({ ...created, enabled: Boolean(created.enabled), events_list: created.events.split(',') });
}));

router.patch('/api/webhooks/:id', wrap(async (req, res) => {
  const [[existing]] = await pool.query('SELECT * FROM webhook_endpoints WHERE id = ?', [req.params.id]);
  if (!existing) throw httpError(404, 'webhook not found');
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 100) : existing.name;
  const url = b.url !== undefined ? String(b.url).trim().slice(0, 512) : existing.url;
  const format = b.format !== undefined ? String(b.format).trim().toLowerCase() : existing.format;
  const events = b.events !== undefined ? normalizeEvents(b.events) : existing.events;
  const enabled = b.enabled !== undefined ? (b.enabled ? 1 : 0) : existing.enabled;

  if (!name) throw httpError(400, 'Valid webhook name is required');
  const urlCheck = validateWebhookUrl(url);
  if (!urlCheck.ok) throw httpError(400, urlCheck.error);
  if (!VALID_WEBHOOK_FORMATS.includes(format)) throw httpError(400, 'Invalid webhook format');

  await pool.query(
    'UPDATE webhook_endpoints SET name = ?, url = ?, format = ?, events = ?, enabled = ? WHERE id = ?',
    [name, url, format, events, enabled, req.params.id]
  );
  const [[updated]] = await pool.query('SELECT * FROM webhook_endpoints WHERE id = ?', [req.params.id]);
  res.json({ ...updated, enabled: Boolean(updated.enabled), events_list: updated.events.split(',') });
}));

router.delete('/api/webhooks/:id', wrap(async (req, res) => {
  await pool.query('DELETE FROM webhook_endpoints WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

router.post('/api/webhooks/:id/test', wrap(async (req, res) => {
  const [[hook]] = await pool.query('SELECT * FROM webhook_endpoints WHERE id = ?', [req.params.id]);
  if (!hook) throw httpError(404, 'webhook not found');
  const payload = formatWebhookPayload(hook.format, 'test', {
    node_id: 'node-test',
    bay_name: 'SpoolCentral Test Bay',
    net_filament_grams: 42.5,
    humidity_pct: 18.2,
    message: 'Test alert from SpoolCentral webhook configuration.'
  });
  let statusCode = 0;
  let ok = false;
  let error = null;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 4000);
    const r = await fetch(hook.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SpoolCentral-Webhook/1.0' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(t);
    statusCode = r.status;
    ok = r.ok;
  } catch (e) {
    error = e.message;
  }
  await pool.query('UPDATE webhook_endpoints SET last_triggered_at = NOW(), last_status_code = ? WHERE id = ?', [statusCode || null, hook.id]);
  res.json({ ok, status_code: statusCode, error, payload });
}));

router.post('/api/webhooks/check-offline', wrap(async (req, res) => {
  const mins = Number(req.body?.offline_minutes ?? req.query.offline_minutes ?? 5);
  const dispatched = await checkOfflineNodesAndNotify(mins);
  res.json({ ok: true, offline_minutes: mins, alerted_nodes: dispatched });
}));

// ============================================================================
// Routes: Reorder / Low-Stock Watchlist (with 30-Day Burn-Rate ETA)
// ============================================================================
router.get('/api/analytics/reorder-list', wrap(async (req, res) => {
  const thresholdG = Math.max(0, Number(req.query.threshold_g ?? 500) || 500);
  const daysWindow = Math.max(7, Math.min(365, Number(req.query.days ?? 30) || 30));

  const [spoolRows] = await pool.query(
    `SELECT brand, material, color_name, color_hex, status, remaining_weight_g,
            purchase_price, purchase_cost, supplier
     FROM spools
     WHERE status NOT IN ('archived')`
  );
  let bulkRows = [];
  try {
    const [br] = await pool.query(
      `SELECT brand, material, color_name, color_hex, quantity_on_hand, initial_weight_g,
              cost_per_spool, supplier
       FROM bulk_stock
       WHERE quantity_on_hand > 0`
    );
    bulkRows = br;
  } catch { /* unmigrated fallback */ }

  let usageRows = [];
  try {
    const [ur] = await pool.query(
      `SELECT s.brand, s.material, s.color_name, COALESCE(SUM(l.grams_used), 0) AS used_g
       FROM consumption_logs l
       JOIN spools s ON s.id = l.spool_id
       WHERE l.ended_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
       GROUP BY s.brand, s.material, s.color_name`,
      [daysWindow]
    );
    usageRows = ur;
  } catch { /* unmigrated fallback */ }

  const keyOf = (b, m, c) => `${String(b || '').trim().toLowerCase()}|${String(m || '').trim().toLowerCase()}|${String(c || '').trim().toLowerCase()}`;
  const groups = new Map();
  const ensure = (brand, material, color_name, color_hex) => {
    const k = keyOf(brand, material, color_name);
    if (!groups.has(k)) {
      groups.set(k, {
        brand: brand || 'Unknown',
        material: material || 'PLA',
        color_name: color_name || 'Unknown',
        color_hex: color_hex || null,
        active_spools: 0,
        shelved_spools: 0,
        sealed_spools: 0,
        total_grams_on_hand: 0,
        used_window_g: 0,
        daily_burn_g: 0,
        est_days_remaining: null,
        last_price: null,
        supplier: null
      });
    }
    const g = groups.get(k);
    if (!g.color_hex && color_hex) g.color_hex = color_hex;
    return g;
  };

  for (const s of spoolRows) {
    const g = ensure(s.brand, s.material, s.color_name, s.color_hex);
    const rem = Math.max(0, Number(s.remaining_weight_g || 0));
    if (s.status === 'active') { g.active_spools++; g.total_grams_on_hand += rem; }
    else if (s.status === 'shelved') { g.shelved_spools++; g.total_grams_on_hand += rem; }
    else if (s.status === 'sealed' || s.status === 'unopened') { g.sealed_spools++; g.total_grams_on_hand += rem; }
    const price = s.purchase_price != null ? Number(s.purchase_price) : Number(s.purchase_cost || 0);
    if (price > 0) g.last_price = +price.toFixed(2);
    if (s.supplier) g.supplier = s.supplier;
  }

  for (const b of bulkRows) {
    const g = ensure(b.brand, b.material, b.color_name, b.color_hex);
    const qty = Math.max(0, Number(b.quantity_on_hand || 0));
    g.sealed_spools += qty;
    g.total_grams_on_hand += qty * Number(b.initial_weight_g || 1000);
    if (b.cost_per_spool != null && Number(b.cost_per_spool) > 0) g.last_price = +Number(b.cost_per_spool).toFixed(2);
    if (b.supplier && !g.supplier) g.supplier = b.supplier;
  }

  for (const u of usageRows) {
    const k = keyOf(u.brand, u.material, u.color_name);
    const g = groups.get(k);
    if (g) g.used_window_g = +Number(u.used_g || 0).toFixed(1);
  }

  const all = [...groups.values()].map(g => {
    const total = +g.total_grams_on_hand.toFixed(1);
    const daily = +(g.used_window_g / daysWindow).toFixed(2);
    const daysLeft = daily > 0 ? Math.round(total / daily) : null;
    const needsReorder = total <= thresholdG || (daysLeft !== null && daysLeft <= 14);
    return {
      ...g,
      total_grams_on_hand: total,
      daily_burn_g: daily,
      est_days_remaining: daysLeft,
      needs_reorder: needsReorder
    };
  }).sort((a, b) => Number(b.needs_reorder) - Number(a.needs_reorder) || a.total_grams_on_hand - b.total_grams_on_hand);

  res.json({
    threshold_g: thresholdG,
    days_window: daysWindow,
    reorder_count: all.filter(i => i.needs_reorder).length,
    items: all
  });
}));

// ============================================================================
// Routes: 1-Click Full JSON Database Backup Export (Read-Only)
// ============================================================================
router.get('/api/backup/export', wrap(async (req, res) => {
  const safeSelect = async sql => {
    try { const [rows] = await pool.query(sql); return rows; } catch { return []; }
  };
  const [
    spools, bulk_stock, storage_locations, printers, rawPrinterSlots,
    rawNodes, spool_tare_profiles, production_batches, square_mappings,
    webhook_endpoints, rawNodeConfig
  ] = await Promise.all([
    safeSelect('SELECT * FROM spools ORDER BY id'),
    safeSelect('SELECT * FROM bulk_stock ORDER BY id'),
    safeSelect('SELECT * FROM storage_locations ORDER BY id'),
    safeSelect('SELECT * FROM printers ORDER BY id'),
    safeSelect('SELECT * FROM printer_slots ORDER BY printer_id, slot_number'),
    safeSelect('SELECT * FROM pods ORDER BY pod_id'),
    safeSelect('SELECT * FROM spool_tare_profiles ORDER BY id'),
    safeSelect('SELECT * FROM production_batches ORDER BY id'),
    safeSelect('SELECT * FROM square_mappings ORDER BY id'),
    safeSelect('SELECT * FROM webhook_endpoints ORDER BY id'),
    safeSelect('SELECT * FROM pod_config ORDER BY id')
  ]);

  const nodes = rawNodes.map(({ pod_id, master_pod_id, ...rest }) => ({
    node_id: pod_id,
    hub_node_id: master_pod_id ?? null,
    ...rest
  }));
  const node_config = rawNodeConfig.map(({ auto_update_pods, ...rest }) => ({
    ...rest,
    auto_update_nodes: Boolean(Number(auto_update_pods ?? 0))
  }));
  const printer_slots = rawPrinterSlots.map(({ assigned_pod_id, ...rest }) => ({
    ...rest,
    assigned_node_id: assigned_pod_id ?? null
  }));

  const stamp = new Date().toISOString().slice(0, 10);
  res.set({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="spoolcentral-backup-${stamp}.json"`,
    'Cache-Control': 'no-cache'
  });
  res.send(JSON.stringify({
    exported_at: new Date().toISOString(),
    app: 'SpoolCentral',
    schema_version: 1,
    counts: {
      spools: spools.length,
      bulk_stock: bulk_stock.length,
      storage_locations: storage_locations.length,
      printers: printers.length,
      nodes: nodes.length,
      tare_profiles: spool_tare_profiles.length,
      batches: production_batches.length
    },
    data: {
      node_config,
      spool_tare_profiles,
      storage_locations,
      printers,
      printer_slots,
      nodes,
      spools,
      bulk_stock,
      production_batches,
      square_mappings,
      webhook_endpoints
    }
  }, null, 2));
}));
