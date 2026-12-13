import express from 'express';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { pool } from './db.js';
import { resolveEffectiveTare, computeNetAndPercentage } from './tare.js';
import { normalizeMaterialFamily } from './preflight.js';
import { detectLotBatchMismatches } from './analytics.js';
import { validatePingTarget } from './security.js';
import { encryptAtRest } from './auth.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[printers]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

const slug = v => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48);
const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

const COLOR_NAME_HEX = {
  black: '#1A1A1A', white: '#F5F5F5', red: '#D32F2F', blue: '#1E66D0',
  green: '#2E9E4F', yellow: '#F2C600', orange: '#F28A1A', pink: '#F06FA8',
  purple: '#7B3FB5', grey: '#8A8F94', gray: '#8A8F94', silver: '#B8BCC0',
  gold: '#C9A227', brown: '#7A4A2B', teal: '#14958F', cyan: '#1FB5D6',
  maroon: '#7A1C1C', clear: '#DFEEF0', natural: '#E8DCC0', transparent: '#DFEEF0'
};

export function resolveColorHex(hex, colorName) {
  if (typeof hex === 'string') {
    const clean = hex.trim().replace(/^#/, '').toUpperCase();
    if (/^[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(clean)) return `#${clean.slice(0, 6)}`;
  }
  const lower = String(colorName || '').toLowerCase();
  for (const [k, v] of Object.entries(COLOR_NAME_HEX)) {
    if (lower.includes(k)) return v;
  }
  return null;
}

export function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(clean)) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

/**
 * Perceptually weighted (redmean) RGB distance between two hex colors.
 * Returns 0 for identical colors up to ~765 for black vs white; null if either color is unknown.
 */
export function colorDistanceRgb(hexA, hexB) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return null;
  const rMean = (a.r + b.r) / 2;
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  const dist = Math.sqrt((2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db);
  return +dist.toFixed(1);
}

/**
 * Ranks candidate replacement spools/pods against a low-filament slot.
 * Prioritizes exact material + brand matches and closest perceptual RGB/Hex color distance.
 */
export function rankReplacementMatches(target, candidates) {
  const targetBrand = String(target.brand || '').trim().toLowerCase();
  const targetMat = String(target.material || '').trim().toLowerCase();
  const targetMatFam = normalizeMaterialFamily(target.material);
  const targetHex = resolveColorHex(target.color_hex, target.color_name);
  const targetColorName = String(target.color_name || '').trim().toLowerCase();

  const scored = [];
  for (const c of candidates) {
    const cBrand = String(c.brand || '').trim().toLowerCase();
    const cMat = String(c.material || '').trim().toLowerCase();
    const cMatFam = normalizeMaterialFamily(c.material);
    const exactMaterial = Boolean(targetMat && cMat === targetMat);
    const familyMaterial = Boolean(targetMatFam && cMatFam && cMatFam === targetMatFam);
    if (!exactMaterial && !familyMaterial) continue;

    const exactBrand = Boolean(targetBrand && cBrand === targetBrand);
    const cHex = resolveColorHex(c.color_hex, c.color_name);
    const dist = (targetHex && cHex) ? colorDistanceRgb(targetHex, cHex) : null;
    const sameColorName = Boolean(targetColorName && String(c.color_name || '').trim().toLowerCase() === targetColorName);

    const effectiveDist = dist != null ? dist : (sameColorName ? 0 : 400);
    const colorSimilarityPct = Math.max(0, Math.min(100, +(100 - (effectiveDist / 765) * 100).toFixed(1)));

    // Tier: 0 = exact brand + exact material, 1 = exact material (diff brand), 2 = same material family
    const tier = (exactMaterial && exactBrand) ? 0 : exactMaterial ? 1 : 2;
    const sourceRank = c.source === 'node' ? 0 : c.source === 'shelf_spool' ? 1 : 2;

    scored.push({
      ...c,
      color_hex: cHex || c.color_hex || null,
      exact_brand: exactBrand,
      exact_material: exactMaterial,
      exact_brand_material: exactBrand && exactMaterial,
      color_distance: dist != null ? dist : effectiveDist,
      color_similarity_pct: colorSimilarityPct,
      match_tier: tier,
      _sourceRank: sourceRank
    });
  }

  scored.sort((a, b) =>
    a.match_tier - b.match_tier ||
    a.color_distance - b.color_distance ||
    a._sourceRank - b._sourceRank ||
    (Number(b.net_filament_grams || 0) - Number(a.net_filament_grams || 0))
  );

  return scored.map(({ _sourceRank, ...rest }) => rest);
}

/**
 * Ensures printer_slots rows 1..slotCount exist (and trims excess slots > slotCount).
 */
export async function syncPrinterSlotRows(connOrPool, printerId, slotCount, labelPrefix = 'Tool') {
  const count = Math.max(1, Math.min(32, Math.round(Number(slotCount) || 1)));
  for (let n = 1; n <= count; n++) {
    await connOrPool.query(
      'INSERT IGNORE INTO printer_slots (printer_id, slot_number, label) VALUES (?, ?, ?)',
      [printerId, n, `${labelPrefix} ${n}`]
    );
  }
  await connOrPool.query('DELETE FROM printer_slots WHERE printer_id = ? AND slot_number > ?', [printerId, count]);
}

/**
 * Loads all printers (or a single printer) with hydrated slot assignments,
 * pulling live net_filament_grams from linked pods or spools.
 */
export async function loadPrintersWithSlots(connOrPool = pool, printerId = null) {
  const whereP = printerId ? 'WHERE id = ?' : '';
  const params = printerId ? [printerId] : [];
  const [printers] = await connOrPool.query(
    `SELECT id, name, model, slot_count, ip_address, api_type, api_key_enc, notes, low_filament_threshold_g
     FROM printers ${whereP} ORDER BY name`,
    params
  );
  if (!printers.length) return [];

  const pIds = printers.map(p => p.id);
  const [slotRows] = await connOrPool.query(
    `SELECT ps.id, ps.printer_id, ps.slot_number, ps.label, ps.assigned_spool_id, ps.assigned_pod_id, ps.updated_at,
            -- Directly linked pod
            p.bay_name AS pod_bay_name, p.zone_name AS pod_zone_name, p.gross_weight_g AS pod_gross_g,
            p.net_filament_g AS pod_net_g, p.humidity_pct AS pod_humidity_pct, p.temp_c AS pod_temp_c,
            p.status AS pod_status, p.desiccant_alert AS pod_desiccant_alert, p.current_nfc_uid AS pod_nfc_uid,
            p.empty_tare_grams AS pod_empty_tare_grams, ptp.empty_weight_grams AS pod_tp_weight,
            -- Active spool sitting on the directly linked pod
            pod_s.id AS pod_spool_id, pod_s.qr_code_id AS pod_qr, pod_s.brand AS pod_brand,
            pod_s.material AS pod_material, pod_s.color_name AS pod_color_name, pod_s.color_hex AS pod_color_hex,
            pod_s.initial_weight_g AS pod_initial_g, pod_s.remaining_weight_g AS pod_remaining_g,
            pod_s.lot_batch_number AS pod_lot_batch, pod_s.supplier AS pod_supplier,
            pod_s.empty_spool_tare_g AS pod_legacy_tare, pod_s.empty_tare_grams AS pod_s_custom_tare,
            pod_stp.empty_weight_grams AS pod_s_tp_weight,
            -- Directly assigned spool (when no pod linked, or fallback)
            s.id AS direct_spool_id, s.qr_code_id AS direct_qr, s.nfc_uid AS direct_nfc, s.brand AS direct_brand,
            s.material AS direct_material, s.color_name AS direct_color_name, s.color_hex AS direct_color_hex,
            s.initial_weight_g AS direct_initial_g, s.remaining_weight_g AS direct_remaining_g,
            s.lot_batch_number AS direct_lot_batch, s.supplier AS direct_supplier,
            s.empty_spool_tare_g AS direct_legacy_tare, s.empty_tare_grams AS direct_custom_tare,
            s_tp.empty_weight_grams AS direct_tp_weight,
            -- Live pod holding the directly assigned spool (if sitting in a drybox)
            sp_pod.pod_id AS spool_live_pod_id, sp_pod.bay_name AS spool_live_bay,
            sp_pod.gross_weight_g AS spool_live_gross, sp_pod.status AS spool_live_pod_status,
            sp_pod.humidity_pct AS spool_live_rh, sp_pod.desiccant_alert AS spool_live_desiccant
     FROM printer_slots ps
     LEFT JOIN pods p ON p.pod_id = ps.assigned_pod_id
     LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
     LEFT JOIN spools pod_s ON pod_s.nfc_uid = p.current_nfc_uid AND p.current_nfc_uid IS NOT NULL AND pod_s.status NOT IN ('archived', 'shelved', 'empty')
     LEFT JOIN spool_tare_profiles pod_stp ON pod_stp.id = pod_s.tare_profile_id
     LEFT JOIN spools s ON s.id = ps.assigned_spool_id
     LEFT JOIN spool_tare_profiles s_tp ON s_tp.id = s.tare_profile_id
     LEFT JOIN pods sp_pod ON sp_pod.current_nfc_uid = s.nfc_uid AND s.nfc_uid IS NOT NULL AND s.status NOT IN ('archived', 'shelved', 'empty')
     WHERE ps.printer_id IN (${pIds.map(() => '?').join(',')})
     ORDER BY ps.printer_id, ps.slot_number`,
    pIds
  );

  const slotsByPrinter = new Map();
  for (const r of slotRows) {
    const printer = printers.find(x => x.id === r.printer_id);
    const lowThreshold = num(printer?.low_filament_threshold_g) ?? 50;

    // Resolve authoritative spool & live net weight: linked pod's active spool > direct spool
    const usePodSpool = Boolean(r.assigned_pod_id && r.pod_spool_id);
    const hasDirectSpool = Boolean(r.direct_spool_id);
    const hasSpool = usePodSpool || hasDirectSpool;

    const spoolId = usePodSpool ? r.pod_spool_id : (hasDirectSpool ? r.direct_spool_id : null);
    const qrCodeId = usePodSpool ? r.pod_qr : (hasDirectSpool ? r.direct_qr : null);
    const brand = usePodSpool ? r.pod_brand : (hasDirectSpool ? r.direct_brand : null);
    const material = usePodSpool ? r.pod_material : (hasDirectSpool ? r.direct_material : null);
    const colorName = usePodSpool ? r.pod_color_name : (hasDirectSpool ? r.direct_color_name : null);
    const colorHex = usePodSpool ? r.pod_color_hex : (hasDirectSpool ? r.direct_color_hex : null);
    const initialG = usePodSpool ? (num(r.pod_initial_g) || 1000) : (hasDirectSpool ? (num(r.direct_initial_g) || 1000) : null);

    let netGrams = null;
    let remainingPct = null;
    let liveSource = null;

    if (usePodSpool) {
      const effTare = resolveEffectiveTare({
        spoolCustomTare: r.pod_s_custom_tare,
        spoolProfileWeight: r.pod_s_tp_weight,
        spoolLegacyTare: r.pod_legacy_tare,
        nodeCustomTare: r.pod_empty_tare_grams,
        nodeProfileWeight: r.pod_tp_weight
      });
      if (r.pod_gross_g != null && r.pod_status !== 'swap_pending') {
        const calc = computeNetAndPercentage(r.pod_gross_g, effTare, initialG);
        netGrams = calc.net_filament_grams;
        remainingPct = calc.remaining_percentage;
        liveSource = 'node_scale';
      } else {
        netGrams = num(r.pod_net_g) ?? num(r.pod_remaining_g);
        remainingPct = (netGrams != null && initialG) ? Math.max(0, Math.min(100, +((netGrams / initialG) * 100).toFixed(1))) : null;
        liveSource = 'node_spool';
      }
    } else if (hasDirectSpool) {
      const effTare = resolveEffectiveTare({
        spoolCustomTare: r.direct_custom_tare,
        spoolProfileWeight: r.direct_tp_weight,
        spoolLegacyTare: r.direct_legacy_tare
      });
      if (r.spool_live_pod_id && r.spool_live_gross != null && r.spool_live_pod_status !== 'swap_pending') {
        const calc = computeNetAndPercentage(r.spool_live_gross, effTare, initialG);
        netGrams = calc.net_filament_grams;
        remainingPct = calc.remaining_percentage;
        liveSource = 'node_scale';
      } else {
        netGrams = num(r.direct_remaining_g);
        remainingPct = (netGrams != null && initialG) ? Math.max(0, Math.min(100, +((netGrams / initialG) * 100).toFixed(1))) : null;
        liveSource = 'spool_db';
      }
    }

    const activeNodeId = r.assigned_pod_id || r.spool_live_pod_id || null;
    const activeNodeBay = r.assigned_pod_id ? r.pod_bay_name : (r.spool_live_bay || null);
    const activeRh = r.assigned_pod_id ? num(r.pod_humidity_pct) : num(r.spool_live_rh);
    const activeDesiccant = r.assigned_pod_id ? Boolean(r.pod_desiccant_alert) : Boolean(r.spool_live_desiccant);
    const lowFilament = Boolean(hasSpool && netGrams != null && lowThreshold > 0 && netGrams <= lowThreshold);

    const hydrated = {
      id: r.id,
      printer_id: r.printer_id,
      slot_number: r.slot_number,
      label: r.label,
      assigned_spool_id: r.assigned_spool_id ?? null,
      assigned_node_id: r.assigned_pod_id ?? null,
      spool_id: spoolId,
      qr_code_id: qrCodeId,
      brand,
      material,
      color_name: colorName,
      color_hex: resolveColorHex(colorHex, colorName),
      lot_batch_number: usePodSpool ? (r.pod_lot_batch || null) : (hasDirectSpool ? (r.direct_lot_batch || null) : null),
      supplier: usePodSpool ? (r.pod_supplier || null) : (hasDirectSpool ? (r.direct_supplier || null) : null),
      initial_weight_g: initialG,
      remaining_weight_g: netGrams,
      net_filament_grams: netGrams,
      remaining_percentage: remainingPct,
      live_source: liveSource,
      node_id: activeNodeId,
      node_bay_name: activeNodeBay,
      node_humidity_pct: activeRh,
      node_desiccant_alert: activeDesiccant,
      low_filament: lowFilament,
      low_filament_threshold_g: lowThreshold
    };
    if (!slotsByPrinter.has(r.printer_id)) slotsByPrinter.set(r.printer_id, []);
    slotsByPrinter.get(r.printer_id).push(hydrated);
  }

  let activeBatchesByPrinter = new Map();
  try {
    const [bRows] = await connOrPool.query(
      `SELECT id, name, printer_id, status, notes, started_at, total_grams_used, estimated_material_cost
       FROM production_batches
       WHERE status = 'active' AND printer_id IN (${pIds.map(() => '?').join(',')})
       ORDER BY started_at DESC, id DESC`,
      pIds
    );
    for (const b of bRows) {
      if (!activeBatchesByPrinter.has(b.printer_id)) {
        activeBatchesByPrinter.set(b.printer_id, {
          ...b,
          total_grams_used: Number(b.total_grams_used || 0),
          estimated_material_cost: Number(b.estimated_material_cost || 0)
        });
      }
    }
  } catch { /* unmigrated table fallback */ }

  return printers.map(p => {
    const pSlots = slotsByPrinter.get(p.id) || [];
    const lotMismatches = detectLotBatchMismatches(
      pSlots.filter(s => s.spool_id).map(s => ({
        slot_label: s.label,
        spool_id: s.spool_id,
        brand: s.brand,
        material: s.material,
        color_name: s.color_name,
        lot_batch_number: s.lot_batch_number
      }))
    );
    return {
      id: p.id,
      name: p.name,
      model: p.model || null,
      slot_count: Math.max(1, Number(p.slot_count) || 1),
      ip_address: p.ip_address || null,
      api_type: p.api_type || 'prusalink',
      has_api_key: Boolean(p.api_key_enc),
      notes: p.notes || null,
      low_filament_threshold_g: num(p.low_filament_threshold_g) ?? 50,
      active_batch: activeBatchesByPrinter.get(p.id) || null,
      lot_mismatches: lotMismatches,
      slots: pSlots
    };
  });
}

/**
 * On-demand single-host reachability probe (TCP port check + ICMP ping fallback).
 * Strictly user-initiated; never runs on a timer or scans subnets.
 */
function probeTcpPort(host, port, timeoutMs = 1000) {
  return new Promise(resolve => {
    const start = Date.now();
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ ok, port, latency_ms: Date.now() - start });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function probeIcmpPing(host) {
  return new Promise(resolve => {
    const isWin = process.platform === 'win32';
    const args = isWin ? ['-n', '1', '-w', '1000', host] : ['-c', '1', '-W', '1', host];
    const start = Date.now();
    execFile('ping', args, { timeout: 2500 }, err => {
      resolve({ ok: !err, latency_ms: Date.now() - start });
    });
  });
}

async function pingPrinterHost(ipAddress) {
  const check = validatePingTarget(ipAddress);
  if (!check.ok) {
    throw httpError(400, check.error);
  }
  const host = check.host;

  for (const port of [80, 443, 7125]) {
    const tcp = await probeTcpPort(host, port, 800);
    if (tcp.ok) {
      return {
        ok: true,
        reachable: true,
        ip_address: host,
        method: `tcp:${port}`,
        latency_ms: tcp.latency_ms,
        state: `Reachable (${tcp.latency_ms} ms via TCP/${port})`
      };
    }
  }

  const icmp = await probeIcmpPing(host);
  return {
    ok: icmp.ok,
    reachable: icmp.ok,
    ip_address: host,
    method: 'icmp',
    latency_ms: icmp.latency_ms,
    state: icmp.ok ? `Reachable (${icmp.latency_ms} ms via ICMP)` : 'Unreachable',
    error: icmp.ok ? undefined : `Host ${host} did not respond to TCP or ICMP ping`
  };
}

// ---- Printer CRUD & On-Demand Ping Routes ----
router.get('/api/printers', wrap(async (req, res) => {
  res.json(await loadPrintersWithSlots(pool));
}));

router.post('/api/printers', wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) throw httpError(400, 'Printer name is required');
  if (name.length > 100) throw httpError(400, 'Printer name must be 100 characters or fewer');

  const id = (typeof b.id === 'string' && b.id.trim()) ? b.id.trim().slice(0, 50) : slug(name);
  if (!id) throw httpError(400, 'Valid printer name or id is required');

  const model = b.model != null && String(b.model).trim() ? String(b.model).trim().slice(0, 100) : null;
  const rawSlots = b.slot_count != null && b.slot_count !== '' ? Number(b.slot_count) : 1;
  if (!Number.isInteger(rawSlots) || rawSlots < 1 || rawSlots > 32) {
    throw httpError(400, 'slot_count must be an integer between 1 and 32');
  }
  const ip = b.ip_address != null && String(b.ip_address).trim() ? String(b.ip_address).trim().slice(0, 45) : null;
  const apiType = ['prusalink', 'moonraker', 'octoprint', 'none'].includes(String(b.api_type || '').toLowerCase())
    ? String(b.api_type).toLowerCase()
    : 'prusalink';
  const apiKeyEnc = b.api_key && String(b.api_key).trim() ? encryptAtRest(String(b.api_key).trim()) : null;
  const notes = b.notes != null && String(b.notes).trim() ? String(b.notes).trim().slice(0, 500) : null;
  const threshold = b.low_filament_threshold_g != null && b.low_filament_threshold_g !== ''
    ? Number(b.low_filament_threshold_g)
    : 50;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 5000) {
    throw httpError(400, 'low_filament_threshold_g must be between 0 and 5000');
  }
  const labelPrefix = String(b.slot_prefix || 'Tool').trim().slice(0, 20) || 'Tool';

  await pool.query(
    `INSERT INTO printers (id, name, model, slot_count, ip_address, api_type, api_key_enc, notes, low_filament_threshold_g)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       name = VALUES(name),
       model = VALUES(model),
       slot_count = VALUES(slot_count),
       ip_address = VALUES(ip_address),
       api_type = VALUES(api_type),
       api_key_enc = COALESCE(VALUES(api_key_enc), api_key_enc),
       notes = VALUES(notes),
       low_filament_threshold_g = VALUES(low_filament_threshold_g)`,
    [id, name, model, rawSlots, ip, apiType, apiKeyEnc, notes, +threshold.toFixed(2)]
  );

  await syncPrinterSlotRows(pool, id, rawSlots, labelPrefix);
  const [created] = await loadPrintersWithSlots(pool, id);
  res.status(201).json(created);
}));

