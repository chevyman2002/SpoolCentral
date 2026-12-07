import express from 'express';
import { pool } from './db.js';
import { syncSettledWeight } from './square.js';
import { computeCostPerGram, dispatchWebhookEvent } from './analytics.js';
import { resolveActiveBatchForNode, recomputeBatchTotals } from './batches.js';
import { upsertStorageLocation } from './inventory.js';
import { compareVersions, getLatestKnownFirmwareVersion } from './updater.js';
import { parseOpenPrintTag } from './openprinttag.js';
import { computeMoistureHealth } from './drying.js';
import { publishNodeTelemetryToMqtt } from './mqtt.js';
import {
  resolveEffectiveTare,
  computeNetAndPercentage,
  computeRemainingMeters,
  formatTareProfileLabel,
  getTareProfileById
} from './tare.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[nodes]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

// Swap detection, deadband & environmental health thresholds
export const SWAP_JUMP_G = 50.0;
export const CONSUMPTION_DEADBAND_G = Number(process.env.CONSUMPTION_DEADBAND_G || 2.0);
export const SETTLE_TOLERANCE_G = 1.0;
export const SETTLE_SAMPLES_REQUIRED = 2;
export const DEFAULT_NODE_ALERT_G = 65.00;
export const DEFAULT_MAX_RH_THRESHOLD = 20.00;
export const DESICCANT_SUSTAINED_MINUTES = 30;
export const NODE_OFFLINE_THRESHOLD_SEC = Number(process.env.NODE_OFFLINE_THRESHOLD_SEC || 60);

/**
 * Normalizes canonical node role values ('hub' or 'node').
 */
export function normalizeNodeRole(role, fallback = 'hub') {
  if (typeof role === 'string') {
    const r = role.trim().toLowerCase();
    if (r === 'hub') return 'hub';
    if (r === 'node') return 'node';
  }
  return fallback;
}
// Spool statuses that release the tag / are never matched by telemetry
const INACTIVE_SPOOL_STATUSES = ['archived', 'shelved', 'empty'];
// Spools that can never be auto-reactivated by NFC UID scan (shelved spools with intact stickers CAN auto-reactivate)
const HARD_INACTIVE_SPOOL_STATUSES = ['archived', 'empty'];
// Transient motion/lift states that must never commit weight or log consumption
const UNSTABLE_STATUSES = new Set(['moving', 'lifting', 'unstable', 'printing', 'swapping']);

// Hygroscopic materials enforce stricter maximum RH% thresholds unless the pod is already stricter.
export const HYGROSCOPIC_MATERIAL_RH_RULES = [
  { pattern: /\b(nylon|pa|pa6|pa12|paht|pa-cf|pa6-cf|pa12-cf|pa-gf)\b/i, maxRh: 15.0 },
  { pattern: /\b(tpu|tpe)\b/i, maxRh: 15.0 },
  { pattern: /\b(pc|polycarbonate|pc-cf|pc-abs|pc-fr)\b/i, maxRh: 15.0 },
  { pattern: /\b(pva|bvoh)\b/i, maxRh: 15.0 }
];

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Resolves the effective max RH% threshold for a pod given its configured max_rh_threshold
 * and the currently loaded spool's material (e.g. 15% cap for Nylon/TPU/PC/PVA).
 */
export function resolveEffectiveMaxRh(nodeMaxRh, material) {
  const baseThreshold = num(nodeMaxRh) ?? DEFAULT_MAX_RH_THRESHOLD;
  let materialOverride = null;
  if (typeof material === 'string' && material.trim()) {
    for (const rule of HYGROSCOPIC_MATERIAL_RH_RULES) {
      if (rule.pattern.test(material)) {
        materialOverride = rule.maxRh;
        break;
      }
    }
  }
  const effective = materialOverride != null
    ? Math.min(baseThreshold, materialOverride)
    : baseThreshold;
  return {
    node_max_rh_threshold: +baseThreshold.toFixed(2),
    material_rh_override: materialOverride,
    effective_max_rh_threshold: +effective.toFixed(2)
  };
}

/**
 * Computes 24-hour humidity trend (OLS rate-of-rise in % RH / 24h and % RH / hr)
 * from historical AHT20 readings stored in pod_env_readings.
 */
export async function compute24hHumidityTrend(connOrPool, podId, referenceDate = new Date()) {
  const ref = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const since = new Date(ref.getTime() - 24 * 3600 * 1000);
  const [rows] = await connOrPool.query(
    `SELECT humidity_pct, recorded_at
     FROM pod_env_readings
     WHERE pod_id = ? AND recorded_at >= ? AND recorded_at <= ?
     ORDER BY recorded_at ASC`,
    [podId, since, ref]
  );

  if (rows.length < 2) {
    return { rh_24h_trend: null, rh_rate_per_hour: null, rh_24h_delta: null, reading_count_24h: rows.length };
  }

  const t0 = new Date(rows[0].recorded_at).getTime();
  const tLast = new Date(rows[rows.length - 1].recorded_at).getTime();
  const spanHours = (tLast - t0) / 3600000;
  if (spanHours < (1 / 60)) {
    return { rh_24h_trend: null, rh_rate_per_hour: null, rh_24h_delta: null, reading_count_24h: rows.length };
  }

  // Ordinary least squares slope (% RH per hour) resists brief lid-open spikes
  let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
  const n = rows.length;
  for (const r of rows) {
    const x = (new Date(r.recorded_at).getTime() - t0) / 3600000;
    const y = Number(r.humidity_pct);
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }
  const denom = (n * sumXX) - (sumX * sumX);
  const slopePerHour = denom > 1e-9 ? ((n * sumXY) - (sumX * sumY)) / denom : 0;
  const clampedPer24h = Math.max(-100, Math.min(100, slopePerHour * 24));
  const rawDelta = Number(rows[n - 1].humidity_pct) - Number(rows[0].humidity_pct);

  return {
    rh_24h_trend: +clampedPer24h.toFixed(2),
    rh_rate_per_hour: +slopePerHour.toFixed(3),
    rh_24h_delta: +rawDelta.toFixed(2),
    reading_count_24h: n
  };
}

/**
 * effective_alert_g = spool.low_weight_alert_g ?? node.low_weight_alert_g.
 * An effective threshold of 0 disables the alert.
 */
export function computeAlert(netFilamentG, spoolAlertG, nodeAlertG) {
  const effective = num(spoolAlertG) ?? num(nodeAlertG) ?? DEFAULT_NODE_ALERT_G;
  const net = num(netFilamentG);
  return {
    effective_alert_g: effective,
    low_filament_alert: net !== null && effective > 0 && net <= effective
  };
}

/** Adds live net_filament_grams, remaining_percentage, effective_tare_grams, alerts, and suggested_defaults. */
export function decorateNode(row) {
  if (!row) return row;
  const {
    pod_id, master_pod_id,
    last_brand, last_material, last_color_name, last_color_hex,
    last_empty_spool_tare_g, last_low_weight_alert_g, last_initial_weight_g,
    last_tare_profile_id, last_empty_tare_grams,
    spool_tare_profile_id, spool_empty_tare_grams,
    spool_tp_brand, spool_tp_material, spool_tp_size, spool_tp_weight,
    pod_tp_brand, pod_tp_material, pod_tp_size, pod_tp_weight,
    assigned_printer_name,
    linked_slot_printer_id, linked_slot_printer_name, linked_slot_number, linked_slot_label,
    ...rest
  } = row;

  const isSwapPending = row.status === 'swap_pending';
  const hasSpool = Boolean(row.spool_id);

  const effectiveTare = resolveEffectiveTare({
    spoolCustomTare: hasSpool ? spool_empty_tare_grams : null,
    spoolProfileWeight: hasSpool ? spool_tp_weight : null,
    spoolLegacyTare: hasSpool ? row.empty_spool_tare_g : null,
    nodeCustomTare: row.empty_tare_grams,
    nodeProfileWeight: pod_tp_weight
  });

  const initialG = hasSpool ? (num(row.spool_initial_g) || 1000) : null;
  let netGrams = null;
  let remainingPct = null;
  if (hasSpool && !isSwapPending && row.gross_weight_g != null) {
    const calc = computeNetAndPercentage(row.gross_weight_g, effectiveTare, initialG);
    netGrams = calc.net_filament_grams;
    remainingPct = calc.remaining_percentage;
  } else if (hasSpool && !isSwapPending && row.net_filament_g != null) {
    netGrams = num(row.net_filament_g);
    remainingPct = initialG ? Math.max(0, Math.min(100, +((netGrams / initialG) * 100).toFixed(1))) : null;
  }

  const activeProfileId = hasSpool ? (spool_tare_profile_id ?? null) : (row.tare_profile_id ?? null);
  const activeProfileLabel = hasSpool && spool_tare_profile_id
    ? formatTareProfileLabel(spool_tp_brand, spool_tp_material, spool_tp_size)
    : (!hasSpool && row.tare_profile_id ? formatTareProfileLabel(pod_tp_brand, pod_tp_material, pod_tp_size) : null);

  const rhCfg = resolveEffectiveMaxRh(row.max_rh_threshold, hasSpool ? row.material : null);
  const desiccantAlert = Boolean(row.desiccant_alert) || row.status === 'RECHARGE_DESICCANT';
  const rhExceededSince = row.rh_exceeded_since ?? null;
  const rhExceededMinutes = rhExceededSince
    ? Math.max(0, +((Date.now() - new Date(rhExceededSince).getTime()) / 60000).toFixed(1))
    : 0;
  const envStatus = desiccantAlert ? 'RECHARGE_DESICCANT' : (rhExceededSince ? 'HIGH_RH' : 'OK');
  const currentRh = num(row.humidity_pct);
  const highHumidityAlert = Boolean(desiccantAlert || (currentRh !== null && currentRh > rhCfg.effective_max_rh_threshold));

  const effectivePrinterId = linked_slot_printer_id || row.assigned_printer_id || null;
  const effectivePrinterName = linked_slot_printer_name || assigned_printer_name || null;
  const effectivePrinterLabel = (linked_slot_printer_name && linked_slot_label)
    ? `${linked_slot_printer_name} · ${linked_slot_label}`
    : (row.printer_label || effectivePrinterName || null);

  const seenCandidates = [row.last_seen_at, row.last_seen].filter(Boolean).map(v => new Date(v).getTime()).filter(Number.isFinite);
  const lastHeartbeatMs = seenCandidates.length ? Math.min(...seenCandidates) : null;
  const lastHeartbeat = lastHeartbeatMs !== null ? new Date(lastHeartbeatMs).toISOString() : null;
  const secondsSinceSeen = lastHeartbeatMs !== null
    ? Math.max(0, Math.round((Date.now() - lastHeartbeatMs) / 1000))
    : null;
  const isOffline = secondsSinceSeen === null || secondsSinceSeen >= NODE_OFFLINE_THRESHOLD_SEC;

  const spoolMoistureExposureHours = hasSpool ? (num(row.spool_moisture_exposure_hours) ?? 0) : null;
  const spoolLastDriedAt = hasSpool ? (row.spool_last_dried_at ?? null) : null;
  const spoolDryingCount = hasSpool ? (num(row.spool_drying_count) ?? 0) : null;
  const spoolMoistureHealth = hasSpool
    ? computeMoistureHealth(row.material, spoolMoistureExposureHours, spoolLastDriedAt)
    : null;

  const out = {
    ...rest,
    node_id: pod_id,
    role: normalizeNodeRole(row.role, master_pod_id ? 'node' : 'hub'),
    hub_node_id: master_pod_id ?? null,
    last_heartbeat_at: lastHeartbeat,
    seconds_since_seen: secondsSinceSeen,
    is_offline: isOffline,
    offline_threshold_sec: NODE_OFFLINE_THRESHOLD_SEC,
    manual_spool_id: row.manual_spool_id ?? null,
    tracking_mode: (row.current_nfc_uid && hasSpool) ? 'nfc' : ((row.manual_spool_id && hasSpool) ? 'manual' : 'none'),
    missing_tag: Boolean(row.missing_tag) && !hasSpool && !row.current_nfc_uid,
    rfid_reader: row.rfid_reader ?? null,
    printer_label: effectivePrinterLabel,
    assigned_printer_id: effectivePrinterId,
    linked_printer_id: linked_slot_printer_id || null,
    linked_printer_name: linked_slot_printer_name || null,
    linked_slot_number: linked_slot_number != null ? Number(linked_slot_number) : null,
    linked_slot_label: linked_slot_label || null,
    net_filament_g: netGrams,
    net_filament_grams: netGrams,
    remaining_percentage: remainingPct,
    remaining_meters: hasSpool ? computeRemainingMeters(netGrams, row.material) : null,
    empty_tare_grams: effectiveTare,
    effective_tare_grams: effectiveTare,
    tare_profile_id: activeProfileId,
    tare_profile_label: activeProfileLabel,
    spool_empty_tare_grams: num(spool_empty_tare_grams),
    max_rh_threshold: rhCfg.node_max_rh_threshold,
    effective_max_rh_threshold: rhCfg.effective_max_rh_threshold,
    material_rh_override: rhCfg.material_rh_override,
    desiccant_last_recharged_at: row.desiccant_last_recharged_at ?? null,
    rh_exceeded_since: rhExceededSince,
    rh_exceeded_minutes: rhExceededMinutes,
    desiccant_alert: desiccantAlert,
    recharge_desiccant: desiccantAlert,
    high_humidity_alert: highHumidityAlert,
    env_status: envStatus,
    rh_24h_trend: num(row.rh_24h_trend),
    spool_moisture_exposure_hours: spoolMoistureExposureHours,
    spool_last_dried_at: spoolLastDriedAt,
    spool_drying_count: spoolDryingCount,
    spool_moisture_health: spoolMoistureHealth,
    ...computeAlert(netGrams, row.spool_low_weight_alert_g, row.low_weight_alert_g)
  };
  if (!row.spool_id && row.last_spool_id && last_brand != null) {
    out.suggested_defaults = {
      brand: last_brand,
      material: last_material,
      color: last_color_name,
      color_hex: last_color_hex,
      empty_spool_tare_g: num(last_empty_tare_grams) ?? num(last_empty_spool_tare_g),
      empty_tare_grams: num(last_empty_tare_grams),
      tare_profile_id: last_tare_profile_id ?? null,
      low_weight_alert_g: num(last_low_weight_alert_g),
      initial_weight_g: num(last_initial_weight_g)
    };
  }
  return out;
}

