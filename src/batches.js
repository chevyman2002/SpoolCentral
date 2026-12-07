import express from 'express';
import { pool } from './db.js';
import { computeCostPerGram } from './analytics.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[batches]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

/**
 * Resolves the active production batch for a node's linked printer (or falls back to an
 * active global / all-nodes batch where printer_id IS NULL).
 */
export async function resolveActiveBatchForNode(connOrPool, printerId = null) {
  try {
    if (printerId) {
      const [[exact]] = await connOrPool.query(
        `SELECT * FROM production_batches
         WHERE status = 'active' AND printer_id = ?
         ORDER BY started_at DESC, id DESC LIMIT 1`,
        [printerId]
      );
      if (exact) return exact;
    }
    const [[globalBatch]] = await connOrPool.query(
      `SELECT * FROM production_batches
       WHERE status = 'active' AND printer_id IS NULL
       ORDER BY started_at DESC, id DESC LIMIT 1`
    );
    return globalBatch || null;
  } catch {
    return null;
  }
}

/**
 * Recomputes total real-world grams consumed and calculated material cost for a batch
 * from all attached weight_usage_events consumption rows (using each spool's purchase price / kg).
 */
export async function recomputeBatchTotals(connOrPool, batchId) {
  const [rows] = await connOrPool.query(
    `SELECT e.delta_g, s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     WHERE e.production_batch_id = ? AND e.event_type = 'consumption' AND e.delta_g > 0`,
    [batchId]
  );

  let totalGrams = 0;
  let totalCost = 0;
  for (const r of rows) {
    const g = Number(r.delta_g || 0);
    if (!(g > 0)) continue;
    totalGrams += g;
    const cpg = r.cost_per_gram != null
      ? Number(r.cost_per_gram)
      : computeCostPerGram(r.purchase_price ?? r.purchase_cost, r.initial_weight_g || 1000);
    totalCost += g * cpg;
  }

  const roundedGrams = +totalGrams.toFixed(2);
  const roundedCost = +totalCost.toFixed(4);
  await connOrPool.query(
    'UPDATE production_batches SET total_grams_used = ?, estimated_material_cost = ? WHERE id = ?',
    [roundedGrams, roundedCost, batchId]
  );
  return { total_grams_used: roundedGrams, estimated_material_cost: roundedCost };
}

/**
 * Hydrates production batch rows with material/color breakdown and event counts.
 */
export async function hydrateBatches(connOrPool, batchRows) {
  if (!batchRows.length) return [];
  const ids = batchRows.map(b => b.id);
  const [evRows] = await connOrPool.query(
    `SELECT e.production_batch_id, e.delta_g, e.spool_id,
            s.brand, s.material, s.color_name, s.color_hex,
            s.cost_per_gram, s.purchase_price, s.purchase_cost, s.initial_weight_g
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     WHERE e.production_batch_id IN (${ids.map(() => '?').join(',')})
       AND e.event_type = 'consumption' AND e.delta_g > 0`,
    ids
  );

  const byBatch = new Map();
  for (const r of evRows) {
    const bid = Number(r.production_batch_id);
    if (!byBatch.has(bid)) byBatch.set(bid, { count: 0, totalGrams: 0, totalCost: 0, matMap: new Map() });
    const entry = byBatch.get(bid);
    const g = Number(r.delta_g || 0);
    const cpg = r.cost_per_gram != null
      ? Number(r.cost_per_gram)
      : computeCostPerGram(r.purchase_price ?? r.purchase_cost, r.initial_weight_g || 1000);
    const cost = g * cpg;
    entry.count += 1;
    entry.totalGrams += g;
    entry.totalCost += cost;

    const key = `${r.brand || 'Unknown'}|${r.material || 'Filament'}|${r.color_name || 'Unknown'}`;
    const mat = entry.matMap.get(key) || {
      brand: r.brand || 'Unknown',
      material: r.material || 'Filament',
      color_name: r.color_name || 'Unknown',
      color_hex: r.color_hex || null,
      grams_used: 0,
      estimated_cost: 0,
      cost_per_kg: +(cpg * 1000).toFixed(2)
    };
    mat.grams_used = +(mat.grams_used + g).toFixed(2);
    mat.estimated_cost = +(mat.estimated_cost + cost).toFixed(4);
    entry.matMap.set(key, mat);
  }

  return batchRows.map(b => {
    const stats = byBatch.get(Number(b.id));
    const totalGrams = stats ? +stats.totalGrams.toFixed(2) : Number(b.total_grams_used || 0);
    const totalCost = stats ? +stats.totalCost.toFixed(4) : Number(b.estimated_material_cost || 0);
    return {
      ...b,
      total_grams_used: totalGrams,
      estimated_material_cost: totalCost,
      event_count: stats ? stats.count : 0,
      material_breakdown: stats
        ? [...stats.matMap.values()].sort((a, b2) => b2.grams_used - a.grams_used)
        : []
    };
  });
}