router.patch('/api/printers/:id', wrap(async (req, res) => {
  const [[existing]] = await pool.query('SELECT * FROM printers WHERE id = ?', [req.params.id]);
  if (!existing) throw httpError(404, 'printer not found');
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name || '').trim() : existing.name;
  if (!name) throw httpError(400, 'Printer name is required');
  const model = b.model !== undefined ? (String(b.model || '').trim().slice(0, 100) || null) : existing.model;
  const slotCount = b.slot_count !== undefined ? Number(b.slot_count) : Number(existing.slot_count || 1);
  if (!Number.isInteger(slotCount) || slotCount < 1 || slotCount > 32) {
    throw httpError(400, 'slot_count must be an integer between 1 and 32');
  }
  const ip = b.ip_address !== undefined ? (String(b.ip_address || '').trim().slice(0, 45) || null) : existing.ip_address;
  const apiType = b.api_type !== undefined && ['prusalink', 'moonraker', 'octoprint', 'none'].includes(String(b.api_type).toLowerCase())
    ? String(b.api_type).toLowerCase()
    : (existing.api_type || 'prusalink');
  const apiKeyEnc = b.api_key !== undefined
    ? (String(b.api_key || '').trim() ? encryptAtRest(String(b.api_key).trim()) : existing.api_key_enc)
    : existing.api_key_enc;
  const notes = b.notes !== undefined ? (String(b.notes || '').trim().slice(0, 500) || null) : existing.notes;
  const threshold = b.low_filament_threshold_g !== undefined
    ? Number(b.low_filament_threshold_g)
    : Number(existing.low_filament_threshold_g ?? 50);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 5000) {
    throw httpError(400, 'low_filament_threshold_g must be between 0 and 5000');
  }

  await pool.query(
    `UPDATE printers SET name = ?, model = ?, slot_count = ?, ip_address = ?, api_type = ?, api_key_enc = ?, notes = ?, low_filament_threshold_g = ?
     WHERE id = ?`,
    [name, model, slotCount, ip, apiType, apiKeyEnc, notes, +threshold.toFixed(2), req.params.id]
  );
  await syncPrinterSlotRows(pool, req.params.id, slotCount, String(b.slot_prefix || 'Tool'));
  const [updated] = await loadPrintersWithSlots(pool, req.params.id);
  res.json(updated);
}));

