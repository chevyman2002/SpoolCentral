import express from 'express';
import zlib from 'node:zlib';
import { pool } from './db.js';
import { extractBgcodeMetadataText, parseSlicerMetadata } from './preflight.js';

export const router = express.Router();

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[motion-scanner]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

// ============================================================================
// Built-In Printer Hardware Envelope Profiles
// ============================================================================
export const PRINTER_PROFILES = {
  prusa_core_one: {
    id: 'prusa_core_one',
    name: 'Prusa CORE One / CORE One+',
    x_min: 0, x_max: 250,
    y_min: -4, y_max: 220,
    z_min: 0, z_max: 270,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 24000,
    max_z_feedrate_mm_min: 1800
  },
  prusa_mk4s: {
    id: 'prusa_mk4s',
    name: 'Prusa MK4S / MK4',
    x_min: 0, x_max: 250,
    y_min: -4, y_max: 210,
    z_min: 0, z_max: 220,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 21000,
    max_z_feedrate_mm_min: 1200
  },
  prusa_mk39s: {
    id: 'prusa_mk39s',
    name: 'Prusa MK3.9S / MK3.9 (with or without MMU3)',
    x_min: 0, x_max: 250,
    y_min: -4, y_max: 210,
    z_min: 0, z_max: 220,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 18000,
    max_z_feedrate_mm_min: 1200
  },
  prusa_mk3s: {
    id: 'prusa_mk3s',
    name: 'Prusa MK3S+ / MK3',
    x_min: 0, x_max: 250,
    y_min: -4, y_max: 210,
    z_min: 0, z_max: 210,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 14000,
    max_z_feedrate_mm_min: 720
  },
  prusa_mini: {
    id: 'prusa_mini',
    name: 'Prusa MINI / MINI+',
    x_min: 0, x_max: 180,
    y_min: -4, y_max: 180,
    z_min: 0, z_max: 180,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 15000,
    max_z_feedrate_mm_min: 900
  },
  prusa_xl: {
    id: 'prusa_xl',
    name: 'Prusa XL',
    x_min: 0, x_max: 360,
    y_min: -4, y_max: 360,
    z_min: 0, z_max: 360,
    z_safe_margin_mm: 2.5,
    max_xy_feedrate_mm_min: 24000,
    max_z_feedrate_mm_min: 1800
  },
  bambu_x1_p1_a1: {
    id: 'bambu_x1_p1_a1',
    name: 'Bambu Lab X1C / P1S / P1P / A1',
    x_min: 0, x_max: 256,
    y_min: 0, y_max: 256,
    z_min: 0, z_max: 256,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 30000,
    max_z_feedrate_mm_min: 1800
  },
  bambu_a1_mini: {
    id: 'bambu_a1_mini',
    name: 'Bambu Lab A1 Mini',
    x_min: 0, x_max: 180,
    y_min: 0, y_max: 180,
    z_min: 0, z_max: 180,
    z_safe_margin_mm: 2.0,
    max_xy_feedrate_mm_min: 30000,
    max_z_feedrate_mm_min: 1800
  }
};

export function inferProfileForPrinterName(name = '', model = '') {
  const s = `${name} ${model}`.toLowerCase();
  if (/core\s*one|coreone/.test(s)) return PRINTER_PROFILES.prusa_core_one;
  if (/mk3\.?9|mk39/.test(s)) return PRINTER_PROFILES.prusa_mk39s;
  if (/mk4/.test(s)) return PRINTER_PROFILES.prusa_mk4s;
  if (/mk3/.test(s)) return PRINTER_PROFILES.prusa_mk3s;
  if (/mini/.test(s) && /bambu|a1/.test(s)) return PRINTER_PROFILES.bambu_a1_mini;
  if (/mini/.test(s)) return PRINTER_PROFILES.prusa_mini;
  if (/\bxl\b/.test(s)) return PRINTER_PROFILES.prusa_xl;
  if (/bambu|x1|p1|a1/.test(s)) return PRINTER_PROFILES.bambu_x1_p1_a1;
  return PRINTER_PROFILES.prusa_mk4s;
}

export function resolveEnvelope(profileId, customOverrides = {}) {
  const base = PRINTER_PROFILES[profileId] || inferProfileForPrinterName(profileId || '');
  const pick = (k, fallback) => {
    const v = customOverrides?.[k];
    return v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback;
  };
  return {
    id: base.id,
    name: customOverrides?.name || base.name,
    x_min: pick('x_min', base.x_min),
    x_max: pick('x_max', base.x_max),
    y_min: pick('y_min', base.y_min),
    y_max: pick('y_max', base.y_max),
    z_min: pick('z_min', base.z_min),
    z_max: pick('z_max', base.z_max),
    z_safe_margin_mm: Math.max(0, pick('z_safe_margin_mm', base.z_safe_margin_mm)),
    max_xy_feedrate_mm_min: Math.max(600, pick('max_xy_feedrate_mm_min', base.max_xy_feedrate_mm_min)),
    max_z_feedrate_mm_min: Math.max(120, pick('max_z_feedrate_mm_min', base.max_z_feedrate_mm_min))
  };
}

// ============================================================================
// 1. G-code Motion Simulator & Auto-Repair
// ============================================================================
function parseGcodeLineParams(codePart) {
  const params = {};
  const re = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g;
  let m;
  while ((m = re.exec(codePart)) !== null) {
    const key = m[1].toUpperCase();
    const val = Number(m[2]);
    if (Number.isFinite(val)) params[key] = val;
  }
  return params;
}

export function scanGcode(gcodeText, envelope, filename = 'model.gcode') {
  const lines = String(gcodeText || '').split(/\r?\n/);
  let absXYZ = true;
  let absE = true;
  let cx = 0, cy = 0, cz = 0, ce = 0;
  let curF = 0;
  let hasPosition = false;
  let lastExtrudeZ = null;
  let moveCount = 0;
  let extrudeMoves = 0;

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let maxObservedZFeed = 0;
  let maxObservedXyFeed = 0;

  const issues = [];
  const issueCounts = {};
  const MAX_SAMPLES_PER_CODE = 15;

  const addIssue = (code, severity, lineNo, message, details = {}) => {
    issueCounts[code] = (issueCounts[code] || 0) + 1;
    if (issueCounts[code] <= MAX_SAMPLES_PER_CODE) {
      issues.push({ code, severity, line: lineNo, message, ...details });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const semiIdx = raw.indexOf(';');
    const codePart = (semiIdx >= 0 ? raw.slice(0, semiIdx) : raw).trim();
    if (!codePart) continue;

    const cmdMatch = codePart.match(/^([GM]\d+)\b/i);
    if (!cmdMatch) continue;
    const cmd = cmdMatch[1].toUpperCase();

    if (cmd === 'G90') { absXYZ = true; continue; }
    if (cmd === 'G91') { absXYZ = false; continue; }
    if (cmd === 'M82') { absE = true; continue; }
    if (cmd === 'M83') { absE = false; continue; }
    if (cmd === 'G28') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      const anyAxis = 'X' in p || 'Y' in p || 'Z' in p;
      if (!anyAxis || 'X' in p) cx = 0;
      if (!anyAxis || 'Y' in p) cy = 0;
      if (!anyAxis || 'Z' in p) cz = 0;
      hasPosition = true;
      continue;
    }
    if (cmd === 'G92') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      if ('X' in p) cx = p.X;
      if ('Y' in p) cy = p.Y;
      if ('Z' in p) cz = p.Z;
      if ('E' in p) ce = p.E;
      continue;
    }

    if (cmd === 'G0' || cmd === 'G1' || cmd === 'G2' || cmd === 'G3') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      if ('F' in p && p.F > 0) curF = p.F;

      const hasX = 'X' in p;
      const hasY = 'Y' in p;
      const hasZ = 'Z' in p;
      const hasE = 'E' in p;

      const prevX = cx, prevY = cy, prevZ = cz, prevE = ce;
      const nx = hasX ? (absXYZ ? p.X : cx + p.X) : cx;
      const ny = hasY ? (absXYZ ? p.Y : cy + p.Y) : cy;
      const nz = hasZ ? (absXYZ ? p.Z : cz + p.Z) : cz;
      const ne = hasE ? (absE ? p.E : ce + p.E) : ce;
      const deltaE = hasE ? (absE ? p.E - prevE : p.E) : 0;
      const isExtruding = deltaE > 0.0005;

      moveCount++;
      if (isExtruding) extrudeMoves++;

      // Check stuck relative XYZ mode during extrusion with large absolute-looking coordinates
      if (!absXYZ && isExtruding && (hasX || hasY) && (Math.abs(p.X || 0) > 40 || Math.abs(p.Y || 0) > 40)) {
        addIssue(
          'STUCK_RELATIVE_MODE',
          'critical',
          i + 1,
          `Relative XYZ mode (G91) is still active during extrusion move (dX=${p.X ?? 0}, dY=${p.Y ?? 0}) — missing G90 will slam the gantry or fly into the ceiling!`,
          { raw: raw.trim(), x: +nx.toFixed(2), y: +ny.toFixed(2), z: +nz.toFixed(2) }
        );
      }

      if (hasX || hasPosition) {
        if (nx < minX) minX = nx;
        if (nx > maxX) maxX = nx;
      }
      if (hasY || hasPosition) {
        if (ny < minY) minY = ny;
        if (ny > maxY) maxY = ny;
      }
      if (hasZ || hasPosition) {
        if (nz < minZ) minZ = nz;
        if (nz > maxZ) maxZ = nz;
      }

      // 1. Z ceiling exceeded (Prusa ceiling crash / abort!)
      if (hasZ && nz > envelope.z_max + 0.01) {
        addIssue(
          'Z_CEILING_EXCEEDED',
          'critical',
          i + 1,
          `Z=${nz.toFixed(2)} mm exceeds ${envelope.name} ceiling (${envelope.z_max} mm) by ${(nz - envelope.z_max).toFixed(2)} mm — triggers Prusa ceiling abort / motor grinding.`,
          { raw: raw.trim(), z: +nz.toFixed(2), limit: envelope.z_max, mode: absXYZ ? 'G90' : 'G91' }
        );
      } else if (hasZ && nz > (envelope.z_max - envelope.z_safe_margin_mm) && nz <= envelope.z_max + 0.01) {
        addIssue(
          'Z_CEILING_MARGIN_TIGHT',
          'warning',
          i + 1,
          `Z=${nz.toFixed(2)} mm is within ${envelope.z_safe_margin_mm} mm of ${envelope.name} ceiling (${envelope.z_max} mm) — Z-hop or mesh bed leveling can trigger ceiling collision.`,
          { raw: raw.trim(), z: +nz.toFixed(2), limit: envelope.z_max }
        );
      }

      // 2. Z negative bed crash
      if (hasZ && nz < -0.5) {
        addIssue(
          'Z_NEGATIVE_CRASH',
          'critical',
          i + 1,
          `Z=${nz.toFixed(2)} mm drives below the build plate (Z < -0.5 mm).`,
          { raw: raw.trim(), z: +nz.toFixed(2) }
        );
      }

      // 3. X/Y out of bounds (gantry endstop slam -> grinding & shifted layers!)
      if ((hasX && (nx < envelope.x_min - 0.5 || nx > envelope.x_max + 0.5)) ||
          (hasY && (ny < envelope.y_min - 0.5 || ny > envelope.y_max + 0.5))) {
        addIssue(
          'XY_OUT_OF_BOUNDS',
          'critical',
          i + 1,
          `Move to (X=${nx.toFixed(2)}, Y=${ny.toFixed(2)}) exceeds ${envelope.name} bed bounds [X:${envelope.x_min}..${envelope.x_max}, Y:${envelope.y_min}..${envelope.y_max}] — causes endstop grinding & lost steps.`,
          { raw: raw.trim(), x: +nx.toFixed(2), y: +ny.toFixed(2) }
        );
      }

      // 4. Unsafe Z feedrate (Z leadscrew stall -> grinding & air printing!)
      const zMoved = hasZ && Math.abs(nz - prevZ) > 0.02;
      const xyMoved = (hasX && Math.abs(nx - prevX) > 0.02) || (hasY && Math.abs(ny - prevY) > 0.02);
      if (zMoved && curF > 0) {
        if (curF > maxObservedZFeed) maxObservedZFeed = curF;
        if (!xyMoved && curF > envelope.max_z_feedrate_mm_min) {
          addIssue(
            'UNSAFE_Z_FEEDRATE',
            curF > envelope.max_z_feedrate_mm_min * 1.5 ? 'critical' : 'warning',
            i + 1,
            `Z-axis move at F${Math.round(curF)} (${(curF / 60).toFixed(1)} mm/s) exceeds ${envelope.name} safe Z limit F${envelope.max_z_feedrate_mm_min} (${(envelope.max_z_feedrate_mm_min / 60).toFixed(1)} mm/s) — can stall Z motors & print in mid-air.`,
            { raw: raw.trim(), feedrate: Math.round(curF), limit: envelope.max_z_feedrate_mm_min }
          );
        }
      }
      if (xyMoved && curF > 0) {
        if (curF > maxObservedXyFeed) maxObservedXyFeed = curF;
        if (curF > envelope.max_xy_feedrate_mm_min) {
          addIssue(
            'EXTREME_XY_FEEDRATE',
            'warning',
            i + 1,
            `XY move at F${Math.round(curF)} (${(curF / 60).toFixed(0)} mm/s) exceeds safe limit F${envelope.max_xy_feedrate_mm_min}.`,
            { raw: raw.trim(), feedrate: Math.round(curF), limit: envelope.max_xy_feedrate_mm_min }
          );
        }
      }

      // 5. Sudden mid-air extrusion jump / Empty layer gap
      if (isExtruding) {
        if (lastExtrudeZ != null && (nz - lastExtrudeZ) > 1.5 && lastExtrudeZ >= 0.05) {
          const gapMm = +(nz - lastExtrudeZ).toFixed(2);
          addIssue(
            gapMm > 5.0 ? 'AIR_PRINT_Z_JUMP' : 'EMPTY_LAYER_GAP',
            gapMm > 5.0 ? 'critical' : 'warning',
            i + 1,
            `Empty layer gap of +${gapMm} mm between extruded layers (Z=${lastExtrudeZ.toFixed(2)} → Z=${nz.toFixed(2)} mm) — print will extrude into mid-air!`,
            { raw: raw.trim(), z: +nz.toFixed(2), prev_extrude_z: +lastExtrudeZ.toFixed(2), gap_mm: gapMm }
          );
        }
        lastExtrudeZ = nz;
      }

      cx = nx; cy = ny; cz = nz; ce = ne;
      hasPosition = true;
    }
  }

  const criticalCount = Object.entries(issueCounts)
    .filter(([k]) => ['Z_CEILING_EXCEEDED', 'XY_OUT_OF_BOUNDS', 'Z_NEGATIVE_CRASH', 'STUCK_RELATIVE_MODE'].includes(k) ||
      issues.some(it => it.code === k && it.severity === 'critical'))
    .reduce((s, [, c]) => s + c, 0);
  const warningCount = Object.values(issueCounts).reduce((s, c) => s + c, 0) - criticalCount;

  const meta = parseSlicerMetadata(gcodeText, filename);

  return {
    format: 'gcode',
    filename,
    printer: envelope,
    status: criticalCount > 0 ? 'FAIL' : (warningCount > 0 ? 'WARN' : 'PASS'),
    repairable: criticalCount > 0 || warningCount > 0,
    stats: {
      total_lines: lines.length,
      move_count: moveCount,
      extrude_moves: extrudeMoves,
      bounds: Number.isFinite(maxZ) ? {
        min_x: +minX.toFixed(2), max_x: +maxX.toFixed(2),
        min_y: +minY.toFixed(2), max_y: +maxY.toFixed(2),
        min_z: +minZ.toFixed(2), max_z: +maxZ.toFixed(2),
        size_x: +(maxX - minX).toFixed(2),
        size_y: +(maxY - minY).toFixed(2),
        size_z: +(maxZ - minZ).toFixed(2)
      } : null,
      max_z_feedrate_mm_min: Math.round(maxObservedZFeed),
      max_xy_feedrate_mm_min: Math.round(maxObservedXyFeed),
      slicer_printer_model: meta.printer_model || null,
      estimated_time: meta.estimated_time || null,
      total_filament_g: meta.total_filament_g || null
    },
    counts: {
      critical: criticalCount,
      warnings: warningCount,
      by_code: issueCounts
    },
    issues
  };
}

