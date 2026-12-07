import express from 'express';
import { pool } from './db.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[tare]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

export const DEFAULT_TARE_GRAMS = 200.0;

// Standard 3D printing filament densities (g/cm³) for converting net grams to meters remaining
export const MATERIAL_DENSITY_G_CM3 = [
  [/\b(petg|pet-g)\b/i, 1.27],
  [/\b(pla|pla\+|silk|matte)\b/i, 1.24],
  [/\b(abs|hips)\b/i, 1.04],
  [/\basa\b/i, 1.07],
  [/\b(tpu|tpe|flex)\b/i, 1.21],
  [/\b(nylon|pa|pa6|pa12|paht|pa-cf|pa6-cf|pa12-cf)\b/i, 1.14],
  [/\b(pc|polycarbonate|pc-cf)\b/i, 1.20],
  [/\bpva\b/i, 1.23],
  [/\b(pp|polypropylene)\b/i, 0.90]
];

export function getMaterialDensity(material) {
  const m = String(material || '').trim();
  for (const [re, rho] of MATERIAL_DENSITY_G_CM3) {
    if (re.test(m)) return rho;
  }
  return 1.24; // PLA baseline
}

/**
 * Converts net filament weight (grams) to estimated filament length (meters)
 * for a given material and filament diameter (default 1.75 mm).
 */
export function computeRemainingMeters(netGrams, material = 'PLA', diameterMm = 1.75) {
  const g = num(netGrams);
  if (g === null || g < 0) return null;
  if (g === 0) return 0;
  const rho = getMaterialDensity(material);
  const dCm = (num(diameterMm) || 1.75) / 10;
  const areaCm2 = Math.PI * (dCm / 2) * (dCm / 2);
  const gramsPerMeter = rho * areaCm2 * 100;
  return +(g / gramsPerMeter).toFixed(1);
}

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Resolves the effective empty spool tare weight (grams) using precedence:
 * 1. spool custom override (`spool.empty_tare_grams`)
 * 2. spool linked tare profile (`spool_tare_profiles.empty_weight_grams`)
 * 3. spool legacy column (`spool.empty_spool_tare_g` / `spool.tare_weight_g`)
 * 4. node custom override (`node.empty_tare_grams`)
 * 5. node linked tare profile (`node_tare_profile.empty_weight_grams`)
 * 6. fallback 200.0g
 */
export function resolveEffectiveTare({
  spoolCustomTare = null,
  spoolProfileWeight = null,
  spoolLegacyTare = null,
  nodeCustomTare = null,
  nodeProfileWeight = null
} = {}) {
  const candidates = [
    num(spoolCustomTare),
    num(spoolProfileWeight),
    num(spoolLegacyTare),
    num(nodeCustomTare),
    num(nodeProfileWeight),
    DEFAULT_TARE_GRAMS
  ];
  for (const val of candidates) {
    if (val !== null && val >= 0) return +val.toFixed(2);
  }
  return DEFAULT_TARE_GRAMS;
}

/**
 * Computes net filament remaining (g) and remaining percentage (0-100)
 * from gross scale weight, empty spool tare weight, and initial net spool capacity.
 */
export function computeNetAndPercentage(grossWeightG, emptyTareGrams, initialWeightG = 1000) {
  const gross = num(grossWeightG);
  const tare = num(emptyTareGrams) ?? DEFAULT_TARE_GRAMS;
  const initial = num(initialWeightG);

  const net = gross !== null ? Math.max(0, +(gross - tare).toFixed(2)) : null;
  const pct = (net !== null && initial !== null && initial > 0)
    ? Math.max(0, Math.min(100, +((net / initial) * 100).toFixed(1)))
    : null;

  return {
    empty_tare_grams: +tare.toFixed(2),
    net_filament_grams: net,
    remaining_percentage: pct
  };
}

export function formatTareProfileLabel(brand, material, sizeGrams) {
  if (!brand && !material) return null;
  const sizePart = sizeGrams ? ` (${sizeGrams}g)` : '';
  return `${brand || 'Generic'} ${material || 'Plastic'}${sizePart}`.trim();
}

export async function getTareProfileById(connOrPool, id) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) throw httpError(400, 'tare_profile_id must be a positive integer');
  const [[row]] = await connOrPool.query('SELECT * FROM spool_tare_profiles WHERE id = ?', [pid]);
  if (!row) throw httpError(404, `Tare profile ${pid} not found`);
  return row;
}

// ---- Tare Profile Library CRUD Routes ----

router.get('/api/tare-profiles', wrap(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT * FROM spool_tare_profiles ORDER BY brand ASC, spool_material ASC, spool_size_grams ASC'
  );
  res.json(rows.map(r => ({
    ...r,
    empty_weight_grams: Number(r.empty_weight_grams),
    spool_size_grams: Number(r.spool_size_grams),
    label: formatTareProfileLabel(r.brand, r.spool_material, r.spool_size_grams)
  })));
}));

