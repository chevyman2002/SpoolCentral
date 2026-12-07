import express from 'express';
import { pool } from './db.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[drying]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Material-specific filament drying recommendations & safe humid exposure budgets.
 */
export const MATERIAL_DRYING_PROFILES = {
  NYLON: {
    key: 'NYLON',
    label: 'Nylon / PA',
    dry_temp_c: 75,
    dry_hours: 8,
    max_safe_exposure_hours: 6,
    hygroscopic: true
  },
  PVA: {
    key: 'PVA',
    label: 'PVA / BVOH',
    dry_temp_c: 50,
    dry_hours: 6,
    max_safe_exposure_hours: 6,
    hygroscopic: true
  },
  PC: {
    key: 'PC',
    label: 'PC / Polycarbonate',
    dry_temp_c: 80,
    dry_hours: 8,
    max_safe_exposure_hours: 12,
    hygroscopic: true
  },
  TPU: {
    key: 'TPU',
    label: 'TPU / TPE',
    dry_temp_c: 55,
    dry_hours: 6,
    max_safe_exposure_hours: 12,
    hygroscopic: true
  },
  PETG: {
    key: 'PETG',
    label: 'PETG / PCTG',
    dry_temp_c: 65,
    dry_hours: 6,
    max_safe_exposure_hours: 36,
    hygroscopic: false
  },
  ABS: {
    key: 'ABS',
    label: 'ABS / ASA',
    dry_temp_c: 70,
    dry_hours: 6,
    max_safe_exposure_hours: 36,
    hygroscopic: false
  },
  PLA: {
    key: 'PLA',
    label: 'PLA / PLA+',
    dry_temp_c: 50,
    dry_hours: 4,
    max_safe_exposure_hours: 72,
    hygroscopic: false
  }
};

const DRYING_PROFILE_RULES = [
  { pattern: /\b(nylon|polyamide|pa|pa6|pa11|pa12|pa66|pa612|paht|pa-cf|pa6-cf|pa12-cf|pa-gf|pa6-gf|pa12-gf|paht-cf)\b/i, profile: MATERIAL_DRYING_PROFILES.NYLON },
  { pattern: /\b(pva|bvoh)\b/i, profile: MATERIAL_DRYING_PROFILES.PVA },
  { pattern: /\b(pc|polycarbonate|pc-cf|pc-abs|pc-fr)\b/i, profile: MATERIAL_DRYING_PROFILES.PC },
  { pattern: /\b(tpu|tpe|tpu-cf)\b/i, profile: MATERIAL_DRYING_PROFILES.TPU },
  { pattern: /\b(petg|pctg|petg-cf|petg-hf|petg-gf|pet)\b/i, profile: MATERIAL_DRYING_PROFILES.PETG },
  { pattern: /\b(abs|asa|abs-gf|abs-cf|asa-cf)\b/i, profile: MATERIAL_DRYING_PROFILES.ABS },
  { pattern: /\b(pla)\b/i, profile: MATERIAL_DRYING_PROFILES.PLA }
];

/**
 * Resolves the drying profile for a given filament material string, defaulting to PLA.
 */
export function resolveDryingProfile(material) {
  if (typeof material === 'string' && material.trim()) {
    for (const rule of DRYING_PROFILE_RULES) {
      if (rule.pattern.test(material)) {
        return rule.profile;
      }
    }
  }
  return MATERIAL_DRYING_PROFILES.PLA;
}

/**
 * Computes moisture exposure health status and drying guidance for a spool.
 * Status thresholds:
 * - 'DRY_RECOMMENDED' when exposureHours >= max_safe_exposure_hours
 * - 'EXPOSED'         when exposureHours >= max_safe_exposure_hours * 0.5
 * - 'DRY'             otherwise
 */