export function repairGcode(gcodeText, envelope, options = {}) {
  const clampZLimit = Math.max(10, envelope.z_max - (options.preserve_z_margin ? envelope.z_safe_margin_mm : 0));
  const lines = String(gcodeText || '').split(/\r?\n/);
  const out = [];
  let absXYZ = true;
  let absE = true;
  let cx = 0, cy = 0, cz = 0, ce = 0;
  let curF = 0;
  const stats = { clamped_z: 0, clamped_xy: 0, capped_z_feed: 0, fixed_relative_mode: 0 };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const semiIdx = raw.indexOf(';');
    const codePart = (semiIdx >= 0 ? raw.slice(0, semiIdx) : raw).trim();
    const commentPart = semiIdx >= 0 ? raw.slice(semiIdx) : '';

    if (!codePart) {
      out.push(raw);
      continue;
    }

    const cmdMatch = codePart.match(/^([GM]\d+)\b/i);
    if (!cmdMatch) {
      out.push(raw);
      continue;
    }
    const cmd = cmdMatch[1].toUpperCase();

    if (cmd === 'G90') { absXYZ = true; out.push(raw); continue; }
    if (cmd === 'G91') { absXYZ = false; out.push(raw); continue; }
    if (cmd === 'M82') { absE = true; out.push(raw); continue; }
    if (cmd === 'M83') { absE = false; out.push(raw); continue; }
    if (cmd === 'G28') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      const anyAxis = 'X' in p || 'Y' in p || 'Z' in p;
      if (!anyAxis || 'X' in p) cx = 0;
      if (!anyAxis || 'Y' in p) cy = 0;
      if (!anyAxis || 'Z' in p) cz = 0;
      out.push(raw);
      continue;
    }
    if (cmd === 'G92') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      if ('X' in p) cx = p.X;
      if ('Y' in p) cy = p.Y;
      if ('Z' in p) cz = p.Z;
      if ('E' in p) ce = p.E;
      out.push(raw);
      continue;
    }

    if (cmd === 'G0' || cmd === 'G1') {
      const p = parseGcodeLineParams(codePart.slice(cmdMatch[0].length));
      if ('F' in p && p.F > 0) curF = p.F;

      const hasX = 'X' in p;
      const hasY = 'Y' in p;
      const hasZ = 'Z' in p;
      const hasE = 'E' in p;
      const deltaE = hasE ? (absE ? p.E - ce : p.E) : 0;
      const isExtruding = deltaE > 0.0005;

      // Fix dangling G91 before obvious absolute extrusion coordinates
      if (!absXYZ && isExtruding && (hasX || hasY) && (Math.abs(p.X || 0) > 40 || Math.abs(p.Y || 0) > 40)) {
        out.push('G90 ; [SpoolCentral Auto-Fix] Restored absolute XYZ mode before extrusion');
        absXYZ = true;
        stats.fixed_relative_mode++;
      }

      let patched = codePart;
      const notes = [];

      let nx = hasX ? (absXYZ ? p.X : cx + p.X) : cx;
      let ny = hasY ? (absXYZ ? p.Y : cy + p.Y) : cy;
      let nz = hasZ ? (absXYZ ? p.Z : cz + p.Z) : cz;
      const ne = hasE ? (absE ? p.E : ce + p.E) : ce;

      // Clamp Z into [0, clampZLimit]
      if (hasZ && (nz > clampZLimit || nz < -0.5)) {
        const clampedZ = Math.max(0, Math.min(clampZLimit, nz));
        const replacementVal = absXYZ ? clampedZ : (clampedZ - cz);
        patched = patched.replace(/Z\s*[-+]?(?:\d+\.?\d*|\.\d+)/i, `Z${replacementVal.toFixed(3)}`);
        notes.push(`clamped Z ${nz.toFixed(2)}->${clampedZ.toFixed(2)}`);
        nz = clampedZ;
        stats.clamped_z++;
      }

      // Clamp X into [x_min, x_max]
      if (hasX && (nx < envelope.x_min || nx > envelope.x_max)) {
        const clampedX = Math.max(envelope.x_min, Math.min(envelope.x_max, nx));
        const replacementVal = absXYZ ? clampedX : (clampedX - cx);
        patched = patched.replace(/X\s*[-+]?(?:\d+\.?\d*|\.\d+)/i, `X${replacementVal.toFixed(3)}`);
        notes.push(`clamped X ${nx.toFixed(2)}->${clampedX.toFixed(2)}`);
        nx = clampedX;
        stats.clamped_xy++;
      }

      // Clamp Y into [y_min, y_max]
      if (hasY && (ny < envelope.y_min || ny > envelope.y_max)) {
        const clampedY = Math.max(envelope.y_min, Math.min(envelope.y_max, ny));
        const replacementVal = absXYZ ? clampedY : (clampedY - cy);
        patched = patched.replace(/Y\s*[-+]?(?:\d+\.?\d*|\.\d+)/i, `Y${replacementVal.toFixed(3)}`);
        notes.push(`clamped Y ${ny.toFixed(2)}->${clampedY.toFixed(2)}`);
        ny = clampedY;
        stats.clamped_xy++;
      }

      // Cap Z-only feedrates to prevent leadscrew stall / grinding
      const zMoved = hasZ && Math.abs(nz - cz) > 0.02;
      const xyMoved = (hasX && Math.abs(nx - cx) > 0.02) || (hasY && Math.abs(ny - cy) > 0.02);
      if (zMoved && !xyMoved && curF > envelope.max_z_feedrate_mm_min) {
        if ('F' in p) {
          patched = patched.replace(/F\s*[-+]?(?:\d+\.?\d*|\.\d+)/i, `F${envelope.max_z_feedrate_mm_min}`);
        } else {
          patched = `${patched} F${envelope.max_z_feedrate_mm_min}`;
        }
        notes.push(`capped Z speed F${Math.round(curF)}->F${envelope.max_z_feedrate_mm_min}`);
        curF = envelope.max_z_feedrate_mm_min;
        stats.capped_z_feed++;
      }

      cx = nx; cy = ny; cz = nz; ce = ne;
      if (notes.length) {
        out.push(`${patched} ; [SpoolCentral Auto-Fix: ${notes.join(', ')}] ${commentPart.replace(/^;\s*/, '')}`.trim());
      } else {
        out.push(raw);
      }
      continue;
    }

    out.push(raw);
  }

  const header = [
    `; ======================================================================`,
    `; SPOOLCENTRAL MOTION SCANNER AUTO-REPAIRED G-CODE`,
    `; Target Printer: ${envelope.name} (${envelope.x_max}x${envelope.y_max}x${envelope.z_max} mm)`,
    `; Repairs: clamped_z=${stats.clamped_z}, clamped_xy=${stats.clamped_xy}, capped_z_feed=${stats.capped_z_feed}, fixed_relative_mode=${stats.fixed_relative_mode}`,
    `; ======================================================================`
  ];
  return {
    buffer: Buffer.from([...header, ...out].join('\n'), 'utf8'),
    stats
  };
}

// ============================================================================
// 2. Binary & ASCII STL Parser + Mesh Scanner + Binary STL Repairer
// ============================================================================
export function parseStlTriangles(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 15) {
    throw httpError(400, 'STL file is empty or truncated.');
  }

  // Robust binary check: 80-byte header + 4-byte uint32 count + count*50 bytes
  let isBinary = false;
  if (buf.length >= 84) {
    const triCount = buf.readUInt32LE(80);
    if (triCount > 0 && (84 + triCount * 50) === buf.length) {
      isBinary = true;
    }
  }

  const triangles = [];
  if (isBinary) {
    const triCount = buf.readUInt32LE(80);
    let off = 84;
    for (let i = 0; i < triCount; i++) {
      // Skip 12-byte normal; read 3 vertices (9 float32s)
      const v0 = [buf.readFloatLE(off + 12), buf.readFloatLE(off + 16), buf.readFloatLE(off + 20)];
      const v1 = [buf.readFloatLE(off + 24), buf.readFloatLE(off + 28), buf.readFloatLE(off + 32)];
      const v2 = [buf.readFloatLE(off + 36), buf.readFloatLE(off + 40), buf.readFloatLE(off + 44)];
      triangles.push([v0, v1, v2]);
      off += 50;
    }
    return { subtype: 'binary_stl', triangles };
  }

  // ASCII STL fallback
  const text = buf.toString('utf8');
  const re = /vertex\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;
  const verts = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    verts.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  for (let i = 0; i + 2 < verts.length; i += 3) {
    triangles.push([verts[i], verts[i + 1], verts[i + 2]]);
  }
  if (!triangles.length) {
    throw httpError(400, 'Could not parse any triangles from STL file.');
  }
  return { subtype: 'ascii_stl', triangles };
}

function triangleAreaSq(v0, v1, v2) {
  const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
  const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return cx * cx + cy * cy + cz * cz;
}

function quantizeVertKey(p) {
  return `${Math.round(p[0] * 10000)},${Math.round(p[1] * 10000)},${Math.round(p[2] * 10000)}`;
}