export const NODE_SPOOL_JOIN_SQL = `SELECT p.*,
            s.id AS spool_id, s.qr_code_id, s.brand, s.material, s.color_name,
            s.color_hex, s.initial_weight_g AS spool_initial_g, s.remaining_weight_g AS spool_remaining_g,
            s.empty_spool_tare_g, s.tare_profile_id AS spool_tare_profile_id,
            s.empty_tare_grams AS spool_empty_tare_grams,
            s.low_weight_alert_g AS spool_low_weight_alert_g,
            s.lot_batch_number, s.supplier, s.purchase_price, s.cost_per_gram,
            s.status AS spool_status,
            s.moisture_exposure_hours AS spool_moisture_exposure_hours,
            s.last_dried_at AS spool_last_dried_at,
            s.drying_count AS spool_drying_count,
            stp.brand AS spool_tp_brand, stp.spool_material AS spool_tp_material,
            stp.spool_size_grams AS spool_tp_size, stp.empty_weight_grams AS spool_tp_weight,
            ptp.brand AS pod_tp_brand, ptp.spool_material AS pod_tp_material,
            ptp.spool_size_grams AS pod_tp_size, ptp.empty_weight_grams AS pod_tp_weight,
            ls.brand AS last_brand, ls.material AS last_material, ls.color_name AS last_color_name,
            ls.color_hex AS last_color_hex, ls.empty_spool_tare_g AS last_empty_spool_tare_g,
            ls.tare_profile_id AS last_tare_profile_id, ls.empty_tare_grams AS last_empty_tare_grams,
            ls.low_weight_alert_g AS last_low_weight_alert_g, ls.initial_weight_g AS last_initial_weight_g,
            ap.name AS assigned_printer_name,
            ps.printer_id AS linked_slot_printer_id, ps_pr.name AS linked_slot_printer_name,
            ps.slot_number AS linked_slot_number, ps.label AS linked_slot_label
     FROM pods p
     LEFT JOIN spools s ON (
       (p.current_nfc_uid IS NOT NULL AND s.nfc_uid = p.current_nfc_uid AND s.status NOT IN ('archived', 'shelved', 'empty'))
       OR
       (p.current_nfc_uid IS NULL AND p.manual_spool_id IS NOT NULL AND s.id = p.manual_spool_id AND s.status NOT IN ('archived', 'shelved', 'empty'))
     )
     LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
     LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
     LEFT JOIN spools ls ON ls.id = p.last_spool_id
     LEFT JOIN printers ap ON ap.id = p.assigned_printer_id
     LEFT JOIN printer_slots ps ON ps.assigned_pod_id = p.pod_id
     LEFT JOIN printers ps_pr ON ps_pr.id = ps.printer_id`;

const spoolSummary = s => s && ({
  id: s.id,
  qr_code_id: s.qr_code_id,
  brand: s.brand,
  material: s.material,
  color: s.color_name,
  color_hex: s.color_hex,
  empty_spool_tare_g: num(s.empty_spool_tare_g),
  empty_tare_grams: num(s.empty_tare_grams),
  tare_profile_id: s.tare_profile_id ?? null,
  remaining_g: num(s.remaining_weight_g),
  initial_weight_g: num(s.initial_weight_g),
  low_weight_alert_g: num(s.low_weight_alert_g),
  status: s.status
});

/**
 * Normalizes an NFC UID to uppercase hex without non-hex characters.
 * Treats sentinel values like 'NONE' / 'NULL' / 'N/A' or too-short strings (< 8 hex chars) as null.
 * E.g., '04:A2:B3:C4:D5:E6:F7' -> '04A2B3C4D5E6F7'
 */
export function normalizeNfcUid(uid) {
  if (typeof uid !== 'string') return null;
  const trimmed = uid.trim();
  if (!trimmed || /^(none|null|n\/a|na|empty|0+)$/i.test(trimmed)) return null;
  const cleaned = trimmed.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  // Standard UIDs are 4 bytes (8 hex chars), 7 bytes (14 hex chars, ISO14443A), or 8 bytes (16 hex chars, ISO15693)
  return cleaned.length >= 8 ? cleaned : null;
}

/**
 * Normalizes a node entry from SpoolCentral-Node ({ nodes: [...] } fleet push)
 * into the standard processNodeTelemetry payload format.
 */
export function normalizeNodeFleetEntry(entry, index = 0, hubNodeId = null) {
  if (!entry || typeof entry !== 'object') return null;
  const rawNodeName = typeof (entry.node_id || entry.node) === 'string'
    ? String(entry.node_id || entry.node).trim()
    : '';
  const bayNum = entry.bay != null && Number.isFinite(Number(entry.bay)) ? Math.round(Number(entry.bay)) : null;
  const nodeId = (rawNodeName || (bayNum != null ? `node-bay-${bayNum}` : `node-${index + 1}`)).slice(0, 32);
  const bayName = (typeof entry.bay_name === 'string' && entry.bay_name.trim())
    ? entry.bay_name.trim().slice(0, 64)
    : (rawNodeName || (bayNum != null ? `Bay ${bayNum}` : nodeId));

  const printerName = typeof entry.printer === 'string' ? entry.printer.trim() : '';
  const printerLabel = (typeof entry.printer_label === 'string' && entry.printer_label.trim())
    ? entry.printer_label.trim().slice(0, 100)
    : (printerName ? (bayNum != null ? `${printerName} - Bay ${bayNum}` : printerName).slice(0, 100) : null);

  const rawG = num(entry.raw_g);
  const settledG = num(entry.settled_g);
  let grossWeightG = num(entry.gross_weight_g);
  let status = (typeof entry.status === 'string' && entry.status.trim()) ? entry.status.trim() : null;

  if (grossWeightG === null && (settledG !== null || rawG !== null)) {
    const isStable = rawG !== null && settledG !== null && Math.abs(rawG - settledG) <= 0.5;
    grossWeightG = isStable ? settledG : (rawG ?? settledG);
    if (!status) {
      const cleanUid = normalizeNfcUid(entry.nfc_uid);
      if (!cleanUid && (grossWeightG === null || grossWeightG <= 1.0)) {
        status = 'idle';
      } else {
        status = isStable ? 'settled' : 'moving';
      }
    }
  }

  return {
    ...entry,
    node_id: nodeId,
    bay_name: bayName,
    printer_label: printerLabel,
    mac_address: entry.mac_address || entry.mac || null,
    ip_address: entry.ip_address || entry.ip || null,
    rssi: entry.rssi ?? null,
    gross_weight_g: grossWeightG,
    humidity_pct: entry.humidity_pct ?? entry.humidity ?? null,
    temp_c: entry.temp_c ?? null,
    nfc_uid: normalizeNfcUid(entry.nfc_uid),
    status: status || 'reading',
    role: normalizeNodeRole(entry.role, index === 0 ? 'hub' : 'node'),
    relayed_by: entry.relayed_by || entry.hub_node_id || entry.hub_id || (index > 0 ? hubNodeId : null),
    firmware_version: entry.firmware_version || entry.fw || '8.8'
  };
}

/**
 * Normalizes an RGB or RGBA hex color string to uppercase '#RRGGBB' or '#RRGGBBAA'.
 * Returns null if the input is not a valid 6- or 8-hex-digit color.
 */
export function normalizeColorHex(hex) {
  if (typeof hex !== 'string') return null;
  const cleaned = hex.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(cleaned)) return null;
  return `#${cleaned}`;
}

/**
 * Maps an RGB/RGBA hex code (e.g. '#FF5500FF') to a readable human color name
 * for auto-provisioned RFID spools that carry RGBA metadata without a text name.
 */
export function inferColorNameFromHex(hex) {
  const norm = normalizeColorHex(hex);
  if (!norm) return 'Custom';
  const r = parseInt(norm.slice(1, 3), 16) / 255;
  const g = parseInt(norm.slice(3, 5), 16) / 255;
  const b = parseInt(norm.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));

  if (l <= 0.14) return 'Black';
  if (l >= 0.90 && s <= 0.15) return 'White';
  if (s <= 0.12) return l >= 0.65 ? 'Silver' : 'Gray';

  let h = 0;
  if (delta > 0) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * (((b - r) / delta) + 2);
    else h = 60 * (((r - g) / delta) + 4);
    if (h < 0) h += 360;
  }

  if (h < 15 || h >= 345) return l < 0.35 ? 'Maroon' : 'Red';
  if (h < 42) return l < 0.35 ? 'Brown' : 'Orange';
  if (h < 68) return 'Yellow';
  if (h < 160) return 'Green';
  if (h < 195) return 'Cyan';
  if (h < 255) return 'Blue';
  if (h < 300) return 'Purple';
  return 'Pink';
}

/**
 * Extracts and validates structured tag metadata (e.g. from Bambu Lab MIFARE Classic 1K tags).
 * Returns null if the payload does not carry both a material name and a valid hex color.
 */
export function parseAutoProvisionMetadata(rawMeta) {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) return null;
  const rawMaterial = rawMeta.detailed_material || rawMeta.material || rawMeta.filament_type;
  const material = typeof rawMaterial === 'string' ? rawMaterial.trim().slice(0, 50) : '';
  const colorHex = normalizeColorHex(rawMeta.color_hex || rawMeta.color_rgba);
  if (!material || !colorHex) return null;

  const brand = (typeof rawMeta.brand === 'string' && rawMeta.brand.trim())
    ? rawMeta.brand.trim().slice(0, 100)
    : 'Bambu Lab';
  const colorName = (typeof rawMeta.color_name === 'string' && rawMeta.color_name.trim())
    ? rawMeta.color_name.trim().slice(0, 50)
    : inferColorNameFromHex(colorHex);
  const parsedNominal = Number(rawMeta.nominal_weight_g);
  const nominalWeightG = (Number.isFinite(parsedNominal) && parsedNominal > 0 && parsedNominal <= 25000)
    ? +parsedNominal.toFixed(2)
    : 1000.00;

  return {
    brand,
    material,
    color_name: colorName,
    color_hex: colorHex,
    nominal_weight_g: nominalWeightG
  };
}

/**
 * Matches the closest empty-spool tare profile for an auto-provisioned tag spool
 * and inserts a new active spool record within the caller's transaction.
 */