export function computeMoistureHealth(material, exposureHours = 0, lastDriedAt = null) {
  const profile = resolveDryingProfile(material);
  const parsedHours = Number(exposureHours);
  const hours = Number.isFinite(parsedHours) && parsedHours > 0 ? +parsedHours.toFixed(2) : 0;
  const maxSafe = profile.max_safe_exposure_hours;

  let status = 'DRY';
  if (hours >= maxSafe) {
    status = 'DRY_RECOMMENDED';
  } else if (hours >= maxSafe * 0.5) {
    status = 'EXPOSED';
  }

  const exposurePct = maxSafe > 0
    ? Math.min(100, +((hours / maxSafe) * 100).toFixed(1))
    : 0;
  const normalizedLastDried = lastDriedAt
    ? (lastDriedAt instanceof Date ? lastDriedAt.toISOString() : lastDriedAt)
    : null;

  return {
    status,
    exposure_hours: hours,
    max_safe_exposure_hours: maxSafe,
    exposure_percentage: exposurePct,
    hygroscopic: profile.hygroscopic,
    dry_temp_c: profile.dry_temp_c,
    dry_hours: profile.dry_hours,
    recommended_dry_temp_c: profile.dry_temp_c,
    recommended_dry_hours: profile.dry_hours,
    profile_key: profile.key,
    profile_label: profile.label,
    last_dried_at: normalizedLastDried,
    needs_drying: status === 'DRY_RECOMMENDED'
  };
}

function formatDryingLog(row) {
  if (!row) return null;
  const weightBefore = num(row.weight_before_g);
  const weightAfter = num(row.weight_after_g);
  const moistureLoss = (weightBefore !== null && weightAfter !== null)
    ? +(weightBefore - weightAfter).toFixed(2)
    : null;
  return {
    id: Number(row.id),
    spool_id: Number(row.spool_id),
    dried_at: row.dried_at instanceof Date ? row.dried_at.toISOString() : row.dried_at,
    temp_c: num(row.temp_c),
    duration_hours: num(row.duration_hours),
    weight_before_g: weightBefore,
    weight_after_g: weightAfter,
    moisture_loss_g: moistureLoss,
    notes: row.notes ?? null
  };
}

function parseSpoolId(rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'Invalid spool id');
  }
  return id;
}

// GET /api/spools/:id/drying-logs — spool moisture health summary + chronological drying logs
router.get('/api/spools/:id/drying-logs', wrap(async (req, res) => {
  const spoolId = parseSpoolId(req.params.id);
  const [[spool]] = await pool.query(
    `SELECT id, qr_code_id, brand, material, color_name, color_hex,
            remaining_weight_g, last_dried_at, drying_count, moisture_exposure_hours
     FROM spools
     WHERE id = ?`,
    [spoolId]
  );
  if (!spool) throw httpError(404, 'Spool not found');

  const [logRows] = await pool.query(
    `SELECT id, spool_id, dried_at, temp_c, duration_hours, weight_before_g, weight_after_g, notes
     FROM spool_drying_logs
     WHERE spool_id = ?
     ORDER BY dried_at DESC, id DESC`,
    [spoolId]
  );

  const exposureHours = num(spool.moisture_exposure_hours) ?? 0;
  const lastDriedAt = spool.last_dried_at instanceof Date
    ? spool.last_dried_at.toISOString()
    : (spool.last_dried_at ?? null);

  res.json({
    spool_id: Number(spool.id),
    qr_code_id: spool.qr_code_id,
    brand: spool.brand,
    material: spool.material,
    color_name: spool.color_name,
    color_hex: spool.color_hex ?? null,
    remaining_weight_g: num(spool.remaining_weight_g),
    last_dried_at: lastDriedAt,
    drying_count: Number(spool.drying_count || 0),
    moisture_exposure_hours: exposureHours,
    moisture_health: computeMoistureHealth(spool.material, exposureHours, lastDriedAt),
    logs: logRows.map(formatDryingLog)
  });
}));