function makeEdgeKeyFn(vertCount) {
  const useNumeric = vertCount < 2097152;
  const stride = 4194304;
  return {
    dir: useNumeric ? (a, b) => a * stride + b : (a, b) => `${a}:${b}`,
    undir: useNumeric
      ? (a, b) => (a < b ? a * stride + b : b * stride + a)
      : (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`)
  };
}

function triCyclicKey(a, b, c) {
  if (a <= b && a <= c) return `${a}:${b}:${c}`;
  if (b <= a && b <= c) return `${b}:${c}:${a}`;
  return `${c}:${a}:${b}`;
}

function triUndirKey(a, b, c) {
  let x = a, y = b, z = c;
  if (x > y) [x, y] = [y, x];
  if (y > z) [y, z] = [z, y];
  if (x > y) [x, y] = [y, x];
  return `${x}:${y}:${z}`;
}

function distSq3(a, b) {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function pointToSegmentDistSq(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-12) return { distSq: Infinity, t: -1 };
  const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / lenSq;
  if (t <= 0.0005 || t >= 0.9995) return { distSq: Infinity, t };
  const qx = a[0] + abx * t - p[0];
  const qy = a[1] + aby * t - p[1];
  const qz = a[2] + abz * t - p[2];
  return { distSq: qx * qx + qy * qy + qz * qz, t };
}

function computeLoopNormal(verts, loop) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = verts[loop[i]];
    const b = verts[loop[(i + 1) % loop.length]];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return [nx, ny, nz];
}

function pointInTriProjected(p, a, b, c, axis) {
  const u = axis === 0 ? 1 : 0;
  const v = axis === 2 ? 1 : 2;
  const s1 = (p[u] - b[u]) * (a[v] - b[v]) - (a[u] - b[u]) * (p[v] - b[v]);
  const s2 = (p[u] - c[u]) * (b[v] - c[v]) - (b[u] - c[u]) * (p[v] - c[v]);
  const s3 = (p[u] - a[u]) * (c[v] - a[v]) - (c[u] - a[u]) * (p[v] - a[v]);
  const hasNeg = (s1 < -1e-9) || (s2 < -1e-9) || (s3 < -1e-9);
  const hasPos = (s1 > 1e-9) || (s2 > 1e-9) || (s3 > 1e-9);
  return !(hasNeg && hasPos);
}

function triangulateBoundaryLoop(verts, loop, triUndirSet) {
  const n = loop.length;
  if (n < 3) return { tris: [], extraVert: null };
  if (n === 3) {
    const [a, b, c] = loop;
    if (triangleAreaSq(verts[a], verts[b], verts[c]) >= 1e-12 && !triUndirSet.has(triUndirKey(a, b, c))) {
      return { tris: [[a, b, c]], extraVert: null };
    }
    return { tris: [], extraVert: null };
  }
  if (n === 4) {
    const [a, b, c, d] = loop;
    const optA = distSq3(verts[a], verts[c]) <= distSq3(verts[b], verts[d])
      ? [[a, b, c], [a, c, d]]
      : [[a, b, d], [b, c, d]];
    const valid = optA.filter(([x, y, z]) => triangleAreaSq(verts[x], verts[y], verts[z]) >= 1e-12);
    if (valid.length && valid.every(([x, y, z]) => triUndirSet.has(triUndirKey(x, y, z)))) {
      return { tris: [], extraVert: null }; // Flat single-sided sheet guard
    }
    return { tris: valid.filter(([x, y, z]) => !triUndirSet.has(triUndirKey(x, y, z))), extraVert: null };
  }

  // Ear clipping guided by the loop's Newell normal (projects onto dominant plane axis)
  const norm = computeLoopNormal(verts, loop);
  const ax = Math.abs(norm[0]), ay = Math.abs(norm[1]), az = Math.abs(norm[2]);
  const dropAxis = (ax >= ay && ax >= az) ? 0 : (ay >= az ? 1 : 2);
  const work = loop.slice();
  const out = [];
  let guard = work.length * work.length;
  while (work.length > 3 && guard-- > 0) {
    let bestIdx = -1;
    let bestDot = -Infinity;
    for (let i = 0; i < work.length; i++) {
      const prev = work[(i - 1 + work.length) % work.length];
      const cur = work[i];
      const next = work[(i + 1) % work.length];
      const pa = verts[prev], pb = verts[cur], pc = verts[next];
      const e1x = pb[0] - pa[0], e1y = pb[1] - pa[1], e1z = pb[2] - pa[2];
      const e2x = pc[0] - pa[0], e2y = pc[1] - pa[1], e2z = pc[2] - pa[2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const areaSq = cx * cx + cy * cy + cz * cz;
      if (areaSq < 1e-12) continue;
      const align = cx * norm[0] + cy * norm[1] + cz * norm[2];
      if (align <= 0) continue;
      let containsOther = false;
      for (let j = 0; j < work.length; j++) {
        if (j === i || j === (i - 1 + work.length) % work.length || j === (i + 1) % work.length) continue;
        if (pointInTriProjected(verts[work[j]], pa, pb, pc, dropAxis)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;
      const score = align / Math.sqrt(areaSq);
      if (score > bestDot) {
        bestDot = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const prev = work[(bestIdx - 1 + work.length) % work.length];
    const cur = work[bestIdx];
    const next = work[(bestIdx + 1) % work.length];
    out.push([prev, cur, next]);
    work.splice(bestIdx, 1);
  }
  if (work.length === 3) {
    const [a, b, c] = work;
    if (triangleAreaSq(verts[a], verts[b], verts[c]) >= 1e-12) out.push([a, b, c]);
    if (out.length && out.every(([x, y, z]) => triUndirSet.has(triUndirKey(x, y, z)))) {
      return { tris: [], extraVert: null };
    }
    return { tris: out.filter(([x, y, z]) => !triUndirSet.has(triUndirKey(x, y, z))), extraVert: null };
  }
  // Fallback centroid fan for complex non-convex/saddle loops
  let sx = 0, sy = 0, sz = 0;
  for (const vi of loop) { sx += verts[vi][0]; sy += verts[vi][1]; sz += verts[vi][2]; }
  const centroid = [
    Number((sx / n).toFixed(4)),
    Number((sy / n).toFixed(4)),
    Number((sz / n).toFixed(4))
  ];
  const fan = [];
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    if (triangleAreaSq(verts[a], verts[b], centroid) >= 1e-12) {
      fan.push([a, b, -1]);
    }
  }
  if (fan.length < 3) return { tris: [], extraVert: null };
  return { tris: fan, extraVert: centroid };
}

function buildEdgeStats(tris, vertCount) {
  const ek = makeEdgeKeyFn(vertCount);
  const edges = new Map(); // undirKey -> { lo, hi, fwd, rev, count }
  for (let i = 0; i < tris.length; i++) {
    const { v1, v2, v3 } = tris[i];
    const pairs = [[v1, v2], [v2, v3], [v3, v1]];
    for (let p = 0; p < 3; p++) {
      const a = pairs[p][0], b = pairs[p][1];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const k = ek.undir(lo, hi);
      let st = edges.get(k);
      if (!st) {
        st = { lo, hi, fwd: 0, rev: 0, count: 0 };
        edges.set(k, st);
      }
      st.count++;
      if (a === lo) st.fwd++;
      else st.rev++;
    }
  }
  let openEdges = 0;
  let nonManifoldEdges = 0;
  let windingConflicts = 0;
  for (const st of edges.values()) {
    if (st.count === 1 || (st.count % 2 === 1)) openEdges++;
    if (st.count > 2) nonManifoldEdges++;
    if (st.count === 2 && st.fwd !== 1) windingConflicts++;
  }
  return { edges, ek, openEdges, nonManifoldEdges, windingConflicts };
}

export function analyzeMeshTopologyFromTriangles(triangles) {
  const vertMap = new Map();
  const verts = [];
  const tris = [];
  const addV = p => {
    const k = quantizeVertKey(p);
    let idx = vertMap.get(k);
    if (idx === undefined) {
      idx = verts.length;
      verts.push(p);
      vertMap.set(k, idx);
    }
    return idx;
  };
  for (let i = 0; i < triangles.length; i++) {
    const [v0, v1, v2] = triangles[i];
    if (!v0 || !v1 || !v2) continue;
    if (
      !Number.isFinite(v0[0]) || !Number.isFinite(v0[1]) || !Number.isFinite(v0[2]) ||
      !Number.isFinite(v1[0]) || !Number.isFinite(v1[1]) || !Number.isFinite(v1[2]) ||
      !Number.isFinite(v2[0]) || !Number.isFinite(v2[1]) || !Number.isFinite(v2[2])
    ) continue;
    const a = addV(v0), b = addV(v1), c = addV(v2);
    if (a === b || b === c || c === a) continue;
    if (triangleAreaSq(verts[a], verts[b], verts[c]) < 1e-12) continue;
    tris.push({ v1: a, v2: b, v3: c });
  }
  const st = buildEdgeStats(tris, verts.length);
  return {
    open_edges: st.openEdges,
    non_manifold_edges: st.nonManifoldEdges,
    winding_conflicts: st.windingConflicts
  };
}

/**
 * Welds duplicate vertices (1e-4 mm grid), removes degenerate/duplicate faces, splits
 * open-edge T-junctions, fills closed boundary holes (preserving painted colors), and
 * enforces consistent outward triangle winding on closed components.
 */
export function repairManifoldMesh(rawVertices, rawTris, options = {}) {
  const fillHoles = options.fill_holes !== false;
  const fixTJunctions = options.fix_t_junctions !== false;
  const orientNormals = options.orient_normals !== false;
  const stats = {
    welded_vertices: 0,
    removed_degenerate_triangles: 0,
    removed_duplicate_triangles: 0,
    fixed_t_junctions: 0,
    filled_holes: 0,
    filled_triangles: 0,
    flipped_triangles: 0,
    remaining_open_edges: 0,
    remaining_non_manifold_edges: 0,
    remaining_winding_conflicts: 0
  };

  // 1. Weld coincident vertices
  const vertMap = new Map();
  const remapIdx = new Array(rawVertices.length);
  const verts = [];
  for (let i = 0; i < rawVertices.length; i++) {
    const v = rawVertices[i];
    if (!v || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      remapIdx[i] = -1;
      continue;
    }
    const k = quantizeVertKey(v);
    let idx = vertMap.get(k);
    if (idx === undefined) {
      idx = verts.length;
      verts.push([v[0], v[1], v[2]]);
      vertMap.set(k, idx);
    } else {
      stats.welded_vertices++;
    }
    remapIdx[i] = idx;
  }

  // 2. Drop degenerates & exact duplicate faces
  let tris = [];
  const seenDir = new Set();
  for (const t of rawTris) {
    const a = remapIdx[t.v1], b = remapIdx[t.v2], c = remapIdx[t.v3];
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || c === a) {
      stats.removed_degenerate_triangles++;
      continue;
    }
    if (triangleAreaSq(verts[a], verts[b], verts[c]) < 1e-12) {
      stats.removed_degenerate_triangles++;
      continue;
    }
    const dk = triCyclicKey(a, b, c);
    if (seenDir.has(dk)) {
      stats.removed_duplicate_triangles++;
      continue;
    }
    seenDir.add(dk);
    tris.push({ v1: a, v2: b, v3: c, paintHex: t.paintHex || null });
  }

  // 3. Split T-junctions on open boundary edges (up to 2 passes)
  if (fixTJunctions && tris.length > 0) {
    for (let pass = 0; pass < 2; pass++) {
      const { edges, ek, openEdges } = buildEdgeStats(tris, verts.length);
      if (openEdges === 0) break;

      const openVertSet = new Set();
      const openEdgeMap = new Set();
      for (const [k, st] of edges.entries()) {
        if (st.count === 1) {
          openEdgeMap.add(k);
          openVertSet.add(st.lo);
          openVertSet.add(st.hi);
        }
      }
      if (openVertSet.size === 0 || openVertSet.size > 50000) break;

      // Spatial hash of open vertices (cell size 0.25 mm)
      const CELL = 0.25;
      const grid = new Map();
      const openVerts = [...openVertSet];
      for (const vi of openVerts) {
        const p = verts[vi];
        const gx = Math.floor(p[0] / CELL), gy = Math.floor(p[1] / CELL), gz = Math.floor(p[2] / CELL);
        const gk = `${gx},${gy},${gz}`;
        let bucket = grid.get(gk);
        if (!bucket) { bucket = []; grid.set(gk, bucket); }
        bucket.push(vi);
      }

      const toAdd = [];
      let passSplits = 0;
      const TOL_SQ = 0.002 * 0.002; // 2 micron collinearity tolerance
      for (let ti = 0; ti < tris.length; ti++) {
        const t = tris[ti];
        const corners = [t.v1, t.v2, t.v3];
        let didSplit = false;
        for (let ei = 0; ei < 3; ei++) {
          const a = corners[ei], b = corners[(ei + 1) % 3], c = corners[(ei + 2) % 3];
          if (!openEdgeMap.has(ek.undir(a, b))) continue;
          const pa = verts[a], pb = verts[b];
          const x0 = Math.floor((Math.min(pa[0], pb[0]) - 0.01) / CELL);
          const x1 = Math.floor((Math.max(pa[0], pb[0]) + 0.01) / CELL);
          const y0 = Math.floor((Math.min(pa[1], pb[1]) - 0.01) / CELL);
          const y1 = Math.floor((Math.max(pa[1], pb[1]) + 0.01) / CELL);
          const z0 = Math.floor((Math.min(pa[2], pb[2]) - 0.01) / CELL);
          const z1 = Math.floor((Math.max(pa[2], pb[2]) + 0.01) / CELL);
          const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
          let bestM = -1, bestT = Infinity;
          const checkCand = m => {
            if (m === a || m === b || m === c) return;
            const res = pointToSegmentDistSq(verts[m], pa, pb);
            if (res.distSq <= TOL_SQ && res.t < bestT) {
              bestT = res.t;
              bestM = m;
            }
          };
          if (cellCount <= 512) {
            for (let gx = x0; gx <= x1; gx++) {
              for (let gy = y0; gy <= y1; gy++) {
                for (let gz = z0; gz <= z1; gz++) {
                  const bucket = grid.get(`${gx},${gy},${gz}`);
                  if (!bucket) continue;
                  for (let bi = 0; bi < bucket.length; bi++) checkCand(bucket[bi]);
                }
              }
            }
          } else if (openVerts.length <= 2000) {
            for (let bi = 0; bi < openVerts.length; bi++) checkCand(openVerts[bi]);
          }
          if (bestM >= 0) {
            const ok1 = triangleAreaSq(pa, verts[bestM], verts[c]) >= 1e-12;
            const ok2 = triangleAreaSq(verts[bestM], pb, verts[c]) >= 1e-12;
            if (ok1 && ok2) {
              t.v1 = a; t.v2 = bestM; t.v3 = c;
              toAdd.push({ v1: bestM, v2: b, v3: c, paintHex: t.paintHex });
              passSplits++;
              didSplit = true;
              break;
            }
          }
        }
        if (didSplit) stats.fixed_t_junctions++;
      }
      if (toAdd.length) tris.push(...toAdd);
      if (passSplits === 0) break;
    }
  }

  // 3B. Collapse hairline open-boundary micro-cracks (<= 0.005 mm) ONLY on open-edge vertices.
  //     Never modifies interior manifold vertices; closes 0.6-5 micron slits left by CAD/font exports
  //     or dropped sliver triangles (80x smaller than a 0.4 mm nozzle).
  if (fillHoles && tris.length > 0) {
    const WELD_OPEN_MM = 0.005;
    const WELD_OPEN_SQ = WELD_OPEN_MM * WELD_OPEN_MM;
    for (let pass = 0; pass < 3; pass++) {
      const { edges, openEdges } = buildEdgeStats(tris, verts.length);
      if (openEdges === 0) break;
      const openVertSet = new Set();
      for (const st of edges.values()) {
        if (st.count === 1 || (st.count % 2 === 1)) {
          openVertSet.add(st.lo);
          openVertSet.add(st.hi);
        }
      }
      const openVerts = [...openVertSet];
      if (openVerts.length < 2 || openVerts.length > 50000) break;

      const CELL = WELD_OPEN_MM * 2;
      const grid = new Map();
      for (const vi of openVerts) {
        const p = verts[vi];
        const gk = `${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)},${Math.floor(p[2] / CELL)}`;
        let b = grid.get(gk);
        if (!b) { b = []; grid.set(gk, b); }
        b.push(vi);
      }

      const parent = new Map();
      const find = x => {
        let r = x;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r);
        let cur = x;
        while (parent.has(cur) && parent.get(cur) !== r) {
          const nxt = parent.get(cur);
          parent.set(cur, r);
          cur = nxt;
        }
        return r;
      };
      let mergedCount = 0;
      for (const vi of openVerts) {
        const p = verts[vi];
        const gx = Math.floor(p[0] / CELL), gy = Math.floor(p[1] / CELL), gz = Math.floor(p[2] / CELL);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
              if (!bucket) continue;
              for (let bi = 0; bi < bucket.length; bi++) {
                const vj = bucket[bi];
                if (vj <= vi) continue;
                if (distSq3(p, verts[vj]) <= WELD_OPEN_SQ) {
                  const ra = find(vi), rb = find(vj);
                  if (ra !== rb) {
                    const keep = ra < rb ? ra : rb;
                    const drop = ra < rb ? rb : ra;
                    parent.set(drop, keep);
                    mergedCount++;
                  }
                }
              }
            }
          }
        }
      }
      if (mergedCount === 0) break;
      stats.welded_vertices += mergedCount;

      const nextTris = [];
      const seen = new Set();
      for (const t of tris) {
        const a = find(t.v1), b = find(t.v2), c = find(t.v3);
        if (a === b || b === c || c === a || triangleAreaSq(verts[a], verts[b], verts[c]) < 1e-12) {
          stats.removed_degenerate_triangles++;
          continue;
        }
        const dk = triCyclicKey(a, b, c);
        if (seen.has(dk)) {
          stats.removed_duplicate_triangles++;
          continue;
        }
        seen.add(dk);
        nextTris.push({ v1: a, v2: b, v3: c, paintHex: t.paintHex });
      }
      tris = nextTris;
    }
  }

  // 4. Close simple open boundary hole loops (up to 2 passes)
  if (fillHoles && tris.length > 0) {
    // Build vertex -> incident triangle list once for per-loop planar-sheet guard
    const vertTris = new Map();
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      for (const vi of [t.v1, t.v2, t.v3]) {
        let lst = vertTris.get(vi);
        if (!lst) { lst = []; vertTris.set(vi, lst); }
        lst.push(ti);
      }
    }
    const isFlatSheetLoop = loop => {
      const n = computeLoopNormal(verts, loop);
      const nLen = Math.hypot(n[0], n[1], n[2]);
      if (nLen < 1e-9) return false;
      const nx = n[0] / nLen, ny = n[1] / nLen, nz = n[2] / nLen;
      const p0 = verts[loop[0]];
      const checked = new Set();
      for (const vi of loop) {
        const inc = vertTris.get(vi);
        if (!inc) continue;
        for (const ti of inc) {
          if (checked.has(ti)) continue;
          checked.add(ti);
          const t = tris[ti];
          for (const tv of [t.v1, t.v2, t.v3]) {
            const p = verts[tv];
            const dist = Math.abs((p[0] - p0[0]) * nx + (p[1] - p0[1]) * ny + (p[2] - p0[2]) * nz);
            if (dist > 1e-3) return false; // Adjacent 3D wall exists -> genuine hole!
          }
        }
      }
      return true; // Every incident triangle lies strictly in the same flat plane -> 2D sheet
    };
    for (let pass = 0; pass < 2; pass++) {
      const { edges, ek, openEdges } = buildEdgeStats(tris, verts.length);
      if (openEdges === 0) break;

      // Track paintHex on single-incidence open edges for seamless hole cap color matching
      const openPaint = new Map();
      const triUndirSet = new Set();
      for (const t of tris) {
        triUndirSet.add(triUndirKey(t.v1, t.v2, t.v3));
        if (t.paintHex) {
          openPaint.set(ek.dir(t.v1, t.v2), t.paintHex);
          openPaint.set(ek.dir(t.v2, t.v3), t.paintHex);
          openPaint.set(ek.dir(t.v3, t.v1), t.paintHex);
        }
      }

      // Build reversed cap half-edges so hole caps match neighbor winding!
      const capEdges = [];
      const outMap = new Map();
      for (const st of edges.values()) {
        if (st.fwd > st.rev) {
          const need = st.fwd - st.rev;
          const pHex = openPaint.get(ek.dir(st.lo, st.hi)) || null;
          for (let k = 0; k < need; k++) {
            const id = capEdges.length;
            capEdges.push({ from: st.hi, to: st.lo, paintHex: pHex, used: false });
            let lst = outMap.get(st.hi);
            if (!lst) { lst = []; outMap.set(st.hi, lst); }
            lst.push(id);
          }
        } else if (st.rev > st.fwd) {
          const need = st.rev - st.fwd;
          const pHex = openPaint.get(ek.dir(st.hi, st.lo)) || null;
          for (let k = 0; k < need; k++) {
            const id = capEdges.length;
            capEdges.push({ from: st.lo, to: st.hi, paintHex: pHex, used: false });
            let lst = outMap.get(st.lo);
            if (!lst) { lst = []; outMap.set(st.lo, lst); }
            lst.push(id);
          }
        }
      }

      let addedAny = 0;
      for (let ei = 0; ei < capEdges.length; ei++) {
        if (capEdges[ei].used) continue;
        const loop = [];
        const paintCounts = new Map();
        const visitedPos = new Map();
        let curId = ei;
        let closed = false;
        while (loop.length <= 256) {
          const ce = capEdges[curId];
          ce.used = true;
          visitedPos.set(ce.from, loop.length);
          loop.push(ce.from);
          if (ce.paintHex) paintCounts.set(ce.paintHex, (paintCounts.get(ce.paintHex) || 0) + 1);
          const nextIdx = visitedPos.get(ce.to);
          if (nextIdx !== undefined) {
            // Slice exact simple sub-loop if we hit a pinch vertex
            if (nextIdx > 0) loop.splice(0, nextIdx);
            closed = true;
            break;
          }
          const cands = outMap.get(ce.to);
          const nextId = cands ? cands.find(id => !capEdges[id].used) : undefined;
          if (nextId === undefined) break;
          curId = nextId;
        }
        if (!closed || loop.length < 3 || loop.length > 128) continue;
        if (isFlatSheetLoop(loop)) continue;

        let capPaint = null;
        let bestPaintCount = 0;
        for (const [hx, cnt] of paintCounts.entries()) {
          if (cnt > bestPaintCount) { bestPaintCount = cnt; capPaint = hx; }
        }

        const cap = triangulateBoundaryLoop(verts, loop, triUndirSet);
        if (!cap.tris.length) continue;

        // Commit only cap triangles that won't create non-manifold edges (edge count > 2)
        let extraIdx = -1;
        const pending = [];
        for (const [a, b, c] of cap.tris) {
          const ci = c === -1 ? (extraIdx >= 0 ? extraIdx : (extraIdx = verts.length)) : c;
          const pairs = [[a, b], [b, ci], [ci, a]];
          let wouldOverload = false;
          for (const [u, v] of pairs) {
            const st = edges.get(ek.undir(u, v));
            if (st && st.count >= 2) { wouldOverload = true; break; }
          }
          if (wouldOverload) continue;
          pending.push([a, b, ci]);
        }
        if (!pending.length) continue;
        if (extraIdx >= 0 && cap.extraVert) verts.push(cap.extraVert);
        for (const [a, b, ci] of pending) {
          const uk = triUndirKey(a, b, ci);
          if (triUndirSet.has(uk)) continue;
          triUndirSet.add(uk);
          tris.push({ v1: a, v2: b, v3: ci, paintHex: capPaint });
          for (const [u, v] of [[a, b], [b, ci], [ci, a]]) {
            const lo = u < v ? u : v, hi = u < v ? v : u;
            const k = ek.undir(lo, hi);
            let st = edges.get(k);
            if (!st) { st = { lo, hi, fwd: 0, rev: 0, count: 0 }; edges.set(k, st); }
            st.count++;
            if (u === lo) st.fwd++; else st.rev++;
          }
          stats.filled_triangles++;
          addedAny++;
        }
        if (pending.length) stats.filled_holes++;
      }
      if (addedAny === 0) break;
    }
  }

  // 5. Consistent winding & outward signed volume on closed connected components
  if (orientNormals && tris.length > 0) {
    const ek = makeEdgeKeyFn(verts.length);
    const edgeToTris = new Map();
    for (let i = 0; i < tris.length; i++) {
      const { v1, v2, v3 } = tris[i];
      for (const [u, v] of [[v1, v2], [v2, v3], [v3, v1]]) {
        const k = ek.undir(u, v);
        let lst = edgeToTris.get(k);
        if (!lst) { lst = []; edgeToTris.set(k, lst); }
        lst.push({ ti: i, dir: u < v ? 1 : -1 });
      }
    }
    const visited = new Uint8Array(tris.length);
    for (let start = 0; start < tris.length; start++) {
      if (visited[start]) continue;
      visited[start] = 1;
      const comp = [];
      const flipped = new Uint8Array(tris.length);
      let isClosed = true;
      const queue = [start];
      while (queue.length) {
        const ti = queue.pop();
        comp.push(ti);
        const t = tris[ti];
        const fDir = flipped[ti] ? -1 : 1;
        for (const [u, v] of [[t.v1, t.v2], [t.v2, t.v3], [t.v3, t.v1]]) {
          const k = ek.undir(u, v);
          const lst = edgeToTris.get(k);
          if (!lst || lst.length !== 2) {
            isClosed = false;
            continue;
          }
          const myDir = (u < v ? 1 : -1) * fDir;
          const other = lst[0].ti === ti ? lst[1] : lst[0];
          if (!visited[other.ti]) {
            visited[other.ti] = 1;
            const needFlip = (other.dir === myDir) ? 1 : 0;
            flipped[other.ti] = needFlip;
            queue.push(other.ti);
          }
        }
      }
      if (isClosed) {
        let vol6 = 0;
        for (const ti of comp) {
          const t = tris[ti];
          const a = verts[t.v1];
          const b = flipped[ti] ? verts[t.v3] : verts[t.v2];
          const c = flipped[ti] ? verts[t.v2] : verts[t.v3];
          vol6 += a[0] * (b[1] * c[2] - b[2] * c[1])
            + a[1] * (b[2] * c[0] - b[0] * c[2])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
        }
        const invertAll = vol6 < 0;
        for (const ti of comp) {
          const shouldFlip = invertAll ? !flipped[ti] : Boolean(flipped[ti]);
          if (shouldFlip) {
            const t = tris[ti];
            const tmp = t.v2; t.v2 = t.v3; t.v3 = tmp;
            stats.flipped_triangles++;
          }
        }
      } else {
        // On open components, only apply minority consistency flips so normals never invert globally
        let flipCount = 0;
        for (const ti of comp) if (flipped[ti]) flipCount++;
        const invertAll = flipCount > comp.length / 2;
        for (const ti of comp) {
          const shouldFlip = invertAll ? !flipped[ti] : Boolean(flipped[ti]);
          if (shouldFlip) {
            const t = tris[ti];
            const tmp = t.v2; t.v2 = t.v3; t.v3 = tmp;
            stats.flipped_triangles++;
          }
        }
      }
    }
  }

  // 6. Compact unused vertices & measure final topology
  const compactMap = new Int32Array(verts.length).fill(-1);
  const finalVerts = [];
  const finalTris = [];
  const mapOut = idx => {
    let ni = compactMap[idx];
    if (ni < 0) {
      ni = finalVerts.length;
      finalVerts.push(verts[idx]);
      compactMap[idx] = ni;
    }
    return ni;
  };
  for (const t of tris) {
    finalTris.push({ v1: mapOut(t.v1), v2: mapOut(t.v2), v3: mapOut(t.v3), paintHex: t.paintHex || null });
  }
  const finalTopo = buildEdgeStats(finalTris, finalVerts.length);
  stats.remaining_open_edges = finalTopo.openEdges;
  stats.remaining_non_manifold_edges = finalTopo.nonManifoldEdges;
  stats.remaining_winding_conflicts = finalTopo.windingConflicts;

  return { vertices: finalVerts, tris: finalTris, stats };
}

export function scanMeshTriangles(triangles, envelope, format, filename) {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let nanTriangles = 0;
  let degenerateTriangles = 0;

  // Sample coordinates for fast robust outlier detection (up to 60k samples)
  const stride = Math.max(1, Math.floor(triangles.length / 20000));
  const xs = [], ys = [], zs = [];

  for (let i = 0; i < triangles.length; i++) {
    const [v0, v1, v2] = triangles[i];
    const allFinite =
      Number.isFinite(v0[0]) && Number.isFinite(v0[1]) && Number.isFinite(v0[2]) &&
      Number.isFinite(v1[0]) && Number.isFinite(v1[1]) && Number.isFinite(v1[2]) &&
      Number.isFinite(v2[0]) && Number.isFinite(v2[1]) && Number.isFinite(v2[2]);
    if (!allFinite) {
      nanTriangles++;
      continue;
    }
    if (triangleAreaSq(v0, v1, v2) < 1e-12) {
      degenerateTriangles++;
    }
    for (const v of [v0, v1, v2]) {
      if (v[0] < minX) minX = v[0];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[2] > maxZ) maxZ = v[2];
    }
    if (i % stride === 0) {
      xs.push(v0[0], v1[0], v2[0]);
      ys.push(v0[1], v1[1], v2[1]);
      zs.push(v0[2], v1[2], v2[2]);
    }
  }

  const sizeX = Number.isFinite(maxX) ? (maxX - minX) : 0;
  const sizeY = Number.isFinite(maxY) ? (maxY - minY) : 0;
  const sizeZ = Number.isFinite(maxZ) ? (maxZ - minZ) : 0;

  const issues = [];
  const counts = {};
  const addIssue = (code, severity, message, extra = {}) => {
    counts[code] = (counts[code] || 0) + 1;
    issues.push({ code, severity, message, ...extra });
  };

  if (nanTriangles > 0) {
    addIssue('NAN_OR_INF_VERTICES', 'critical', `Found ${nanTriangles} triangle(s) with corrupted NaN/Infinity coordinates — can cause slicer crashes or wild travel spikes.`);
  }

  // Detect stray floating outlier triangles (99.8% main body vs rogue vertex far away!)
  let outlierBounds = null;
  if (zs.length >= 60) {
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    zs.sort((a, b) => a - b);
    const pLow = Math.floor(zs.length * 0.005);
    const pHigh = Math.min(zs.length - 1, Math.floor(zs.length * 0.995));
    const coreMinX = xs[pLow], coreMaxX = xs[pHigh];
    const coreMinY = ys[pLow], coreMaxY = ys[pHigh];
    const coreMinZ = zs[pLow], coreMaxZ = zs[pHigh];
    const coreSpanZ = Math.max(10, coreMaxZ - coreMinZ);
    const coreSpanX = Math.max(10, coreMaxX - coreMinX);
    const coreSpanY = Math.max(10, coreMaxY - coreMinY);

    const zTopGap = maxZ - coreMaxZ;
    const zBotGap = coreMinZ - minZ;
    const xGap = Math.max(maxX - coreMaxX, coreMinX - minX);
    const yGap = Math.max(maxY - coreMaxY, coreMinY - minY);

    if (zTopGap > Math.max(15, coreSpanZ * 0.2) || zBotGap > Math.max(15, coreSpanZ * 0.2) ||
        xGap > Math.max(25, coreSpanX * 0.35) || yGap > Math.max(25, coreSpanY * 0.35)) {
      outlierBounds = {
        min_x: coreMinX - 5, max_x: coreMaxX + 5,
        min_y: coreMinY - 5, max_y: coreMaxY + 5,
        min_z: coreMinZ - 5, max_z: coreMaxZ + 5
      };
      addIssue(
        'OUTLIER_STRAY_VERTICES',
        'critical',
        `Detected floating stray triangle(s) far outside the main model body! Main mesh height is ${(coreMaxZ - coreMinZ).toFixed(1)} mm, but stray geometry stretches bounding box to Z=${sizeZ.toFixed(1)} mm (causes Prusa ceiling collision warnings!).`,
        { core_size_z: +(coreMaxZ - coreMinZ).toFixed(2), full_size_z: +sizeZ.toFixed(2) }
      );
    }
  }

  // Check build volume fit
  const bedW = envelope.x_max - Math.max(0, envelope.x_min);
  const bedD = envelope.y_max - Math.max(0, envelope.y_min);
  const bedH = envelope.z_max - Math.max(0, envelope.z_min);

  if (sizeZ > bedH) {
    const scaleNeeded = +(((bedH - 3.0) / sizeZ) * 100).toFixed(1);
    addIssue(
      'Z_CEILING_EXCEEDED',
      'critical',
      `Model height (${sizeZ.toFixed(2)} mm) exceeds ${envelope.name} max Z (${bedH} mm) by ${(sizeZ - bedH).toFixed(2)} mm — WILL hit the ceiling! Scale to ${scaleNeeded}% (or use Auto-Fix) to fit safely.`,
      { size_z: +sizeZ.toFixed(2), limit_z: bedH, recommended_scale_pct: scaleNeeded }
    );
  } else if (sizeZ > (bedH - envelope.z_safe_margin_mm)) {
    addIssue(
      'Z_CEILING_MARGIN_TIGHT',
      'warning',
      `Model height (${sizeZ.toFixed(2)} mm) leaves only ${(bedH - sizeZ).toFixed(2)} mm below ${envelope.name} ceiling (${bedH} mm) — Z-hop or end-G-code lift will trigger Prusa's ceiling abort!`,
      { size_z: +sizeZ.toFixed(2), limit_z: bedH }
    );
  }

  // Check XY (allowing 90 deg Z rotation!)
  const fitsNormal = sizeX <= bedW && sizeY <= bedD;
  const fitsRotated = sizeY <= bedW && sizeX <= bedD;
  if (!fitsNormal && !fitsRotated) {
    addIssue(
      'XY_EXCEEDS_BED',
      'critical',
      `Model footprint (${sizeX.toFixed(1)} × ${sizeY.toFixed(1)} mm) exceeds ${envelope.name} build plate (${bedW} × ${bedD} mm) in both orientations.`
    );
  } else if (!fitsNormal && fitsRotated) {
    addIssue(
      'XY_NEEDS_90_ROTATION',
      'warning',
      `Model footprint (${sizeX.toFixed(1)} × ${sizeY.toFixed(1)} mm) exceeds bed as oriented, but fits if rotated 90° around Z on ${envelope.name} (${bedW} × ${bedD} mm).`
    );
  }

  if (Math.abs(minZ) > 0.5) {
    addIssue(
      'FLOATING_OFF_BED',
      'warning',
      `Model bottom sits at Z=${minZ.toFixed(2)} mm instead of Z=0.00 mm (floating or sunk below bed — can trigger ceiling overflow or air printing if sliced without dropping to bed).`,
      { min_z: +minZ.toFixed(2) }
    );
  }

  if (degenerateTriangles > 0) {
    addIssue(
      'DEGENERATE_TRIANGLES',
      'warning',
      `Found ${degenerateTriangles} zero-area / collapsed triangle(s) that can cause slicer artifacts.`
    );
  }

  const topo = analyzeMeshTopologyFromTriangles(triangles);
  if (triangles.length >= 12) {
    if (topo.open_edges > 0) {
      addIssue(
        'OPEN_BOUNDARY_EDGES',
        'warning',
        `Found ${topo.open_edges} open boundary edge(s) (non-watertight hole/gap or T-junction) that PrusaSlicer would have to repair.`,
        { open_edges: topo.open_edges }
      );
    }
    if (topo.non_manifold_edges > 0) {
      addIssue(
        'NON_MANIFOLD_EDGES',
        'warning',
        `Found ${topo.non_manifold_edges} non-manifold edge(s) shared by 3+ triangles.`,
        { non_manifold_edges: topo.non_manifold_edges }
      );
    }
    if (topo.winding_conflicts > 0) {
      addIssue(
        'INVERTED_NORMALS',
        'warning',
        `Found ${topo.winding_conflicts} inconsistent/inverted winding edge(s) between adjacent triangles.`,
        { winding_conflicts: topo.winding_conflicts }
      );
    }
  }

  if (sizeX < 1 && sizeY < 1 && sizeZ < 1 && triangles.length > 0) {
    addIssue('MILLIMETER_SCALE_ANOMALY', 'warning', `Model is under 1 mm (${sizeX.toFixed(3)} mm) — may have been exported in meters instead of millimeters.`);
  }

  // Empty-layer Z-slice histogram check (detects floating disconnected shells / missing interior layers!)
  let emptyLayerBands = [];
  if (sizeZ >= 2.0 && triangles.length >= 4) {
    const sliceStep = 0.5;
    const numSlices = Math.min(2000, Math.floor(sizeZ / sliceStep));
    if (numSlices >= 4) {
      const countsPerSlice = new Uint32Array(numSlices);
      let bedContactTris = 0;
      for (let i = 0; i < triangles.length; i++) {
        const [v0, v1, v2] = triangles[i];
        if (!Number.isFinite(v0[2]) || !Number.isFinite(v1[2]) || !Number.isFinite(v2[2])) continue;
        const tMinZ = Math.min(v0[2], v1[2], v2[2]);
        const tMaxZ = Math.max(v0[2], v1[2], v2[2]);
        if (tMinZ <= minZ + 0.5) bedContactTris++;
        const s0 = Math.max(0, Math.floor((tMinZ - minZ) / sliceStep));
        const s1 = Math.min(numSlices - 1, Math.floor((tMaxZ - minZ) / sliceStep));
        for (let s = s0; s <= s1; s++) countsPerSlice[s]++;
      }

      // Scan strictly interior slices (skipping first/last bin) for consecutive empty slices
      let runStart = -1;
      for (let s = 1; s < numSlices - 1; s++) {
        if (countsPerSlice[s] === 0) {
          if (runStart < 0) runStart = s;
        } else if (runStart >= 0) {
          const zFrom = +(minZ + runStart * sliceStep).toFixed(1);
          const zTo = +(minZ + s * sliceStep).toFixed(1);
          if ((zTo - zFrom) >= 0.5) {
            emptyLayerBands.push({ from_z: zFrom, to_z: zTo, gap_mm: +(zTo - zFrom).toFixed(1) });
          }
          runStart = -1;
        }
      }
      if (emptyLayerBands.length) {
        const first = emptyLayerBands[0];
        addIssue(
          'EMPTY_LAYER_GAP',
          'critical',
          `Detected ${emptyLayerBands.length} empty layer gap(s) with ZERO geometry (e.g. Z=${first.from_z}..${first.to_z} mm, ${first.gap_mm} mm air gap) — upper part floats in mid-air and will fail unless supported or repaired!`,
          { bands: emptyLayerBands.slice(0, 5) }
        );
      }

      // Tall model with tiny first-layer contact (tip-over / spaghetti risk)
      if (sizeZ >= 60 && triangles.length >= 200 && (bedContactTris / triangles.length) < 0.004) {
        addIssue(
          'WEAK_BED_ADHESION',
          'warning',
          `Tall model (${sizeZ.toFixed(1)} mm) has very small first-layer contact (${bedContactTris} triangle(s) touching the bed) — add a brim or supports to prevent knock-over mid-print.`
        );
      }
    }
  }

  const criticalCount = issues.filter(i => i.severity === 'critical').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;

  return {
    format,
    filename,
    printer: envelope,
    status: criticalCount > 0 ? 'FAIL' : (warningCount > 0 ? 'WARN' : 'PASS'),
    repairable: criticalCount > 0 || warningCount > 0,
    outlier_bounds: outlierBounds,
    stats: {
      triangle_count: triangles.length,
      nan_triangles: nanTriangles,
      degenerate_triangles: degenerateTriangles,
      open_edges: topo.open_edges,
      non_manifold_edges: topo.non_manifold_edges,
      winding_conflicts: topo.winding_conflicts,
      bounds: {
        min_x: +minX.toFixed(2), max_x: +maxX.toFixed(2),
        min_y: +minY.toFixed(2), max_y: +maxY.toFixed(2),
        min_z: +minZ.toFixed(2), max_z: +maxZ.toFixed(2),
        size_x: +sizeX.toFixed(2),
        size_y: +sizeY.toFixed(2),
        size_z: +sizeZ.toFixed(2)
      }
    },
    counts: { critical: criticalCount, warnings: warningCount, by_code: counts },
    issues
  };
}