async function autoProvisionSpoolFromTag(conn, cleanNfcUid, meta, grossWeight) {
  const nominalSize = Math.round(meta.nominal_weight_g);
  let matchedProfile = null;

  // 1. Exact brand + nominal spool size (prefer Reusable for Bambu Lab)
  const [exactRows] = await conn.query(
    `SELECT * FROM spool_tare_profiles
     WHERE LOWER(brand) = LOWER(?) AND spool_size_grams = ?
     ORDER BY (spool_material = 'Reusable') DESC, id ASC LIMIT 1`,
    [meta.brand, nominalSize]
  );
  if (exactRows.length) {
    matchedProfile = exactRows[0];
  } else {
    // 2. Brand match (exact or prefix, e.g. 'Bambu' -> 'Bambu Lab') with closest size
    const [brandRows] = await conn.query(
      `SELECT * FROM spool_tare_profiles
       WHERE LOWER(brand) = LOWER(?) OR LOWER(brand) LIKE CONCAT(LOWER(?), '%')
       ORDER BY ABS(spool_size_grams - ?) ASC, (spool_material = 'Reusable') DESC, id ASC LIMIT 1`,
      [meta.brand, meta.brand, nominalSize]
    );
    if (brandRows.length) {
      matchedProfile = brandRows[0];
    } else {
      // 3. Generic fallback by closest size
      const [genericRows] = await conn.query(
        `SELECT * FROM spool_tare_profiles
         WHERE LOWER(brand) = 'generic'
         ORDER BY ABS(spool_size_grams - ?) ASC, id ASC LIMIT 1`,
        [nominalSize]
      );
      if (genericRows.length) matchedProfile = genericRows[0];
    }
  }

  const tareProfileId = matchedProfile?.id ?? null;
  const explicitTagTare = (meta.empty_spool_tare_g != null && Number.isFinite(Number(meta.empty_spool_tare_g)) && Number(meta.empty_spool_tare_g) > 0)
    ? +Number(meta.empty_spool_tare_g).toFixed(2)
    : null;
  const profileTare = matchedProfile ? Number(matchedProfile.empty_weight_grams) : null;
  const tareWeight = explicitTagTare
    ?? profileTare
    ?? (meta.brand.toLowerCase().includes('bambu') ? 250.00 : 200.00);
  const customEmptyTare = (explicitTagTare != null && (profileTare == null || Math.abs(explicitTagTare - profileTare) > 0.01))
    ? explicitTagTare
    : null;

  const startingNet = (grossWeight != null && grossWeight > 0)
    ? Math.max(0, +(grossWeight - tareWeight).toFixed(2))
    : meta.nominal_weight_g;
  const initialWeight = Math.max(meta.nominal_weight_g, startingNet);

  let insertedId = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const [[seq]] = await conn.query(
      "SELECT MAX(CAST(SUBSTRING(qr_code_id, 7) AS UNSIGNED)) AS n FROM spools WHERE qr_code_id REGEXP '^SPOOL-[0-9]+$'"
    );
    const qr = `SPOOL-${(seq?.n || 1000) + attempt}`;
    try {
      const [ins] = await conn.query(
        `INSERT INTO spools (
           qr_code_id, nfc_uid, brand, material, color_name, color_hex,
           initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g,
           tare_profile_id, empty_tare_grams, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [
          qr, cleanNfcUid, meta.brand, meta.material, meta.color_name, meta.color_hex,
          initialWeight, startingNet, tareWeight, tareWeight, tareProfileId, customEmptyTare
        ]
      );
      insertedId = ins.insertId;
      break;
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && String(e.sqlMessage || '').includes('qr_code_id') && attempt < 5) continue;
      throw e;
    }
  }

  const [[created]] = await conn.query(
    `SELECT s.*, stp.empty_weight_grams AS profile_tare_g
     FROM spools s
     LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
     WHERE s.id = ?`,
    [insertedId]
  );
  return created;
}

/**
 * Resolves the storefront redirect URL for an identified spool.
 */
export function resolveTargetTagUrl(spool, overrideBaseUrl = null) {
  if (!spool) return null;
  const storeBase = (
    overrideBaseUrl ||
    process.env.SQUARE_STORE_URL ||
    process.env.STORE_URL ||
    process.env.STORE_BASE_URL ||
    ''
  ).trim();
  if (!storeBase) return null;
  return `${storeBase.replace(/\/+$/, '')}/spool/${encodeURIComponent(spool.qr_code_id)}`;
}

/**
 * Core telemetry processing logic.
 * Updates pods record, verifies spool binding, applies 2.0g deadband on settled readings,
 * records usage events, and returns node configuration/NDEF payload.
 */
export async function processNodeTelemetry(connOrPool, body) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await _processNodeTelemetryOnce(connOrPool, body);
    } catch (e) {
      if ((e.code === 'ER_LOCK_DEADLOCK' || e.code === 'ER_CHECKREAD') && attempt < 3) {
        await new Promise(r => setTimeout(r, 25 * attempt));
        continue;
      }
      throw e;
    }
  }
}

async function _processNodeTelemetryOnce(connOrPool, body) {
  const {
    node_id,
    nfc_uid,
    gross_weight_g,
    humidity_pct,
    temp_c,
    status,
    firmware_version,
    cfg_seq,
    bay_name,
    printer_label,
    ip_address,
    tag_metadata,
    bambu_tag,
    openprinttag_hex,
    openprinttag,
    rfid_reader,
    mac,
    mac_address,
    relayed_by,
    hub_id,
    hub_node_id,
    rssi,
    role
  } = body || {};

  if (!node_id || typeof node_id !== 'string' || !node_id.trim()) {
    throw Object.assign(new Error('node_id is required'), { status: 400 });
  }

  const podId = node_id.trim().slice(0, 32);
  const cleanNfcUid = normalizeNfcUid(nfc_uid);
  const rawMac = typeof (mac_address || mac) === 'string'
    ? String(mac_address || mac).replace(/[^a-fA-F0-9]/g, '').toUpperCase()
    : '';
  const cleanMac = rawMac.length === 12 ? rawMac.match(/.{2}/g).join(':') : null;
  const rawRelay = relayed_by ?? hub_node_id ?? hub_id;
  const relayedByRaw = (typeof rawRelay === 'string' && rawRelay.trim()) ? rawRelay.trim().slice(0, 32) : null;
  const relayedBy = (relayedByRaw && relayedByRaw !== podId) ? relayedByRaw : null;
  const nodeRole = relayedBy ? 'node' : normalizeNodeRole(role, 'hub');
  const rssiVal = rssi != null && Number.isFinite(Number(rssi)) ? Math.round(Number(rssi)) : null;
  // Clamp sensor values to MariaDB DECIMAL column bounds so uncalibrated HX711/AHT20 readings never fail with ER_WARN_DATA_OUT_OF_RANGE
  const grossWeight = gross_weight_g != null && Number.isFinite(Number(gross_weight_g))
    ? +Math.max(-99999.99, Math.min(99999.99, Number(gross_weight_g))).toFixed(2)
    : null;
  const humidity = humidity_pct != null && Number.isFinite(Number(humidity_pct))
    ? +Math.max(0, Math.min(100, Number(humidity_pct))).toFixed(2)
    : null;
  const temp = temp_c != null && Number.isFinite(Number(temp_c))
    ? +Math.max(-50, Math.min(150, Number(temp_c))).toFixed(2)
    : null;
  const rawStatus = (typeof status === 'string' && status.trim())
    ? status.trim().toLowerCase().slice(0, 24)
    : ((grossWeight != null || cleanNfcUid) ? 'reading' : 'offline');
  const fwVersion = (typeof firmware_version === 'string' && firmware_version.trim())
    ? firmware_version.trim().slice(0, 24)
    : null;
  const submittedSeq = Number.isInteger(Number(cfg_seq)) ? Number(cfg_seq) : 1;
  const customBayName = (typeof bay_name === 'string' && bay_name.trim())
    ? bay_name.trim().slice(0, 64)
    : null;
  const incomingPrinterLabel = (typeof printer_label === 'string' && printer_label.trim())
    ? printer_label.trim().slice(0, 100)
    : null;
  const incomingIp = (typeof ip_address === 'string' && ip_address.trim())
    ? ip_address.trim().replace(/^::ffff:/, '').slice(0, 45)
    : null;
  const cleanRfidReader = (typeof rfid_reader === 'string' && rfid_reader.trim())
    ? rfid_reader.trim().toUpperCase().slice(0, 16)
    : null;

  const conn = await connOrPool.getConnection();
  try {
    await conn.beginTransaction();

    let globalConfig = null;
    try {
      const [[gc]] = await conn.query(
        'SELECT target_tag_url, cfg_seq, grams_per_deg_c, consumption_threshold_g, temp_unit, rfid_enabled FROM pod_config WHERE id = 1'
      );
      globalConfig = gc;
    } catch {
      try {
        const [[gc]] = await conn.query(
          'SELECT target_tag_url, cfg_seq, grams_per_deg_c, consumption_threshold_g, temp_unit FROM pod_config WHERE id = 1'
        );
        globalConfig = gc;
      } catch {
        try {
          const [[gc]] = await conn.query('SELECT target_tag_url, cfg_seq, grams_per_deg_c FROM pod_config WHERE id = 1');
          globalConfig = gc;
        } catch { /* unmigrated table fallback */ }
      }
    }
    const rfidEnabled = globalConfig?.rfid_enabled == null ? true : Boolean(Number(globalConfig.rfid_enabled));
    const consumptionThresholdG = (num(globalConfig?.consumption_threshold_g) != null && Number(globalConfig.consumption_threshold_g) > 0)
      ? Number(globalConfig.consumption_threshold_g)
      : CONSUMPTION_DEADBAND_G;

    const [[existingPod]] = await conn.query(
      `SELECT p.status, p.current_nfc_uid, p.manual_spool_id, p.missing_tag,
              p.pending_swap_gross_g, p.low_weight_alert_g,
              p.last_spool_id, p.tare_profile_id, p.empty_tare_grams,
              p.max_rh_threshold, p.desiccant_last_recharged_at, p.rh_exceeded_since,
              p.desiccant_alert, p.rh_24h_trend, p.consumption_started_at,
              p.printer_label, p.assigned_printer_id,
              p.candidate_gross_g, p.candidate_count,
              p.last_seen, p.last_seen_at,
              p.net_filament_g AS prev_net_g, p.gross_weight_g AS prev_gross_g,
              ptp.empty_weight_grams AS pod_tp_weight,
              ap.name AS assigned_printer_name
       FROM pods p
       LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
       LEFT JOIN printers ap ON ap.id = p.assigned_printer_id
       WHERE p.pod_id = ?`,
      [podId]
    );

    const effectiveNfcUid = rfidEnabled ? cleanNfcUid : null;
    // Automatic NFC spool swap / removal detection when nfc_uid changes or disappears from a pod:
    // Mark outgoing spool as 'shelved' (preserving its last settled net weight and its own nfc_uid).
    const prevNfcUid = existingPod?.current_nfc_uid || null;
    const prevManualSpoolId = existingPod?.manual_spool_id ?? null;
    const nfcChanged = Boolean(prevNfcUid && effectiveNfcUid && prevNfcUid !== effectiveNfcUid);
    const nfcRemoved = Boolean(prevNfcUid && !effectiveNfcUid);
    let autoShelvedSpool = null;
    if (nfcChanged || nfcRemoved) {
      const [outRows] = await conn.query(
        `SELECT * FROM spools
         WHERE nfc_uid = ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [prevNfcUid, ...INACTIVE_SPOOL_STATUSES]
      );
      if (outRows.length) {
        autoShelvedSpool = outRows[0];
        await conn.query("UPDATE spools SET status = 'shelved' WHERE id = ?", [autoShelvedSpool.id]);
        autoShelvedSpool.status = 'shelved';
      }
    }

    let matchedSpool = null;
    let unknownUid = false;
    let autoProvisioned = false;
    let autoActivatedSpool = false;
    let suggestedDefaults = null;
    let nextManualSpoolId = prevManualSpoolId;

    if (effectiveNfcUid) {
      // NFC tag present takes precedence over any prior manual tagless assignment
      nextManualSpoolId = null;
      // Allow matching 'shelved' spools whose NTAG215 sticker is still attached so they reactivate seamlessly.
      const [spoolRows] = await conn.query(
        `SELECT s.*, stp.empty_weight_grams AS profile_tare_g
         FROM spools s
         LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
         WHERE s.nfc_uid = ? AND s.status NOT IN (${HARD_INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})
         ORDER BY (s.status = 'active') DESC, s.id DESC LIMIT 1 FOR UPDATE`,
        [effectiveNfcUid, ...HARD_INACTIVE_SPOOL_STATUSES]
      );
      if (spoolRows.length) {
        matchedSpool = spoolRows[0];
        if (matchedSpool.status === 'shelved' || (nfcChanged && matchedSpool.status !== 'active')) {
          await conn.query("UPDATE spools SET status = 'active' WHERE id = ?", [matchedSpool.id]);
          matchedSpool.status = 'active';
          autoActivatedSpool = true;
        }
      } else {
        let parsedTagMeta = parseAutoProvisionMetadata(tag_metadata || bambu_tag);
        if (!parsedTagMeta && (openprinttag_hex || openprinttag)) {
          const opt = parseOpenPrintTag(openprinttag_hex || openprinttag);
          if (opt && opt.valid) {
            parsedTagMeta = {
              brand: (opt.brand || 'Prusament').slice(0, 100),
              material: (opt.material || 'PLA').slice(0, 50),
              color_name: (opt.color_name || (opt.color_hex ? inferColorNameFromHex(opt.color_hex) : 'Generic')).slice(0, 50),
              color_hex: opt.color_hex || null,
              nominal_weight_g: opt.initial_weight_g || 1000.00,
              empty_spool_tare_g: opt.empty_spool_tare_g ?? null
            };
          }
        }
        if (parsedTagMeta) {
          matchedSpool = await autoProvisionSpoolFromTag(conn, effectiveNfcUid, parsedTagMeta, grossWeight);
          autoProvisioned = true;
          unknownUid = false;
        } else {
          unknownUid = true;
          // Pre-fill repeat restocks from the last spool this bay held
          if (existingPod?.last_spool_id) {
            const [[last]] = await conn.query(
              'SELECT brand, material, color_name, color_hex, empty_spool_tare_g, tare_profile_id, empty_tare_grams, low_weight_alert_g, initial_weight_g FROM spools WHERE id = ?',
              [existingPod.last_spool_id]
            );
            if (last) {
              suggestedDefaults = {
                brand: last.brand,
                material: last.material,
                color: last.color_name,
                color_hex: last.color_hex,
                empty_spool_tare_g: num(last.empty_tare_grams) ?? num(last.empty_spool_tare_g),
                empty_tare_grams: num(last.empty_tare_grams),
                tare_profile_id: last.tare_profile_id ?? null,
                low_weight_alert_g: num(last.low_weight_alert_g),
                initial_weight_g: num(last.initial_weight_g)
              };
            }
          }
        }
      }
    } else if (nextManualSpoolId) {
      // Manual tagless spool tracking: clear & auto-shelve if spool is lifted off (< 40g) or wildly swapped (+50g jump)
      const liftedOff = grossWeight !== null && grossWeight < 40;
      const suddenSwapJump = grossWeight !== null && existingPod?.prev_gross_g != null
        && (grossWeight - Number(existingPod.prev_gross_g)) >= SWAP_JUMP_G;
      if (liftedOff || suddenSwapJump) {
        const [mOut] = await conn.query(
          `SELECT * FROM spools WHERE id = ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')}) LIMIT 1 FOR UPDATE`,
          [nextManualSpoolId, ...INACTIVE_SPOOL_STATUSES]
        );
        if (mOut.length) {
          autoShelvedSpool = mOut[0];
          await conn.query("UPDATE spools SET status = 'shelved' WHERE id = ?", [autoShelvedSpool.id]);
          autoShelvedSpool.status = 'shelved';
        }
        nextManualSpoolId = null;
      } else {
        const [mRows] = await conn.query(
          `SELECT s.*, stp.empty_weight_grams AS profile_tare_g
           FROM spools s
           LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
           WHERE s.id = ? AND s.status NOT IN (${HARD_INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})
           LIMIT 1 FOR UPDATE`,
          [nextManualSpoolId, ...HARD_INACTIVE_SPOOL_STATUSES]
        );
        if (mRows.length) {
          matchedSpool = mRows[0];
          if (matchedSpool.status === 'shelved') {
            await conn.query("UPDATE spools SET status = 'active' WHERE id = ?", [matchedSpool.id]);
            matchedSpool.status = 'active';
          }
        } else {
          nextManualSpoolId = null;
        }
      }
    }

    // Missing RFID tag alert: spool weight is on the scale (>= 50g), RFID scanning is enabled,
    // and neither an NFC UID nor a manual spool assignment identifies it.
    const missingTag = Boolean(rfidEnabled && !effectiveNfcUid && !matchedSpool && grossWeight !== null && grossWeight >= 50);

    const autoSwapped = Boolean(autoShelvedSpool || autoActivatedSpool || (nfcChanged && matchedSpool));

    // Settled-weight stability filter:
    // - Explicit status === 'settled' (e.g. ESP32 5s stability hold) commits immediately.
    // - Explicit unstable states ('moving', 'lifting', 'unstable', 'printing', 'swapping') reset candidate buffer and never log consumption.
    // - Raw/unflagged readings require SETTLE_SAMPLES_REQUIRED consecutive samples within ±SETTLE_TOLERANCE_G to ignore lift/bump spikes.
    let isSettled = false;
    let effectivePodStatus = rawStatus;
    let nextCandidateGross = null;
    let nextCandidateCount = 0;

    if (rawStatus === 'settled') {
      isSettled = true;
      effectivePodStatus = 'settled';
      nextCandidateGross = grossWeight;
      nextCandidateCount = grossWeight != null ? SETTLE_SAMPLES_REQUIRED : 0;
    } else if (UNSTABLE_STATUSES.has(rawStatus) || rawStatus === 'offline') {
      isSettled = false;
      effectivePodStatus = rawStatus;
      nextCandidateGross = null;
      nextCandidateCount = 0;
    } else if (grossWeight != null) {
      const sameTag = (prevNfcUid || null) === (cleanNfcUid || null);
      const prevCand = num(existingPod?.candidate_gross_g);
      if (sameTag && prevCand !== null && Math.abs(grossWeight - prevCand) <= SETTLE_TOLERANCE_G) {
        nextCandidateCount = Math.min(255, Number(existingPod?.candidate_count || 0) + 1);
        nextCandidateGross = grossWeight;
        if (nextCandidateCount >= SETTLE_SAMPLES_REQUIRED && rawStatus !== 'idle') {
          isSettled = true;
          effectivePodStatus = 'settled';
        } else {
          effectivePodStatus = rawStatus;
        }
      } else {
        nextCandidateCount = 1;
        nextCandidateGross = grossWeight;
        effectivePodStatus = rawStatus === 'idle' ? 'idle' : 'stabilizing';
      }
    }

    const effectiveTare = resolveEffectiveTare({
      spoolCustomTare: matchedSpool?.empty_tare_grams,
      spoolProfileWeight: matchedSpool?.profile_tare_g,
      spoolLegacyTare: matchedSpool?.empty_spool_tare_g ?? matchedSpool?.tare_weight_g,
      nodeCustomTare: existingPod?.empty_tare_grams,
      nodeProfileWeight: existingPod?.pod_tp_weight
    });

    let calculatedNet = null;
    let remainingPct = null;
    if (matchedSpool && grossWeight != null) {
      const calc = computeNetAndPercentage(grossWeight, effectiveTare, matchedSpool.initial_weight_g || 1000);
      calculatedNet = calc.net_filament_grams;
      remainingPct = calc.remaining_percentage;
    }

    let spoolUpdated = false;
    let eventInserted = false;
    let swapDetected = false;
    let swapBaselineSynced = false;
    let consumed = false;
    let deltaG = null;

    if (matchedSpool && !autoProvisioned && isSettled && calculatedNet != null) {
      const currentRemaining = Number(matchedSpool.remaining_weight_g);
      deltaG = +(calculatedNet - currentRemaining).toFixed(2);

      if (nfcChanged || autoActivatedSpool) {
        // Newly scanned spool swapped onto this pod: establish settled baseline without false consumption or +50g swap_pending.
        const nextStatus = calculatedNet <= 0 ? 'depleted' : 'active';
        await conn.query(
          'UPDATE spools SET remaining_weight_g = ?, status = ? WHERE id = ?',
          [calculatedNet, nextStatus, matchedSpool.id]
        );
        matchedSpool.remaining_weight_g = calculatedNet;
        matchedSpool.status = nextStatus;
        spoolUpdated = true;
        swapBaselineSynced = true;
        deltaG = 0;
      } else if (deltaG >= SWAP_JUMP_G) {
        // Tag clip moved onto a heavier (fresh) spool: hold the weight, never log a positive usage event.
        swapDetected = true;
      } else if (deltaG <= -consumptionThresholdG) {
        consumed = true;
        const nextStatus = calculatedNet <= 0
          ? 'depleted'
          : (matchedSpool.status === 'unopened' ? 'active' : matchedSpool.status);

        await conn.query(
          'UPDATE spools SET remaining_weight_g = ?, status = ? WHERE id = ?',
          [calculatedNet, nextStatus, matchedSpool.id]
        );
        spoolUpdated = true;

        const [eventRes] = await conn.query(
          `INSERT INTO spool_usage_events (spool_id, pod_id, previous_net_g, new_net_g, delta_g)
           VALUES (?, ?, ?, ?, ?)`,
          [matchedSpool.id, podId, currentRemaining, calculatedNet, deltaG]
        );
        eventInserted = true;

        // Trigger Square POS inventory sync from settled spool weight thresholds
        try {
          await syncSettledWeight(matchedSpool, Math.abs(deltaG), eventRes.insertId);
        } catch (sqErr) {
          console.error('[nodes:square] Inventory sync error:', sqErr.message);
        }
      }
      // -consumptionThresholdG < delta < +50.0: within deadband / handling noise; spool weight unchanged
    }

    // Environmental health & desiccant saturation evaluation (sustained RH > threshold for > 30 min)
    const rawTs = body?.observed_at ?? body?.timestamp;
    const nowDate = (rawTs && !Number.isNaN(Date.parse(rawTs)))
      ? new Date(rawTs)
      : new Date();
    const rhCfg = resolveEffectiveMaxRh(existingPod?.max_rh_threshold, matchedSpool?.material);
    let nextRhExceededSince = existingPod?.rh_exceeded_since ? new Date(existingPod.rh_exceeded_since) : null;
    let rechargeDesiccant = Boolean(existingPod?.desiccant_alert);
    let rhExceededMinutes = 0;
    let trendInfo = {
      rh_24h_trend: num(existingPod?.rh_24h_trend),
      rh_rate_per_hour: null,
      rh_24h_delta: null,
      reading_count_24h: 0
    };

    if (humidity != null) {
      if (humidity > rhCfg.effective_max_rh_threshold) {
        if (!nextRhExceededSince) nextRhExceededSince = nowDate;
        rhExceededMinutes = Math.max(0, +((nowDate.getTime() - nextRhExceededSince.getTime()) / 60000).toFixed(1));
        rechargeDesiccant = rhExceededMinutes > DESICCANT_SUSTAINED_MINUTES;

        // Accumulate spool moisture exposure hours when mounted spool sits above effective max RH%
        if (matchedSpool) {
          const prevSeenRaw = existingPod?.last_seen_at || existingPod?.last_seen;
          if (prevSeenRaw) {
            const prevSeenMs = new Date(prevSeenRaw).getTime();
            if (Number.isFinite(prevSeenMs)) {
              const elapsedHours = (nowDate.getTime() - prevSeenMs) / 3600000;
              if (elapsedHours > 0) {
                const clampedHours = +Math.min(0.5, elapsedHours).toFixed(4);
                if (clampedHours > 0) {
                  try {
                    await conn.query(
                      'UPDATE spools SET moisture_exposure_hours = ROUND(COALESCE(moisture_exposure_hours, 0) + ?, 2) WHERE id = ?',
                      [clampedHours, matchedSpool.id]
                    );
                    matchedSpool.moisture_exposure_hours = +(Number(matchedSpool.moisture_exposure_hours || 0) + clampedHours).toFixed(2);
                  } catch (dryErr) {
                    if (dryErr.code !== 'ER_BAD_FIELD_ERROR') throw dryErr;
                  }
                }
              }
            }
          }
        }
      } else {
        // Humidity returned to or below threshold: ignore brief lid-open spikes
        nextRhExceededSince = null;
        rhExceededMinutes = 0;
        rechargeDesiccant = false;
      }

      // Record AHT20 reading for 24h humidity trend (deduplicate rapid identical readings < 55s apart)
      const [[lastEnv]] = await conn.query(
        'SELECT humidity_pct, recorded_at FROM pod_env_readings WHERE pod_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1',
        [podId]
      );
      const shouldLogEnv = !lastEnv
        || Boolean(rawTs)
        || (nowDate.getTime() - new Date(lastEnv.recorded_at).getTime()) >= 55000
        || Math.abs(humidity - Number(lastEnv.humidity_pct)) >= 0.5;
      if (shouldLogEnv) {
        await conn.query(
          'INSERT INTO pod_env_readings (pod_id, humidity_pct, temp_c, recorded_at) VALUES (?, ?, ?, ?)',
          [podId, humidity, temp, nowDate]
        );
      }
      trendInfo = await compute24hHumidityTrend(conn, podId, nowDate);
    } else if (nextRhExceededSince) {
      rhExceededMinutes = Math.max(0, +((nowDate.getTime() - nextRhExceededSince.getTime()) / 60000).toFixed(1));
    }

    const envStatus = rechargeDesiccant ? 'RECHARGE_DESICCANT' : (nextRhExceededSince ? 'HIGH_RH' : 'OK');

    // Swap-pending state persists across readings (incl. non-settled ones) until consumption,
    // a swap-confirm, or the tag leaving the bay.
    const wasPending = existingPod?.status === 'swap_pending' && existingPod.current_nfc_uid === effectiveNfcUid && effectiveNfcUid != null;
    const keepPending = !swapDetected && !consumed && wasPending;
    const swapPending = swapDetected || keepPending;

    const storedStatus = swapPending
      ? 'swap_pending'
      : (rechargeDesiccant ? 'RECHARGE_DESICCANT' : effectivePodStatus);
    const storedPendingGross = swapDetected ? grossWeight : keepPending ? num(existingPod.pending_swap_gross_g) : null;
    // While a swap is pending the outgoing spool's tare doesn't apply to what's on the scale.
    const storedNet = swapPending ? null : calculatedNet;

    const nextConsumptionStartedAt = consumed
      ? null
      : ((effectivePodStatus === 'printing' || effectivePodStatus === 'moving')
        ? (existingPod?.consumption_started_at ? new Date(existingPod.consumption_started_at) : nowDate)
        : (existingPod?.consumption_started_at ? new Date(existingPod.consumption_started_at) : null));

    await conn.query(
      `INSERT INTO pods (
         pod_id, bay_name, printer_label, ip_address, mac_address, role, master_pod_id, rssi,
         current_nfc_uid, manual_spool_id, missing_tag, rfid_reader, gross_weight_g, net_filament_g,
         humidity_pct, temp_c, status, firmware_version, cfg_seq, pending_swap_gross_g, last_spool_id,
         rh_exceeded_since, desiccant_alert, rh_24h_trend, consumption_started_at,
         candidate_gross_g, candidate_count, last_seen, last_seen_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         bay_name = IF(bay_name IS NULL OR bay_name = '' OR bay_name = CONCAT('Bay ', pod_id), IF(? IS NOT NULL AND ? <> '', ?, bay_name), bay_name),
         printer_label = COALESCE(printer_label, VALUES(printer_label)),
         ip_address = COALESCE(VALUES(ip_address), ip_address),
         mac_address = COALESCE(VALUES(mac_address), mac_address),
         role = IF(? IS NOT NULL, 'node', role),
         master_pod_id = COALESCE(VALUES(master_pod_id), master_pod_id),
         rssi = COALESCE(VALUES(rssi), rssi),
         current_nfc_uid = VALUES(current_nfc_uid),
         manual_spool_id = VALUES(manual_spool_id),
         missing_tag = VALUES(missing_tag),
         rfid_reader = COALESCE(VALUES(rfid_reader), rfid_reader),
         gross_weight_g = VALUES(gross_weight_g),
         net_filament_g = VALUES(net_filament_g),
         humidity_pct = VALUES(humidity_pct),
         temp_c = VALUES(temp_c),
         status = VALUES(status),
         firmware_version = COALESCE(VALUES(firmware_version), firmware_version),
         pending_ota_version = IF(VALUES(firmware_version) IS NOT NULL AND pending_ota_version = VALUES(firmware_version), NULL, pending_ota_version),
         cfg_seq = GREATEST(cfg_seq, COALESCE(VALUES(cfg_seq), cfg_seq)),
         pending_swap_gross_g = VALUES(pending_swap_gross_g),
         last_spool_id = COALESCE(VALUES(last_spool_id), last_spool_id),
         rh_exceeded_since = VALUES(rh_exceeded_since),
         desiccant_alert = VALUES(desiccant_alert),
         rh_24h_trend = VALUES(rh_24h_trend),
         consumption_started_at = VALUES(consumption_started_at),
         candidate_gross_g = VALUES(candidate_gross_g),
         candidate_count = VALUES(candidate_count),
         last_seen = NOW(),
         last_seen_at = NOW()`,
      [
        podId,
        customBayName || `Bay ${podId}`,
        incomingPrinterLabel,
        incomingIp,
        cleanMac,
        nodeRole,
        relayedBy,
        rssiVal,
        effectiveNfcUid,
        nextManualSpoolId,
        missingTag ? 1 : 0,
        cleanRfidReader,
        grossWeight,
        storedNet,
        humidity,
        temp,
        storedStatus,
        fwVersion,
        submittedSeq,
        storedPendingGross,
        matchedSpool ? matchedSpool.id : null,
        nextRhExceededSince,
        rechargeDesiccant ? 1 : 0,
        trendInfo.rh_24h_trend,
        nextConsumptionStartedAt,
        nextCandidateGross,
        nextCandidateCount,
        customBayName,
        customBayName,
        customBayName,
        relayedBy
      ]
    );

    // Keep any printer slot linked to this pod automatically synced with the pod's current NFC spool
    try {
      await conn.query(
        'UPDATE printer_slots SET assigned_spool_id = ? WHERE assigned_pod_id = ?',
        [matchedSpool ? matchedSpool.id : null, podId]
      );
    } catch { /* ignore if unmigrated */ }

    // Resolve brand-agnostic printer assignment (pod metadata or printer_slots link) for usage rollups
    let linkedPrinterId = existingPod?.assigned_printer_id || null;
    let linkedPrinterLabel = existingPod?.printer_label || existingPod?.assigned_printer_name || null;
    if (!linkedPrinterId || !linkedPrinterLabel) {
      try {
        const [[psRow]] = await conn.query(
          `SELECT ps.printer_id, pr.name AS printer_name, ps.label AS slot_label
           FROM printer_slots ps
           LEFT JOIN printers pr ON pr.id = ps.printer_id
           WHERE ps.assigned_pod_id = ? OR (? IS NOT NULL AND ps.assigned_spool_id = ?)
           ORDER BY (ps.assigned_pod_id = ?) DESC LIMIT 1`,
          [podId, matchedSpool ? matchedSpool.id : null, matchedSpool ? matchedSpool.id : null, podId]
        );
        if (psRow) {
          if (!linkedPrinterId) linkedPrinterId = psRow.printer_id || null;
          if (!linkedPrinterLabel && psRow.printer_name) {
            linkedPrinterLabel = psRow.slot_label ? `${psRow.printer_name} - ${psRow.slot_label}` : psRow.printer_name;
          }
        }
      } catch { /* ignore */ }
    }

    // Record automatic NFC spool swap events AFTER pods upsert so fk_wue_pod is always satisfied
    if (autoShelvedSpool) {
      try {
        await conn.query(
          `INSERT INTO weight_usage_events
             (spool_id, pod_id, printer_id, printer_label, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
           VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?, 'spool_swap')`,
          [
            autoShelvedSpool.id, podId, linkedPrinterId, linkedPrinterLabel,
            autoShelvedSpool.lot_batch_number || null,
            num(existingPod?.prev_gross_g), Number(autoShelvedSpool.remaining_weight_g || 0)
          ]
        );
      } catch (swapErr) {
        console.error('[nodes:swap] Outgoing swap event error:', swapErr.message);
      }
    }
    if (swapBaselineSynced && matchedSpool) {
      try {
        await conn.query(
          `INSERT INTO weight_usage_events
             (spool_id, pod_id, printer_id, printer_label, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
           VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?, 'spool_swap')`,
          [
            matchedSpool.id, podId, linkedPrinterId, linkedPrinterLabel,
            matchedSpool.lot_batch_number || null, grossWeight, calculatedNet
          ]
        );
        await conn.query('UPDATE printer_slots SET assigned_spool_id = ? WHERE assigned_pod_id = ?', [matchedSpool.id, podId]);
      } catch (swapErr) {
        console.error('[nodes:swap] Incoming swap event error:', swapErr.message);
      }
    }

    // Record weight_usage_events & consumption_logs AFTER pods upsert so fk_wue_pod is always satisfied
    if (consumed && matchedSpool && deltaG != null) {
      try {
        const gramsUsed = +Math.abs(deltaG).toFixed(2);
        const cpg = matchedSpool.cost_per_gram != null
          ? Number(matchedSpool.cost_per_gram)
          : computeCostPerGram(matchedSpool.purchase_price ?? matchedSpool.purchase_cost, matchedSpool.initial_weight_g || 1000);
        const estimatedCost = +(gramsUsed * cpg).toFixed(4);
        const startedAt = existingPod?.consumption_started_at ? new Date(existingPod.consumption_started_at) : new Date();
        const activeBatch = await resolveActiveBatchForNode(conn, linkedPrinterId);
        const batchIdStr = activeBatch ? String(activeBatch.id) : (matchedSpool.lot_batch_number || null);
        const prodBatchId = activeBatch ? activeBatch.id : null;
        await conn.query(
          `INSERT INTO consumption_logs (spool_id, pod_id, printer_id, grams_used, estimated_cost, started_at, ended_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
          [
            matchedSpool.id, podId, linkedPrinterId, gramsUsed, estimatedCost, startedAt,
            activeBatch ? `Batch #${activeBatch.id}: ${activeBatch.name}` : 'Auto-logged settled node weight drop'
          ]
        );
        await conn.query(
          `INSERT INTO weight_usage_events
             (spool_id, pod_id, printer_id, printer_label, batch_id, production_batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'consumption')`,
          [
            matchedSpool.id, podId, linkedPrinterId, linkedPrinterLabel, batchIdStr, prodBatchId,
            gramsUsed, num(existingPod?.prev_gross_g), grossWeight, calculatedNet
          ]
        );
        if (activeBatch) {
          await recomputeBatchTotals(conn, activeBatch.id);
        }
      } catch (ledgerErr) {
        console.error('[nodes:ledger] Usage event error:', ledgerErr.message);
      }
    }

    // Pop any pending IDENTIFY or TARE command targeted directly at this pod
    let identifySec = 0;
    let tareNow = false;
    try {
      const [idCmds] = await conn.query(
        `SELECT id, command_type, payload_json FROM pod_commands
         WHERE command_type IN ('IDENTIFY', 'TARE') AND status = 'pending'
           AND (target_pod_id = ? OR (? IS NOT NULL AND target_mac = ?))
         ORDER BY id ASC LIMIT 5`,
        [podId, cleanMac, cleanMac]
      );
      if (idCmds.length) {
        const ids = idCmds.map(c => c.id);
        await conn.query(
          `UPDATE pod_commands SET status = 'dispatched', dispatched_at = NOW() WHERE id IN (${ids.map(() => '?').join(',')})`,
          ids
        );
        for (const c of idCmds) {
          if (c.command_type === 'IDENTIFY') {
            try { identifySec = Math.max(identifySec, Number(JSON.parse(c.payload_json || '{}').duration_sec) || 10); } catch { identifySec = Math.max(identifySec, 10); }
          } else if (c.command_type === 'TARE') {
            tareNow = true;
          }
        }
      }
    } catch { /* unmigrated pod_commands fallback */ }

    // Fetch the stored pod config sequence, linked printer slot, & thermal drift coefficient
    const [[podRow]] = await conn.query(
      `SELECT p.cfg_seq, p.bay_name, p.low_weight_alert_g, p.grams_per_deg_c,
              p.max_rh_threshold, p.desiccant_last_recharged_at, p.pending_ota_version,
              pr.name AS linked_printer_name, ps.slot_number AS linked_slot_number
       FROM pods p
       LEFT JOIN printer_slots ps ON ps.assigned_pod_id = p.pod_id
       LEFT JOIN printers pr ON pr.id = ps.printer_id
       WHERE p.pod_id = ? LIMIT 1`,
      [podId]
    );
    const effectiveSeq = Math.max(podRow?.cfg_seq ?? submittedSeq, globalConfig?.cfg_seq ?? 1);
    const driftCoeff = (podRow?.grams_per_deg_c != null && Number(podRow.grams_per_deg_c) !== 0)
      ? Number(podRow.grams_per_deg_c)
      : Number(globalConfig?.grams_per_deg_c ?? 0);

    await conn.commit();

    const targetTagUrl = resolveTargetTagUrl(matchedSpool, globalConfig?.target_tag_url);
    const alert = computeAlert(storedNet, matchedSpool?.low_weight_alert_g, podRow?.low_weight_alert_g);

    // Fire outbound webhooks on alert transitions (non-blocking after transaction commit)
    const prevAlert = computeAlert(existingPod?.prev_net_g, matchedSpool?.low_weight_alert_g, podRow?.low_weight_alert_g);
    if (alert.low_filament_alert && (!prevAlert.low_filament_alert || consumed)) {
      dispatchWebhookEvent('low_filament', {
        node_id: podId,
        bay_name: podRow?.bay_name || customBayName || podId,
        brand: matchedSpool?.brand,
        material: matchedSpool?.material,
        color_name: matchedSpool?.color_name,
        net_filament_grams: storedNet,
        effective_alert_g: alert.effective_alert_g
      }).catch(() => {});
    }
    if (rechargeDesiccant && !existingPod?.desiccant_alert) {
      dispatchWebhookEvent('desiccant_recharge', {
        node_id: podId,
        bay_name: podRow?.bay_name || customBayName || podId,
        humidity_pct: humidity,
        effective_max_rh_threshold: rhCfg.effective_max_rh_threshold
      }).catch(() => {});
    }

    const outgoing = swapPending && matchedSpool ? spoolSummary(matchedSpool) : null;
    const highHumidityAlert = Boolean(rechargeDesiccant || (humidity != null && humidity > rhCfg.effective_max_rh_threshold));

    const telemetryResult = {
      ok: true,
      unknown_uid: unknownUid,
      auto_provisioned: autoProvisioned,
      provisioned_spool: autoProvisioned ? spoolSummary(matchedSpool) : null,
      auto_swapped: autoSwapped,
      shelved_spool: autoShelvedSpool ? spoolSummary(autoShelvedSpool) : null,
      activated_spool: (autoSwapped && matchedSpool) ? spoolSummary(matchedSpool) : null,
      settled: isSettled,
      consumption_threshold_g: consumptionThresholdG,
      target_tag_url: targetTagUrl,
      cfg_seq: effectiveSeq,
      grams_per_deg_c: driftCoeff,
      net_filament_g: storedNet,
      net_filament_grams: storedNet,
      net_weight_g: storedNet,
      empty_tare_grams: effectiveTare,
      remaining_percentage: swapPending ? null : remainingPct,
      delta_g: deltaG,
      spool_updated: spoolUpdated,
      event_inserted: eventInserted,
      swap_pending: swapPending,
      pending_swap_gross_g: storedPendingGross,
      outgoing_spool: outgoing,
      suggested_defaults: suggestedDefaults,
      env_status: envStatus,
      desiccant_alert: rechargeDesiccant,
      recharge_desiccant: rechargeDesiccant,
      high_humidity_alert: highHumidityAlert,
      max_rh_threshold: rhCfg.node_max_rh_threshold,
      effective_max_rh_threshold: rhCfg.effective_max_rh_threshold,
      material_rh_override: rhCfg.material_rh_override,
      rh_exceeded_since: nextRhExceededSince,
      rh_exceeded_minutes: rhExceededMinutes,
      rh_24h_trend: trendInfo.rh_24h_trend,
      rh_rate_per_hour: trendInfo.rh_rate_per_hour,
      desiccant_last_recharged_at: podRow?.desiccant_last_recharged_at ?? null,
      spool_moisture_exposure_hours: matchedSpool ? (num(matchedSpool.moisture_exposure_hours) ?? 0) : null,
      spool_last_dried_at: matchedSpool ? (matchedSpool.last_dried_at ?? null) : null,
      spool_moisture_health: matchedSpool
        ? computeMoistureHealth(matchedSpool.material, matchedSpool.moisture_exposure_hours, matchedSpool.last_dried_at)
        : null,
      identify_seconds: identifySec,
      tare_now: tareNow,
      temp_unit: (globalConfig?.temp_unit === 'C' ? 'C' : 'F'),
      rfid_enabled: rfidEnabled,
      missing_tag: missingTag,
      manual_spool_id: nextManualSpoolId,
      spool_identified: Boolean(matchedSpool),
      spool_label: matchedSpool ? `${matchedSpool.material || ''} ${matchedSpool.color_name || ''}`.trim().slice(0, 22) : '',
      remaining_meters: (matchedSpool && !swapPending) ? computeRemainingMeters(storedNet, matchedSpool.material) : null,
      ota_update: Boolean(podRow?.pending_ota_version && podRow.pending_ota_version !== fwVersion),
      ota_version: podRow?.pending_ota_version || null,
      ota_url: '/ota/firmware.bin',
      latest_fw: (() => {
        const latest = getLatestKnownFirmwareVersion();
        return latest || null;
      })(),
      fw_update_available: (() => {
        const latest = getLatestKnownFirmwareVersion();
        const curFw = fwVersion || podRow?.firmware_version || null;
        return Boolean(latest && curFw && compareVersions(latest, curFw) > 0);
      })(),
      bay_name: podRow?.bay_name || customBayName || podId,
      linked_printer_name: podRow?.linked_printer_name || '',
      linked_slot_number: podRow?.linked_slot_number != null ? Number(podRow.linked_slot_number) : null,
      ...alert
    };
    publishNodeTelemetryToMqtt({
      node_id: podId,
      bay_name: podRow?.bay_name || customBayName || podId,
      firmware_version: fwVersion || podRow?.firmware_version || null,
      net_filament_grams: storedNet,
      remaining_percentage: remainingPct,
      humidity_pct: humidity,
      temp_c: temp,
      spool_label: matchedSpool ? `${matchedSpool.brand || ''} ${matchedSpool.color_name || ''} ${matchedSpool.material || ''}`.trim() : 'Empty',
      brand: matchedSpool?.brand || null,
      material: matchedSpool?.material || null,
      color_name: matchedSpool?.color_name || null,
      color_hex: matchedSpool?.color_hex || null,
      remaining_meters: (matchedSpool && !swapPending) ? computeRemainingMeters(storedNet, matchedSpool.material) : null,
      rfid_reader: (typeof rfid_reader === 'string' && rfid_reader.trim()) ? rfid_reader.trim() : (podRow?.rfid_reader || null),
      desiccant_alert: rechargeDesiccant,
      low_filament_alert: Boolean(alert?.low_filament_alert)
    });
    return telemetryResult;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