router.post('/api/tare-profiles', wrap(async (req, res) => {
  const b = req.body || {};
  const brand = String(b.brand || '').trim().slice(0, 100);
  const spoolMaterial = String(b.spool_material || 'Plastic').trim().slice(0, 50);
  const spoolSize = Number.isFinite(Number(b.spool_size_grams)) && Number(b.spool_size_grams) > 0
    ? Math.round(Number(b.spool_size_grams))
    : 1000;
  const emptyWeight = num(b.empty_weight_grams);
  const notes = b.notes != null && String(b.notes).trim() ? String(b.notes).trim().slice(0, 255) : null;

  if (!brand) throw httpError(400, 'brand is required');
  if (!spoolMaterial) throw httpError(400, 'spool_material is required');
  if (emptyWeight === null || emptyWeight <= 0 || emptyWeight > 5000) {
    throw httpError(400, 'empty_weight_grams must be between 0.01 and 5000');
  }

  await pool.query(
    `INSERT INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       empty_weight_grams = VALUES(empty_weight_grams),
       notes = COALESCE(VALUES(notes), notes)`,
    [brand, spoolMaterial, spoolSize, +emptyWeight.toFixed(2), notes]
  );

  const [[profile]] = await pool.query(
    'SELECT * FROM spool_tare_profiles WHERE brand = ? AND spool_material = ? AND spool_size_grams = ?',
    [brand, spoolMaterial, spoolSize]
  );

  // Sync legacy empty_spool_tare_g on spools referencing this profile with no custom override
  await pool.query(
    'UPDATE spools SET empty_spool_tare_g = ? WHERE tare_profile_id = ? AND empty_tare_grams IS NULL',
    [+emptyWeight.toFixed(2), profile.id]
  );

  res.status(201).json({
    ...profile,
    empty_weight_grams: Number(profile.empty_weight_grams),
    spool_size_grams: Number(profile.spool_size_grams),
    label: formatTareProfileLabel(profile.brand, profile.spool_material, profile.spool_size_grams)
  });
}));

router.patch('/api/tare-profiles/:id', wrap(async (req, res) => {
  const existing = await getTareProfileById(pool, req.params.id);
  const b = req.body || {};

  const brand = b.brand !== undefined ? String(b.brand || '').trim().slice(0, 100) : existing.brand;
  const spoolMaterial = b.spool_material !== undefined ? String(b.spool_material || '').trim().slice(0, 50) : existing.spool_material;
  const spoolSize = b.spool_size_grams !== undefined ? Math.round(Number(b.spool_size_grams)) : Number(existing.spool_size_grams);
  const emptyWeight = b.empty_weight_grams !== undefined ? num(b.empty_weight_grams) : Number(existing.empty_weight_grams);
  const notes = b.notes !== undefined ? (String(b.notes || '').trim().slice(0, 255) || null) : existing.notes;

  if (!brand || !spoolMaterial) throw httpError(400, 'brand and spool_material are required');
  if (!Number.isInteger(spoolSize) || spoolSize <= 0) throw httpError(400, 'spool_size_grams must be a positive integer');
  if (emptyWeight === null || emptyWeight <= 0 || emptyWeight > 5000) {
    throw httpError(400, 'empty_weight_grams must be between 0.01 and 5000');
  }

  await pool.query(
    `UPDATE spool_tare_profiles
     SET brand = ?, spool_material = ?, spool_size_grams = ?, empty_weight_grams = ?, notes = ?
     WHERE id = ?`,
    [brand, spoolMaterial, spoolSize, +emptyWeight.toFixed(2), notes, existing.id]
  );

  // Sync legacy column for spools linked to this profile without custom override
  await pool.query(
    'UPDATE spools SET empty_spool_tare_g = ? WHERE tare_profile_id = ? AND empty_tare_grams IS NULL',
    [+emptyWeight.toFixed(2), existing.id]
  );

  const [[updated]] = await pool.query('SELECT * FROM spool_tare_profiles WHERE id = ?', [existing.id]);
  res.json({
    ...updated,
    empty_weight_grams: Number(updated.empty_weight_grams),
    spool_size_grams: Number(updated.spool_size_grams),
    label: formatTareProfileLabel(updated.brand, updated.spool_material, updated.spool_size_grams)
  });
}));

router.delete('/api/tare-profiles/:id', wrap(async (req, res) => {
  const existing = await getTareProfileById(pool, req.params.id);
  await pool.query('UPDATE spools SET tare_profile_id = NULL WHERE tare_profile_id = ?', [existing.id]);
  await pool.query('UPDATE pods SET tare_profile_id = NULL WHERE tare_profile_id = ?', [existing.id]);
  await pool.query('DELETE FROM spool_tare_profiles WHERE id = ?', [existing.id]);
  res.json({ ok: true });
}));