export function repairMeshToBinaryStl(triangles, envelope, options = {}) {
  const scan = scanMeshTriangles(triangles, envelope, 'stl', 'repair.stl');
  const stripOutliers = options.strip_outliers !== false && Boolean(scan.outlier_bounds);
  const dropToBed = options.drop_to_bed !== false;
  const centerBed = options.center_bed !== false;
  const scaleToFit = Boolean(options.scale_to_fit);
  const ob = scan.outlier_bounds;

  let removedBad = 0;
  let removedOutliers = 0;
  const clean = [];

  for (const tri of triangles) {
    const [v0, v1, v2] = tri;
    const finite =
      Number.isFinite(v0[0]) && Number.isFinite(v0[1]) && Number.isFinite(v0[2]) &&
      Number.isFinite(v1[0]) && Number.isFinite(v1[1]) && Number.isFinite(v1[2]) &&
      Number.isFinite(v2[0]) && Number.isFinite(v2[1]) && Number.isFinite(v2[2]);
    if (!finite || triangleAreaSq(v0, v1, v2) < 1e-12) {
      removedBad++;
      continue;
    }
    if (stripOutliers && ob) {
      const outside = [v0, v1, v2].some(v =>
        v[0] < ob.min_x || v[0] > ob.max_x ||
        v[1] < ob.min_y || v[1] > ob.max_y ||
        v[2] < ob.min_z || v[2] > ob.max_z
      );
      if (outside) {
        removedOutliers++;
        continue;
      }
    }
    clean.push(tri);
  }

  if (!clean.length) throw httpError(400, 'No valid triangles remained after cleaning mesh.');

  // Recompute clean bounds
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const tri of clean) {
    for (const v of tri) {
      if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
    }
  }
  const sizeX = maxX - minX, sizeY = maxY - minY, sizeZ = maxZ - minZ;

  // Optional uniform scale to fit selected printer with 3 mm Z-ceiling safety margin
  let scale = 1.0;
  if (scaleToFit) {
    const safeW = Math.max(10, (envelope.x_max - Math.max(0, envelope.x_min)) - 2.0);
    const safeD = Math.max(10, (envelope.y_max - Math.max(0, envelope.y_min)) - 2.0);
    const safeH = Math.max(10, envelope.z_max - Math.max(3.0, envelope.z_safe_margin_mm + 1.0));
    const sx = sizeX > safeW ? (safeW / sizeX) : 1.0;
    const sy = sizeY > safeD ? (safeD / sizeY) : 1.0;
    const sz = sizeZ > safeH ? (safeH / sizeZ) : 1.0;
    scale = Math.min(1.0, sx, sy, sz);
  }

  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const bedCenterX = (Math.max(0, envelope.x_min) + envelope.x_max) / 2;
  const bedCenterY = (Math.max(0, envelope.y_min) + envelope.y_max) / 2;

  // Transform and snap to exact IEEE-754 float32, weld, split T-junctions, fill holes & orient normals.
  const snappedVerts = [];
  const snappedTris = [];
  for (const [v0, v1, v2] of clean) {
    const tx = v => [
      Math.fround((v[0] - midX) * scale + (centerBed ? bedCenterX : midX)),
      Math.fround((v[1] - midY) * scale + (centerBed ? bedCenterY : midY)),
      Math.fround((v[2] - (dropToBed ? minZ : 0)) * scale)
    ];
    const p0 = tx(v0), p1 = tx(v1), p2 = tx(v2);
    if (
      !Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) || !Number.isFinite(p0[2]) ||
      !Number.isFinite(p1[0]) || !Number.isFinite(p1[1]) || !Number.isFinite(p1[2]) ||
      !Number.isFinite(p2[0]) || !Number.isFinite(p2[1]) || !Number.isFinite(p2[2]) ||
      triangleAreaSq(p0, p1, p2) < 1e-12
    ) {
      removedBad++;
      continue;
    }
    const i0 = snappedVerts.length;
    snappedVerts.push(p0, p1, p2);
    snappedTris.push({ v1: i0, v2: i0 + 1, v3: i0 + 2 });
  }
  if (!snappedTris.length) throw httpError(400, 'No valid triangles remained after float32 mesh repair.');
  const mani = repairManifoldMesh(snappedVerts, snappedTris, { fill_holes: true, fix_t_junctions: true, orient_normals: true });
  removedBad += mani.stats.removed_degenerate_triangles + mani.stats.removed_duplicate_triangles;
  const kept = mani.tris.map(t => [
    [Math.fround(mani.vertices[t.v1][0]), Math.fround(mani.vertices[t.v1][1]), Math.fround(mani.vertices[t.v1][2])],
    [Math.fround(mani.vertices[t.v2][0]), Math.fround(mani.vertices[t.v2][1]), Math.fround(mani.vertices[t.v2][2])],
    [Math.fround(mani.vertices[t.v3][0]), Math.fround(mani.vertices[t.v3][1]), Math.fround(mani.vertices[t.v3][2])]
  ]);
  if (!kept.length) throw httpError(400, 'No valid triangles remained after manifold mesh repair.');

  const outBuf = Buffer.alloc(84 + kept.length * 50);
  outBuf.write(`SpoolCentral Repaired STL (${envelope.id})`.slice(0, 80), 0, 'ascii');
  outBuf.writeUInt32LE(kept.length, 80);

  let off = 84;
  for (const [p0, p1, p2] of kept) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    outBuf.writeFloatLE(nx, off);
    outBuf.writeFloatLE(ny, off + 4);
    outBuf.writeFloatLE(nz, off + 8);
    outBuf.writeFloatLE(p0[0], off + 12);
    outBuf.writeFloatLE(p0[1], off + 16);
    outBuf.writeFloatLE(p0[2], off + 20);
    outBuf.writeFloatLE(p1[0], off + 24);
    outBuf.writeFloatLE(p1[1], off + 28);
    outBuf.writeFloatLE(p1[2], off + 32);
    outBuf.writeFloatLE(p2[0], off + 36);
    outBuf.writeFloatLE(p2[1], off + 40);
    outBuf.writeFloatLE(p2[2], off + 44);
    outBuf.writeUInt16LE(0, off + 48);
    off += 50;
  }

  return {
    buffer: outBuf,
    stats: {
      output_format: 'stl',
      triangles_out: kept.length,
      removed_bad_triangles: removedBad,
      removed_outlier_triangles: removedOutliers,
      welded_vertices: mani.stats.welded_vertices,
      fixed_t_junctions: mani.stats.fixed_t_junctions,
      filled_holes: mani.stats.filled_holes,
      filled_triangles: mani.stats.filled_triangles,
      flipped_triangles: mani.stats.flipped_triangles,
      remaining_open_edges: mani.stats.remaining_open_edges,
      remaining_non_manifold_edges: mani.stats.remaining_non_manifold_edges,
      applied_scale_pct: +(scale * 100).toFixed(2),
      dropped_to_bed: dropToBed,
      centered_on_bed: centerBed,
      new_size_mm: [+(sizeX * scale).toFixed(2), +(sizeY * scale).toFixed(2), +(sizeZ * scale).toFixed(2)]
    }
  };
}