// ---- Nodes Telemetry Routes (Single Node + SpoolCentral-Node Fleet Batch) ----
function formatTelemetryResponse(result) {
  const body = {
    ok: result.ok,
    unknown_uid: result.unknown_uid,
    target_tag_url: result.target_tag_url,
    cfg_seq: result.cfg_seq,
    grams_per_deg_c: result.grams_per_deg_c,
    swap_pending: result.swap_pending,
    net_filament_g: result.net_filament_g,
    net_filament_grams: result.net_filament_grams,
    empty_tare_grams: result.empty_tare_grams,
    remaining_percentage: result.remaining_percentage,
    effective_alert_g: result.effective_alert_g,
    low_filament_alert: result.low_filament_alert,
    env_status: result.env_status,
    desiccant_alert: result.desiccant_alert,
    effective_max_rh_threshold: result.effective_max_rh_threshold,
    rh_24h_trend: result.rh_24h_trend,
    latest_fw: result.latest_fw || null,
    fw_update_available: Boolean(result.fw_update_available)
  };
  if (result.identify_seconds > 0) {
    body.identify = true;
    body.identify_seconds = result.identify_seconds;
  }
  if (result.tare_now) {
    body.tare_now = true;
  }
  if (result.auto_provisioned) {
    body.auto_provisioned = true;
    body.spool = result.provisioned_spool;
  }
  if (result.auto_swapped) {
    body.auto_swapped = true;
    if (result.shelved_spool) body.shelved_spool = result.shelved_spool;
    if (result.activated_spool) body.activated_spool = result.activated_spool;
  }
  if (result.swap_pending) {
    body.pending_swap_gross_g = result.pending_swap_gross_g;
    body.outgoing_spool = result.outgoing_spool;
  }
  if (result.unknown_uid) body.suggested_defaults = result.suggested_defaults;
  return body;
}

