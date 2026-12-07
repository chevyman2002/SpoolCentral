import express from 'express';
import zlib from 'node:zlib';
import { pool } from './db.js';
import { NODE_SPOOL_JOIN_SQL, decorateNode } from './nodes.js';
import { detectLotBatchMismatches } from './analytics.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[preflight]', e);
  res.status(e.status || 500).json({ error: e.message });
});

const BGCODE_MAGIC = Buffer.from('GCDE', 'ascii');
const METADATA_BLOCK_TYPES = new Set([0, 2, 3, 4]); // File, Slicer, Printer, Print metadata

/**
 * Extracts ASCII metadata INI sections from a PrusaSlicer / OrcaSlicer binary .bgcode buffer.
 * Supports uncompressed (0) and DEFLATE-compressed (1) metadata blocks per the libbgcode spec,
 * with a fallback ASCII key=value scan for partial or non-standard streams.
 */
export function extractBgcodeMetadataText(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10 || !buf.subarray(0, 4).equals(BGCODE_MAGIC)) {
    return '';
  }

  const checksumType = buf.readUInt16LE(8); // 0 = None, 1 = CRC32 (4 trailing bytes per block)
  const checksumSize = checksumType === 1 ? 4 : 0;
  const sections = [];
  let offset = 10;

  while (offset + 8 <= buf.length) {
    const blockType = buf.readUInt16LE(offset);
    const compression = buf.readUInt16LE(offset + 2);
    const uncompressedSize = buf.readUInt32LE(offset + 4);
    offset += 8;

    let payloadSize = uncompressedSize;
    if (compression !== 0) {
      if (offset + 4 > buf.length) break;
      payloadSize = buf.readUInt32LE(offset);
      offset += 4;
    }

    // Block-specific parameter header bytes
    let paramsSize = 0;
    let encoding = 0;
    if (blockType === 5) {
      paramsSize = 6; // Thumbnail: format(2) + width(2) + height(2)
    } else if (blockType <= 4) {
      paramsSize = 2; // Metadata / G-code: encoding(2)
      if (offset + 2 <= buf.length) encoding = buf.readUInt16LE(offset);
    }

    if (offset + paramsSize + payloadSize > buf.length) break;
    offset += paramsSize;

    const payload = buf.subarray(offset, offset + payloadSize);
    offset += payloadSize + checksumSize;

    if (METADATA_BLOCK_TYPES.has(blockType) && encoding === 0) {
      try {
        if (compression === 0) {
          sections.push(payload.toString('utf8'));
        } else if (compression === 1) {
          sections.push(zlib.inflateSync(payload).toString('utf8'));
        }
      } catch {
        // Ignore malformed/unsupported compressed block and continue scanning remaining blocks
      }
    }
  }

  if (sections.length) return sections.join('\n');

  // Fallback: extract printable ASCII lines for truncated or raw-header bgcode snippets
  return buf.toString('latin1').replace(/[^\x09\x0A\x0D\x20-\x7E]+/g, '\n');
}

function splitList(raw, primarySep) {
  if (!raw || typeof raw !== 'string') return [];
  const sep = primarySep || (raw.includes(';') ? ';' : ',');
  return raw
    .split(sep)
    .map(s => s.trim().replace(/^"(.*)"$/, '$1').trim());
}

/**
 * Parses PrusaSlicer / OrcaSlicer metadata from either a Buffer (.gcode or .bgcode) or string (.gcode).
 * Returns structured per-extruder requirements plus optional print summary metadata.
 */