export function repairMeshTo3mf(triangles, envelope, options = {}) {
  const scan = scanMeshTriangles(triangles, envelope, 'stl', 'repair.stl');
  const stripOutliers = options.strip_outliers !== false && Boolean(scan.outlier_bounds);
  const dropToBed = options.drop_to_bed !== false;
  const centerBed = options.center_bed !== false;
  const scaleToFit = Boolean(options.scale_to_fit);
  const ob = scan.outlier_bounds;

  let removedBad = 0;
  let removedOutliers = 0;
  const clean = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;

  for (const tri of triangles) {
    const [v0, v1, v2] = tri;
    const finite =
      Number.isFinite(v0[0]) && Number.isFinite(v0[1]) && Number.isFinite(v0[2]) &&
      Number.isFinite(v1[0]) && Number.isFinite(v1[1]) && Number.isFinite(v1[2]) &&
      Number.isFinite(v2[0]) && Number.isFinite(v2[1]) && Number.isFinite(v2[2]);
    if (!finite || triangleAreaSq(v0, v1, v2) < 1e-12) {
      removedBad++;
      continue;
    }
    if (stripOutliers && ob) {
      const outside = [v0, v1, v2].some(v =>
        v[0] < ob.min_x || v[0] > ob.max_x ||
        v[1] < ob.min_y || v[1] > ob.max_y ||
        v[2] < ob.min_z || v[2] > ob.max_z
      );
      if (outside) {
        removedOutliers++;
        continue;
      }
    }
    clean.push(tri);
    for (const v of tri) {
      if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
    }
  }
  if (!clean.length) throw httpError(400, 'No valid triangles remained after cleaning mesh.');

  const sizeX = maxX - minX, sizeY = maxY - minY, sizeZ = maxZ - minZ;
  let scale = 1.0;
  if (scaleToFit) {
    const safeW = Math.max(10, (envelope.x_max - Math.max(0, envelope.x_min)) - 2.0);
    const safeD = Math.max(10, (envelope.y_max - Math.max(0, envelope.y_min)) - 2.0);
    const safeH = Math.max(10, envelope.z_max - Math.max(3.0, envelope.z_safe_margin_mm + 1.0));
    scale = Math.min(1.0, sizeX > safeW ? safeW / sizeX : 1.0, sizeY > safeD ? safeD / sizeY : 1.0, sizeZ > safeH ? safeH / sizeZ : 1.0);
  }
  const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
  const bedCx = (Math.max(0, envelope.x_min) + envelope.x_max) / 2;
  const bedCy = (Math.max(0, envelope.y_min) + envelope.y_max) / 2;

  const rawVerts3 = [];
  const rawTris3 = [];
  const roundPt = v => [
    Number(((v[0] - midX) * scale + (centerBed ? bedCx : midX)).toFixed(4)),
    Number(((v[1] - midY) * scale + (centerBed ? bedCy : midY)).toFixed(4)),
    Number(((v[2] - (dropToBed ? minZ : 0)) * scale).toFixed(4))
  ];
  for (const [v0, v1, v2] of clean) {
    const p0 = roundPt(v0), p1 = roundPt(v1), p2 = roundPt(v2);
    if (triangleAreaSq(p0, p1, p2) < 1e-12) {
      removedBad++;
      continue;
    }
    const i0 = rawVerts3.length;
    rawVerts3.push(p0, p1, p2);
    rawTris3.push({ v1: i0, v2: i0 + 1, v3: i0 + 2 });
  }
  if (!rawTris3.length) throw httpError(400, 'No valid triangles remained after 3MF mesh repair.');
  const mani = repairManifoldMesh(rawVerts3, rawTris3, { fill_holes: true, fix_t_junctions: true, orient_normals: true });
  removedBad += mani.stats.removed_degenerate_triangles + mani.stats.removed_duplicate_triangles;
  const vLines = mani.vertices.map(p => `<vertex x="${p[0].toFixed(4)}" y="${p[1].toFixed(4)}" z="${p[2].toFixed(4)}"/>`);
  const tLines = mani.tris.map(t => `<triangle v1="${t.v1}" v2="${t.v2}" v3="${t.v3}"/>`);
  if (!tLines.length) throw httpError(400, 'No valid triangles remained after manifold 3MF mesh repair.');

  const modelName = xmlEsc(options.name || 'RepairedModel');
  const modelXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '<metadata name="Application">SpoolCentral 3MF Repair</metadata>',
    '<resources>',
    `<object id="1" name="${modelName}" type="model"><mesh><vertices>${vLines.join('')}</vertices><triangles>${tLines.join('')}</triangles></mesh></object>`,
    '</resources>',
    '<build><item objectid="1"/></build>',
    '</model>'
  ].join('\n');

  const zipFiles = {
    '[Content_Types].xml': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>',
      '</Types>'
    ].join('\n'),
    '_rels/.rels': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
      '</Relationships>'
    ].join('\n'),
    '3D/3dmodel.model': modelXml
  };

  return {
    buffer: buildZipBuffer(zipFiles),
    stats: {
      output_format: '3mf',
      triangles_out: tLines.length,
      removed_bad_triangles: removedBad,
      removed_outlier_triangles: removedOutliers,
      welded_vertices: mani.stats.welded_vertices,
      fixed_t_junctions: mani.stats.fixed_t_junctions,
      filled_holes: mani.stats.filled_holes,
      filled_triangles: mani.stats.filled_triangles,
      flipped_triangles: mani.stats.flipped_triangles,
      remaining_open_edges: mani.stats.remaining_open_edges,
      remaining_non_manifold_edges: mani.stats.remaining_non_manifold_edges,
      applied_scale_pct: +(scale * 100).toFixed(2),
      dropped_to_bed: dropToBed,
      centered_on_bed: centerBed,
      new_size_mm: [+(sizeX * scale).toFixed(2), +(sizeY * scale).toFixed(2), +(sizeZ * scale).toFixed(2)]
    }
  };
}

// ============================================================================
// 3. Zero-Dependency 3MF (ZIP) Reader & Mesh Extractor
// ============================================================================
export function readZipEntries(buf) {
  // Locate End of Central Directory (PK\x05\x06) scanning backward from end
  let eocdOff = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) throw httpError(400, 'Invalid 3MF file (ZIP central directory not found).');

  const cdCount = buf.readUInt16LE(eocdOff + 10);
  let cdOff = buf.readUInt32LE(eocdOff + 16);
  const entries = new Map();

  for (let i = 0; i < cdCount; i++) {
    if (cdOff + 46 > buf.length || buf.readUInt32LE(cdOff) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOff + 10);
    const compSize = buf.readUInt32LE(cdOff + 20);
    const nameLen = buf.readUInt16LE(cdOff + 28);
    const extraLen = buf.readUInt16LE(cdOff + 30);
    const commentLen = buf.readUInt16LE(cdOff + 32);
    const localOff = buf.readUInt32LE(cdOff + 42);
    const name = buf.subarray(cdOff + 46, cdOff + 46 + nameLen).toString('utf8');
    cdOff += 46 + nameLen + extraLen + commentLen;

    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);

    entries.set(name.replace(/\\/g, '/').replace(/^\//, ''), {
      method,
      readBuffer: () => {
        if (method === 0) return compData;
        if (method === 8) return zlib.inflateRawSync(compData);
        throw httpError(400, `Unsupported ZIP compression method ${method} in 3MF entry ${name}`);
      }
    });
  }
  return entries;
}

function apply3mfMatrix(v, m) {
  if (!m || m.length !== 12) return v;
  // 3MF 4x3 row-major affine matrix: [m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32]
  return [
    v[0] * m[0] + v[1] * m[3] + v[2] * m[6] + m[9],
    v[0] * m[1] + v[1] * m[4] + v[2] * m[7] + m[10],
    v[0] * m[2] + v[1] * m[5] + v[2] * m[8] + m[11]
  ];
}

function parse3mfModelXml(xmlText) {
  const objects = new Map(); // id -> { vertices: [[x,y,z]], tris: [[i0,i1,i2]], components: [{objectid, path, transform}] }
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let om;
  while ((om = objRe.exec(xmlText)) !== null) {
    const attrs = om[1];
    const body = om[2];
    const idMatch = attrs.match(/\bid="([^"]+)"/i);
    if (!idMatch) continue;
    const id = idMatch[1];

    const vertices = [];
    const vRe = /<vertex\b[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*\bz="([^"]+)"[^>]*\/?>/gi;
    let vm;
    while ((vm = vRe.exec(body)) !== null) {
      vertices.push([Number(vm[1]), Number(vm[2]), Number(vm[3])]);
    }

    const tris = [];
    const tRe = /<triangle\b[^>]*\bv1="(\d+)"[^>]*\bv2="(\d+)"[^>]*\bv3="(\d+)"[^>]*\/?>/gi;
    let tm;
    while ((tm = tRe.exec(body)) !== null) {
      tris.push([Number(tm[1]), Number(tm[2]), Number(tm[3])]);
    }

    const components = [];
    const cRe = /<component\b([^>]*)\/?>/gi;
    let cm;
    while ((cm = cRe.exec(body)) !== null) {
      const ca = cm[1];
      const cid = ca.match(/\bobjectid="([^"]+)"/i)?.[1];
      const cpath = ca.match(/\b(?:p:)?path="([^"]+)"/i)?.[1]?.replace(/^\//, '') || null;
      const tRaw = ca.match(/\btransform="([^"]+)"/i)?.[1];
      const transform = tRaw ? tRaw.trim().split(/\s+/).map(Number) : null;
      if (cid) components.push({ objectid: cid, path: cpath, transform });
    }

    objects.set(id, { vertices, tris, components });
  }

  const buildItems = [];
  const itemRe = /<item\b([^>]*)\/?>/gi;
  let im;
  while ((im = itemRe.exec(xmlText)) !== null) {
    const ia = im[1];
    const oid = ia.match(/\bobjectid="([^"]+)"/i)?.[1];
    const tRaw = ia.match(/\btransform="([^"]+)"/i)?.[1];
    const transform = tRaw ? tRaw.trim().split(/\s+/).map(Number) : null;
    if (oid) buildItems.push({ objectid: oid, transform });
  }

  return { objects, buildItems };
}

export function parse3mfBuffer(buf) {
  const entries = readZipEntries(buf);
  const modelCache = new Map();
  let embeddedGcode = null;

  for (const [name, entry] of entries.entries()) {
    if (/\.model$/i.test(name)) {
      modelCache.set(name.toLowerCase(), parse3mfModelXml(entry.readBuffer().toString('utf8')));
    } else if (/^metadata\/plate_.*\.gcode$/i.test(name) && !embeddedGcode) {
      embeddedGcode = { name, text: entry.readBuffer().toString('utf8') };
    }
  }

  const rootKey = [...modelCache.keys()].find(k => k === '3d/3dmodel.model') || [...modelCache.keys()][0];
  if (!rootKey) throw httpError(400, '3MF archive contains no .model XML mesh.');

  const triangles = [];
  const emitObject = (modelKey, objId, transforms = [], depth = 0) => {
    if (depth > 8) return;
    const mod = modelCache.get(modelKey.toLowerCase());
    if (!mod) return;
    const obj = mod.objects.get(objId);
    if (!obj) return;

    const xform = v => {
      let cur = v;
      for (let i = transforms.length - 1; i >= 0; i--) {
        cur = apply3mfMatrix(cur, transforms[i]);
      }
      return cur;
    };

    for (const [i0, i1, i2] of obj.tris) {
      const a = obj.vertices[i0], b = obj.vertices[i1], c = obj.vertices[i2];
      if (a && b && c) {
        triangles.push([xform(a), xform(b), xform(c)]);
      }
    }
    for (const comp of obj.components) {
      const nextKey = comp.path ? comp.path.toLowerCase() : modelKey;
      const nextTransforms = comp.transform ? [...transforms, comp.transform] : transforms;
      emitObject(nextKey, comp.objectid, nextTransforms, depth + 1);
    }
  };

  const root = modelCache.get(rootKey);
  if (root.buildItems.length) {
    for (const item of root.buildItems) {
      emitObject(rootKey, item.objectid, item.transform ? [item.transform] : []);
    }
  } else {
    for (const objId of root.objects.keys()) {
      emitObject(rootKey, objId, []);
    }
  }

  if (!triangles.length) {
    throw httpError(400, '3MF archive parsed cleanly but contained 0 triangles.');
  }
  return { triangles, embeddedGcode };
}