const handleTelemetryRequest = wrap(async (req, res) => {
  const payload = req.body || {};
  const reqIp = (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null;
  // Temporary v8.6 -> v8.7 OTA handoff safety: accept payload.pods inbound alongside canonical payload.nodes
  const fleetList = Array.isArray(payload.nodes) ? payload.nodes : (Array.isArray(payload.pods) ? payload.pods : null);
  if (fleetList) {
    const results = [];
    let hubNodeId = null;
    for (let i = 0; i < fleetList.length; i++) {
      const normalized = normalizeNodeFleetEntry(fleetList[i], i, hubNodeId);
      if (!normalized) continue;
      if (i === 0) {
        hubNodeId = normalized.node_id;
        if (!normalized.ip_address && reqIp) normalized.ip_address = reqIp;
      }
      const r = await processNodeTelemetry(pool, normalized);
      results.push({
        node_id: normalized.node_id,
        bay_name: r.bay_name,
        linked_printer_name: r.linked_printer_name,
        linked_slot_number: r.linked_slot_number,
        temp_unit: r.temp_unit,
        rfid_enabled: r.rfid_enabled !== false,
        missing_tag: Boolean(r.missing_tag),
        spool_identified: Boolean(r.spool_identified),
        spool_label: r.spool_label || '',
        remaining_meters: r.remaining_meters,
        ota_update: Boolean(r.ota_update),
        ota_version: r.ota_version || null,
        ota_url: r.ota_update ? (r.ota_url || '/ota/firmware.bin') : null,
        ...formatTelemetryResponse(r)
      });
    }
    return res.json({
      ok: true,
      ingested: results.length,
      temp_unit: results[0]?.temp_unit || 'F',
      rfid_enabled: results[0]?.rfid_enabled !== false,
      nodes: results
    });
  }

  // Also tolerate single-node payloads using compact field names (node, raw_g, settled_g, humidity)
  const single = (!payload.node_id && payload.node)
    ? normalizeNodeFleetEntry(payload, 0, null)
    : { ...payload };
  if (!single.ip_address && !single.relayed_by && !single.hub_id && !single.hub_node_id && reqIp) single.ip_address = reqIp;
  const result = await processNodeTelemetry(pool, single);
  res.json(formatTelemetryResponse(result));
});

router.post(
  ['/api/nodes/telemetry', '/api/nodes/heartbeat'],
  handleTelemetryRequest
);

// ---- Nodes Configuration Routes ----
router.get('/api/nodes/config', wrap(async (req, res) => {
  let config = null;
  try {
    const [[row]] = await pool.query('SELECT * FROM pod_config WHERE id = 1');
    config = row;
  } catch { /* unmigrated table fallback */ }
  const [rawNodes] = await pool.query('SELECT pod_id, bay_name, cfg_seq, grams_per_deg_c, status, firmware_version, last_seen FROM pods ORDER BY pod_id');
  const nodes = rawNodes.map(({ pod_id, ...rest }) => ({ node_id: pod_id, ...rest }));
  res.json({
    cfg_seq: config?.cfg_seq || 1,
    target_tag_url: config?.target_tag_url || process.env.SQUARE_STORE_URL || null,
    grams_per_deg_c: Number(config?.grams_per_deg_c ?? 0),
    consumption_threshold_g: Number(config?.consumption_threshold_g ?? CONSUMPTION_DEADBAND_G),
    temp_unit: config?.temp_unit === 'C' ? 'C' : 'F',
    rfid_enabled: config?.rfid_enabled == null ? true : Boolean(Number(config.rfid_enabled)),
    nodes
  });
}));

router.post('/api/nodes/config', wrap(async (req, res) => {
  const { target_tag_url, node_id, cfg_seq, grams_per_deg_c, consumption_threshold_g, temp_unit, rfid_enabled } = req.body || {};
  const targetNodeId = node_id;

  let nextSeq = (cfg_seq != null && Number.isInteger(Number(cfg_seq)) && Number(cfg_seq) > 0)
    ? Number(cfg_seq)
    : null;

  if (!nextSeq) {
    let curSeq = 1;
    try {
      const [[cur]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1');
      if (cur?.cfg_seq) curSeq = cur.cfg_seq;
    } catch { /* ignore */ }
    nextSeq = curSeq + 1;
  }

  let driftVal = undefined;
  if (grams_per_deg_c !== undefined) {
    const parsedDrift = Number(grams_per_deg_c);
    if (!Number.isFinite(parsedDrift) || parsedDrift < -50 || parsedDrift > 50) {
      throw httpError(400, 'grams_per_deg_c must be a finite number between -50 and 50');
    }
    driftVal = +parsedDrift.toFixed(4);
  }

  let thresholdVal = undefined;
  if (consumption_threshold_g !== undefined) {
    const parsedThreshold = Number(consumption_threshold_g);
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 0.1 || parsedThreshold > 500) {
      throw httpError(400, 'consumption_threshold_g must be a number between 0.1 and 500');
    }
    thresholdVal = +parsedThreshold.toFixed(2);
  }

  let tempUnitVal = undefined;
  if (temp_unit !== undefined) {
    const u = String(temp_unit || '').trim().toUpperCase();
    if (!['F', 'C'].includes(u)) {
      throw httpError(400, 'temp_unit must be "F" or "C"');
    }
    tempUnitVal = u;
  }

  let rfidEnabledVal = undefined;
  if (rfid_enabled !== undefined) {
    rfidEnabledVal = (rfid_enabled === true || rfid_enabled === 1 || rfid_enabled === '1' || rfid_enabled === 'true') ? 1 : 0;
  }

  const urlVal = target_tag_url !== undefined ? (String(target_tag_url || '').trim() || null) : undefined;
  await pool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
  const cfgCols = ['cfg_seq = ?'];
  const cfgParams = [nextSeq];
  if (urlVal !== undefined) { cfgCols.push('target_tag_url = ?'); cfgParams.push(urlVal); }
  if (driftVal !== undefined) { cfgCols.push('grams_per_deg_c = ?'); cfgParams.push(driftVal); }
  if (thresholdVal !== undefined) { cfgCols.push('consumption_threshold_g = ?'); cfgParams.push(thresholdVal); }
  if (tempUnitVal !== undefined) { cfgCols.push('temp_unit = ?'); cfgParams.push(tempUnitVal); }
  if (rfidEnabledVal !== undefined) { cfgCols.push('rfid_enabled = ?'); cfgParams.push(rfidEnabledVal); }
  await pool.query(`UPDATE pod_config SET ${cfgCols.join(', ')} WHERE id = 1`, cfgParams);
  if (rfidEnabledVal === 0) {
    // Immediately clear any active missing-tag alerts when RFID scanning is disabled
    await pool.query('UPDATE pods SET missing_tag = 0');
  }

  if (targetNodeId && targetNodeId !== 'all') {
    if (driftVal !== undefined) {
      await pool.query('UPDATE pods SET cfg_seq = ?, grams_per_deg_c = ? WHERE pod_id = ?', [nextSeq, driftVal, targetNodeId]);
    } else {
      await pool.query('UPDATE pods SET cfg_seq = ? WHERE pod_id = ?', [nextSeq, targetNodeId]);
    }
  } else {
    if (driftVal !== undefined) {
      await pool.query('UPDATE pods SET cfg_seq = ?, grams_per_deg_c = ?', [nextSeq, driftVal]);
    } else {
      await pool.query('UPDATE pods SET cfg_seq = ?', [nextSeq]);
    }
  }

  let finalConfig = null;
  try {
    const [[c]] = await pool.query('SELECT * FROM pod_config WHERE id = 1');
    finalConfig = c;
  } catch { /* ignore */ }

  res.json({
    ok: true,
    cfg_seq: finalConfig?.cfg_seq ?? nextSeq,
    target_tag_url: finalConfig?.target_tag_url ?? urlVal ?? null,
    grams_per_deg_c: Number(finalConfig?.grams_per_deg_c ?? driftVal ?? 0),
    consumption_threshold_g: Number(finalConfig?.consumption_threshold_g ?? thresholdVal ?? CONSUMPTION_DEADBAND_G),
    temp_unit: finalConfig?.temp_unit === 'C' ? 'C' : (tempUnitVal || 'F'),
    rfid_enabled: finalConfig?.rfid_enabled == null ? (rfidEnabledVal !== 0) : Boolean(Number(finalConfig.rfid_enabled)),
    node_id: targetNodeId || 'all'
  });
}));

// ---- Nodes Management & Inspection Routes ----
router.get('/api/nodes', wrap(async (req, res) => {
  const [rows] = await pool.query(`${NODE_SPOOL_JOIN_SQL} ORDER BY p.pod_id`);
  res.json(rows.map(decorateNode));
}));

router.get('/api/nodes/:id', wrap(async (req, res) => {
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.id]);
  if (!pod) return res.status(404).json({ error: 'node not found' });
  res.json(decorateNode(pod));
}));

