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

      // 5. Sudden mid-air extrusion jump
      if (isExtruding) {
        if (lastExtrudeZ != null && (nz - lastExtrudeZ) > 5.0 && lastExtrudeZ > 0.2) {
          addIssue(
            'AIR_PRINT_Z_JUMP',
            'warning',
            i + 1,
            `Extrusion resumed at Z=${nz.toFixed(2)} mm (+${(nz - lastExtrudeZ).toFixed(2)} mm above previous extruded layer Z=${lastExtrudeZ.toFixed(2)} mm) — potential mid-air print gap.`,
            { raw: raw.trim(), z: +nz.toFixed(2), prev_extrude_z: +lastExtrudeZ.toFixed(2) }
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

  if (sizeX < 1 && sizeY < 1 && sizeZ < 1 && triangles.length > 0) {
    addIssue('MILLIMETER_SCALE_ANOMALY', 'warning', `Model is under 1 mm (${sizeX.toFixed(3)} mm) — may have been exported in meters instead of millimeters.`);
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

  const outBuf = Buffer.alloc(84 + clean.length * 50);
  outBuf.write(`SpoolCentral Repaired STL (${envelope.id})`.slice(0, 80), 0, 'ascii');
  outBuf.writeUInt32LE(clean.length, 80);

  let off = 84;
  for (const [v0, v1, v2] of clean) {
    const tx = v => [
      (v[0] - midX) * scale + (centerBed ? bedCenterX : midX),
      (v[1] - midY) * scale + (centerBed ? bedCenterY : midY),
      (v[2] - (dropToBed ? minZ : 0)) * scale
    ];
    const p0 = tx(v0), p1 = tx(v1), p2 = tx(v2);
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
      triangles_out: clean.length,
      removed_bad_triangles: removedBad,
      removed_outlier_triangles: removedOutliers,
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
    const report = scanMeshTriangles(parsed.triangles, envelope, '3mf', filename);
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