// ============================================================================
// 3B. Multi-Color 3MF Paint Tree Remapper, ZIP Builder & Cross-Slicer Converter
// ============================================================================
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [rawName, rawContent] of Object.entries(entries)) {
    const name = rawName.replace(/\\/g, '/').replace(/^\//, '');
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(String(rawContent), 'utf8');
    const checksum = crc32(dataBuf);
    const deflated = zlib.deflateRawSync(dataBuf, { level: 6 });
    const useDeflate = deflated.length < dataBuf.length;
    const payload = useDeflate ? deflated : dataBuf;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local, payload);
    cdParts.push(cd);
    offset += local.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(cdParts.length, 8);
  eocd.writeUInt16LE(cdParts.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/**
 * Decodes, optionally remaps extruder indices (1-based) inside a PrusaSlicer
 * `slic3rpe:mmu_segmentation` or Bambu/Orca `paint_color` TriangleSelector hex string,
 * and re-encodes it bit-accurately. Also reports every extruder index observed.
 */
export function remapPaintColorHex(hexStr, toolMap = {}) {
  const clean = String(hexStr || '').trim().toUpperCase();
  if (!clean || !/^[0-9A-F]+$/.test(clean)) return { hex: clean, extruders: new Set() };

  // Parse right-to-left (root is last nibble)
  const nibs = [];
  for (let i = clean.length - 1; i >= 0; i--) {
    nibs.push(parseInt(clean[i], 16));
  }

  let pos = 0;
  const outNibs = [];
  const extruders = new Set();

  const walk = () => {
    if (pos >= nibs.length) return;
    const v = nibs[pos++];
    const splitSides = v & 0x03;
    const special = (v >> 2) & 0x03;

    if (splitSides > 0) {
      outNibs.push(v);
      const children = splitSides + 1;
      for (let c = 0; c < children; c++) walk();
      return;
    }

    // Leaf color state
    let ext = 0;
    if (special === 1) ext = 1;
    else if (special === 2) ext = 2;
    else if (special === 3) {
      let extra = pos < nibs.length ? nibs[pos++] : 0;
      let blocks = 0;
      // Handle Bambu Studio extended >17 filament 0xF continuation nibbles
      while (extra === 0xF && pos < nibs.length) {
        blocks++;
        extra = nibs[pos++];
      }
      ext = 3 + 15 * blocks + extra;
    }

    if (ext > 0) {
      extruders.add(ext);
      const mapped = Number(toolMap[ext] ?? toolMap[String(ext)] ?? ext);
      const target = Number.isInteger(mapped) && mapped >= 1 && mapped <= 16 ? mapped : ext;
      if (target === 1) {
        outNibs.push(0x4);
      } else if (target === 2) {
        outNibs.push(0x8);
      } else {
        outNibs.push(0xC);
        outNibs.push((target - 3) & 0xF);
      }
    } else {
      outNibs.push(0x0);
    }
  };

  walk();
  // Preserve any trailing unconsumed nibbles safely
  while (pos < nibs.length) outNibs.push(nibs[pos++]);

  // Reverse back to serialized hex string order
  let out = '';
  for (let i = outNibs.length - 1; i >= 0; i--) {
    out += outNibs[i].toString(16).toUpperCase();
  }
  return { hex: out, extruders };
}

function xmlEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function normalizeHexColor(raw, fallback = '#808080') {
  const s = String(raw || '').trim().replace(/^["']|["']$/g, '').toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(s)) return s;
  // Strip trailing alpha channel from 8-digit Bambu/Orca RGBA hex (#RRGGBBAA -> #RRGGBB)
  if (/^#[0-9A-F]{8}$/.test(s)) return s.slice(0, 7);
  // Expand 3-digit shorthand (#RGB -> #RRGGBB)
  if (/^#[0-9A-F]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  if (/^[0-9A-F]{6}$/.test(s)) return `#${s}`;
  if (/^[0-9A-F]{8}$/.test(s)) return `#${s.slice(0, 6)}`;
  return fallback;
}

function normalizePrusaFilamentType(raw) {
  const s = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!s) return 'PLA';
  const upper = s.toUpperCase();
  for (const base of ['PETG', 'PLA', 'ABS', 'ASA', 'TPU', 'FLEX', 'PVB', 'PVA', 'BVOH', 'HIPS', 'PC', 'PA', 'NYLON', 'PP', 'PCTG']) {
    if (upper === base || upper.startsWith(`${base} `) || upper.startsWith(`${base}-`) || upper.startsWith(`${base}+`) || upper.includes(` ${base}`)) {
      return base === 'TPU' ? 'FLEX' : (base === 'NYLON' ? 'PA' : base);
    }
  }
  return s.replace(/[;"\r\n]/g, '').trim() || 'PLA';
}

function escapeLegacyIniString(str) {
  const s = String(str ?? '');
  if (!s || /[\s;\\"\r\n]/.test(s)) {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
  }
  return s;
}

/**
 * Resolves the exact PrusaResearch vendor `legacy_printer_model` & hardware slot count
 * recognized by BOTH PrusaSlicer 2.9.x AND PrusaSlicer 3.0's `PresetMetadataLegacyLoader`.
 * Note: Every multi-material array in `Slic3r_PE.config` (`filament_colour`, `extruder_colour`,
 * `filament_type`, `filament_settings_id`, `nozzle_diameter`, `nozzle_high_flow`, `extruder_offset`)
 * MUST match `slotCount` exactly so PrusaSlicer 3.0 opens with zero dialogs and all mapped colors active.
 */
export function resolvePrusaLegacyPrinterConfig(envelope, neededSlots = 1) {
  const id = String(envelope?.id || '').toLowerCase();
  const name = String(envelope?.name || '').toLowerCase();
  const slots = Math.max(1, Number(neededSlots) || 1);

  // >5 colors/slots -> Prusa CORE One INDX 8T (8 native toolheads/slots in PrusaSlicer 3.0 vendor.yaml)
  if (slots > 5) {
    return {
      printer_model: 'COREONE_INDX8T',
      printer_settings_id: 'Prusa CORE One INDX 8T 0.4 HF nozzle',
      slotCount: 8,
      toolCount: 8,
      nozzleHighFlow: 1,
      singleExtruderMM: 0
    };
  }

  // 2..5 colors/slots -> matching 5-slot MMU3 or XL 5T profile in PrusaSlicer 2.9 & 3.0
  if (slots > 1) {
    if (id === 'prusa_mk4s' || /\bmk4s?\b/.test(name)) {
      return {
        printer_model: 'MK4SMMU3',
        printer_settings_id: 'Original Prusa MK4S MMU3 0.4 nozzle',
        slotCount: 5,
        toolCount: 1,
        nozzleHighFlow: 0,
        singleExtruderMM: 1
      };
    }
    if (id === 'prusa_mk39s' || /mk3\.?9/.test(name)) {
      return {
        printer_model: 'MK3.9SMMU3',
        printer_settings_id: 'Original Prusa MK3.9S MMU3 0.4 nozzle',
        slotCount: 5,
        toolCount: 1,
        nozzleHighFlow: 0,
        singleExtruderMM: 1
      };
    }
    if (id === 'prusa_mk3s' || /\bmk3s?\b/.test(name)) {
      return {
        printer_model: 'MK3SMMU3',
        printer_settings_id: 'Original Prusa MK3S+ MMU3 0.4 nozzle',
        slotCount: 5,
        toolCount: 1,
        nozzleHighFlow: 0,
        singleExtruderMM: 1
      };
    }
    if (id === 'prusa_xl' || /\bxl\b/.test(name)) {
      return {
        printer_model: 'XL5IS',
        printer_settings_id: 'Original Prusa XL 5T 0.4 nozzle',
        slotCount: 5,
        toolCount: 5,
        nozzleHighFlow: 0,
        singleExtruderMM: 0
      };
    }
    // CORE One / CORE One+ (and safe multi-material default for MINI or non-Prusa envelopes converting to Prusa)
    return {
      printer_model: 'COREONEMMU3',
      printer_settings_id: 'Prusa CORE One MMU3 0.4 nozzle',
      slotCount: 5,
      toolCount: 1,
      nozzleHighFlow: 0,
      singleExtruderMM: 1
    };
  }

  // Single-color model (1 slot)
  if (id === 'prusa_mk4s' || /\bmk4s?\b/.test(name)) {
    return { printer_model: 'MK4S', printer_settings_id: 'Original Prusa MK4S 0.4 HF nozzle', slotCount: 1, toolCount: 1, nozzleHighFlow: 1, singleExtruderMM: 0 };
  }
  if (id === 'prusa_mk39s' || /mk3\.?9/.test(name)) {
    return { printer_model: 'MK3.9S', printer_settings_id: 'Original Prusa MK3.9S 0.4 HF nozzle', slotCount: 1, toolCount: 1, nozzleHighFlow: 1, singleExtruderMM: 0 };
  }
  if (id === 'prusa_mk3s' || /\bmk3s?\b/.test(name)) {
    return { printer_model: 'MK3S', printer_settings_id: 'Original Prusa MK3S+ 0.4 nozzle', slotCount: 1, toolCount: 1, nozzleHighFlow: 0, singleExtruderMM: 0 };
  }
  if (id === 'prusa_mini' || /\bmini\b/.test(name)) {
    return { printer_model: 'MINIIS', printer_settings_id: 'Original Prusa MINI & MINI+ Input Shaper', slotCount: 1, toolCount: 1, nozzleHighFlow: 0, singleExtruderMM: 0 };
  }
  if (id === 'prusa_xl' || /\bxl\b/.test(name)) {
    return { printer_model: 'XLIS', printer_settings_id: 'Original Prusa XL 1T 0.4 nozzle', slotCount: 1, toolCount: 1, nozzleHighFlow: 0, singleExtruderMM: 0 };
  }
  return { printer_model: 'COREONE', printer_settings_id: 'Prusa CORE One 0.4 HF nozzle', slotCount: 1, toolCount: 1, nozzleHighFlow: 1, singleExtruderMM: 0 };
}

function parseIniConfig(text) {
  const kv = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*;?\s*([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$/);
    if (m) kv.set(m[1].toLowerCase(), m[2]);
  }
  return kv;
}

function parseXmlMetadataMap(xmlFragment) {
  const out = new Map();
  const re = /<metadata\b([^>]*)\/?>/gi;
  let m;
  while ((m = re.exec(String(xmlFragment || ''))) !== null) {
    const attrs = m[1];
    const key = attrs.match(/\bkey="([^"]+)"/i)?.[1];
    const val = attrs.match(/\bvalue="([^"]*)"/i)?.[1];
    if (key && val !== undefined) out.set(key.toLowerCase(), val);
  }
  return out;
}

function parseXmlAttr(attrStr, attrName) {
  const re = new RegExp(`\\b${attrName}="([^"]*)"`, 'i');
  return String(attrStr || '').match(re)?.[1] ?? null;
}

/**
 * Inspects a .3mf archive for source slicer, filament colors/types, per-object extruders,
 * and painted multi-color triangles.
 */
export function inspect3mfMetadata(buf) {
  const entries = readZipEntries(buf);
  const entryNames = [...entries.keys()];
  const lowerMap = new Map(entryNames.map(n => [n.toLowerCase(), n]));

  let sourceSlicer = 'generic';
  const colours = [];
  const materials = [];
  const objectExtruders = new Map(); // objectId (or objId_vol_i) -> 1-based extruder
  const scopedPartExtruders = new Map(); // parentObjId:partId -> 1-based extruder
  const objectNames = new Map(); // objectId -> friendly name
  const partNames = new Map(); // parentObjId:partId or partId -> friendly name
  const prusaVolumes = {}; // objId -> [{ name, firstid, lastid, extruder }]

  // 1. Check Bambu / Orca JSON project settings
  const projKey = lowerMap.get('metadata/project_settings.config');
  if (projKey) {
    try {
      const txt = entries.get(projKey).readBuffer().toString('utf8');
      const json = JSON.parse(txt);
      sourceSlicer = /orca/i.test(txt) ? 'orca' : 'bambu';
      if (Array.isArray(json.filament_colour)) {
        json.filament_colour.forEach((c, i) => { if (c) colours[i] = normalizeHexColor(c); });
      }
      if (Array.isArray(json.filament_type)) {
        json.filament_type.forEach((m, i) => { materials[i] = String(m || '').trim(); });
      }
    } catch { /* ignore malformed JSON */ }
  }

  // 2. Check PrusaSlicer INI settings
  const prusaKey = lowerMap.get('metadata/slic3r_pe.config');
  if (prusaKey) {
    if (sourceSlicer === 'generic') sourceSlicer = 'prusa';
    const kv = parseIniConfig(entries.get(prusaKey).readBuffer().toString('utf8'));
    const cRaw = kv.get('filament_colour') || kv.get('extruder_colour') || '';
    const mRaw = kv.get('filament_type') || '';
    if (cRaw && !colours.length) {
      cRaw.split(/[;,]/).map(s => s.trim().replace(/^["']|["']$/g, '')).forEach((c, i) => { if (c) colours[i] = normalizeHexColor(c); });
    }
    if (mRaw && !materials.length) {
      mRaw.split(/[;,]/).map(s => s.trim().replace(/^["']|["']$/g, '')).forEach((m, i) => { if (m) materials[i] = m; });
    }
  }

  // 3. Parse object/part/volume extruder assignments & names from model_settings.config / Slic3r_PE_model.config
  for (const cfgName of ['metadata/model_settings.config', 'metadata/slic3r_pe_model.config']) {
    const k = lowerMap.get(cfgName);
    if (!k) continue;
    const isSlic3r = cfgName.includes('slic3r');
    if (isSlic3r && sourceSlicer === 'generic') sourceSlicer = 'prusa';
    if (!isSlic3r && sourceSlicer === 'generic') sourceSlicer = 'bambu';
    const xml = entries.get(k).readBuffer().toString('utf8');
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
    let om;
    while ((om = objRe.exec(xml)) !== null) {
      const oid = parseXmlAttr(om[1], 'id');
      if (!oid) continue;
      const objBody = om[2];
      // Object-level metadata (excluding nested <part> or <volume> blocks so child metadata never overrides parent)
      const bodyWithoutChildren = objBody.replace(/<(?:part|volume)\b[\s\S]*?<\/(?:part|volume)>/gi, '');
      const objMeta = parseXmlMetadataMap(bodyWithoutChildren);
      const objName = objMeta.get('name');
      if (objName) objectNames.set(oid, objName);
      const objExt = Number(objMeta.get('extruder'));
      if (Number.isInteger(objExt) && objExt >= 1) objectExtruders.set(oid, objExt);

      // Per-part extruders & names in Bambu/Orca multi-part assemblies (scoped to parent object first)
      const partRe = /<part\b([^>]*)>([\s\S]*?)<\/part>/gi;
      let pmPart;
      while ((pmPart = partRe.exec(objBody)) !== null) {
        const pid = parseXmlAttr(pmPart[1], 'id');
        if (!pid) continue;
        const pMeta = parseXmlMetadataMap(pmPart[2]);
        const pName = pMeta.get('name');
        if (pName) {
          partNames.set(`${oid}:${pid}`, pName);
          if (!partNames.has(pid)) partNames.set(pid, pName);
        }
        const pExt = Number(pMeta.get('extruder'));
        if (Number.isInteger(pExt) && pExt >= 1) {
          scopedPartExtruders.set(`${oid}:${pid}`, pExt);
          if (!objectExtruders.has(pid)) objectExtruders.set(pid, pExt);
        }
      }

      // Per-volume triangle ranges, names & extruders in PrusaSlicer Slic3r_PE_model.config
      const volRe = /<volume\b([^>]*)>([\s\S]*?)<\/volume>/gi;
      let vmVol;
      let volIdx = 0;
      const objVolList = [];
      while ((vmVol = volRe.exec(objBody)) !== null) {
        const vMeta = parseXmlMetadataMap(vmVol[2]);
        const rawFirst = parseXmlAttr(vmVol[1], 'firstid');
        const rawLast = parseXmlAttr(vmVol[1], 'lastid');
        const firstid = rawFirst != null ? Number(rawFirst) : null;
        const lastid = rawLast != null ? Number(rawLast) : null;
        const vExtRaw = Number(vMeta.get('extruder'));
        const vExt = (Number.isInteger(vExtRaw) && vExtRaw >= 1)
          ? vExtRaw
          : ((Number.isInteger(objExt) && objExt >= 1) ? objExt : 1);
        const vName = vMeta.get('name') || objName || `Object_${oid}`;
        if (Number.isInteger(vExtRaw) && vExtRaw >= 1) {
          if (volIdx === 0 && !objectExtruders.has(oid)) objectExtruders.set(oid, vExtRaw);
          else objectExtruders.set(`${oid}_vol_${volIdx}`, vExtRaw);
        }
        if (isSlic3r && Number.isInteger(firstid) && Number.isInteger(lastid) && lastid >= firstid) {
          objVolList.push({ name: vName, firstid, lastid, extruder: vExt });
        }
        volIdx++;
      }
      if (objVolList.length) prusaVolumes[oid] = objVolList;
    }
  }

  const ps3ProjKey = lowerMap.get('metadata/prusaslicer3_project.json');
  if (ps3ProjKey) {
    if (sourceSlicer === 'generic') sourceSlicer = 'prusa';
    try {
      const ps3 = JSON.parse(entries.get(ps3ProjKey).readBuffer().toString('utf8'));
      for (const obj of Array.isArray(ps3?.objects) ? ps3.objects : []) {
        const objExt = Number(obj?.object_settings?.extruder);
        if (Number.isInteger(objExt) && objExt >= 1 && obj?.id != null) {
          objectExtruders.set(String(obj.id), objExt);
        }
        for (const vol of Array.isArray(obj?.volumes) ? obj.volumes : []) {
          const vExt = Number(vol?.volume_settings?.extruder || objExt);
          if (Number.isInteger(vExt) && vExt >= 1 && vol?.id != null) {
            objectExtruders.set(String(vol.id), vExt);
          }
        }
      }
    } catch { /* ignore malformed PrusaSlicer 3 project json */ }
  }

  // 4. Scan model XMLs for paint_color / slic3rpe:mmu_segmentation attributes
  const paintedCounts = new Map();
  let totalPaintedTriangles = 0;
  let paintAttrFound = null;

  for (const [name, entry] of entries.entries()) {
    if (!/\.model$/i.test(name)) continue;
    const xml = entry.readBuffer().toString('utf8');
    const pRe = /\b(paint_color|slic3rpe:mmu_segmentation)="([0-9A-Fa-f]+)"/g;
    let pm;
    while ((pm = pRe.exec(xml)) !== null) {
      paintAttrFound = pm[1];
      totalPaintedTriangles++;
      if (pm[1] === 'slic3rpe:mmu_segmentation' && sourceSlicer === 'generic') sourceSlicer = 'prusa';
      if (pm[1] === 'paint_color' && sourceSlicer === 'generic') sourceSlicer = 'bambu';
      const { extruders } = remapPaintColorHex(pm[2]);
      for (const e of extruders) paintedCounts.set(e, (paintedCounts.get(e) || 0) + 1);
    }
  }

  // 4B. Also inspect PrusaSlicer 3.0 native Metadata/Slic3r_facets_annotation.json if no inline paint attributes were found
  const ps3FacetsKey = lowerMap.get('metadata/slic3r_facets_annotation.json');
  if (ps3FacetsKey) {
    if (sourceSlicer === 'generic') sourceSlicer = 'prusa';
    if (totalPaintedTriangles === 0) {
      try {
        const arr = JSON.parse(entries.get(ps3FacetsKey).readBuffer().toString('utf8'));
        for (const volEntry of Array.isArray(arr) ? arr : []) {
          const facets = Array.isArray(volEntry?.mmSegmentationFacets) ? volEntry.mmSegmentationFacets : [];
          for (const f of facets) {
            if (!f?.dividing) continue;
            paintAttrFound = 'mmSegmentationFacets';
            totalPaintedTriangles++;
            const { extruders } = remapPaintColorHex(f.dividing);
            for (const e of extruders) paintedCounts.set(e, (paintedCounts.get(e) || 0) + 1);
          }
        }
      } catch { /* ignore malformed facets json */ }
    }
  }

  // Determine total active tool/color slots present in this 3MF
  let maxTool = Math.max(colours.length, materials.length, 1);
  for (const e of objectExtruders.values()) if (e > maxTool) maxTool = e;
  for (const e of paintedCounts.keys()) if (e > maxTool) maxTool = e;

  const DEFAULT_PALETTE = ['#1E66D0', '#D32F2F', '#2E9E4F', '#F2C600', '#F5F5F5', '#1A1A1A', '#F28A1A', '#7B3FB5'];
  const tools = [];
  for (let t = 1; t <= Math.min(16, maxTool); t++) {
    const objCount = [...objectExtruders.values()].filter(v => v === t).length;
    const pCount = paintedCounts.get(t) || 0;
    tools.push({
      tool: t,
      color_hex: colours[t - 1] || DEFAULT_PALETTE[(t - 1) % DEFAULT_PALETTE.length],
      material: materials[t - 1] || 'PLA',
      object_count: objCount,
      painted_triangles: pCount
    });
  }

  return {
    source_slicer: sourceSlicer,
    paint_attribute: paintAttrFound,
    total_painted_triangles: totalPaintedTriangles,
    object_extruders: Object.fromEntries(objectExtruders),
    scoped_part_extruders: Object.fromEntries(scopedPartExtruders),
    object_names: Object.fromEntries(objectNames),
    part_names: Object.fromEntries(partNames),
    prusa_volumes: prusaVolumes,
    tools
  };
}

/**
 * Converts a .3mf archive between Bambu Studio, PrusaSlicer, OrcaSlicer, and Generic 3MF,
 * remapping BOTH per-object extruders AND per-triangle paint_color / mmu_segmentation trees,
 * flattening multi-file Bambu components into universal 3D/3dmodel.model, and applying
 * optional geometry safety repairs (strip outliers, drop to Z=0, center, scale to fit).
 */
export function convert3mfBuffer(buf, envelope, options = {}) {
  const targetSlicer = ['prusa', 'bambu', 'orca', 'generic'].includes(String(options.target_slicer || '').toLowerCase())
    ? String(options.target_slicer).toLowerCase()
    : 'prusa';
  const toolMap = options.tool_map && typeof options.tool_map === 'object' ? options.tool_map : {};
  const stripOutliers = options.strip_outliers !== false;
  const scaleToFit = Boolean(options.scale_to_fit);
  const dropToBed = options.drop_to_bed !== false;
  const centerBed = options.center_bed !== false;

  const meta = inspect3mfMetadata(buf);
  const entries = readZipEntries(buf);

  // Also load PrusaSlicer 3.0 native Metadata/Slic3r_facets_annotation.json if present (for Prusa 3.0 -> Bambu/Orca/Prusa round-trips)
  const jsonFacetsByObjId = new Map(); // objId(string) -> Map<triIdx, hex>
  for (const [name, entry] of entries.entries()) {
    if (name.toLowerCase() === 'metadata/slic3r_facets_annotation.json') {
      try {
        const arr = JSON.parse(entry.readBuffer().toString('utf8'));
        for (const volEntry of Array.isArray(arr) ? arr : []) {
          if (volEntry?.id == null || !Array.isArray(volEntry.mmSegmentationFacets)) continue;
          const triMap = new Map();
          for (const f of volEntry.mmSegmentationFacets) {
            if (Number.isInteger(f?.triangle) && typeof f?.dividing === 'string' && f.dividing.trim()) {
              triMap.set(f.triangle, f.dividing.trim().toUpperCase());
            }
          }
          if (triMap.size) jsonFacetsByObjId.set(String(volEntry.id), triMap);
        }
      } catch { /* ignore malformed facets json */ }
    }
  }

  // Parse all .model XMLs while preserving each triangle's paint hex string and object extruder!
  const modelXmlMap = new Map();
  for (const [name, entry] of entries.entries()) {
    if (!/\.model$/i.test(name)) continue;
    const xml = entry.readBuffer().toString('utf8');
    const objects = new Map();
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
    let om;
    while ((om = objRe.exec(xml)) !== null) {
      const attrs = om[1], body = om[2];
      const id = attrs.match(/\bid="([^"]+)"/i)?.[1];
      if (!id) continue;
      const objName = attrs.match(/\bname="([^"]+)"/i)?.[1] || `Object_${id}`;

      const vertices = [];
      const vRe = /<vertex\b[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*\bz="([^"]+)"[^>]*\/?>/gi;
      let vm;
      while ((vm = vRe.exec(body)) !== null) {
        vertices.push([Number(vm[1]), Number(vm[2]), Number(vm[3])]);
      }

      const jsonTriMap = jsonFacetsByObjId.get(id) || null;
      const tris = [];
      const tRe = /<triangle\b([^>]*)\/?>/gi;
      let tm;
      let triIdx = 0;
      while ((tm = tRe.exec(body)) !== null) {
        const ta = tm[1];
        const v1 = Number(ta.match(/\bv1="(\d+)"/i)?.[1]);
        const v2 = Number(ta.match(/\bv2="(\d+)"/i)?.[1]);
        const v3 = Number(ta.match(/\bv3="(\d+)"/i)?.[1]);
        if (!Number.isInteger(v1) || !Number.isInteger(v2) || !Number.isInteger(v3)) continue;
        const paintHex = ta.match(/\b(?:paint_color|slic3rpe:mmu_segmentation)="([0-9A-Fa-f]+)"/i)?.[1]
          || (jsonTriMap ? jsonTriMap.get(triIdx) : null)
          || null;
        tris.push({ v1, v2, v3, paintHex });
        triIdx++;
      }

      const components = [];
      const cRe = /<component\b([^>]*)\/?>/gi;
      let cm;
      while ((cm = cRe.exec(body)) !== null) {
        const ca = cm[1];
        const cid = ca.match(/\bobjectid="([^"]+)"/i)?.[1];
        const cpath = ca.match(/\b(?:p:)?path="([^"]+)"/i)?.[1]?.replace(/^\//, '') || null;
        const tRaw = ca.match(/\btransform="([^"]+)"/i)?.[1];
        const transform = tRaw ? tRaw.trim().split(/\s+/).map(Number) : null;
        if (cid) components.push({ objectid: cid, path: cpath, transform });
      }

      objects.set(id, { id, name: objName, vertices, tris, components });
    }

    const buildItems = [];
    const itemRe = /<item\b([^>]*)\/?>/gi;
    let im;
    while ((im = itemRe.exec(xml)) !== null) {
      const ia = im[1];
      const oid = ia.match(/\bobjectid="([^"]+)"/i)?.[1];
      const tRaw = ia.match(/\btransform="([^"]+)"/i)?.[1];
      const transform = tRaw ? tRaw.trim().split(/\s+/).map(Number) : null;
      if (oid) buildItems.push({ objectid: oid, transform });
    }
    modelXmlMap.set(name.toLowerCase(), { objects, buildItems });
  }

  const rootKey = [...modelXmlMap.keys()].find(k => k === '3d/3dmodel.model') || [...modelXmlMap.keys()][0];
  if (!rootKey) throw httpError(400, '3MF archive contains no .model XML.');

  // Flatten into world-space objects preserving per-object/per-volume extruder, names,
  // per-triangle paint strings, and assembly group.
  const flattenedObjects = [];
  const collectObject = (modelKey, objId, transforms = [], inheritedExt = null, depth = 0, groupIdx = 0, groupName = null, parentObjId = null) => {
    if (depth > 8) return;
    const mod = modelXmlMap.get(modelKey.toLowerCase());
    if (!mod) return;
    const obj = mod.objects.get(objId);
    if (!obj) return;

    const scopedKey = parentObjId != null ? `${parentObjId}:${objId}` : null;
    const srcExt = (scopedKey && meta.scoped_part_extruders?.[scopedKey])
      || meta.object_extruders[objId]
      || inheritedExt
      || 1;
    const resolvedName = (scopedKey && meta.part_names?.[scopedKey])
      || meta.part_names?.[objId]
      || meta.object_names?.[objId]
      || obj.name;
    const nextGroupName = groupName || meta.object_names?.[objId] || resolvedName;
    const xform = v => {
      let cur = v;
      for (let i = transforms.length - 1; i >= 0; i--) cur = apply3mfMatrix(cur, transforms[i]);
      return cur;
    };

    if (obj.tris.length && obj.vertices.length) {
      const worldVerts = obj.vertices.map(xform);
      const volSplits = meta.prusa_volumes?.[objId];
      if (Array.isArray(volSplits) && volSplits.length > 0) {
        const covered = new Uint8Array(obj.tris.length);
        for (const vol of volSplits) {
          const v0 = Math.max(0, vol.firstid);
          const v1 = Math.min(obj.tris.length - 1, vol.lastid);
          const subVertMap = new Map();
          const subVerts = [];
          const subTris = [];
          const mapSubV = idx => {
            if (subVertMap.has(idx)) return subVertMap.get(idx);
            const ni = subVerts.length;
            subVerts.push(worldVerts[idx]);
            subVertMap.set(idx, ni);
            return ni;
          };
          for (let ti = v0; ti <= v1; ti++) {
            covered[ti] = 1;
            const t = obj.tris[ti];
            if (!t) continue;
            subTris.push({ v1: mapSubV(t.v1), v2: mapSubV(t.v2), v3: mapSubV(t.v3), paintHex: t.paintHex });
          }
          if (subTris.length) {
            flattenedObjects.push({
              origId: objId,
              groupIdx,
              groupName: nextGroupName,
              name: vol.name || resolvedName,
              sourceExtruder: vol.extruder || srcExt,
              vertices: subVerts,
              tris: subTris
            });
          }
        }
        // Keep any triangles outside declared volume ranges under the parent object's extruder
        const remVertMap = new Map();
        const remVerts = [];
        const remTris = [];
        const mapRemV = idx => {
          if (remVertMap.has(idx)) return remVertMap.get(idx);
          const ni = remVerts.length;
          remVerts.push(worldVerts[idx]);
          remVertMap.set(idx, ni);
          return ni;
        };
        for (let ti = 0; ti < obj.tris.length; ti++) {
          if (covered[ti]) continue;
          const t = obj.tris[ti];
          remTris.push({ v1: mapRemV(t.v1), v2: mapRemV(t.v2), v3: mapRemV(t.v3), paintHex: t.paintHex });
        }
        if (remTris.length) {
          flattenedObjects.push({
            origId: objId,
            groupIdx,
            groupName: nextGroupName,
            name: resolvedName,
            sourceExtruder: srcExt,
            vertices: remVerts,
            tris: remTris
          });
        }
      } else {
        flattenedObjects.push({
          origId: objId,
          groupIdx,
          groupName: nextGroupName,
          name: resolvedName,
          sourceExtruder: srcExt,
          vertices: worldVerts,
          tris: obj.tris
        });
      }
    }
    for (const comp of obj.components) {
      const nextKey = comp.path ? comp.path.toLowerCase() : modelKey;
      const nextTransforms = comp.transform ? [...transforms, comp.transform] : transforms;
      collectObject(nextKey, comp.objectid, nextTransforms, srcExt, depth + 1, groupIdx, nextGroupName, objId);
    }
  };

  const rootMod = modelXmlMap.get(rootKey);
  if (rootMod.buildItems.length) {
    rootMod.buildItems.forEach((item, gi) => {
      collectObject(rootKey, item.objectid, item.transform ? [item.transform] : [], null, 0, gi);
    });
  } else {
    let gi = 0;
    for (const objId of rootMod.objects.keys()) collectObject(rootKey, objId, [], null, 0, gi++);
  }

  // Compute global bounds & outlier detection across all flattened triangles
  const allTriCoords = [];
  for (const fo of flattenedObjects) {
    for (const t of fo.tris) {
      const a = fo.vertices[t.v1], b = fo.vertices[t.v2], c = fo.vertices[t.v3];
      if (a && b && c) allTriCoords.push([a, b, c]);
    }
  }
  const preScan = scanMeshTriangles(allTriCoords, envelope, '3mf', 'convert.3mf');
  const ob = stripOutliers ? preScan.outlier_bounds : null;

  let removedBad = 0, removedOutliers = 0, remappedPainted = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;

  // Filter bad/outlier triangles per object and compute clean bounds
  const cleanedObjects = [];
  for (const fo of flattenedObjects) {
    const usedVertIdx = new Map();
    const newVerts = [];
    const newTris = [];
    const addVert = idx => {
      if (usedVertIdx.has(idx)) return usedVertIdx.get(idx);
      const v = fo.vertices[idx];
      const ni = newVerts.length;
      newVerts.push(v);
      usedVertIdx.set(idx, ni);
      if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
      return ni;
    };

    for (const t of fo.tris) {
      const a = fo.vertices[t.v1], b = fo.vertices[t.v2], c = fo.vertices[t.v3];
      if (!a || !b || !c) { removedBad++; continue; }
      const finite = [a, b, c].every(v => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]));
      if (!finite || triangleAreaSq(a, b, c) < 1e-12) { removedBad++; continue; }
      if (ob) {
        const outside = [a, b, c].some(v =>
          v[0] < ob.min_x || v[0] > ob.max_x ||
          v[1] < ob.min_y || v[1] > ob.max_y ||
          v[2] < ob.min_z || v[2] > ob.max_z
        );
        if (outside) { removedOutliers++; continue; }
      }
      let nextPaint = t.paintHex;
      if (nextPaint) {
        nextPaint = remapPaintColorHex(nextPaint, toolMap).hex;
      }
      newTris.push({ v1: addVert(t.v1), v2: addVert(t.v2), v3: addVert(t.v3), paintHex: nextPaint });
    }

    if (newTris.length) {
      const mappedExt = Number(toolMap[fo.sourceExtruder] ?? toolMap[String(fo.sourceExtruder)] ?? fo.sourceExtruder);
      cleanedObjects.push({
        id: cleanedObjects.length + 1,
        groupIdx: fo.groupIdx ?? 0,
        groupName: fo.groupName || fo.name,
        name: fo.name,
        extruder: Number.isInteger(mappedExt) && mappedExt >= 1 && mappedExt <= 16 ? mappedExt : fo.sourceExtruder,
        vertices: newVerts,
        tris: newTris
      });
    }
  }

  if (!cleanedObjects.length) throw httpError(400, 'No valid geometry remained after cleaning 3MF.');

  const sizeX = maxX - minX, sizeY = maxY - minY, sizeZ = maxZ - minZ;
  let scale = 1.0;
  if (scaleToFit) {
    const safeW = Math.max(10, (envelope.x_max - Math.max(0, envelope.x_min)) - 2.0);
    const safeD = Math.max(10, (envelope.y_max - Math.max(0, envelope.y_min)) - 2.0);
    const safeH = Math.max(10, envelope.z_max - Math.max(3.0, envelope.z_safe_margin_mm + 1.0));
    scale = Math.min(1.0, sizeX > safeW ? safeW / sizeX : 1.0, sizeY > safeD ? safeD / sizeY : 1.0, sizeZ > safeH ? safeH / sizeZ : 1.0);
  }
  const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
  const bedCx = (Math.max(0, envelope.x_min) + envelope.x_max) / 2;
  const bedCy = (Math.max(0, envelope.y_min) + envelope.y_max) / 2;

  // Apply final transform + .toFixed(4) rounding, weld duplicate vertices, drop slivers,
  // split T-junctions, fill closed boundary holes, and orient closed shells outward.
  const finalObjects = [];
  let weldedVertices = 0, fixedTJunctions = 0, filledHoles = 0, filledTriangles = 0, flippedTriangles = 0;
  let remainingOpenEdges = 0, remainingNonManifoldEdges = 0;
  for (const co of cleanedObjects) {
    const roundedVerts = co.vertices.map(v => [
      Number(((v[0] - midX) * scale + (centerBed ? bedCx : midX)).toFixed(4)),
      Number(((v[1] - midY) * scale + (centerBed ? bedCy : midY)).toFixed(4)),
      Number(((v[2] - (dropToBed ? minZ : 0)) * scale).toFixed(4))
    ]);
    const preTris = [];
    for (const t of co.tris) {
      const p0 = roundedVerts[t.v1], p1 = roundedVerts[t.v2], p2 = roundedVerts[t.v3];
      if (!p0 || !p1 || !p2 || triangleAreaSq(p0, p1, p2) < 1e-12) {
        removedBad++;
        continue;
      }
      preTris.push(t);
    }
    if (!preTris.length) continue;
    const mani = repairManifoldMesh(roundedVerts, preTris, { fill_holes: true, fix_t_junctions: true, orient_normals: true });
    removedBad += mani.stats.removed_degenerate_triangles + mani.stats.removed_duplicate_triangles;
    weldedVertices += mani.stats.welded_vertices;
    fixedTJunctions += mani.stats.fixed_t_junctions;
    filledHoles += mani.stats.filled_holes;
    filledTriangles += mani.stats.filled_triangles;
    flippedTriangles += mani.stats.flipped_triangles;
    remainingOpenEdges += mani.stats.remaining_open_edges;
    remainingNonManifoldEdges += mani.stats.remaining_non_manifold_edges;
    if (mani.tris.length) {
      for (const t of mani.tris) {
        if (t.paintHex) remappedPainted++;
      }
      finalObjects.push({
        ...co,
        id: finalObjects.length + 1,
        vertices: mani.vertices,
        tris: mani.tris
      });
    }
  }
  if (!finalObjects.length) throw httpError(400, 'No valid geometry remained after rounding 3MF coordinates.');

  // Build universal 3D/3dmodel.model with target slicer's paint attribute!
  // For PrusaSlicer: emits a complete PrusaSlicer 2.9.0 project package (Application=PrusaSlicer-2.9.0,
  // slic3rpe:Version3mf=1, slic3rpe:MmPaintingVersion=1, slic3rpe:mmu_segmentation, Slic3r_PE_model.config
  // with per-volume firstid/lastid ranges, and a full `; key = value` Slic3r_PE.config with exact
  // PrusaResearch vendor `printer_model` + matching multi-slot arrays). This opens natively with ZERO
  // "does not contain PrusaSlicer configuration" dialogs and ALL mapped colors active in BOTH
  // PrusaSlicer 2.9.x AND PrusaSlicer 3.0 (via `load_legacy_project` + `PresetMetadataLegacyLoader`)!
  const paintAttrName = targetSlicer === 'prusa' ? 'slic3rpe:mmu_segmentation' : (targetSlicer === 'generic' ? null : 'paint_color');
  const xmlnsExtra = targetSlicer === 'prusa' ? ' xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"' : '';

  // Group finalObjects by root build item so multi-part assemblies keep locked 3D alignment
  const groups = new Map();
  for (const co of finalObjects) {
    if (!groups.has(co.groupIdx)) groups.set(co.groupIdx, []);
    groups.get(co.groupIdx).push(co);
  }

  const objXmlParts = [];
  const buildItemParts = [];
  const ps3ObjectsJson = [];
  const prusaModelCfgObjects = [];

  const formatVertexLine = v => `<vertex x="${v[0].toFixed(4)}" y="${v[1].toFixed(4)}" z="${v[2].toFixed(4)}"/>`;

  if (targetSlicer === 'prusa') {
    // PrusaSlicer 2.9 / 3.0 legacy project format: concatenate all volumes of each build-item assembly
    // into a single <object> mesh and declare each volume's triangle range in Slic3r_PE_model.config.
    let prusaObjId = 1;
    for (const parts of groups.values()) {
      const objId = prusaObjId++;
      const objName = parts[0].groupName || parts[0].name || `Object_${objId}`;
      const vLines = [];
      const tLines = [];
      const volEntries = [];
      let vOffset = 0;
      let tOffset = 0;

      for (const co of parts) {
        for (const v of co.vertices) vLines.push(formatVertexLine(v));
        const firstTri = tOffset;
        for (const t of co.tris) {
          const pAttr = (paintAttrName && t.paintHex) ? ` ${paintAttrName}="${t.paintHex}"` : '';
          tLines.push(`<triangle v1="${t.v1 + vOffset}" v2="${t.v2 + vOffset}" v3="${t.v3 + vOffset}"${pAttr}/>`);
          tOffset++;
        }
        volEntries.push({
          name: co.name || objName,
          firstid: firstTri,
          lastid: tOffset - 1,
          extruder: co.extruder
        });
        vOffset += co.vertices.length;
      }

      objXmlParts.push(
        `<object id="${objId}" name="${xmlEsc(objName)}" type="model"><mesh><vertices>${vLines.join('')}</vertices><triangles>${tLines.join('')}</triangles></mesh></object>`
      );
      buildItemParts.push(`<item objectid="${objId}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/>`);
      prusaModelCfgObjects.push({
        id: objId,
        name: objName,
        extruder: parts.length === 1 ? parts[0].extruder : 0,
        volumes: volEntries
      });
    }
  } else {
    let nextObjId = finalObjects.length + 1;
    for (const co of finalObjects) {
      const vLines = co.vertices.map(formatVertexLine);
      const tLines = co.tris.map(t => {
        const pAttr = (paintAttrName && t.paintHex) ? ` ${paintAttrName}="${t.paintHex}"` : '';
        return `<triangle v1="${t.v1}" v2="${t.v2}" v3="${t.v3}"${pAttr}/>`;
      });
      objXmlParts.push(
        `<object id="${co.id}" name="${xmlEsc(co.name)}" type="model"><mesh><vertices>${vLines.join('')}</vertices><triangles>${tLines.join('')}</triangles></mesh></object>`
      );
    }

    for (const parts of groups.values()) {
      if (parts.length === 1) {
        const co = parts[0];
        buildItemParts.push(`<item objectid="${co.id}"/>`);
        ps3ObjectsJson.push({
          id: co.id,
          volumes: [{
            id: co.id,
            type: 'ModelPart',
            volume_settings: { extruder: co.extruder }
          }],
          object_settings: { extruder: co.extruder }
        });
      } else {
        const parentId = nextObjId++;
        const compLines = parts.map(p => `<component objectid="${p.id}"/>`);
        objXmlParts.push(
          `<object id="${parentId}" name="${xmlEsc(parts[0].groupName || parts[0].name)}" type="model"><components>${compLines.join('')}</components></object>`
        );
        buildItemParts.push(`<item objectid="${parentId}"/>`);
        ps3ObjectsJson.push({
          id: parentId,
          volumes: parts.map(p => ({
            id: p.id,
            type: 'ModelPart',
            volume_settings: { extruder: p.extruder }
          })),
          object_settings: { extruder: parts[0].extruder }
        });
      }
    }
  }

  const appMetaValue = targetSlicer === 'prusa'
    ? 'PrusaSlicer-2.9.0'
    : (targetSlicer === 'orca' ? 'OrcaSlicer-2.2.0' : (targetSlicer === 'bambu' ? 'BambuStudio-01.10.00.89' : 'SpoolCentral 3MF Converter'));

  const modelMetaLines = [];
  if (targetSlicer === 'prusa') {
    modelMetaLines.push('<metadata name="slic3rpe:Version3mf">1</metadata>');
    if (remappedPainted > 0) {
      modelMetaLines.push('<metadata name="slic3rpe:MmPaintingVersion">1</metadata>');
    }
  }
  modelMetaLines.push(`<metadata name="Application">${appMetaValue}</metadata>`);

  const modelXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${xmlnsExtra}>`,
    ...modelMetaLines,
    '<resources>',
    ...objXmlParts,
    '</resources>',
    '<build>',
    ...buildItemParts,
    '</build>',
    '</model>'
  ].join('\n');

  // Size Prusa hardware slots from ACTUALLY USED extruders (kept objects + kept painted faces)
  // so unused filament definitions mapped past slot 5 never force COREONE_INDX8T over COREONEMMU3.
  const usedExtruders = new Set();
  for (const co of finalObjects) {
    if (Number.isInteger(co.extruder) && co.extruder >= 1) usedExtruders.add(co.extruder);
    for (const t of co.tris) {
      if (t.paintHex) {
        const { extruders } = remapPaintColorHex(t.paintHex);
        for (const e of extruders) usedExtruders.add(e);
      }
    }
  }
  const activeSlots = [...usedExtruders].sort((a, b) => a - b);
  const maxUsedSlot = activeSlots.length ? activeSlots[activeSlots.length - 1] : 1;

  // Reorder target filament_colour & filament_type arrays according to custom toolMap!
  const targetSlotCount = targetSlicer === 'prusa'
    ? maxUsedSlot
    : Math.max(meta.tools.length, maxUsedSlot);
  const prusaHw = targetSlicer === 'prusa'
    ? resolvePrusaLegacyPrinterConfig(envelope, targetSlotCount)
    : null;
  const outputSlotLen = prusaHw
    ? prusaHw.slotCount
    : Math.min(16, Math.max(1, targetSlotCount));

  const FALLBACK_SLOT_COLORS = ['#FF8000', '#DB5182', '#3EC0FF', '#FF4F4F', '#FBEB7D', '#7ACC00', '#00CC55', '#8833EE'];
  const outColours = Array.from({ length: outputSlotLen }, (_, i) => FALLBACK_SLOT_COLORS[i % FALLBACK_SLOT_COLORS.length]);
  const outMaterials = Array.from({ length: outputSlotLen }, () => 'PLA');
  for (const t of meta.tools) {
    const dest = Number(toolMap[t.tool] ?? toolMap[String(t.tool)] ?? t.tool);
    if (dest >= 1 && dest <= outColours.length) {
      outColours[dest - 1] = normalizeHexColor(t.color_hex, outColours[dest - 1]);
      outMaterials[dest - 1] = targetSlicer === 'prusa'
        ? normalizePrusaFilamentType(t.material)
        : (String(t.material || 'PLA').trim() || 'PLA');
    }
  }

  const relLines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
    '</Relationships>'
  ];

  const zipFiles = {
    '[Content_Types].xml': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>',
      '<Default Extension="png" ContentType="image/png"/>',
      '<Default Extension="config" ContentType="text/plain"/>',
      '</Types>'
    ].join('\n'),
    '_rels/.rels': relLines.join('\n'),
    '3D/3dmodel.model': modelXml
  };

  if (targetSlicer === 'prusa') {
    // 1. PrusaSlicer model config (object & per-volume triangle ranges + extruders)
    const modelCfgLines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<config>',
      ...prusaModelCfgObjects.map(obj => {
        const volBlocks = obj.volumes.map(v => [
          `    <volume firstid="${v.firstid}" lastid="${v.lastid}">`,
          `      <metadata type="volume" key="name" value="${xmlEsc(v.name)}"/>`,
          '      <metadata type="volume" key="volume_type" value="ModelPart"/>',
          '      <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>',
          `      <metadata type="volume" key="extruder" value="${v.extruder}"/>`,
          '    </volume>'
        ].join('\n')).join('\n');
        return [
          `  <object id="${obj.id}" instances_count="1">`,
          `    <metadata type="object" key="name" value="${xmlEsc(obj.name)}"/>`,
          `    <metadata type="object" key="extruder" value="${obj.extruder}"/>`,
          volBlocks,
          '  </object>'
        ].join('\n');
      }),
      '</config>'
    ];
    zipFiles['Metadata/Slic3r_PE_model.config'] = modelCfgLines.join('\n');

    // 2. PrusaSlicer print/printer/filament config strictly formatted for `load_from_gcode_string_legacy`
    // (Line 1 = header comment; every subsequent line MUST start with `; key = value` with no blank lines).
    const bedW = Math.max(50, Math.round(envelope.x_max || 250));
    const bedD = Math.max(50, Math.round(envelope.y_max || 220));
    const maxZ = Math.max(50, Math.round(envelope.z_max || 220));
    const nSlots = prusaHw.slotCount;
    const iniPairs = [
      ['bed_shape', `0x0,${bedW}x0,${bedW}x${bedD},0x${bedD}`],
      ['extruder_colour', outColours.join(';')],
      ['extruder_offset', Array(nSlots).fill('0x0').join(',')],
      ['filament_colour', outColours.join(';')],
      ['filament_settings_id', outMaterials.map(m => escapeLegacyIniString(`Generic ${m}`)).join(';')],
      ['filament_type', outMaterials.map(escapeLegacyIniString).join(';')],
      ['layer_height', '0.2'],
      ['max_print_height', String(maxZ)],
      ['nozzle_diameter', Array(nSlots).fill('0.4').join(',')],
      ['nozzle_high_flow', Array(nSlots).fill(String(prusaHw.nozzleHighFlow)).join(',')],
      ['print_settings_id', '0.20mm SPEED'],
      ['printer_model', prusaHw.printer_model],
      ['printer_settings_id', prusaHw.printer_settings_id],
      ['printer_technology', 'FFF'],
      ['single_extruder_multi_material', String(prusaHw.singleExtruderMM)],
      ['support_material_extruder', '0'],
      ['support_material_interface_extruder', '0'],
      ['use_relative_e_distances', '1'],
      ['wipe_tower', nSlots > 1 ? '1' : '0'],
      ['wipe_tower_rotation_angle', '0'],
      ['wipe_tower_x', String(Math.round(bedW * 0.72))],
      ['wipe_tower_y', String(Math.round(bedD * 0.65))]
    ].sort((a, b) => a[0].localeCompare(b[0]));

    zipFiles['Metadata/Slic3r_PE.config'] = [
      `; generated by PrusaSlicer 2.9.0 on 2026-01-01 at 00:00:00 UTC`,
      ...iniPairs.map(([k, v]) => `; ${k} = ${v}`),
      ''
    ].join('\n');
  } else if (targetSlicer === 'bambu' || targetSlicer === 'orca') {
    const modelCfgLines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<config>',
      ...ps3ObjectsJson.map(po => {
        if (po.volumes.length === 1) {
          const co = finalObjects.find(c => c.id === po.id) || { name: `Object_${po.id}`, extruder: po.object_settings.extruder };
          return `  <object id="${po.id}">\n    <metadata key="name" value="${xmlEsc(co.name)}"/>\n    <metadata key="extruder" value="${co.extruder}"/>\n  </object>`;
        }
        const partBlocks = po.volumes.map(v => {
          const co = finalObjects.find(c => c.id === v.id) || { name: `Part_${v.id}`, extruder: v.volume_settings.extruder };
          return `    <part id="${v.id}" subtype="normal_part">\n      <metadata key="name" value="${xmlEsc(co.name)}"/>\n      <metadata key="extruder" value="${co.extruder}"/>\n    </part>`;
        }).join('\n');
        return `  <object id="${po.id}">\n    <metadata key="extruder" value="${po.object_settings.extruder}"/>\n${partBlocks}\n  </object>`;
      }),
      '</config>'
    ];
    zipFiles['Metadata/model_settings.config'] = modelCfgLines.join('\n');
    zipFiles['Metadata/project_settings.config'] = JSON.stringify({
      from: targetSlicer === 'orca' ? 'OrcaSlicer' : 'BambuStudio',
      filament_colour: outColours,
      filament_type: outMaterials
    }, null, 2);
  }

  return {
    buffer: buildZipBuffer(zipFiles),
    stats: {
      output_format: '3mf',
      source_slicer: meta.source_slicer,
      target_slicer: targetSlicer,
      objects_out: targetSlicer === 'prusa' ? prusaModelCfgObjects.length : finalObjects.length,
      triangles_out: finalObjects.reduce((sum, o) => sum + o.tris.length, 0),
      remapped_painted_triangles: remappedPainted,
      removed_bad_triangles: removedBad,
      removed_outlier_triangles: removedOutliers,
      welded_vertices: weldedVertices,
      fixed_t_junctions: fixedTJunctions,
      filled_holes: filledHoles,
      filled_triangles: filledTriangles,
      flipped_triangles: flippedTriangles,
      remaining_open_edges: remainingOpenEdges,
      remaining_non_manifold_edges: remainingNonManifoldEdges,
      applied_scale_pct: +(scale * 100).toFixed(2),
      prusa_printer_model: prusaHw?.printer_model || null,
      prusa_slot_count: prusaHw?.slotCount || null,
      active_slots: activeSlots,
      output_slots: outColours.map((c, i) => ({ slot: i + 1, color_hex: c, material: outMaterials[i] })),
      new_size_mm: [+(sizeX * scale).toFixed(2), +(sizeY * scale).toFixed(2), +(sizeZ * scale).toFixed(2)]
    }
  };
}

// ============================================================================
// 4. Prusa Binary .bgcode Scanner
// ============================================================================
export function scanBgcode(buf, envelope, filename) {
  const BGCODE_MAGIC = Buffer.from('GCDE', 'ascii');
  if (buf.length < 10 || !buf.subarray(0, 4).equals(BGCODE_MAGIC)) {
    throw httpError(400, 'Invalid .bgcode file (missing GCDE header).');
  }
  const checksumSize = buf.readUInt16LE(8) === 1 ? 4 : 0;
  let offset = 10;
  const decodedGcodeChunks = [];
  let meatpackBlocks = 0;

  while (offset + 8 <= buf.length) {
    const blockType = buf.readUInt16LE(offset);
    const compression = buf.readUInt16LE(offset + 2);
    const uncompSize = buf.readUInt32LE(offset + 4);
    offset += 8;

    let payloadSize = uncompSize;
    if (compression !== 0) {
      if (offset + 4 > buf.length) break;
      payloadSize = buf.readUInt32LE(offset);
      offset += 4;
    }

    let paramsSize = 0;
    let encoding = 0;
    if (blockType === 5) paramsSize = 6;
    else if (blockType <= 4) {
      paramsSize = 2;
      if (offset + 2 <= buf.length) encoding = buf.readUInt16LE(offset);
    }
    if (offset + paramsSize + payloadSize > buf.length) break;
    offset += paramsSize;
    const payload = buf.subarray(offset, offset + payloadSize);
    offset += payloadSize + checksumSize;

    // Block type 1 = G-code block!
    if (blockType === 1) {
      if (encoding === 0) {
        try {
          if (compression === 0) decodedGcodeChunks.push(payload.toString('utf8'));
          else if (compression === 1) decodedGcodeChunks.push(zlib.inflateSync(payload).toString('utf8'));
        } catch { /* skip malformed block */ }
      } else {
        meatpackBlocks++;
      }
    }
  }

  if (decodedGcodeChunks.length) {
    const report = scanGcode(decodedGcodeChunks.join('\n'), envelope, filename);
    report.format = 'bgcode';
    report.repairable = true;
    return report;
  }

  // Fallback for MeatPack-compressed .bgcode: check header metadata & max_z
  const metaText = extractBgcodeMetadataText(buf);
  const parsedMeta = parseSlicerMetadata(buf, filename);
  const maxZMatch = metaText.match(/max_layer_z\s*=\s*([\d.]+)/i);
  const maxZ = maxZMatch ? Number(maxZMatch[1]) : null;
  const issues = [];
  if (maxZ != null && maxZ > envelope.z_max) {
    issues.push({
      code: 'Z_CEILING_EXCEEDED',
      severity: 'critical',
      message: `BGCode metadata reports max_layer_z=${maxZ} mm, exceeding ${envelope.name} ceiling (${envelope.z_max} mm).`
    });
  }
  issues.push({
    code: 'BGCODE_MEATPACK_INFO',
    severity: 'warning',
    message: `This .bgcode uses MeatPack binary G-code compression (${meatpackBlocks} block(s)). Export ASCII .gcode in PrusaSlicer (Printer Settings → General → disable "Supports binary G-code") for full line-by-line motion scanning & Auto-Fix.`
  });

  return {
    format: 'bgcode',
    filename,
    printer: envelope,
    status: issues.some(i => i.severity === 'critical') ? 'FAIL' : 'WARN',
    repairable: false,
    stats: {
      meatpack_blocks: meatpackBlocks,
      slicer_printer_model: parsedMeta.printer_model || null,
      estimated_time: parsedMeta.estimated_time || null,
      total_filament_g: parsedMeta.total_filament_g || null,
      bounds: maxZ != null ? { min_z: 0, max_z: maxZ, size_z: maxZ } : null
    },
    counts: {
      critical: issues.filter(i => i.severity === 'critical').length,
      warnings: issues.filter(i => i.severity === 'warning').length
    },
    issues
  };
}

// ============================================================================
// Express API Routes (`/api/scanner/*`)
// ============================================================================
router.get('/api/scanner/profiles', wrap(async (_req, res) => {
  let dbPrinters = [];
  try {
    const [rows] = await pool.query('SELECT id, name, model FROM printers ORDER BY name ASC');
    dbPrinters = rows.map(p => {
      const env = inferProfileForPrinterName(p.name, p.model);
      return {
        ...env,
        id: `printer:${p.id}`,
        printer_id: p.id,
        profile_id: env.id,
        name: `${p.name}${p.model ? ` (${p.model})` : ''}`,
        is_configured_printer: true
      };
    });
  } catch { /* standalone unit test without DB */ }

  res.json({
    configured_printers: dbPrinters,
    presets: Object.values(PRINTER_PROFILES)
  });
}));