// POST /api/spools/:id/dry — record a drying session, reset moisture exposure, increment drying count
router.post('/api/spools/:id/dry', wrap(async (req, res) => {
  const spoolId = parseSpoolId(req.params.id);
  const body = req.body || {};

  let tempC = null;
  if (body.temp_c !== undefined && body.temp_c !== null && body.temp_c !== '') {
    const v = Number(body.temp_c);
    if (!Number.isFinite(v) || v < 0 || v > 250) {
      throw httpError(400, 'temp_c must be between 0 and 250');
    }
    tempC = +v.toFixed(1);
  }

  let durationHours = null;
  if (body.duration_hours !== undefined && body.duration_hours !== null && body.duration_hours !== '') {
    const v = Number(body.duration_hours);
    if (!Number.isFinite(v) || v <= 0 || v > 999.99) {
      throw httpError(400, 'duration_hours must be a positive number up to 999.99');
    }
    durationHours = +v.toFixed(2);
  }

  let weightBeforeG = null;
  if (body.weight_before_g !== undefined && body.weight_before_g !== null && body.weight_before_g !== '') {
    const v = Number(body.weight_before_g);
    if (!Number.isFinite(v) || v < 0 || v > 99999.99) {
      throw httpError(400, 'weight_before_g must be between 0 and 99999.99');
    }
    weightBeforeG = +v.toFixed(2);
  }

  let weightAfterG = null;
  if (body.weight_after_g !== undefined && body.weight_after_g !== null && body.weight_after_g !== '') {
    const v = Number(body.weight_after_g);
    if (!Number.isFinite(v) || v < 0 || v > 99999.99) {
      throw httpError(400, 'weight_after_g must be between 0 and 99999.99');
    }
    weightAfterG = +v.toFixed(2);
  }

  const notes = (typeof body.notes === 'string' && body.notes.trim())
    ? body.notes.trim().slice(0, 255)
    : null;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [[existingSpool]] = await conn.query(
      'SELECT * FROM spools WHERE id = ? FOR UPDATE',
      [spoolId]
    );
    if (!existingSpool) {
      throw httpError(404, 'Spool not found');
    }

    const [ins] = await conn.query(
      `INSERT INTO spool_drying_logs
         (spool_id, dried_at, temp_c, duration_hours, weight_before_g, weight_after_g, notes)
       VALUES (?, NOW(), ?, ?, ?, ?, ?)`,
      [spoolId, tempC, durationHours, weightBeforeG, weightAfterG, notes]
    );

    if (weightAfterG !== null && weightAfterG > 0) {
      await conn.query(
        `UPDATE spools
         SET moisture_exposure_hours = 0.00,
             last_dried_at = NOW(),
             drying_count = COALESCE(drying_count, 0) + 1,
             remaining_weight_g = ?
         WHERE id = ?`,
        [weightAfterG, spoolId]
      );
    } else {
      await conn.query(
        `UPDATE spools
         SET moisture_exposure_hours = 0.00,
             last_dried_at = NOW(),
             drying_count = COALESCE(drying_count, 0) + 1
         WHERE id = ?`,
        [spoolId]
      );
    }

    const [[logRow]] = await conn.query(
      'SELECT id, spool_id, dried_at, temp_c, duration_hours, weight_before_g, weight_after_g, notes FROM spool_drying_logs WHERE id = ?',
      [ins.insertId]
    );
    const [[updatedSpool]] = await conn.query(
      'SELECT * FROM spools WHERE id = ?',
      [spoolId]
    );

    await conn.commit();

    const exposureHours = num(updatedSpool.moisture_exposure_hours) ?? 0;
    const lastDriedAt = updatedSpool.last_dried_at instanceof Date
      ? updatedSpool.last_dried_at.toISOString()
      : (updatedSpool.last_dried_at ?? null);
    const moistureHealth = computeMoistureHealth(updatedSpool.material, exposureHours, lastDriedAt);

    res.status(201).json({
      ok: true,
      log: formatDryingLog(logRow),
      spool: {
        ...updatedSpool,
        remaining_weight_g: num(updatedSpool.remaining_weight_g),
        moisture_exposure_hours: exposureHours,
        drying_count: Number(updatedSpool.drying_count || 0),
        last_dried_at: lastDriedAt
      },
      moisture_health: moistureHealth
    });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));