router.delete('/api/nodes/:id', wrap(async (req, res) => {
  const podId = req.params.id;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[pod]] = await conn.query('SELECT pod_id, mac_address FROM pods WHERE pod_id = ? FOR UPDATE', [podId]);
    if (!pod) {
      await conn.rollback();
      return res.status(404).json({ error: 'node not found' });
    }
    await conn.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [podId]);
    if (pod.mac_address) {
      await conn.query(
        'DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ? OR target_mac = ?',
        [podId, podId, pod.mac_address]
      );
      try {
        await conn.query(
          'DELETE FROM discovered_pods WHERE detected_by_master_id = ? OR mac_address = ?',
          [podId, pod.mac_address]
        );
      } catch { /* unmigrated table fallback */ }
    } else {
      await conn.query(
        'DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?',
        [podId, podId]
      );
      try {
        await conn.query('DELETE FROM discovered_pods WHERE detected_by_master_id = ?', [podId]);
      } catch { /* unmigrated table fallback */ }
    }
    try {
      await conn.query('UPDATE printer_slots SET assigned_pod_id = NULL WHERE assigned_pod_id = ?', [podId]);
    } catch { /* unmigrated table fallback */ }
    await conn.query('DELETE FROM pods WHERE pod_id = ?', [podId]);
    await conn.commit();
    res.json({ ok: true, deleted_node_id: podId });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Manually identify/assign a spool on a node without requiring an NFC tag (or clear manual assignment).
router.post('/api/nodes/:nodeId/assign-spool', wrap(async (req, res) => {
  const podId = req.params.nodeId;
  const { spool_id, new_spool, clear } = req.body || {};
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[pod]] = await conn.query(
      `SELECT p.*, ptp.empty_weight_grams AS pod_tp_weight
       FROM pods p
       LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
       WHERE p.pod_id = ? FOR UPDATE`,
      [podId]
    );
    if (!pod) throw httpError(404, `Node ${podId} not found`);

    if (clear) {
      if (pod.manual_spool_id) {
        await conn.query("UPDATE spools SET status = 'shelved' WHERE id = ? AND status = 'active'", [pod.manual_spool_id]);
      }
      await conn.query('UPDATE pods SET manual_spool_id = NULL, net_filament_g = NULL WHERE pod_id = ?', [podId]);
      try {
        await conn.query('UPDATE printer_slots SET assigned_spool_id = NULL WHERE assigned_pod_id = ?', [podId]);
      } catch { /* ignore */ }
      await conn.commit();
      const [[updated]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
      const decorated = decorateNode(updated);
      return res.json({ ok: true, node: decorated });
    }

    let targetSpoolId = null;
    if (spool_id != null && spool_id !== '') {
      const sid = Number(spool_id);
      if (!Number.isInteger(sid) || sid <= 0) throw httpError(400, 'spool_id must be a positive integer');
      const [[sp]] = await conn.query('SELECT * FROM spools WHERE id = ? FOR UPDATE', [sid]);
      if (!sp) throw httpError(404, `Spool ${sid} not found`);
      if (sp.status === 'archived') throw httpError(400, 'Cannot assign an archived spool');
      await conn.query("UPDATE spools SET status = 'active' WHERE id = ?", [sid]);
      targetSpoolId = sid;
    } else if (new_spool && typeof new_spool === 'object') {
      const brand = String(new_spool.brand || '').trim().slice(0, 100);
      const material = String(new_spool.material || '').trim().slice(0, 50);
      const colorName = String(new_spool.color_name || '').trim().slice(0, 50);
      if (!brand || !material || !colorName) throw httpError(400, 'brand, material, and color_name are required');
      const initialG = Number(new_spool.initial_weight_g || 1000);
      const tareProfileId = new_spool.tare_profile_id ? Number(new_spool.tare_profile_id) : null;
      let profileWeight = null;
      if (tareProfileId) {
        const prof = await getTareProfileById(conn, tareProfileId);
        profileWeight = Number(prof.empty_weight_grams);
      }
      const customTare = new_spool.empty_tare_grams != null && new_spool.empty_tare_grams !== '' ? Number(new_spool.empty_tare_grams) : null;
      const effectiveTare = customTare ?? profileWeight ?? (new_spool.empty_spool_tare_g != null ? Number(new_spool.empty_spool_tare_g) : 140);
      const [[seq]] = await conn.query(
        "SELECT MAX(CAST(SUBSTRING(qr_code_id, 7) AS UNSIGNED)) AS n FROM spools WHERE qr_code_id REGEXP '^SPOOL-[0-9]+$'"
      );
      const qr = `SPOOL-${(seq?.n || 1000) + 1}`;
      const startingRem = pod.gross_weight_g != null
        ? Math.max(0, +(Number(pod.gross_weight_g) - effectiveTare).toFixed(2))
        : initialG;
      const [ins] = await conn.query(
        `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [qr, brand, material, colorName, new_spool.color_hex || null, initialG, startingRem, effectiveTare, effectiveTare, tareProfileId, customTare]
      );
      targetSpoolId = ins.insertId;
    } else {
      throw httpError(400, 'Provide spool_id, new_spool, or clear: true');
    }

    // Detach any other pod that previously held this manual_spool_id
    await conn.query('UPDATE pods SET manual_spool_id = NULL WHERE manual_spool_id = ? AND pod_id <> ?', [targetSpoolId, podId]);

    const [[spoolRow]] = await conn.query(
      `SELECT s.*, stp.empty_weight_grams AS profile_tare_g
       FROM spools s LEFT JOIN spool_tare_profiles stp ON stp.id = s.tare_profile_id
       WHERE s.id = ?`,
      [targetSpoolId]
    );
    const effectiveTare = resolveEffectiveTare({
      spoolCustomTare: spoolRow.empty_tare_grams,
      spoolProfileWeight: spoolRow.profile_tare_g,
      spoolLegacyTare: spoolRow.empty_spool_tare_g ?? spoolRow.tare_weight_g,
      nodeCustomTare: pod.empty_tare_grams,
      nodeProfileWeight: pod.pod_tp_weight
    });
    const nextNet = pod.gross_weight_g != null
      ? Math.max(0, +(Number(pod.gross_weight_g) - effectiveTare).toFixed(2))
      : num(spoolRow.remaining_weight_g);

    await conn.query(
      `UPDATE pods
       SET manual_spool_id = ?, current_nfc_uid = NULL, missing_tag = 0,
           net_filament_g = ?, last_spool_id = ?
       WHERE pod_id = ?`,
      [targetSpoolId, nextNet, targetSpoolId, podId]
    );
    if (nextNet != null && pod.gross_weight_g != null) {
      await conn.query('UPDATE spools SET remaining_weight_g = ? WHERE id = ?', [nextNet, targetSpoolId]);
    }
    try {
      await conn.query('UPDATE printer_slots SET assigned_spool_id = ? WHERE assigned_pod_id = ?', [targetSpoolId, podId]);
    } catch { /* ignore */ }

    await conn.commit();
    const [[updated]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
    const decorated = decorateNode(updated);
    res.json({ ok: true, node: decorated });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Link node to a Printer & Slot (full automation: node NFC + scale drives the slot) or set free-text printer_label.
router.patch('/api/nodes/:nodeId/printer-assignment', wrap(async (req, res) => {
  const podId = req.params.nodeId;
  const rawLabel = req.body?.printer_label;
  const rawPrinterId = req.body?.assigned_printer_id ?? req.body?.printer_id;
  const hasSlotNumber = req.body?.slot_number !== undefined && req.body?.slot_number !== null && req.body?.slot_number !== '';
  const slotNumber = hasSlotNumber ? Number(req.body.slot_number) : null;

  let printerLabel = rawLabel !== undefined && rawLabel !== null
    ? String(rawLabel).trim().slice(0, 100) || null
    : null;
  let assignedPrinterId = rawPrinterId !== undefined && rawPrinterId !== null && String(rawPrinterId).trim()
    ? String(rawPrinterId).trim().slice(0, 50)
    : null;

  const [[existingPod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
  if (!existingPod) throw httpError(404, 'node not found');

  if (assignedPrinterId) {
    const [[pr]] = await pool.query('SELECT id, name, slot_count FROM printers WHERE id = ?', [assignedPrinterId]);
    if (!pr) throw httpError(404, 'assigned_printer_id not found');

    if (slotNumber !== null) {
      if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > Math.max(1, Number(pr.slot_count) || 1)) {
        throw httpError(400, `slot_number must be between 1 and ${Math.max(1, Number(pr.slot_count) || 1)}`);
      }
      // Unlink this pod from any other slot first (one physical pod feeds one slot)
      await pool.query('UPDATE printer_slots SET assigned_pod_id = NULL WHERE assigned_pod_id = ?', [podId]);
      await pool.query(
        `INSERT INTO printer_slots (printer_id, slot_number, label, assigned_pod_id, assigned_spool_id)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE assigned_pod_id = VALUES(assigned_pod_id), assigned_spool_id = VALUES(assigned_spool_id)`,
        [pr.id, slotNumber, `Tool ${slotNumber}`, podId, existingPod.spool_id || null]
      );
      const [[slotRow]] = await pool.query(
        'SELECT label FROM printer_slots WHERE printer_id = ? AND slot_number = ?',
        [pr.id, slotNumber]
      );
      if (!printerLabel) printerLabel = `${pr.name} · ${slotRow?.label || `Slot ${slotNumber}`}`.slice(0, 100);
    } else if (!printerLabel) {
      printerLabel = pr.name;
    }
  } else {
    // Explicit unlink request (printer_id: null or slot_number: null)
    if (req.body?.printer_id === null || req.body?.assigned_printer_id === null || req.body?.slot_number === null) {
      await pool.query('UPDATE printer_slots SET assigned_pod_id = NULL WHERE assigned_pod_id = ?', [podId]);
    } else if (printerLabel) {
      const [[pr]] = await pool.query('SELECT id FROM printers WHERE LOWER(name) = LOWER(?) LIMIT 1', [printerLabel]);
      if (pr) assignedPrinterId = pr.id;
    }
  }

  await pool.query(
    'UPDATE pods SET printer_label = ?, assigned_printer_id = ? WHERE pod_id = ?',
    [printerLabel, assignedPrinterId, podId]
  );
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
  res.json(decorateNode(pod));
}));

// Per-bay low-weight swap threshold (grams). 0 disables the alert.
router.patch('/api/nodes/:nodeId/alert-threshold', wrap(async (req, res) => {
  const value = num(req.body?.low_weight_alert_g);
  if (value === null || value < 0 || value > 99999.99) {
    throw httpError(400, 'low_weight_alert_g must be a number between 0 and 99999.99 (0 disables the alert)');
  }
  const [r] = await pool.query('UPDATE pods SET low_weight_alert_g = ? WHERE pod_id = ?', [+value.toFixed(2), req.params.nodeId]);
  if (!r.affectedRows) throw httpError(404, 'node not found');
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.nodeId]);
  res.json(decorateNode(pod));
}));

// Per-bay maximum relative humidity threshold (% RH) for desiccant saturation monitoring.
router.patch('/api/nodes/:nodeId/env-threshold', wrap(async (req, res) => {
  const value = num(req.body?.max_rh_threshold);
  if (value === null || value < 5 || value > 95) {
    throw httpError(400, 'max_rh_threshold must be a number between 5 and 95 (% RH)');
  }
  const threshold = +value.toFixed(2);
  const [r] = await pool.query('UPDATE pods SET max_rh_threshold = ? WHERE pod_id = ?', [threshold, req.params.nodeId]);
  if (!r.affectedRows) throw httpError(404, 'node not found');

  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.nodeId]);
  const rhCfg = resolveEffectiveMaxRh(threshold, pod.spool_id ? pod.material : null);
  if (pod.humidity_pct != null && Number(pod.humidity_pct) <= rhCfg.effective_max_rh_threshold && (pod.rh_exceeded_since || pod.desiccant_alert)) {
    await pool.query(
      "UPDATE pods SET rh_exceeded_since = NULL, desiccant_alert = 0, status = IF(status = 'RECHARGE_DESICCANT', 'settled', status) WHERE pod_id = ?",
      [req.params.nodeId]
    );
    const [[refreshed]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.nodeId]);
    return res.json(decorateNode(refreshed));
  }
  res.json(decorateNode(pod));
}));

// Reset desiccant saturation alert and record fresh silica timestamp.
router.post('/api/nodes/:nodeId/desiccant-refreshed', wrap(async (req, res) => {
  const [r] = await pool.query(
    `UPDATE pods
     SET desiccant_last_recharged_at = NOW(),
         rh_exceeded_since = NULL,
         desiccant_alert = 0,
         status = IF(status = 'RECHARGE_DESICCANT', 'settled', status)
     WHERE pod_id = ?`,
    [req.params.nodeId]
  );
  if (!r.affectedRows) throw httpError(404, 'node not found');
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.nodeId]);
  const decorated = decorateNode(pod);
  res.json({ ok: true, node: decorated });
}));

// 24-hour AHT20 environmental history and humidity trend for a node.
router.get('/api/nodes/:nodeId/env-history', wrap(async (req, res) => {
  const [[pod]] = await pool.query('SELECT pod_id FROM pods WHERE pod_id = ?', [req.params.nodeId]);
  if (!pod) throw httpError(404, 'node not found');
  const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 24));
  const [readings] = await pool.query(
    `SELECT humidity_pct, temp_c, recorded_at
     FROM pod_env_readings
     WHERE pod_id = ? AND recorded_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)
     ORDER BY recorded_at ASC`,
    [req.params.nodeId, hours]
  );
  const trend = await compute24hHumidityTrend(pool, req.params.nodeId);
  res.json({ node_id: req.params.nodeId, hours, ...trend, readings });
}));

/**
 * Confirm a detected tag transfer. Outgoing spool is retired (empty) or shelved (partial, weight kept);
 * both release the NFC UID, which moves to a newly created active spool weighed from pending_swap_gross_g.
 */
export async function confirmSwap(connOrPool, podId, body = {}) {
  const { action, new_spool: input = {}, sync_writeoff = true, manual = false, gross_weight_g } = body;
  if (!['retire_empty', 'shelve_partial'].includes(action)) {
    throw httpError(400, 'action must be "retire_empty" or "shelve_partial"');
  }

  const conn = await connOrPool.getConnection();
  let writeOff = null;
  let result;
  try {
    await conn.beginTransaction();

    const [[pod]] = await conn.query('SELECT * FROM pods WHERE pod_id = ? FOR UPDATE', [podId]);
    if (!pod) throw httpError(404, 'node not found');
    const isPending = pod.status === 'swap_pending' && pod.pending_swap_gross_g != null;
    const swapGross = isPending
      ? Number(pod.pending_swap_gross_g)
      : (manual === true ? (num(gross_weight_g) ?? num(pod.gross_weight_g)) : null);
    if (!pod.current_nfc_uid || swapGross == null) {
      throw httpError(409, 'No spool swap is pending for this node');
    }

    const [[outgoing]] = await conn.query(
      `SELECT * FROM spools WHERE nfc_uid = ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')}) FOR UPDATE`,
      [pod.current_nfc_uid, ...INACTIVE_SPOOL_STATUSES]
    );
    if (!outgoing) throw httpError(409, 'The outgoing spool for this tag no longer exists');

    // New spool fields default to the outgoing spool (repeat restock of the same filament)
    const brand = String(input.brand ?? outgoing.brand ?? '').trim();
    const material = String(input.material ?? outgoing.material ?? '').trim();
    const color = String(input.color ?? input.color_name ?? outgoing.color_name ?? '').trim();
    if (!brand || !material || !color) throw httpError(400, 'new_spool brand, material and color are required');
    if (brand.length > 100 || material.length > 50 || color.length > 50) throw httpError(400, 'new_spool text fields are too long');

    const inputProfileId = input.tare_profile_id != null && input.tare_profile_id !== '' ? Number(input.tare_profile_id) : (input.tare_profile_id === null ? null : (outgoing.tare_profile_id ?? null));
    let profileWeight = null;
    if (inputProfileId != null) {
      const prof = await getTareProfileById(conn, inputProfileId);
      profileWeight = Number(prof.empty_weight_grams);
    }
    const customTare = input.empty_tare_grams !== undefined ? num(input.empty_tare_grams) : null;
    const tare = customTare ?? num(input.empty_spool_tare_g) ?? profileWeight ?? num(outgoing.empty_tare_grams) ?? num(outgoing.empty_spool_tare_g) ?? 200;
    if (tare <= 0 || tare > 99999.99) throw httpError(400, 'new_spool.empty_spool_tare_g must be a positive number');
    const alertG = input.low_weight_alert_g === undefined ? num(outgoing.low_weight_alert_g) : num(input.low_weight_alert_g);
    if (alertG !== null && (alertG < 0 || alertG > 99999.99)) throw httpError(400, 'new_spool.low_weight_alert_g must be >= 0');

    // 1. Outgoing spool releases the tag
    const outgoingRemaining = Number(outgoing.remaining_weight_g);
    if (action === 'retire_empty') {
      await conn.query("UPDATE spools SET status = 'empty', remaining_weight_g = 0, nfc_uid = NULL WHERE id = ?", [outgoing.id]);
      if (outgoingRemaining > 0) {
        const [ev] = await conn.query(
          `INSERT INTO spool_usage_events (spool_id, pod_id, previous_net_g, new_net_g, delta_g) VALUES (?, ?, ?, 0, ?)`,
          [outgoing.id, podId, outgoingRemaining, -outgoingRemaining]
        );
        writeOff = { eventId: ev.insertId, grams: outgoingRemaining };
      }
    } else {
      const locInfo = body.storage_location ? await upsertStorageLocation(conn, body.storage_location) : null;
      if (locInfo) {
        await conn.query(
          "UPDATE spools SET status = 'shelved', nfc_uid = NULL, storage_location = ?, location_id = ? WHERE id = ?",
          [locInfo.name, locInfo.id, outgoing.id]
        );
      } else {
        await conn.query("UPDATE spools SET status = 'shelved', nfc_uid = NULL WHERE id = ?", [outgoing.id]);
      }
    }

    // 2. Incoming spool takes the tag, weighed from the held (or manually supplied) gross reading
    const remaining = Math.max(0, +(swapGross - tare).toFixed(2));
    const initial = num(input.initial_weight_g) ?? Math.max(Number(outgoing.initial_weight_g) || 1000, remaining);
    if (initial < remaining) throw httpError(400, `new_spool.initial_weight_g must be at least ${remaining} g`);
    const sameFilament = brand === outgoing.brand && material === outgoing.material && color === outgoing.color_name;

    let newSpoolId = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const [[seq]] = await conn.query(
        "SELECT MAX(CAST(SUBSTRING(qr_code_id, 7) AS UNSIGNED)) AS n FROM spools WHERE qr_code_id REGEXP '^SPOOL-[0-9]+$'"
      );
      const qr = `SPOOL-${(seq?.n || 1000) + attempt}`;
      try {
        const [ins] = await conn.query(
          `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, type_id, initial_weight_g,
             remaining_weight_g, tare_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, low_weight_alert_g, purchase_cost, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          [qr, pod.current_nfc_uid, brand, material, color,
            input.color_hex ?? (sameFilament ? outgoing.color_hex : null),
            sameFilament ? outgoing.type_id : null,
            initial, remaining, tare, tare, inputProfileId, customTare, alertG,
            num(input.purchase_cost) ?? (sameFilament ? Number(outgoing.purchase_cost || 0) : 0)]
        );
        newSpoolId = ins.insertId;
        break;
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY' && String(e.sqlMessage || '').includes('qr_code_id') && attempt < 5) continue;
        throw e;
      }
    }

    // The bay feeds the same printer slot, so the new spool takes over any slot the outgoing one occupied
    let swapPrinterId = null;
    try {
      const [[ps]] = await conn.query(
        'SELECT printer_id FROM printer_slots WHERE assigned_pod_id = ? OR assigned_spool_id = ? LIMIT 1',
        [podId, outgoing.id]
      );
      swapPrinterId = ps?.printer_id || null;
      await conn.query('UPDATE printer_slots SET assigned_spool_id = ? WHERE assigned_spool_id = ?', [newSpoolId, outgoing.id]);
    } catch { /* ignore if unmigrated */ }

    try {
      if (action === 'retire_empty' && outgoingRemaining > 0) {
        await conn.query(
          `INSERT INTO weight_usage_events (spool_id, pod_id, printer_id, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'spool_swap')`,
          [outgoing.id, podId, swapPrinterId, outgoing.lot_batch_number || null, outgoingRemaining, num(pod.gross_weight_g), swapGross]
        );
      }
      await conn.query(
        `INSERT INTO weight_usage_events (spool_id, pod_id, printer_id, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, ?, ?, ?, 0, NULL, ?, ?, 'initial_weigh')`,
        [newSpoolId, podId, swapPrinterId, null, swapGross, remaining]
      );
    } catch { /* ignore if unmigrated */ }

    await conn.query(
      `UPDATE pods SET status = 'settled', pending_swap_gross_g = NULL, last_spool_id = ?, gross_weight_g = ?, net_filament_g = ? WHERE pod_id = ?`,
      [newSpoolId, swapGross, remaining, podId]
    );

    await conn.commit();

    const [[outRow]] = await connOrPool.query('SELECT * FROM spools WHERE id = ?', [outgoing.id]);
    const [[newRow]] = await connOrPool.query('SELECT * FROM spools WHERE id = ?', [newSpoolId]);
    const [[podRow]] = await connOrPool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
    const decorated = decorateNode(podRow);
    result = {
      ok: true,
      action,
      outgoing_spool: spoolSummary(outRow),
      new_spool: spoolSummary(newRow),
      node: decorated
    };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  // 3. Trigger existing Square POS inventory sync checks (after commit)
  result.square_synced = [];
  if (writeOff && sync_writeoff !== false) {
    try {
      result.square_synced = await syncSettledWeight(result.outgoing_spool, writeOff.grams, writeOff.eventId);
    } catch (sqErr) {
      console.error('[nodes:square] Swap sync error:', sqErr.message);
      result.square_error = sqErr.message;
    }
  }
  return result;
}

router.post('/api/nodes/:nodeId/swap-confirm', wrap(async (req, res) => {
  res.json(await confirmSwap(pool, req.params.nodeId, req.body || {}));
}));

// Dismiss a false-positive swap_pending alert (e.g. hand pressure / bump while testing) without modifying inventory.
router.post('/api/nodes/:nodeId/swap-dismiss', wrap(async (req, res) => {
  const podId = req.params.nodeId;
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
  if (!pod) throw httpError(404, 'node not found');

  const effTare = resolveEffectiveTare({
    spoolCustomTare: pod.spool_empty_tare_grams,
    spoolProfileWeight: pod.spool_tp_weight,
    spoolLegacyTare: pod.empty_spool_tare_g,
    nodeCustomTare: pod.empty_tare_grams,
    nodeProfileWeight: pod.pod_tp_weight
  });
  const recalcNet = (pod.spool_id && pod.gross_weight_g != null)
    ? Math.max(0, +(Number(pod.gross_weight_g) - effTare).toFixed(2))
    : null;
  const nextStatus = pod.desiccant_alert
    ? 'RECHARGE_DESICCANT'
    : (pod.current_nfc_uid ? 'settled' : 'idle');

  await pool.query(
    'UPDATE pods SET status = ?, pending_swap_gross_g = NULL, net_filament_g = ? WHERE pod_id = ?',
    [nextStatus, recalcNet, podId]
  );
  const [[refreshed]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
  const decorated = decorateNode(refreshed);
  res.json({ ok: true, dismissed: true, node: decorated });
}));

/**
 * Captures the pod's current live load-cell reading (gross_weight_g) as the empty tare weight
 * for the spool's linked tare profile (or creates/updates a profile and links the spool & pod).
 */
export async function recordEmptyTare(connOrPool, podId, body = {}) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return await _recordEmptyTareOnce(connOrPool, podId, body);
    } catch (e) {
      if ((e.code === 'ER_LOCK_DEADLOCK' || e.code === 'ER_CHECKREAD') && attempt < 5) {
        await new Promise(r => setTimeout(r, 35 * attempt));
        continue;
      }
      throw e;
    }
  }
}

async function _recordEmptyTareOnce(connOrPool, podId, body = {}) {
  const conn = await connOrPool.getConnection();
  try {
    await conn.beginTransaction();

    const [[pod]] = await conn.query('SELECT * FROM pods WHERE pod_id = ? FOR UPDATE', [podId]);
    if (!pod) throw httpError(404, 'node not found');

    const liveGross = num(body.gross_weight_g) ?? num(pod.gross_weight_g);
    if (liveGross === null || liveGross <= 0 || liveGross > 5000) {
      throw httpError(400, 'Node has no valid live gross weight reading (> 0 g) to record as empty tare');
    }
    const recordedWeight = +liveGross.toFixed(2);

    let spool = null;
    if (pod.current_nfc_uid) {
      const [[sp]] = await conn.query(
        `SELECT * FROM spools WHERE nfc_uid = ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [pod.current_nfc_uid, ...INACTIVE_SPOOL_STATUSES]
      );
      if (sp) spool = sp;
    }

    const reqProfileId = body.tare_profile_id != null && body.tare_profile_id !== '' ? Number(body.tare_profile_id) : null;
    const createNew = body.create_new_profile === true;
    const existingProfileId = !createNew ? (reqProfileId ?? spool?.tare_profile_id ?? pod.tare_profile_id ?? null) : null;

    let profile = null;
    if (existingProfileId && !createNew) {
      const found = await getTareProfileById(conn, existingProfileId);
      const notes = body.notes !== undefined
        ? (String(body.notes || '').trim().slice(0, 255) || null)
        : found.notes;
      await conn.query(
        'UPDATE spool_tare_profiles SET empty_weight_grams = ?, notes = ? WHERE id = ?',
        [recordedWeight, notes, found.id]
      );
      [[profile]] = await conn.query('SELECT * FROM spool_tare_profiles WHERE id = ?', [found.id]);
    } else {
      const brand = String(body.brand || spool?.brand || 'Generic').trim().slice(0, 100);
      const spoolMaterial = String(body.spool_material || 'Plastic').trim().slice(0, 50);
      const spoolSize = Number.isFinite(Number(body.spool_size_grams)) && Number(body.spool_size_grams) > 0
        ? Math.round(Number(body.spool_size_grams))
        : Math.round(Number(spool?.initial_weight_g) || 1000);
      const notes = body.notes != null && String(body.notes).trim()
        ? String(body.notes).trim().slice(0, 255)
        : `Calibrated from ${pod.bay_name || podId} live scale`;

      await conn.query(
        `INSERT INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           empty_weight_grams = VALUES(empty_weight_grams),
           notes = COALESCE(VALUES(notes), notes)`,
        [brand, spoolMaterial, spoolSize, recordedWeight, notes]
      );
      [[profile]] = await conn.query(
        'SELECT * FROM spool_tare_profiles WHERE brand = ? AND spool_material = ? AND spool_size_grams = ?',
        [brand, spoolMaterial, spoolSize]
      );
    }

    // Sync legacy empty_spool_tare_g on all spools linked to this profile without custom overrides
    await conn.query(
      'UPDATE spools SET empty_spool_tare_g = ? WHERE tare_profile_id = ? AND empty_tare_grams IS NULL',
      [recordedWeight, profile.id]
    );

    if (spool) {
      await conn.query(
        'UPDATE spools SET tare_profile_id = ?, empty_tare_grams = NULL, empty_spool_tare_g = ?, remaining_weight_g = 0 WHERE id = ?',
        [profile.id, recordedWeight, spool.id]
      );
    }

    await conn.query(
      'UPDATE pods SET tare_profile_id = ?, empty_tare_grams = NULL, gross_weight_g = ?, net_filament_g = 0 WHERE pod_id = ?',
      [profile.id, recordedWeight, podId]
    );

    await conn.commit();

    const [[podRow]] = await connOrPool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [podId]);
    const decorated = decorateNode(podRow);
    return {
      ok: true,
      recorded_tare_grams: recordedWeight,
      profile: {
        ...profile,
        empty_weight_grams: Number(profile.empty_weight_grams),
        spool_size_grams: Number(profile.spool_size_grams),
        label: formatTareProfileLabel(profile.brand, profile.spool_material, profile.spool_size_grams)
      },
      node: decorated
    };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

router.post('/api/nodes/:id/record-empty-tare', wrap(async (req, res) => {
  res.json(await recordEmptyTare(pool, req.params.id, req.body || {}));
}));

router.get('/api/nodes/:id/events', wrap(async (req, res) => {
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const [rows] = await pool.query(
    `SELECT e.*, s.qr_code_id, s.brand, s.material, s.color_name,
            COALESCE(NULLIF(e.printer_label, ''), pr.name) AS printer_name
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     LEFT JOIN printers pr ON pr.id = e.printer_id
     WHERE e.pod_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`,
    [req.params.id, limit]
  );
  res.json(rows.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null })));
}));