router.delete('/api/printers/:id', wrap(async (req, res) => {
  await pool.query('DELETE FROM printer_slots WHERE printer_id = ?', [req.params.id]);
  await pool.query('DELETE FROM printers WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

router.post('/api/printers/ping', wrap(async (req, res) => {
  res.json(await pingPrinterHost(req.body?.ip_address || req.body?.host));
}));

router.post('/api/printers/test', wrap(async (req, res) => {
  res.json(await pingPrinterHost(req.body?.ip_address || req.body?.host));
}));

// ---- Authoritative Slot Assignment & Two-Click Swap ----
router.put('/api/printers/:printerId/slots/:slotNumber', wrap(async (req, res) => {
  const printerId = req.params.printerId;
  const slotNumber = Number(req.params.slotNumber);
  if (!Number.isInteger(slotNumber) || slotNumber < 1) throw httpError(400, 'Invalid slot_number');

  for (let attempt = 1; attempt <= 3; attempt++) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [[slot]] = await conn.query(
        'SELECT * FROM printer_slots WHERE printer_id = ? AND slot_number = ? FOR UPDATE',
        [printerId, slotNumber]
      );
      if (!slot) throw httpError(404, 'Printer slot not found');

      const b = req.body || {};
      const label = b.label !== undefined && String(b.label).trim()
        ? String(b.label).trim().slice(0, 50)
        : slot.label;

      const rawAssignedNode = b.assigned_node_id;
      let assignedPodId = rawAssignedNode !== undefined
        ? (rawAssignedNode ? String(rawAssignedNode).trim() : null)
        : slot.assigned_pod_id;
      let assignedSpoolId = b.assigned_spool_id !== undefined
        ? (b.assigned_spool_id ? Number(b.assigned_spool_id) : null)
        : slot.assigned_spool_id;

      // Validate node & spool if provided
      if (assignedPodId) {
        const [[pod]] = await conn.query('SELECT pod_id, current_nfc_uid FROM pods WHERE pod_id = ?', [assignedPodId]);
        if (!pod) throw httpError(404, `Node ${assignedPodId} not found`);
        await conn.query('UPDATE printer_slots SET assigned_pod_id = NULL WHERE assigned_pod_id = ? AND id <> ?', [assignedPodId, slot.id]);
        if (b.assigned_spool_id === undefined && pod.current_nfc_uid) {
          const [[sp]] = await conn.query(
            "SELECT id FROM spools WHERE nfc_uid = ? AND status NOT IN ('archived', 'shelved', 'empty') LIMIT 1",
            [pod.current_nfc_uid]
          );
          assignedSpoolId = sp ? sp.id : null;
        }
      }

      if (assignedSpoolId != null) {
        const [[sp]] = await conn.query('SELECT id, status FROM spools WHERE id = ?', [assignedSpoolId]);
        if (!sp || sp.status === 'archived') throw httpError(404, `Spool #${assignedSpoolId} not found`);
        if (['depleted', 'empty'].includes(sp.status)) throw httpError(409, 'An empty or depleted spool cannot be assigned to a slot');
        await conn.query('UPDATE printer_slots SET assigned_spool_id = NULL WHERE assigned_spool_id = ? AND id <> ?', [assignedSpoolId, slot.id]);
        await conn.query("UPDATE spools SET status = 'active' WHERE id = ? AND status IN ('unopened', 'shelved')", [assignedSpoolId]);
      }

      await conn.query(
        'UPDATE printer_slots SET label = ?, assigned_spool_id = ?, assigned_pod_id = ? WHERE id = ?',
        [label, assignedSpoolId, assignedPodId, slot.id]
      );

      await conn.commit();
      break;
    } catch (e) {
      await conn.rollback();
      if ((e.code === 'ER_LOCK_DEADLOCK' || e.code === 'ER_CHECKREAD') && attempt < 3) {
        await new Promise(r => setTimeout(r, 25 * attempt));
        continue;
      }
      throw e;
    } finally {
      conn.release();
    }
  }

  const [printer] = await loadPrintersWithSlots(pool, printerId);
  res.json({ ok: true, printer, slot: printer.slots.find(s => s.slot_number === slotNumber) });
}));

async function handleSwapSlots(req, res) {
  const b = req.body || {};
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    let slotA, slotB;
    if (b.from_slot_id && b.to_slot_id) {
      [[slotA]] = await conn.query('SELECT * FROM printer_slots WHERE id = ? FOR UPDATE', [Number(b.from_slot_id)]);
      [[slotB]] = await conn.query('SELECT * FROM printer_slots WHERE id = ? FOR UPDATE', [Number(b.to_slot_id)]);
    } else {
      const fromP = b.from_printer_id || req.params.printerId;
      const toP = b.to_printer_id || req.params.printerId;
      const fromN = Number(b.from_slot_number ?? b.slot_a);
      const toN = Number(b.to_slot_number ?? b.slot_b);
      [[slotA]] = await conn.query('SELECT * FROM printer_slots WHERE printer_id = ? AND slot_number = ? FOR UPDATE', [fromP, fromN]);
      [[slotB]] = await conn.query('SELECT * FROM printer_slots WHERE printer_id = ? AND slot_number = ? FOR UPDATE', [toP, toN]);
    }

    if (!slotA || !slotB) throw httpError(404, 'Both source and destination slots must exist');
    if (slotA.id === slotB.id) throw httpError(400, 'Select two different slots to swap');

    await conn.query(
      'UPDATE printer_slots SET assigned_spool_id = ?, assigned_pod_id = ? WHERE id = ?',
      [slotB.assigned_spool_id, slotB.assigned_pod_id, slotA.id]
    );
    await conn.query(
      'UPDATE printer_slots SET assigned_spool_id = ?, assigned_pod_id = ? WHERE id = ?',
      [slotA.assigned_spool_id, slotA.assigned_pod_id, slotB.id]
    );

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  res.json({ ok: true, printers: await loadPrintersWithSlots(pool) });
}

router.post('/api/printer-slots/swap', wrap(handleSwapSlots));
router.post('/api/printers/:printerId/slots/swap', wrap(handleSwapSlots));

// Legacy QR / mobile slot endpoints kept 100% compatible with printer_slots
router.get('/api/slots', wrap(async (req, res) => {
  const printers = await loadPrintersWithSlots(pool);
  const flat = [];
  for (const p of printers) {
    for (const s of p.slots) {
      flat.push({
        id: s.id,
        printer_id: p.id,
        slot_number: s.slot_number,
        label: s.label,
        spool_id: s.spool_id,
        assigned_node_id: s.assigned_node_id,
        qr_code_id: s.qr_code_id,
        material: s.material,
        color_name: s.color_name,
        remaining_weight_g: s.net_filament_grams
      });
    }
  }
  res.json(flat);
}));

router.put('/api/slots', wrap(async (req, res) => {
  const { printer_id, slot_number = 1, spool_id } = req.body || {};
  const [[spool]] = await pool.query('SELECT status FROM spools WHERE id = ?', [spool_id]);
  if (!spool || spool.status === 'archived') return res.status(404).json({ error: 'spool not found' });
  if (['depleted', 'empty'].includes(spool.status)) return res.status(409).json({ error: 'a depleted or empty spool cannot be loaded' });

  await pool.query('UPDATE printer_slots SET assigned_spool_id = NULL WHERE assigned_spool_id = ?', [spool_id]);
  await pool.query(
    `INSERT INTO printer_slots (printer_id, slot_number, label, assigned_spool_id)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE assigned_spool_id = VALUES(assigned_spool_id)`,
    [printer_id, slot_number, `Tool ${slot_number}`, spool_id]
  );
  await pool.query("UPDATE spools SET status = 'active' WHERE id = ? AND status IN ('unopened', 'shelved')", [spool_id]);
  res.json({ ok: true });
}));

router.delete('/api/slots/:printer/:slot', wrap(async (req, res) => {
  await pool.query(
    'UPDATE printer_slots SET assigned_spool_id = NULL, assigned_pod_id = NULL WHERE printer_id = ? AND slot_number = ?',
    [req.params.printer, req.params.slot]
  );
  res.json({ ok: true });
}));

// ---- Smart Low-Filament Matchmaker ----
async function handleFindMatches(req, res) {
  let slotRow = null;
  if (req.params.slotId) {
    const [[row]] = await pool.query('SELECT printer_id, slot_number FROM printer_slots WHERE id = ?', [Number(req.params.slotId)]);
    slotRow = row;
  } else {
    slotRow = { printer_id: req.params.printerId, slot_number: Number(req.params.slotNumber) };
  }
  if (!slotRow) throw httpError(404, 'Printer slot not found');

  const printers = await loadPrintersWithSlots(pool);
  const printer = printers.find(p => p.id === slotRow.printer_id);
  const slot = printer?.slots.find(s => s.slot_number === slotRow.slot_number);
  if (!slot) throw httpError(404, 'Printer slot not found');
  if (!slot.spool_id) {
    return res.json({ target: slot, threshold_g: printer.low_filament_threshold_g, exact_matches: [], similar_matches: [], matches: [] });
  }

  const assignedNodeIds = new Set();
  const assignedSpoolIds = new Set();
  for (const p of printers) {
    for (const s of p.slots) {
      if (s.assigned_node_id) assignedNodeIds.add(s.assigned_node_id);
      if (s.assigned_spool_id) assignedSpoolIds.add(Number(s.assigned_spool_id));
      if (s.spool_id) assignedSpoolIds.add(Number(s.spool_id));
    }
  }

  const candidates = [];
  const nodeSpoolIdsSeen = new Set();

  // 1. Unassigned Smart Drybox Nodes with active spools
  const [nodeRows] = await pool.query(
    `SELECT p.pod_id, p.bay_name, p.zone_name, p.gross_weight_g, p.net_filament_g, p.humidity_pct,
            p.status AS pod_status, p.desiccant_alert, p.empty_tare_grams AS pod_custom_tare,
            ptp.empty_weight_grams AS pod_tp_weight,
            s.id AS spool_id, s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
            s.initial_weight_g, s.remaining_weight_g, s.empty_spool_tare_g, s.empty_tare_grams AS s_custom_tare,
            stp.empty_weight_grams AS s_tp_weight
     FROM pods p
     JOIN spools s ON s.nfc_uid = p.current_nfc_uid AND s.status NOT IN ('archived', 'shelved', 'empty')
     LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
     LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
     WHERE p.status <> 'swap_pending'`
  );

  for (const r of nodeRows) {
    if (assignedNodeIds.has(r.pod_id) || assignedSpoolIds.has(Number(r.spool_id))) continue;
    const tare = resolveEffectiveTare({
      spoolCustomTare: r.s_custom_tare,
      spoolProfileWeight: r.s_tp_weight,
      spoolLegacyTare: r.empty_spool_tare_g,
      nodeCustomTare: r.pod_custom_tare,
      nodeProfileWeight: r.pod_tp_weight
    });
    const netG = r.gross_weight_g != null
      ? computeNetAndPercentage(r.gross_weight_g, tare, r.initial_weight_g || 1000).net_filament_grams
      : (num(r.net_filament_g) ?? num(r.remaining_weight_g) ?? 0);
    if (netG <= 0) continue;
    nodeSpoolIdsSeen.add(Number(r.spool_id));
    candidates.push({
      source: 'node',
      location_label: `${r.bay_name}${r.zone_name ? ` (${r.zone_name})` : ''}`,
      node_id: r.pod_id,
      bay_name: r.bay_name,
      spool_id: Number(r.spool_id),
      qr_code_id: r.qr_code_id,
      brand: r.brand,
      material: r.material,
      color_name: r.color_name,
      color_hex: r.color_hex,
      net_filament_grams: netG,
      humidity_pct: num(r.humidity_pct),
      desiccant_alert: Boolean(r.desiccant_alert)
    });
  }

  // 2. Unassigned Shelf / Shelved Partial Spools
  const [spoolRows] = await pool.query(
    `SELECT id, qr_code_id, brand, material, color_name, color_hex, remaining_weight_g, status
     FROM spools
     WHERE status IN ('active', 'unopened', 'shelved') AND remaining_weight_g > 0`
  );
  for (const s of spoolRows) {
    if (assignedSpoolIds.has(Number(s.id)) || nodeSpoolIdsSeen.has(Number(s.id))) continue;
    candidates.push({
      source: 'shelf_spool',
      location_label: s.status === 'shelved' ? 'Shelved Partial (No Tag)' : 'Shelf Spool',
      node_id: null,
      spool_id: Number(s.id),
      qr_code_id: s.qr_code_id,
      brand: s.brand,
      material: s.material,
      color_name: s.color_name,
      color_hex: s.color_hex,
      net_filament_grams: Number(s.remaining_weight_g),
      humidity_pct: null,
      desiccant_alert: false
    });
  }

  // 3. Unopened Filament Stock (filament_types with quantity > 0)
  try {
    const [typeRows] = await pool.query(
      'SELECT id, qr_code_id, brand, material, color_name, color_hex, initial_weight_g, quantity FROM filament_types WHERE quantity > 0'
    );
    for (const t of typeRows) {
      candidates.push({
        source: 'unopened_stock',
        location_label: `Unopened Stock (${t.quantity} in stock)`,
        node_id: null,
        spool_id: null,
        type_id: Number(t.id),
        qr_code_id: t.qr_code_id,
        brand: t.brand,
        material: t.material,
        color_name: t.color_name,
        color_hex: t.color_hex,
        net_filament_grams: Number(t.initial_weight_g || 1000),
        quantity: Number(t.quantity),
        humidity_pct: null,
        desiccant_alert: false
      });
    }
  } catch { /* ignore */ }

  const ranked = rankReplacementMatches(slot, candidates);
  res.json({
    target: slot,
    printer_name: printer.name,
    threshold_g: printer.low_filament_threshold_g,
    exact_matches: ranked.filter(m => m.exact_brand_material),
    similar_matches: ranked.filter(m => !m.exact_brand_material),
    matches: ranked
  });
}

router.get('/api/printer-slots/:slotId/matches', wrap(handleFindMatches));
router.get('/api/printers/:printerId/slots/:slotNumber/matches', wrap(handleFindMatches));