export function parseSlicerMetadata(input, filename = '') {
  let text = '';
  let format = 'gcode';

  if (Buffer.isBuffer(input)) {
    if (input.length >= 4 && input.subarray(0, 4).equals(BGCODE_MAGIC)) {
      format = 'bgcode';
      text = extractBgcodeMetadataText(input);
    } else {
      format = 'gcode';
      text = input.toString('utf8');
    }
  } else if (typeof input === 'string') {
    format = /\.bgcode$/i.test(filename) ? 'bgcode' : 'gcode';
    text = input;
  }

  const kv = new Map();
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Match G-code comment metadata ("; key = value") or BGCode INI lines ("key=value")
    let body = null;
    if (line.startsWith(';')) {
      body = line.slice(1).trim();
    } else if (format === 'bgcode' || /^[a-z0-9_ ()[\]-]+\s*=\s*.+$/i.test(line)) {
      body = line;
    }
    if (!body) continue;

    const eqIdx = body.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = body.slice(0, eqIdx).trim().toLowerCase();
    const val = body.slice(eqIdx + 1).trim();
    if (!val) continue;

    // Keep most specific / latest value (slicer footer often overrides header placeholders)
    if (
      key === 'filament used [g]' ||
      key === 'total filament used [g]' ||
      key === 'filament_used_g' ||
      key === 'filament_type' ||
      key === 'filament_colour' ||
      key === 'extruder_colour' ||
      key === 'filament_settings_id' ||
      key === 'estimated printing time (normal mode)' ||
      key === 'estimated printing time (silent mode)' ||
      key === 'printer_model' ||
      key === 'printer_settings_id'
    ) {
      kv.set(key, val);
    }
  }

  const rawWeights = kv.get('filament used [g]') || kv.get('filament_used_g') || kv.get('total filament used [g]') || '';
  const weights = splitList(rawWeights, rawWeights.includes(',') ? ',' : (rawWeights.includes(';') ? ';' : ','))
    .map(v => Number.parseFloat(v))
    .map(v => (Number.isFinite(v) && v >= 0 ? +v.toFixed(2) : 0));

  const materials = splitList(kv.get('filament_type') || '');
  const colors = splitList(kv.get('filament_colour') || kv.get('extruder_colour') || '');
  const profiles = splitList(kv.get('filament_settings_id') || '');

  const tools = [];
  for (let i = 0; i < weights.length; i++) {
    const grams = weights[i];
    if (!(grams > 0)) continue;
    const material = materials[i] || materials[0] || 'Unknown';
    const rawColor = colors[i] || '';
    const colorHex = /^#?[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(rawColor)
      ? (rawColor.startsWith('#') ? rawColor.toUpperCase() : `#${rawColor.toUpperCase()}`)
      : null;
    tools.push({
      tool: i + 1,
      required_grams: grams,
      material,
      color_hex: colorHex,
      filament_profile: profiles[i] || null
    });
  }

  const totalGrams = +(tools.reduce((s, t) => s + t.required_grams, 0)).toFixed(2);
  return {
    filename: filename || null,
    format,
    printer_model: kv.get('printer_model') || kv.get('printer_settings_id') || null,
    estimated_time: kv.get('estimated printing time (normal mode)') || kv.get('estimated printing time (silent mode)') || null,
    total_filament_g: totalGrams,
    tools
  };
}

/**
 * Normalizes material strings to a base family so "PETG" matches "PETG HF" / "PETG-CF"
 * and "PLA" matches "PLA Basic" / "PLA+".
 */
export function normalizeMaterialFamily(material) {
  const s = String(material || '').trim().toUpperCase();
  if (!s || s === 'UNKNOWN') return '';
  if (/^(NYLON|PA6|PA12|PAHT|PA\b|PA-)/.test(s)) return 'NYLON';
  if (/^(PETG|PET\b)/.test(s)) return 'PETG';
  if (/^(PLA)/.test(s)) return 'PLA';
  if (/^(TPU|TPE)/.test(s)) return 'TPU';
  if (/^(ABS)/.test(s)) return 'ABS';
  if (/^(ASA)/.test(s)) return 'ASA';
  if (/^(PC\b|PC-|POLYCARBONATE)/.test(s)) return 'PC';
  if (/^(PVA|BVOH)/.test(s)) return 'PVA';
  return s.split(/[\s_-]+/)[0];
}