function buildUsageRollups(events) {
  const byDayMap = new Map();
  const byPrinterMap = new Map();
  let totalConsumedG = 0;
  let consumptionCount = 0;

  for (const ev of events) {
    const delta = Number(ev.delta_g || 0);
    const isConsumption = ev.event_type === 'consumption' && delta > 0;
    if (isConsumption) {
      totalConsumedG += delta;
      consumptionCount++;
      const dayKey = ev.created_at ? new Date(ev.created_at).toISOString().slice(0, 10) : 'Unknown';
      const dEntry = byDayMap.get(dayKey) || { date: dayKey, grams_used: 0, sessions: 0 };
      dEntry.grams_used = +(dEntry.grams_used + delta).toFixed(2);
      dEntry.sessions += 1;
      byDayMap.set(dayKey, dEntry);

      const pKey = (ev.printer_name || ev.printer_label || 'Unassigned').trim() || 'Unassigned';
      const pEntry = byPrinterMap.get(pKey) || { printer: pKey, grams_used: 0, sessions: 0 };
      pEntry.grams_used = +(pEntry.grams_used + delta).toFixed(2);
      pEntry.sessions += 1;
      byPrinterMap.set(pKey, pEntry);
    }
  }

  return {
    summary: {
      total_consumed_g: +totalConsumedG.toFixed(2),
      consumption_sessions: consumptionCount,
      event_count: events.length
    },
    by_day: [...byDayMap.values()].sort((a, b) => b.date.localeCompare(a.date)),
    by_printer: [...byPrinterMap.values()].sort((a, b) => b.grams_used - a.grams_used)
  };
}