const rawFileParser = express.raw({ type: '*/*', limit: '64mb' });

function parseEnvelopeFromReq(req) {
  const profileId = String(req.headers['x-printer-profile'] || 'prusa_mk4s').trim();
  let overrides = {};
  if (req.headers['x-bounds-json']) {
    try { overrides = JSON.parse(String(req.headers['x-bounds-json'])); } catch { /* ignore */ }
  }
  return resolveEnvelope(profileId, overrides);
}

router.post('/api/scanner/analyze', rawFileParser, wrap(async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
  if (!buf.length) throw httpError(400, 'Upload a .3mf, .stl, .gcode, or .bgcode file to scan.');

  const filename = decodeURIComponent(String(req.headers['x-filename'] || 'upload.gcode'));
  const ext = filename.toLowerCase().split('.').pop();
  const envelope = parseEnvelopeFromReq(req);

  if (ext === 'gcode' || ext === 'gco' || ext === 'g') {
    return res.json(scanGcode(buf.toString('utf8'), envelope, filename));
  }
  if (ext === 'bgcode') {
    return res.json(scanBgcode(buf, envelope, filename));
  }
  if (ext === 'stl') {
    const parsed = parseStlTriangles(buf);
    const report = scanMeshTriangles(parsed.triangles, envelope, parsed.subtype, filename);
    return res.json(report);
  }
  if (ext === '3mf') {
    const parsed = parse3mfBuffer(buf);
    const meta3mf = inspect3mfMetadata(buf);
    const report = scanMeshTriangles(parsed.triangles, envelope, '3mf', filename);
    report.threemf_metadata = meta3mf;
    if (parsed.embeddedGcode) {
      const gRep = scanGcode(parsed.embeddedGcode.text, envelope, parsed.embeddedGcode.name);
      report.embedded_gcode_report = {
        filename: parsed.embeddedGcode.name,
        status: gRep.status,
        counts: gRep.counts,
        issues: gRep.issues.slice(0, 15)
      };
      if (gRep.status === 'FAIL') report.status = 'FAIL';
      else if (gRep.status === 'WARN' && report.status === 'PASS') report.status = 'WARN';
    }
    return res.json(report);
  }

  throw httpError(400, `Unsupported file type ".${ext}". Upload a .3mf, .stl, .gcode, or .bgcode file.`);
}));