// ---- Production Batches Routes ----
router.get('/api/batches', wrap(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.status && ['active', 'completed'].includes(String(req.query.status).toLowerCase())) {
    where.push('b.status = ?');
    params.push(String(req.query.status).toLowerCase());
  }
  if (req.query.printer_id) {
    where.push('b.printer_id = ?');
    params.push(String(req.query.printer_id));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT b.*, pr.name AS printer_name
     FROM production_batches b
     LEFT JOIN printers pr ON pr.id = b.printer_id
     ${whereSql}
     ORDER BY (b.status = 'active') DESC, b.started_at DESC, b.id DESC
     LIMIT 100`,
    params
  );
  res.json(await hydrateBatches(pool, rows));
}));

router.get('/api/batches/:id', wrap(async (req, res) => {
  const [[row]] = await pool.query(
    `SELECT b.*, pr.name AS printer_name
     FROM production_batches b
     LEFT JOIN printers pr ON pr.id = b.printer_id
     WHERE b.id = ?`,
    [req.params.id]
  );
  if (!row) throw httpError(404, 'batch not found');
  const [hydrated] = await hydrateBatches(pool, [row]);
  const [events] = await pool.query(
    `SELECT e.*, s.qr_code_id, s.brand, s.material, s.color_name, s.color_hex,
            p.bay_name AS node_bay_name,
            COALESCE(NULLIF(e.printer_label, ''), pr.name, p.printer_label) AS printer_name
     FROM weight_usage_events e
     LEFT JOIN spools s ON s.id = e.spool_id
     LEFT JOIN pods p ON p.pod_id = e.pod_id
     LEFT JOIN printers pr ON pr.id = e.printer_id
     WHERE e.production_batch_id = ?
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT 100`,
    [req.params.id]
  );
  const cleanEvents = events.map(({ pod_id, ...rest }) => ({ ...rest, node_id: pod_id ?? null }));
  res.json({ ...hydrated, events: cleanEvents });
}));

router.post('/api/batches', wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) throw httpError(400, 'Batch name (SKU or product run) is required');
  if (name.length > 120) throw httpError(400, 'Batch name must be 120 characters or fewer');
  const printerId = b.printer_id != null && String(b.printer_id).trim() ? String(b.printer_id).trim().slice(0, 50) : null;
  const notes = b.notes != null && String(b.notes).trim() ? String(b.notes).trim().slice(0, 500) : null;

  if (printerId) {
    const [[pr]] = await pool.query('SELECT id FROM printers WHERE id = ?', [printerId]);
    if (!pr) throw httpError(404, 'printer not found');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [existingActive] = await conn.query(
      printerId
        ? "SELECT id, name FROM production_batches WHERE status = 'active' AND printer_id = ? FOR UPDATE"
        : "SELECT id, name FROM production_batches WHERE status = 'active' AND printer_id IS NULL FOR UPDATE",
      printerId ? [printerId] : []
    );
    if (existingActive.length) {
      if (b.replace_active === true) {
        for (const old of existingActive) {
          await recomputeBatchTotals(conn, old.id);
          await conn.query("UPDATE production_batches SET status = 'completed', ended_at = NOW() WHERE id = ?", [old.id]);
        }
      } else {
        await conn.rollback();
        throw httpError(409, `An active batch ("${existingActive[0].name}") is already running for this ${printerId ? 'printer' : 'all-nodes scope'}. End it first or pass replace_active: true.`);
      }
    }

    const [ins] = await conn.query(
      `INSERT INTO production_batches (name, printer_id, status, notes, started_at)
       VALUES (?, ?, 'active', ?, NOW())`,
      [name, printerId, notes]
    );
    await conn.commit();

    const [[created]] = await pool.query(
      `SELECT b.*, pr.name AS printer_name
       FROM production_batches b
       LEFT JOIN printers pr ON pr.id = b.printer_id
       WHERE b.id = ?`,
      [ins.insertId]
    );
    const [hydrated] = await hydrateBatches(pool, [created]);
    res.status(201).json(hydrated);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

router.post('/api/batches/:id/end', wrap(async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[batch]] = await conn.query('SELECT * FROM production_batches WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!batch) {
      await conn.rollback();
      throw httpError(404, 'batch not found');
    }
    await recomputeBatchTotals(conn, batch.id);
    const nextNotes = req.body?.notes !== undefined
      ? (String(req.body.notes || '').trim().slice(0, 500) || null)
      : batch.notes;
    await conn.query(
      "UPDATE production_batches SET status = 'completed', ended_at = COALESCE(ended_at, NOW()), notes = ? WHERE id = ?",
      [nextNotes, batch.id]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const [[updated]] = await pool.query(
    `SELECT b.*, pr.name AS printer_name
     FROM production_batches b
     LEFT JOIN printers pr ON pr.id = b.printer_id
     WHERE b.id = ?`,
    [req.params.id]
  );
  const [hydrated] = await hydrateBatches(pool, [updated]);
  res.json(hydrated);
}));

router.patch('/api/batches/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const sets = [];
  const params = [];
  if (b.name !== undefined) {
    const name = String(b.name || '').trim();
    if (!name || name.length > 120) throw httpError(400, 'Batch name must be 1–120 characters');
    sets.push('name = ?');
    params.push(name);
  }
  if (b.notes !== undefined) {
    sets.push('notes = ?');
    params.push(String(b.notes || '').trim().slice(0, 500) || null);
  }
  if (b.status !== undefined) {
    if (!['active', 'completed'].includes(b.status)) throw httpError(400, 'status must be active or completed');
    sets.push('status = ?');
    params.push(b.status);
    sets.push(b.status === 'completed' ? 'ended_at = COALESCE(ended_at, NOW())' : 'ended_at = NULL');
  }
  if (!sets.length) throw httpError(400, 'nothing to update');
  params.push(req.params.id);
  const [r] = await pool.query(`UPDATE production_batches SET ${sets.join(', ')} WHERE id = ?`, params);
  if (!r.affectedRows) throw httpError(404, 'batch not found');
  await recomputeBatchTotals(pool, req.params.id);
  const [[updated]] = await pool.query(
    `SELECT b.*, pr.name AS printer_name
     FROM production_batches b
     LEFT JOIN printers pr ON pr.id = b.printer_id
     WHERE b.id = ?`,
    [req.params.id]
  );
  const [hydrated] = await hydrateBatches(pool, [updated]);
  res.json(hydrated);
}));

router.delete('/api/batches/:id', wrap(async (req, res) => {
  const [r] = await pool.query('DELETE FROM production_batches WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) throw httpError(404, 'batch not found');
  res.json({ ok: true });
}));