// Node Detail & Weight Usage Timeline
router.get('/api/nodes/:id/timeline', wrap(async (req, res) => {
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.id]);
  if (!pod) return res.status(404).json({ error: 'node not found' });
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
  const [events] = await pool.query(
    `SELECT e.*, s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
            COALESCE(NULLIF(e.printer_label, ''), pr.name) AS printer_name
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     LEFT JOIN printers pr ON pr.id = e.printer_id
     WHERE e.pod_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`,
    [req.params.id, limit]
  );
  const cleanEvents = events.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null }));
  const rollups = buildUsageRollups(cleanEvents);
  const decorated = decorateNode(pod);
  res.json({
    node: decorated,
    ...rollups,
    events: cleanEvents
  });
}));

// Spool Detail & Weight Usage Timeline
router.get('/api/spools/:id/timeline', wrap(async (req, res) => {
  const [[spoolRow]] = await pool.query(
    `SELECT s.*, tp.brand AS tp_brand, tp.spool_material AS tp_material,
            tp.spool_size_grams AS tp_size, tp.empty_weight_grams AS tp_weight
     FROM spools s
     LEFT JOIN spool_tare_profiles tp ON tp.id = s.tare_profile_id
     WHERE s.id = ?`,
    [req.params.id]
  );
  if (!spoolRow) return res.status(404).json({ error: 'spool not found' });

  const effectiveTare = resolveEffectiveTare({
    spoolCustomTare: spoolRow.empty_tare_grams,
    spoolProfileWeight: spoolRow.tp_weight,
    spoolLegacyTare: spoolRow.empty_spool_tare_g ?? spoolRow.tare_weight_g
  });
  const rem = Number(spoolRow.remaining_weight_g || 0);
  const init = Number(spoolRow.initial_weight_g || 1000);
  const spool = {
    ...spoolRow,
    effective_tare_grams: effectiveTare,
    tare_profile_label: spoolRow.tare_profile_id ? formatTareProfileLabel(spoolRow.tp_brand, spoolRow.tp_material, spoolRow.tp_size) : null,
    remaining_percentage: init > 0 ? Math.max(0, Math.min(100, +((rem / init) * 100).toFixed(1))) : 0,
    estimated_gross_grams: +(rem + effectiveTare).toFixed(2)
  };

  let mountedNode = null;
  if (spoolRow.nfc_uid) {
    const [[mp]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.current_nfc_uid = ? LIMIT 1`, [spoolRow.nfc_uid]);
    if (mp) mountedNode = decorateNode(mp);
  }

  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
  const [events] = await pool.query(
    `SELECT e.*, p.bay_name AS node_bay_name,
            COALESCE(NULLIF(e.printer_label, ''), pr.name, p.printer_label) AS printer_name
     FROM weight_usage_events e
     LEFT JOIN pods p ON p.pod_id = e.pod_id
     LEFT JOIN printers pr ON pr.id = e.printer_id
     WHERE e.spool_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`,
    [req.params.id, limit]
  );
  const cleanEvents = events.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null }));
  const rollups = buildUsageRollups(cleanEvents);
  res.json({
    spool,
    mounted_node: mountedNode,
    ...rollups,
    events: cleanEvents
  });
}));

// Endpoint to bind an NFC tag UID to an existing spool
router.post('/api/spools/:id/nfc', wrap(async (req, res) => {
  const cleanUid = normalizeNfcUid(req.body.nfc_uid);
  if (!cleanUid) {
    return res.status(400).json({ error: 'Valid nfc_uid hex string is required' });
  }

  // Check if UID is already bound to another active spool
  const [[existing]] = await pool.query(
    `SELECT id, qr_code_id FROM spools WHERE nfc_uid = ? AND id <> ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})`,
    [cleanUid, req.params.id, ...INACTIVE_SPOOL_STATUSES]
  );
  if (existing) {
    return res.status(409).json({
      error: `NFC UID ${cleanUid} is already bound to spool ${existing.qr_code_id} (ID ${existing.id})`
    });
  }

  const updates = ['nfc_uid = ?'];
  const params = [cleanUid];
  if (req.body.empty_spool_tare_g != null && Number.isFinite(Number(req.body.empty_spool_tare_g))) {
    updates.push('empty_spool_tare_g = ?');
    params.push(Math.max(1, Number(req.body.empty_spool_tare_g)));
  }
  params.push(req.params.id);

  await pool.query(`UPDATE spools SET ${updates.join(', ')} WHERE id = ?`, params);
  const [[spool]] = await pool.query('SELECT * FROM spools WHERE id = ?', [req.params.id]);
  if (!spool) return res.status(404).json({ error: 'spool not found' });
  res.json(spool);
}));

// Quick-assign modal endpoint: link a node's unassigned NFC tag to an existing or new spool
router.post('/api/nodes/bind', wrap(async (req, res) => {
  const { node_id, nfc_uid, spool_id, empty_spool_tare_g, empty_tare_grams, tare_profile_id, new_spool } = req.body || {};
  const targetNodeId = node_id;
  const cleanUid = normalizeNfcUid(nfc_uid);
  if (!cleanUid) return res.status(400).json({ error: 'Valid nfc_uid hex string is required' });

  // Check if UID is already bound to an active spool
  const [[existing]] = await pool.query(
    `SELECT id, qr_code_id FROM spools WHERE nfc_uid = ? AND status NOT IN (${INACTIVE_SPOOL_STATUSES.map(() => '?').join(',')})`,
    [cleanUid, ...INACTIVE_SPOOL_STATUSES]
  );
  if (existing && (!spool_id || existing.id !== Number(spool_id))) {
    return res.status(409).json({
      error: `NFC UID ${cleanUid} is already bound to spool ${existing.qr_code_id} (ID ${existing.id})`
    });
  }

  let targetSpoolId = spool_id ? Number(spool_id) : null;
  const reqProfileId = (new_spool?.tare_profile_id ?? tare_profile_id);
  const cleanProfileId = reqProfileId != null && reqProfileId !== '' ? Number(reqProfileId) : null;
  let profileWeight = null;
  if (cleanProfileId != null) {
    const prof = await getTareProfileById(pool, cleanProfileId);
    profileWeight = Number(prof.empty_weight_grams);
  }
  const customOverride = num(new_spool?.empty_tare_grams ?? empty_tare_grams);
  const tareWeight = customOverride ?? profileWeight ?? (Number.isFinite(Number(empty_spool_tare_g)) && Number(empty_spool_tare_g) > 0
    ? Number(empty_spool_tare_g) : 200.00);

  if (new_spool) {
    const brand = (new_spool.brand || 'Overture').trim();
    const material = (new_spool.material || 'PLA').trim();
    const colorName = (new_spool.color_name || new_spool.color || 'Generic').trim();
    const initial = Number(new_spool.initial_weight_g) || 1000.00;
    const tare = customOverride ?? profileWeight ?? (Number(new_spool.empty_spool_tare_g) || tareWeight);
    const colorHex = new_spool.color_hex || null;
    const alertG = num(new_spool.low_weight_alert_g);

    for (let attempt = 1; attempt <= 3; attempt++) {
      const [[r]] = await pool.query(
        "SELECT MAX(CAST(SUBSTRING(qr_code_id, 7) AS UNSIGNED)) AS n FROM spools WHERE qr_code_id REGEXP '^SPOOL-[0-9]+$'"
      );
      const nextQr = `SPOOL-${(r?.n || 1000) + attempt}`;
      try {
        const [ins] = await pool.query(
          `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, low_weight_alert_g, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          [nextQr, cleanUid, brand, material, colorName, colorHex, initial, initial, tare, tare, cleanProfileId, customOverride, alertG]
        );
        targetSpoolId = ins.insertId;
        break;
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY' && String(e.sqlMessage || '').includes('qr_code_id') && attempt < 3) continue;
        throw e;
      }
    }
  } else if (targetSpoolId) {
    const updates = ['nfc_uid = ?', "status = IF(status IN ('shelved', 'unopened'), 'active', status)"];
    const params = [cleanUid];
    if (cleanProfileId != null) {
      updates.push('tare_profile_id = ?');
      params.push(cleanProfileId);
      if (customOverride == null) {
        updates.push('empty_tare_grams = NULL');
      }
    }
    if (customOverride != null) {
      updates.push('empty_tare_grams = ?');
      params.push(customOverride);
    }
    if (customOverride != null || profileWeight != null || (Number.isFinite(Number(empty_spool_tare_g)) && Number(empty_spool_tare_g) > 0)) {
      updates.push('empty_spool_tare_g = ?');
      params.push(tareWeight);
    }
    if (req.body.low_weight_alert_g !== undefined) {
      updates.push('low_weight_alert_g = ?');
      params.push(num(req.body.low_weight_alert_g));
    }
    params.push(targetSpoolId);
    await pool.query(`UPDATE spools SET ${updates.join(', ')} WHERE id = ?`, params);
  } else {
    return res.status(400).json({ error: 'Either spool_id or new_spool must be provided' });
  }

  // If node_id is supplied, update the node's net weight, last_spool_id, and clear any swap_pending state
  let decoratedNode = null;
  if (targetNodeId) {
    const [[pod]] = await pool.query('SELECT gross_weight_g FROM pods WHERE pod_id = ?', [targetNodeId]);
    if (pod && pod.gross_weight_g != null) {
      const net = Math.max(0, +(Number(pod.gross_weight_g) - tareWeight).toFixed(2));
      await pool.query(
        'UPDATE pods SET current_nfc_uid = ?, net_filament_g = ?, last_spool_id = ?, pending_swap_gross_g = NULL WHERE pod_id = ?',
        [cleanUid, net, targetSpoolId, targetNodeId]
      );
      await pool.query('UPDATE spools SET remaining_weight_g = ? WHERE id = ?', [net, targetSpoolId]);
    } else if (pod) {
      await pool.query(
        'UPDATE pods SET current_nfc_uid = ?, last_spool_id = ?, pending_swap_gross_g = NULL WHERE pod_id = ?',
        [cleanUid, targetSpoolId, targetNodeId]
      );
    }
    const [[updatedNode]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [targetNodeId]);
    if (updatedNode) decoratedNode = decorateNode(updatedNode);
  }

  const [[spool]] = await pool.query('SELECT * FROM spools WHERE id = ?', [targetSpoolId]);
  res.json({ ok: true, node: decoratedNode, spool });
}));