router.post('/api/scanner/repair', rawFileParser, wrap(async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
  if (!buf.length) throw httpError(400, 'Upload a .3mf, .stl, or .gcode file to repair.');

  const filename = decodeURIComponent(String(req.headers['x-filename'] || 'upload.gcode'));
  const ext = filename.toLowerCase().split('.').pop();
  const baseName = filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 100) || 'model';
  const envelope = parseEnvelopeFromReq(req);
  const scaleToFit = String(req.headers['x-scale-to-fit'] || 'false') === 'true';
  const stripOutliers = String(req.headers['x-strip-outliers'] || 'true') !== 'false';
  const preserveMargin = String(req.headers['x-preserve-z-margin'] || 'true') !== 'false';

  if (ext === 'gcode' || ext === 'gco' || ext === 'g') {
    const repaired = repairGcode(buf.toString('utf8'), envelope, { preserve_z_margin: preserveMargin });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}_FIXED.gcode"`);
    res.setHeader('X-Repair-Summary', JSON.stringify(repaired.stats));
    return res.send(repaired.buffer);
  }

  if (ext === 'stl' || ext === '3mf') {
    const rawOutFmt = String(req.headers['x-output-format'] || '').trim().toLowerCase();
    const outputFormat = (rawOutFmt === '3mf' || rawOutFmt === 'stl') ? rawOutFmt : (ext === '3mf' ? '3mf' : 'stl');

    if (outputFormat === '3mf') {
      let repaired;
      if (ext === '3mf') {
        const meta = inspect3mfMetadata(buf);
        const reqTarget = String(req.headers['x-target-slicer'] || '').trim().toLowerCase();
        const targetSlicer = ['prusa', 'bambu', 'orca', 'generic'].includes(reqTarget)
          ? reqTarget
          : (meta.source_slicer || 'prusa');
        let toolMap = {};
        if (req.headers['x-tool-map-json']) {
          try { toolMap = JSON.parse(String(req.headers['x-tool-map-json'])); } catch { /* ignore */ }
        }
        repaired = convert3mfBuffer(buf, envelope, {
          target_slicer: targetSlicer,
          tool_map: toolMap,
          scale_to_fit: scaleToFit,
          strip_outliers: stripOutliers,
          drop_to_bed: true,
          center_bed: true
        });
      } else {
        repaired = repairMeshTo3mf(parseStlTriangles(buf).triangles, envelope, {
          name: baseName,
          scale_to_fit: scaleToFit,
          strip_outliers: stripOutliers,
          drop_to_bed: true,
          center_bed: true
        });
      }
      res.setHeader('Content-Type', 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}_FIXED.3mf"`);
      res.setHeader('X-Repair-Summary', JSON.stringify(repaired.stats));
      return res.send(repaired.buffer);
    }

    const triangles = ext === 'stl' ? parseStlTriangles(buf).triangles : parse3mfBuffer(buf).triangles;
    const repaired = repairMeshToBinaryStl(triangles, envelope, {
      scale_to_fit: scaleToFit,
      strip_outliers: stripOutliers,
      drop_to_bed: true,
      center_bed: true
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}_FIXED.stl"`);
    res.setHeader('X-Repair-Summary', JSON.stringify(repaired.stats));
    return res.send(repaired.buffer);
  }

  throw httpError(400, `Auto-repair supports .gcode, .stl, and .3mf files (got .${ext}). For .bgcode, export ASCII .gcode in PrusaSlicer first.`);
}));

router.post('/api/scanner/convert-3mf', rawFileParser, wrap(async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
  if (!buf.length) throw httpError(400, 'Upload a .3mf file to convert.');

  const filename = decodeURIComponent(String(req.headers['x-filename'] || 'model.3mf'));
  const baseName = filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 100) || 'model';
  const envelope = parseEnvelopeFromReq(req);
  const targetSlicer = String(req.headers['x-target-slicer'] || 'prusa').trim().toLowerCase();
  let toolMap = {};
  if (req.headers['x-tool-map-json']) {
    try { toolMap = JSON.parse(String(req.headers['x-tool-map-json'])); } catch { /* ignore */ }
  }
  const scaleToFit = String(req.headers['x-scale-to-fit'] || 'false') === 'true';
  const stripOutliers = String(req.headers['x-strip-outliers'] || 'true') !== 'false';

  const result = convert3mfBuffer(buf, envelope, {
    target_slicer: targetSlicer,
    tool_map: toolMap,
    scale_to_fit: scaleToFit,
    strip_outliers: stripOutliers,
    drop_to_bed: true,
    center_bed: true
  });

  res.setHeader('Content-Type', 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}_${targetSlicer}.3mf"`);
  res.setHeader('X-Convert-Summary', JSON.stringify(result.stats));
  res.send(result.buffer);
}));