function materialsMatch(requiredMat, podMat) {
  const req = String(requiredMat || '').trim().toUpperCase();
  const pod = String(podMat || '').trim().toUpperCase();
  if (!req || req === 'UNKNOWN') return { matched: true, exact: false };
  if (!pod) return { matched: false, exact: false };
  if (req === pod) return { matched: true, exact: true };
  const reqFam = normalizeMaterialFamily(req);
  const podFam = normalizeMaterialFamily(pod);
  return { matched: Boolean(reqFam && podFam && reqFam === podFam), exact: false };
}

/**
 * Evaluates extracted toolhead filament requirements against active SpoolCentral nodes.
 */
export function evaluatePreflight(parsed, pods, toolPodMap = {}) {
  const nowMs = Date.now();
  const remainingByPod = new Map();
  for (const p of pods) {
    const net = p.net_filament_grams != null ? Number(p.net_filament_grams) : (p.net_filament_g != null ? Number(p.net_filament_g) : null);
    remainingByPod.set(p.pod_id, net);
  }

  const claimedPodIds = new Set();
  const results = [];

  for (const req of parsed.tools) {
    const forcedPodId = toolPodMap && (toolPodMap[req.tool] || toolPodMap[String(req.tool)]);
    let chosenPod = null;
    let matchReason = 'auto';

    if (forcedPodId) {
      chosenPod = pods.find(p => p.pod_id === forcedPodId) || null;
      matchReason = 'manual';
    } else {
      const candidates = pods
        .filter(p => p.spool_id != null && p.status !== 'swap_pending')
        .map(p => {
          const mm = materialsMatch(req.material, p.material);
          if (!mm.matched) return null;
          const avail = remainingByPod.get(p.pod_id);
          const hasEnough = avail != null && avail >= req.required_grams;
          const rh = p.humidity_pct != null ? Number(p.humidity_pct) : null;
          const maxRh = Number(p.effective_max_rh_threshold ?? p.max_rh_threshold ?? 20);
          const envOk = !p.desiccant_alert && (rh == null || rh <= maxRh);
          const online = Boolean(p.last_seen && (nowMs - new Date(p.last_seen).getTime() < 120000));
          const unused = !claimedPodIds.has(p.pod_id);
          const colorMatch = Boolean(req.color_hex && p.color_hex && req.color_hex.slice(0, 7) === String(p.color_hex).toUpperCase().slice(0, 7));
          const score =
            (hasEnough ? 1000 : 0) +
            (envOk ? 200 : 0) +
            (unused ? 100 : 0) +
            (mm.exact ? 50 : 0) +
            (colorMatch ? 25 : 0) +
            (online ? 10 : 0) +
            Math.min(9, (avail || 0) / 200);
          return { pod: p, score, avail: avail ?? 0 };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score || b.avail - a.avail);

      if (candidates.length) {
        chosenPod = candidates[0].pod;
      }
    }

    if (!chosenPod || chosenPod.spool_id == null) {
      results.push({
        tool: req.tool,
        required_grams: req.required_grams,
        required_material: req.material,
        color_hex: req.color_hex,
        status: 'FAIL',
        node: null,
        pod: null,
        reasons: [`No active node loaded with ${req.material}`],
        summary: `Tool ${req.tool}: ${Math.round(req.required_grams)}g ${req.material} needed -> No matching active node loaded [FAIL]`
      });
      continue;
    }

    const availBefore = remainingByPod.get(chosenPod.pod_id);
    const rh = chosenPod.humidity_pct != null ? Number(chosenPod.humidity_pct) : null;
    const maxRh = Number(chosenPod.effective_max_rh_threshold ?? chosenPod.max_rh_threshold ?? 20);
    const alertG = Number(chosenPod.effective_alert_g ?? chosenPod.low_weight_alert_g ?? 65);
    const isDesiccantAlert = Boolean(chosenPod.desiccant_alert || chosenPod.env_status === 'RECHARGE_DESICCANT' || chosenPod.status === 'RECHARGE_DESICCANT');
    const isHighRh = rh != null && rh > maxRh;
    const isOnline = Boolean(chosenPod.last_seen && (nowMs - new Date(chosenPod.last_seen).getTime() < 120000));
    const matCheck = materialsMatch(req.material, chosenPod.material);

    const reasons = [];
    let status = 'PASS';

    if (!matCheck.matched) {
      status = 'FAIL';
      reasons.push(`Material mismatch: node has ${chosenPod.material}, job requires ${req.material}`);
    }
    if (chosenPod.status === 'swap_pending') {
      status = 'FAIL';
      reasons.push('Node has an unconfirmed spool swap pending');
    } else if (availBefore == null) {
      status = 'FAIL';
      reasons.push('Node has no settled weight reading');
    } else if (availBefore < req.required_grams) {
      status = 'FAIL';
      const deficit = +(req.required_grams - availBefore).toFixed(1);
      reasons.push(`Insufficient filament: ${availBefore.toFixed(1)}g net available (${deficit}g short)`);
    } else {
      // Reserve demand from this node for subsequent toolheads in the same check
      const after = +(availBefore - req.required_grams).toFixed(2);
      remainingByPod.set(chosenPod.pod_id, after);
      claimedPodIds.add(chosenPod.pod_id);

      if (alertG > 0 && after <= alertG) {
        if (status === 'PASS') status = 'WARN';
        reasons.push(`Low post-print margin: ${after.toFixed(1)}g left after print (<= ${Math.round(alertG)}g swap threshold)`);
      }
    }

    if (isDesiccantAlert) {
      if (status === 'PASS') status = 'WARN';
      reasons.push(`RECHARGE_DESICCANT active (${rh != null ? rh.toFixed(1) + '% RH' : 'high RH'} > ${maxRh}% threshold for >30m)`);
    } else if (isHighRh) {
      if (status === 'PASS') status = 'WARN';
      reasons.push(`Elevated humidity: ${rh.toFixed(1)}% RH (above ${maxRh}% threshold)`);
    }

    if (!isOnline && status === 'PASS') {
      status = 'WARN';
      reasons.push('Node telemetry is stale (>2m since last reading)');
    }

    const podLabel = chosenPod.bay_name || chosenPod.pod_id;
    const rhStr = rh != null ? `${Math.round(rh)}% RH` : 'RH --';
    const netStr = availBefore != null ? `${Math.round(availBefore)}g net` : 'unknown weight';
    const tag = status === 'PASS' ? 'OK' : status;
    const detailSuffix = reasons.length ? ` (${reasons[0]})` : '';
    const nodeSummary = {
      node_id: chosenPod.pod_id,
      pod_id: chosenPod.pod_id,
      bay_name: chosenPod.bay_name,
      spool_id: chosenPod.spool_id,
      qr_code_id: chosenPod.qr_code_id,
      brand: chosenPod.brand,
      material: chosenPod.material,
      color_name: chosenPod.color_name,
      color_hex: chosenPod.color_hex,
      lot_batch_number: chosenPod.lot_batch_number || null,
      net_filament_grams: availBefore,
      humidity_pct: rh,
      effective_max_rh_threshold: maxRh,
      env_status: chosenPod.env_status,
      desiccant_alert: isDesiccantAlert
    };

    results.push({
      tool: req.tool,
      required_grams: req.required_grams,
      required_material: req.material,
      color_hex: req.color_hex,
      status,
      match_mode: matchReason,
      available_net_grams: availBefore,
      projected_remaining_grams: availBefore != null ? +(Math.max(0, availBefore - req.required_grams)).toFixed(2) : null,
      node: nodeSummary,
      pod: nodeSummary,
      reasons,
      summary: `Tool ${req.tool}: ${Math.round(req.required_grams)}g ${req.material} needed -> ${podLabel} has ${netStr}, ${rhStr}${detailSuffix} [${tag}]`
    });
  }

  const lotMismatches = detectLotBatchMismatches(
    results.filter(r => r.pod).map(r => ({
      tool: r.tool,
      slot_label: `Tool ${r.tool} (${r.pod.bay_name || r.pod.pod_id})`,
      spool_id: r.pod.spool_id,
      brand: r.pod.brand,
      material: r.pod.material,
      color_name: r.pod.color_name,
      lot_batch_number: r.pod.lot_batch_number
    }))
  );

  let overall = 'PASS';
  if (!results.length || results.some(r => r.status === 'FAIL')) {
    overall = 'FAIL';
  } else if (results.some(r => r.status === 'WARN') || lotMismatches.length > 0) {
    overall = 'WARN';
  }

  return {
    ok: true,
    overall_status: overall,
    can_print: overall !== 'FAIL',
    filename: parsed.filename,
    format: parsed.format,
    printer_model: parsed.printer_model,
    estimated_time: parsed.estimated_time,
    total_filament_g: parsed.total_filament_g,
    tool_count: results.length,
    lot_mismatches: lotMismatches,
    tools: results,
    message: !results.length
      ? 'No PrusaSlicer/OrcaSlicer filament usage metadata comments were found in this file.'
      : overall === 'PASS'
        ? `Ready to print: all ${results.length} required toolhead(s) passed weight and humidity checks.`
        : overall === 'WARN'
          ? (lotMismatches.length
            ? `Lot/batch mismatch detected across matching filaments (${lotMismatches[0].message})`
            : 'Print has enough filament, but one or more nodes have humidity or low-margin warnings.')
          : 'Cannot print as currently loaded: one or more toolheads are missing filament or below required weight.'
  };
}

// Accept raw .gcode / .bgcode binary uploads (up to 50MB) OR JSON payloads
const rawUpload = express.raw({
  type: ['application/octet-stream', 'text/plain', 'application/x-gcode', 'application/x-bgcode'],
  limit: '50mb'
});

router.post('/api/preflight-check', rawUpload, wrap(async (req, res) => {
  let fileInput = null;
  let rawHeaderName = String(req.headers['x-filename'] || '').trim();
  try { if (rawHeaderName) rawHeaderName = decodeURIComponent(rawHeaderName); } catch { /* keep raw */ }
  let filename = String(req.query.filename || rawHeaderName || '').trim();
  let toolPodMap = {};

  if (Buffer.isBuffer(req.body) && req.body.length > 0) {
    fileInput = req.body;
    const mapHdr = req.headers['x-tool-node-map'] || req.headers['x-tool-pod-map'];
    if (mapHdr) {
      try { toolPodMap = JSON.parse(String(mapHdr)); } catch { /* ignore */ }
    }
  } else if (req.body && typeof req.body === 'object') {
    filename = filename || String(req.body.filename || '').trim();
    toolPodMap = req.body.tool_node_map || req.body.tool_pod_map || {};
    if (typeof req.body.content_base64 === 'string' && req.body.content_base64.length) {
      fileInput = Buffer.from(req.body.content_base64, 'base64');
    } else if (typeof req.body.content === 'string' && req.body.content.length) {
      fileInput = req.body.content;
    }
  }

  if (!fileInput) {
    return res.status(400).json({ error: 'Upload a .gcode or .bgcode file (raw body or JSON content/content_base64).' });
  }

  const parsed = parseSlicerMetadata(fileInput, filename);
  const [podRows] = await pool.query(`${NODE_SPOOL_JOIN_SQL} ORDER BY p.pod_id`);
  const pods = podRows.map(decorateNode);
  const report = evaluatePreflight(parsed, pods, toolPodMap);

  res.json(report);
}));
