import express from 'express';
import QRCode from 'qrcode';
import { pool } from './db.js';
import { resolveEffectiveTare, formatTareProfileLabel, getTareProfileById } from './tare.js';
import { computeCostPerGram } from './analytics.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => { if (!e.status) console.error(e); res.status(e.status || 500).json({ error: e.message }); });
const one = async (sql, params = []) => (await pool.query(sql, params))[0][0];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Next free code like FIL-1001 / SPOOL-1001 / PACK-1001 / LOC-1001
async function nextCode(table, prefix, connOrPool = pool) {
  const [[r]] = await connOrPool.query(
    `SELECT MAX(CAST(SUBSTRING(qr_code_id, ?) AS UNSIGNED)) AS n FROM ${table} WHERE qr_code_id REGEXP ?`,
    [prefix.length + 1, `^${prefix}[0-9]+$`]);
  return `${prefix}${(r?.n || 1000) + 1}`;
}

/**
 * Finds or creates a named storage_locations record (auto-generating a scannable LOC-#### QR code).
 */
export async function upsertStorageLocation(connOrPool, rawName, notes = null) {
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 100) : '';
  if (!name) return null;
  const [[existing]] = await connOrPool.query('SELECT * FROM storage_locations WHERE LOWER(name) = LOWER(?) LIMIT 1', [name]);
  if (existing) return existing;
  const qr = await nextCode('storage_locations', 'LOC-', connOrPool);
  try {
    const [ins] = await connOrPool.query(
      'INSERT INTO storage_locations (name, qr_code_id, notes) VALUES (?, ?, ?)',
      [name, qr, notes ? String(notes).trim().slice(0, 255) : null]
    );
    const [[created]] = await connOrPool.query('SELECT * FROM storage_locations WHERE id = ?', [ins.insertId]);
    return created;
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      const [[found]] = await connOrPool.query('SELECT * FROM storage_locations WHERE LOWER(name) = LOWER(?) LIMIT 1', [name]);
      if (found) return found;
    }
    throw e;
  }
}

// ---- Inventory overview ----
router.get('/api/inventory', wrap(async (req, res) => {
  const [types] = await pool.query(
    `SELECT t.*, (SELECT COUNT(*) FROM spools s WHERE s.type_id = t.id AND s.status = 'active') AS opened
     FROM filament_types t ORDER BY brand, material, color_name`);
  const [spoolsRaw] = await pool.query(
    `SELECT sp.*, s.printer_id AS loaded_printer, s.slot_number AS loaded_slot, pr.name AS loaded_name,
            tp.brand AS tp_brand, tp.spool_material AS tp_material,
            tp.spool_size_grams AS tp_size, tp.empty_weight_grams AS tp_weight,
            pod.gross_weight_g AS live_gross_weight_g, pod.pod_id AS active_node_id,
            loc.qr_code_id AS location_qr_code
     FROM spools sp
     LEFT JOIN printer_slots s ON s.assigned_spool_id = sp.id
     LEFT JOIN printers pr ON pr.id = s.printer_id
     LEFT JOIN spool_tare_profiles tp ON tp.id = sp.tare_profile_id
     LEFT JOIN pods pod ON pod.current_nfc_uid = sp.nfc_uid AND sp.nfc_uid IS NOT NULL AND sp.status NOT IN ('archived', 'shelved', 'empty')
     LEFT JOIN storage_locations loc ON loc.id = sp.location_id
     WHERE sp.status <> 'archived' ORDER BY sp.id DESC`);
  const spools = spoolsRaw.map(row => {
    const { tp_brand, tp_material, tp_size, tp_weight, ...rest } = row;
    const effectiveTare = resolveEffectiveTare({
      spoolCustomTare: row.empty_tare_grams,
      spoolProfileWeight: tp_weight,
      spoolLegacyTare: row.empty_spool_tare_g ?? row.tare_weight_g
    });
    const rem = Number(row.remaining_weight_g || 0);
    const init = Number(row.initial_weight_g || 1000);
    const gross = row.live_gross_weight_g != null ? Number(row.live_gross_weight_g) : +(rem + effectiveTare).toFixed(2);
    const price = row.purchase_price != null ? Number(row.purchase_price) : Number(row.purchase_cost || 0);
    const cpg = row.cost_per_gram != null ? Number(row.cost_per_gram) : computeCostPerGram(price, init);
    return {
      ...rest,
      purchase_price: price > 0 ? +price.toFixed(2) : (row.purchase_price != null ? Number(row.purchase_price) : null),
      cost_per_gram: cpg,
      supplier: row.supplier || null,
      lot_batch_number: row.lot_batch_number || null,
      storage_location: row.storage_location || null,
      location_id: row.location_id ?? null,
      location_qr_code: row.location_qr_code || null,
      effective_tare_grams: effectiveTare,
      tare_profile_label: row.tare_profile_id ? formatTareProfileLabel(tp_brand, tp_material, tp_size) : null,
      remaining_percentage: init > 0 ? Math.max(0, Math.min(100, +((rem / init) * 100).toFixed(1))) : 0,
      estimated_gross_grams: gross
    };
  });

  let bulkStock = [];
  let locations = [];
  try {
    const [bsRows] = await pool.query(
      `SELECT bs.*, tp.brand AS tp_brand, tp.spool_material AS tp_material,
              tp.spool_size_grams AS tp_size, tp.empty_weight_grams AS tp_weight
       FROM bulk_stock bs
       LEFT JOIN spool_tare_profiles tp ON tp.id = bs.tare_profile_id
       ORDER BY bs.brand, bs.material, bs.color_name, bs.id DESC`
    );
    bulkStock = bsRows.map(r => {
      const initG = Number(r.initial_weight_g || 1000);
      const cps = Number(r.cost_per_spool || 0);
      return {
        ...r,
        initial_weight_g: initG,
        default_empty_spool_tare_g: Number(r.default_empty_spool_tare_g || 200),
        cost_per_spool: cps,
        cost_per_kg: initG > 0 && cps > 0 ? +((cps / initG) * 1000).toFixed(2) : 0,
        quantity_on_hand: Number(r.quantity_on_hand || 0),
        tare_profile_label: r.tare_profile_id ? formatTareProfileLabel(r.tp_brand, r.tp_material, r.tp_size) : null
      };
    });
  } catch { /* unmigrated fallback */ }

  try {
    const [locRows] = await pool.query(
      `SELECT l.*,
              (SELECT COUNT(*) FROM spools s WHERE (s.location_id = l.id OR LOWER(s.storage_location) = LOWER(l.name)) AND s.status <> 'archived') AS spool_count,
              (SELECT COUNT(*) FROM spools s WHERE (s.location_id = l.id OR LOWER(s.storage_location) = LOWER(l.name)) AND s.status = 'shelved') AS shelved_count
       FROM storage_locations l
       ORDER BY l.name ASC`
    );
    locations = locRows;
  } catch { /* unmigrated fallback */ }

  res.json({ types, spools, bulk_stock: bulkStock, locations });
}));

router.get('/api/types', wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM filament_types ORDER BY brand, material, color_name');
  res.json(rows);
}));

router.patch('/api/types/:id', wrap(async (req, res) => {
  const allowed = ['brand', 'material', 'color_name', 'color_hex', 'purchase_cost'];
  const sets = Object.keys(req.body).filter(k => allowed.includes(k));
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  for (const key of ['brand', 'material', 'color_name']) {
    if (sets.includes(key) && !String(req.body[key] || '').trim()) return res.status(400).json({ error: `${key} is required` });
  }
  for (const [key, max] of Object.entries({ brand: 100, material: 50, color_name: 50 })) {
    if (sets.includes(key) && String(req.body[key]).trim().length > max)
      return res.status(400).json({ error: `${key} must be ${max} characters or fewer` });
  }
  if (sets.includes('color_hex') && req.body.color_hex && !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(req.body.color_hex))
    return res.status(400).json({ error: 'color_hex must be #RRGGBB or #RRGGBBAA' });
  if (sets.includes('purchase_cost') && (!Number.isFinite(Number(req.body.purchase_cost)) || Number(req.body.purchase_cost) < 0 || Number(req.body.purchase_cost) > 9999999.99))
    return res.status(400).json({ error: 'purchase_cost must be between 0 and 9999999.99' });
  const values = sets.map(k => k === 'color_hex' && !req.body[k] ? null :
    ['brand', 'material', 'color_name'].includes(k) ? String(req.body[k]).trim() : req.body[k]);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[existing]] = await conn.query('SELECT id FROM filament_types WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!existing) {
      await conn.rollback();
      return res.status(404).json({ error: 'filament not found' });
    }
    await conn.query(`UPDATE filament_types SET ${sets.map(k => `${k} = ?`).join(', ')} WHERE id = ?`,
      [...values, req.params.id]);
    const spoolSets = sets.filter(k => k !== 'purchase_cost');
    if (spoolSets.length) {
      const spoolValues = spoolSets.map(key => values[sets.indexOf(key)]);
      await conn.query(`UPDATE spools SET ${spoolSets.map(k => `${k} = ?`).join(', ')} WHERE type_id = ?`,
        [...spoolValues, req.params.id]);
    }
    if (sets.includes('purchase_cost') && Number(req.body.purchase_cost) > 0) {
      await conn.query('UPDATE spools SET purchase_cost = ? WHERE type_id = ? AND purchase_cost = 0',
        [req.body.purchase_cost, req.params.id]);
    }
    const [[type]] = await conn.query('SELECT * FROM filament_types WHERE id = ?', [req.params.id]);
    await conn.commit();
    res.json(type);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

router.get('/api/lookup/:qr', wrap(async (req, res) => {
  const spool = await one('SELECT * FROM spools WHERE qr_code_id = ?', [req.params.qr]);
  if (spool) return res.json({ kind: 'spool', item: spool });
  const type = await one('SELECT * FROM filament_types WHERE qr_code_id = ?', [req.params.qr]);
  if (type) return res.json({ kind: 'type', item: type });
  try {
    const bulk = await one('SELECT * FROM bulk_stock WHERE qr_code_id = ?', [req.params.qr]);
    if (bulk) return res.json({ kind: 'bulk_stock', item: bulk });
    const loc = await one('SELECT * FROM storage_locations WHERE qr_code_id = ?', [req.params.qr]);
    if (loc) return res.json({ kind: 'location', item: loc });
  } catch { /* unmigrated fallback */ }
  res.status(404).json({ error: 'not registered' });
}));

// ---- Add filament ----
// 100% remaining = new stock of a shared type (one QR label for all identical spools, quantity goes up).
// Under 100% = one opened spool with its own label.
router.post('/api/inventory', wrap(async (req, res) => {
  const b = req.body;
  const brand = (b.brand || '').trim(), material = (b.material || '').trim(), color = (b.color_name || '').trim();
  if (!brand || !material || !color) return res.status(400).json({ error: 'Manufacturer, material and color are required' });
  const initial = Number(b.initial_weight_g) > 0 ? Number(b.initial_weight_g) : 1000;
  const rawPrice = b.purchase_price !== undefined ? b.purchase_price : b.purchase_cost;
  const purchaseCost = rawPrice == null || rawPrice === '' ? 0 : Number(rawPrice);
  if (!Number.isFinite(purchaseCost) || purchaseCost < 0 || purchaseCost > 9999999.99)
    return res.status(400).json({ error: 'Purchase cost must be between 0 and 9999999.99' });
  const supplier = b.supplier != null && String(b.supplier).trim() ? String(b.supplier).trim().slice(0, 100) : null;
  const lotBatch = b.lot_batch_number != null && String(b.lot_batch_number).trim() ? String(b.lot_batch_number).trim().slice(0, 64) : null;
  const pctIn = b.percent_remaining == null ? 100 : Number(b.percent_remaining);
  const pct = Number.isFinite(pctIn) ? Math.min(100, Math.max(0, pctIn)) : 100;
  const qty = Math.max(1, parseInt(b.quantity) || 1);

  let type = await one(
    'SELECT * FROM filament_types WHERE brand = ? AND material = ? AND color_name = ? AND initial_weight_g = ?',
    [brand, material, color, initial]);
  if (!type) {
    const code = (pct >= 100 && b.qr_code_id) || await nextCode('filament_types', 'FIL-');
    const [r] = await pool.query(
      `INSERT INTO filament_types (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, tare_weight_g, purchase_cost, quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`, [code, brand, material, color, b.color_hex || null, initial, b.tare_weight_g ?? 210, purchaseCost]);
    type = await one('SELECT * FROM filament_types WHERE id = ?', [r.insertId]);
  } else {
    const updates = [], values = [];
    if (b.color_hex && !type.color_hex) { updates.push('color_hex = ?'); values.push(b.color_hex); }
    if (b.purchase_cost != null) { updates.push('purchase_cost = ?'); values.push(purchaseCost); }
    if (updates.length) {
      await pool.query(`UPDATE filament_types SET ${updates.join(', ')} WHERE id = ?`, [...values, type.id]);
      type = await one('SELECT * FROM filament_types WHERE id = ?', [type.id]);
    }
  }

  const loadTo = b.printer_id ? { printer_id: b.printer_id, slot_number: Number(b.slot_number) || 1 } : null;
  if (pct >= 100 && !loadTo) {
    await pool.query('UPDATE filament_types SET quantity = quantity + ? WHERE id = ?', [qty, type.id]);
    type = await one('SELECT * FROM filament_types WHERE id = ?', [type.id]);
    return res.status(201).json({ kind: 'stock', type, added: qty });
  }
  // Opened spool (partly used, or a new one going straight onto a printer). Extra units at 100% go to stock.
  if (pct >= 100 && qty > 1) await pool.query('UPDATE filament_types SET quantity = quantity + ? WHERE id = ?', [qty - 1, type.id]);
  const code = (pct < 100 && b.qr_code_id) || await nextCode('spools', 'SPOOL-');
  const tareProfileId = b.tare_profile_id != null && b.tare_profile_id !== '' ? Number(b.tare_profile_id) : null;
  let profileWeight = null;
  if (tareProfileId != null) {
    const prof = await getTareProfileById(pool, tareProfileId);
    profileWeight = Number(prof.empty_weight_grams);
  }
  const customTare = b.empty_tare_grams != null && b.empty_tare_grams !== '' ? Number(b.empty_tare_grams) : null;
  const tareWeight = b.tare_weight_g ?? profileWeight ?? type.tare_weight_g ?? 210;
  const emptyTare = customTare ?? profileWeight ?? (b.empty_spool_tare_g != null ? Number(b.empty_spool_tare_g) : tareWeight);
  const cleanNfc = b.nfc_uid && typeof b.nfc_uid === 'string' ? b.nfc_uid.replace(/[^a-fA-F0-9]/g, '').toUpperCase() : null;
  const lowAlert = b.low_weight_alert_g == null || b.low_weight_alert_g === '' ? null : Number(b.low_weight_alert_g);
  if (lowAlert !== null && (!Number.isFinite(lowAlert) || lowAlert < 0 || lowAlert > 99999.99))
    return res.status(400).json({ error: 'low_weight_alert_g must be between 0 and 99999.99' });
  const effectivePrice = purchaseCost > 0 ? purchaseCost : Number(type.purchase_cost || 0);
  const cpg = computeCostPerGram(effectivePrice, initial);
  const [r] = await pool.query(
    `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, low_weight_alert_g, purchase_cost, purchase_price, cost_per_gram, supplier, lot_batch_number, status, type_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    [code, cleanNfc, brand, material, color, b.color_hex || type.color_hex || null, initial, +(initial * pct / 100).toFixed(2), tareWeight, emptyTare, tareProfileId, customTare, lowAlert, effectivePrice, effectivePrice > 0 ? +effectivePrice.toFixed(2) : null, cpg || null, supplier, lotBatch, type.id]);
  if (loadTo) {
    await pool.query('UPDATE printer_slots SET assigned_spool_id = NULL WHERE assigned_spool_id = ?', [r.insertId]);
    await pool.query(
      `INSERT INTO printer_slots (printer_id, slot_number, label, assigned_spool_id) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE assigned_spool_id = VALUES(assigned_spool_id)`,
      [loadTo.printer_id, loadTo.slot_number, `Tool ${loadTo.slot_number}`, r.insertId]);
  }
  type = await one('SELECT * FROM filament_types WHERE id = ?', [type.id]);
  res.status(201).json({ kind: 'spool', spool: await one('SELECT * FROM spools WHERE id = ?', [r.insertId]), stock: pct >= 100 ? type.quantity : null, loaded: loadTo });
}));

// ---- Stock quantity ----
router.post('/api/types/:id/quantity', wrap(async (req, res) => {
  await pool.query('UPDATE filament_types SET quantity = GREATEST(0, quantity + ?) WHERE id = ?', [Number(req.body.delta) || 0, req.params.id]);
  res.json(await one('SELECT * FROM filament_types WHERE id = ?', [req.params.id]));
}));

// Scan-in: one scan of a shared label = one more spool in stock.
router.post('/api/receive/:qr', wrap(async (req, res) => {
  const type = await one('SELECT * FROM filament_types WHERE qr_code_id = ?', [req.params.qr]);
  if (!type) {
    const spool = await one('SELECT id FROM spools WHERE qr_code_id = ?', [req.params.qr]);
    return res.status(spool ? 400 : 404).json({ error: spool ? 'That is a single-spool label, not a stock label' : 'not registered' });
  }
  await pool.query('UPDATE filament_types SET quantity = quantity + 1 WHERE id = ?', [type.id]);
  res.json(await one('SELECT * FROM filament_types WHERE id = ?', [type.id]));
}));

router.delete('/api/types/:id', wrap(async (req, res) => {
  await pool.query('UPDATE spools SET type_id = NULL WHERE type_id = ?', [req.params.id]);
  await pool.query('DELETE FROM filament_types WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Take one unused spool out of stock, open it at 100%, and put it in a printer slot.
router.post('/api/types/:id/load', wrap(async (req, res) => {
  const { printer_id } = req.body;
  const slot_number = Number(req.body.slot_number ?? 1);
  if (typeof printer_id !== 'string' || !printer_id.trim())
    return res.status(400).json({ error: 'printer_id is required' });
  if (!Number.isInteger(slot_number) || slot_number < 1 || slot_number > 32)
    return res.status(400).json({ error: 'slot_number must be between 1 and 32' });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[printer]] = await conn.query('SELECT slot_count FROM printers WHERE id = ?', [printer_id]);
    if (!printer) {
      await conn.rollback();
      return res.status(404).json({ error: 'printer not found' });
    }
    if (slot_number > (Number(printer.slot_count) || 1)) {
      await conn.rollback();
      return res.status(400).json({ error: 'slot_number is not available on this printer' });
    }
    const [[t]] = await conn.query('SELECT * FROM filament_types WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!t) {
      await conn.rollback();
      return res.status(404).json({ error: 'filament not found' });
    }
    if (Number(t.quantity) < 1) {
      await conn.rollback();
      return res.status(409).json({ error: 'no unused spools of this filament are in stock' });
    }
    const code = await nextCode('spools', 'SPOOL-');
    const [r] = await conn.query(
      `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, purchase_cost, status, type_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [code, t.brand, t.material, t.color_name, t.color_hex, t.initial_weight_g, t.initial_weight_g, t.tare_weight_g, t.tare_weight_g || 200.00, t.purchase_cost, t.id]);
    await conn.query('UPDATE filament_types SET quantity = quantity - 1 WHERE id = ?', [t.id]);
    await conn.query(
      `INSERT INTO printer_slots (printer_id, slot_number, label, assigned_spool_id) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE assigned_spool_id = VALUES(assigned_spool_id)`,
      [printer_id, slot_number, `Tool ${slot_number}`, r.insertId]);
    await conn.commit();
    res.json({ spool: await one('SELECT * FROM spools WHERE id = ?', [r.insertId]), was_in_stock: true });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// ---- Bulk Stock Packs & One-Click Spool Splitting ----
router.get('/api/bulk-stock', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT bs.*, tp.brand AS tp_brand, tp.spool_material AS tp_material,
            tp.spool_size_grams AS tp_size, tp.empty_weight_grams AS tp_weight
     FROM bulk_stock bs
     LEFT JOIN spool_tare_profiles tp ON tp.id = bs.tare_profile_id
     ORDER BY bs.brand, bs.material, bs.color_name, bs.id DESC`
  );
  res.json(rows.map(r => {
    const initG = Number(r.initial_weight_g || 1000);
    const cps = Number(r.cost_per_spool || 0);
    return {
      ...r,
      initial_weight_g: initG,
      default_empty_spool_tare_g: Number(r.default_empty_spool_tare_g || 200),
      cost_per_spool: cps,
      cost_per_kg: initG > 0 && cps > 0 ? +((cps / initG) * 1000).toFixed(2) : 0,
      quantity_on_hand: Number(r.quantity_on_hand || 0),
      tare_profile_label: r.tare_profile_id ? formatTareProfileLabel(r.tp_brand, r.tp_material, r.tp_size) : null
    };
  }));
}));

router.post('/api/bulk-stock', wrap(async (req, res) => {
  const b = req.body || {};
  const brand = String(b.brand || '').trim();
  const material = String(b.material || '').trim();
  const colorName = String(b.color_name || b.color || '').trim();
  if (!brand || !material || !colorName) {
    return res.status(400).json({ error: 'brand, material, and color_name are required' });
  }
  const initialWeight = Number(b.initial_weight_g) > 0 ? +Number(b.initial_weight_g).toFixed(2) : 1000.00;
  const tareProfileId = b.tare_profile_id != null && b.tare_profile_id !== '' ? Number(b.tare_profile_id) : null;
  let profileTare = null;
  if (tareProfileId != null) {
    const prof = await getTareProfileById(pool, tareProfileId);
    profileTare = Number(prof.empty_weight_grams);
  }
  const defaultTare = Number(b.default_empty_spool_tare_g) > 0
    ? +Number(b.default_empty_spool_tare_g).toFixed(2)
    : (profileTare ?? 200.00);
  const costPerSpool = b.cost_per_spool != null && b.cost_per_spool !== '' ? Number(b.cost_per_spool) : 0;
  if (!Number.isFinite(costPerSpool) || costPerSpool < 0 || costPerSpool > 9999999.99) {
    return res.status(400).json({ error: 'cost_per_spool must be between 0 and 9999999.99' });
  }
  const qty = Number.isInteger(Number(b.quantity_on_hand)) && Number(b.quantity_on_hand) >= 0
    ? Number(b.quantity_on_hand)
    : 1;
  const colorHex = b.color_hex && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(String(b.color_hex).trim())
    ? String(b.color_hex).trim()
    : null;
  const supplier = b.supplier != null && String(b.supplier).trim() ? String(b.supplier).trim().slice(0, 100) : null;
  const lotBatch = b.lot_batch_number != null && String(b.lot_batch_number).trim() ? String(b.lot_batch_number).trim().slice(0, 64) : null;
  const locObj = b.storage_location ? await upsertStorageLocation(pool, b.storage_location) : null;
  const storageLoc = locObj ? locObj.name : null;
  const notes = b.notes != null && String(b.notes).trim() ? String(b.notes).trim().slice(0, 255) : null;
  const qrCode = (typeof b.qr_code_id === 'string' && b.qr_code_id.trim())
    ? b.qr_code_id.trim().slice(0, 100)
    : await nextCode('bulk_stock', 'PACK-');

  const [ins] = await pool.query(
    `INSERT INTO bulk_stock (
       qr_code_id, brand, material, color_name, color_hex, initial_weight_g,
       default_empty_spool_tare_g, tare_profile_id, cost_per_spool, supplier,
       lot_batch_number, storage_location, quantity_on_hand, notes
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [qrCode, brand.slice(0, 100), material.slice(0, 50), colorName.slice(0, 50), colorHex, initialWeight,
      defaultTare, tareProfileId, +costPerSpool.toFixed(2), supplier, lotBatch, storageLoc, qty, notes]
  );
  const created = await one('SELECT * FROM bulk_stock WHERE id = ?', [ins.insertId]);
  res.status(201).json(created);
}));

router.patch('/api/bulk-stock/:id', wrap(async (req, res) => {
  const b = req.body || {};
  if (b.quantity_delta != null && Number.isFinite(Number(b.quantity_delta))) {
    const [r] = await pool.query(
      'UPDATE bulk_stock SET quantity_on_hand = GREATEST(0, quantity_on_hand + ?) WHERE id = ?',
      [Math.trunc(Number(b.quantity_delta)), req.params.id]
    );
    if (!r.affectedRows) return res.status(404).json({ error: 'bulk stock pack not found' });
    return res.json(await one('SELECT * FROM bulk_stock WHERE id = ?', [req.params.id]));
  }
  const sets = [];
  const params = [];
  if (b.brand !== undefined) { sets.push('brand = ?'); params.push(String(b.brand || '').trim().slice(0, 100)); }
  if (b.material !== undefined) { sets.push('material = ?'); params.push(String(b.material || '').trim().slice(0, 50)); }
  if (b.color_name !== undefined) { sets.push('color_name = ?'); params.push(String(b.color_name || '').trim().slice(0, 50)); }
  if (b.color_hex !== undefined) { sets.push('color_hex = ?'); params.push(b.color_hex ? String(b.color_hex).trim() : null); }
  if (b.initial_weight_g !== undefined && Number(b.initial_weight_g) > 0) {
    sets.push('initial_weight_g = ?'); params.push(+Number(b.initial_weight_g).toFixed(2));
  }
  if (b.default_empty_spool_tare_g !== undefined && Number(b.default_empty_spool_tare_g) > 0) {
    sets.push('default_empty_spool_tare_g = ?'); params.push(+Number(b.default_empty_spool_tare_g).toFixed(2));
  }
  if (b.tare_profile_id !== undefined) {
    sets.push('tare_profile_id = ?'); params.push(b.tare_profile_id ? Number(b.tare_profile_id) : null);
  }
  if (b.cost_per_spool !== undefined) {
    const c = Number(b.cost_per_spool);
    if (!Number.isFinite(c) || c < 0) return res.status(400).json({ error: 'invalid cost_per_spool' });
    sets.push('cost_per_spool = ?'); params.push(+c.toFixed(2));
  }
  if (b.quantity_on_hand !== undefined) {
    const q = Math.max(0, Math.trunc(Number(b.quantity_on_hand)));
    sets.push('quantity_on_hand = ?'); params.push(q);
  }
  if (b.supplier !== undefined) { sets.push('supplier = ?'); params.push(b.supplier ? String(b.supplier).trim().slice(0, 100) : null); }
  if (b.lot_batch_number !== undefined) { sets.push('lot_batch_number = ?'); params.push(b.lot_batch_number ? String(b.lot_batch_number).trim().slice(0, 64) : null); }
  if (b.storage_location !== undefined) {
    const locObj = b.storage_location ? await upsertStorageLocation(pool, b.storage_location) : null;
    sets.push('storage_location = ?'); params.push(locObj ? locObj.name : null);
  }
  if (b.notes !== undefined) { sets.push('notes = ?'); params.push(b.notes ? String(b.notes).trim().slice(0, 255) : null); }
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  params.push(req.params.id);
  const [r] = await pool.query(`UPDATE bulk_stock SET ${sets.join(', ')} WHERE id = ?`, params);
  if (!r.affectedRows) return res.status(404).json({ error: 'bulk stock pack not found' });
  res.json(await one('SELECT * FROM bulk_stock WHERE id = ?', [req.params.id]));
}));

router.delete('/api/bulk-stock/:id', wrap(async (req, res) => {
  const [r] = await pool.query('DELETE FROM bulk_stock WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'bulk stock pack not found' });
  res.json({ ok: true });
}));

// One-click spool splitting: decrement unopened bulk_stock by 1, create active spool with pre-filled specs & cost.
router.post('/api/bulk-stock/:id/open', wrap(async (req, res) => {
  const b = req.body || {};
  const cleanNfc = b.nfc_uid && typeof b.nfc_uid === 'string'
    ? b.nfc_uid.replace(/[^a-fA-F0-9]/g, '').toUpperCase() || null
    : null;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[pack]] = await conn.query('SELECT * FROM bulk_stock WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!pack) {
      await conn.rollback();
      return res.status(404).json({ error: 'bulk stock pack not found' });
    }
    if (Number(pack.quantity_on_hand) < 1) {
      await conn.rollback();
      return res.status(409).json({ error: 'No unopened spools left in this bulk stock pack' });
    }
    if (cleanNfc) {
      const [[dup]] = await conn.query(
        "SELECT id, qr_code_id FROM spools WHERE nfc_uid = ? AND status NOT IN ('archived', 'empty') LIMIT 1",
        [cleanNfc]
      );
      if (dup) {
        await conn.rollback();
        return res.status(409).json({ error: `NFC UID ${cleanNfc} is already bound to ${dup.qr_code_id}` });
      }
    }

    const initG = Number(pack.initial_weight_g || 1000);
    const tareG = Number(pack.default_empty_spool_tare_g || 200);
    const cost = Number(pack.cost_per_spool || 0);
    const cpg = computeCostPerGram(cost, initG);
    const locObj = b.storage_location
      ? await upsertStorageLocation(conn, b.storage_location)
      : (pack.storage_location ? await upsertStorageLocation(conn, pack.storage_location) : null);

    let newSpoolId = null;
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
             tare_profile_id, empty_tare_grams, purchase_cost, purchase_price, cost_per_gram,
             supplier, lot_batch_number, storage_location, location_id, status
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          [
            qr, cleanNfc, pack.brand, pack.material, pack.color_name, pack.color_hex,
            initG, initG, tareG, tareG,
            pack.tare_profile_id ?? null,
            cost, cost > 0 ? +cost.toFixed(2) : null, cpg || null,
            pack.supplier || null, pack.lot_batch_number || null,
            locObj ? locObj.name : null, locObj ? locObj.id : null
          ]
        );
        newSpoolId = ins.insertId;
        break;
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY' && String(e.sqlMessage || '').includes('qr_code_id') && attempt < 5) continue;
        throw e;
      }
    }

    await conn.query('UPDATE bulk_stock SET quantity_on_hand = quantity_on_hand - 1 WHERE id = ?', [pack.id]);
    await conn.commit();

    const spool = await one('SELECT * FROM spools WHERE id = ?', [newSpoolId]);
    const updatedPack = await one('SELECT * FROM bulk_stock WHERE id = ?', [pack.id]);
    res.status(201).json({ ok: true, spool, bulk_stock: updatedPack });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// Also allow 1-click opening from legacy filament_types stock without forcing immediate printer load
router.post('/api/types/:id/open', wrap(async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[t]] = await conn.query('SELECT * FROM filament_types WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!t) { await conn.rollback(); return res.status(404).json({ error: 'filament not found' }); }
    if (Number(t.quantity) < 1) { await conn.rollback(); return res.status(409).json({ error: 'no unused spools in stock' }); }
    const initG = Number(t.initial_weight_g || 1000);
    const tareG = Number(t.tare_weight_g || 200);
    const cost = Number(t.purchase_cost || 0);
    const cpg = computeCostPerGram(cost, initG);
    const code = await nextCode('spools', 'SPOOL-', conn);
    const [ins] = await conn.query(
      `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, purchase_cost, purchase_price, cost_per_gram, status, type_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [code, t.brand, t.material, t.color_name, t.color_hex, initG, initG, tareG, tareG, cost, cost > 0 ? cost : null, cpg || null, t.id]
    );
    await conn.query('UPDATE filament_types SET quantity = quantity - 1 WHERE id = ?', [t.id]);
    await conn.commit();
    res.status(201).json({ ok: true, spool: await one('SELECT * FROM spools WHERE id = ?', [ins.insertId]), type: await one('SELECT * FROM filament_types WHERE id = ?', [t.id]) });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// ---- Shelf / Storage Locations ----
router.get('/api/locations', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT l.*,
            (SELECT COUNT(*) FROM spools s WHERE (s.location_id = l.id OR LOWER(s.storage_location) = LOWER(l.name)) AND s.status <> 'archived') AS spool_count,
            (SELECT COUNT(*) FROM spools s WHERE (s.location_id = l.id OR LOWER(s.storage_location) = LOWER(l.name)) AND s.status = 'shelved') AS shelved_count
     FROM storage_locations l
     ORDER BY l.name ASC`
  );
  res.json(rows);
}));

router.post('/api/locations', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Location name is required (e.g. Rack A - Shelf 2)' });
  if (name.length > 100) return res.status(400).json({ error: 'Location name must be 100 characters or fewer' });
  const notes = req.body?.notes != null && String(req.body.notes).trim() ? String(req.body.notes).trim().slice(0, 255) : null;
  const loc = await upsertStorageLocation(pool, name, notes);
  res.status(201).json(loc);
}));

router.delete('/api/locations/:id', wrap(async (req, res) => {
  const [[loc]] = await pool.query('SELECT * FROM storage_locations WHERE id = ?', [req.params.id]);
  if (!loc) return res.status(404).json({ error: 'location not found' });
  await pool.query('UPDATE spools SET storage_location = NULL, location_id = NULL WHERE location_id = ? OR LOWER(storage_location) = LOWER(?)', [loc.id, loc.name]);
  await pool.query('DELETE FROM storage_locations WHERE id = ?', [loc.id]);
  res.json({ ok: true });
}));

// Quick-assign storage location (and optionally move spool into shelved status)
router.patch('/api/spools/:id/location', wrap(async (req, res) => {
  const rawLoc = req.body?.storage_location;
  const locObj = rawLoc ? await upsertStorageLocation(pool, rawLoc) : null;
  const sets = ['storage_location = ?', 'location_id = ?'];
  const params = [locObj ? locObj.name : null, locObj ? locObj.id : null];
  if (req.body?.status && ['active', 'shelved', 'sealed', 'empty'].includes(req.body.status)) {
    sets.push('status = ?');
    params.push(req.body.status);
  }
  params.push(req.params.id);
  const [r] = await pool.query(`UPDATE spools SET ${sets.join(', ')} WHERE id = ?`, params);
  if (!r.affectedRows) return res.status(404).json({ error: 'spool not found' });
  res.json(await one('SELECT * FROM spools WHERE id = ?', [req.params.id]));
}));

// ---- Label printing ----
// per = labels per page, qr/f = QR size (in) and base font (pt); sheet geometry in inches.
const LAYOUTS = {
  dymo:      { per: 1,  qr: 0.95, f: 12 },
  avery5160: { per: 30, qr: 0.82, f: 9,  cols: 3, w: 2.625, h: 1, top: 0.5, left: 0.1875,  gap: 0.125 },
  avery5163: { per: 10, qr: 1.6,  f: 16, cols: 2, w: 4,     h: 2, top: 0.5, left: 0.15625, gap: 0.1875 },
  plain:     { per: 20, qr: 1.4,  f: 12, cols: 4, w: 1.9,   h: 2, top: 0.5, left: 0.45,    gap: 0, stack: true }
};

router.get('/labels', wrap(async (req, res) => {
  const fmt = LAYOUTS[req.query.format] ? req.query.format : 'dymo';
  const L = LAYOUTS[fmt];
  const items = String(req.query.items || '').split(',').filter(Boolean).map(s => {
    const i = s.lastIndexOf(':');
    return { code: decodeURIComponent(i < 0 ? s : s.slice(0, i)), copies: Math.min(500, Math.max(1, parseInt(i < 0 ? 1 : s.slice(i + 1)) || 1)) };
  });
  const skip = fmt === 'dymo' ? 0 : Math.min(L.per - 1, Math.max(0, parseInt(req.query.skip) || 0));
  const cache = new Map(), labels = [];
  for (const { code, copies } of items) {
    if (!cache.has(code)) {
      const info = await one('SELECT brand, material, color_name FROM spools WHERE qr_code_id = ?', [code])
        || await one('SELECT brand, material, color_name FROM filament_types WHERE qr_code_id = ?', [code])
        || await one('SELECT brand, material, color_name FROM bulk_stock WHERE qr_code_id = ?', [code])
        || await one("SELECT 'Storage' AS brand, 'Location' AS material, name AS color_name FROM storage_locations WHERE qr_code_id = ?", [code]);
      const svg = await QRCode.toString(code, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      cache.set(code, `<div class="l">${svg}<div class="t">${info ? `<b>${esc(info.brand)}</b><span>${esc(info.material)} ${esc(info.color_name)}</span>` : ''}<small>${esc(code)}</small></div></div>`);
    }
    for (let n = 0; n < copies; n++) labels.push(cache.get(code));
  }
  if (!labels.length) return res.status(400).send('No labels requested');
  const cells = [...Array(skip).fill('<div class="l"></div>'), ...labels];
  let body, page;
  if (fmt === 'dymo') {
    body = cells.join('');
    page = `@page{size:3.5in 1.125in;margin:0}.l{width:3.5in;height:1.1in}.l+.l{page-break-before:always;break-before:page}@media screen{.l{margin:8px auto}}`;
  } else {
    const sheets = [];
    for (let i = 0; i < cells.length; i += L.per) sheets.push(`<div class="sheet">${cells.slice(i, i + L.per).join('')}</div>`);
    body = sheets.join('');
    page = `@page{size:letter;margin:0}.sheet{width:8.5in;height:10.95in;padding:${L.top}in 0 0 ${L.left}in;display:grid;grid-template-columns:repeat(${L.cols},${L.w}in);grid-auto-rows:${L.h}in;column-gap:${L.gap}in;overflow:hidden}.sheet+.sheet{page-break-before:always;break-before:page}.l{width:${L.w}in;height:${L.h}in}@media screen{.sheet{margin:10px auto;box-shadow:0 1px 6px #0006}}`;
  }
  res.send(`<!doctype html><meta charset="utf-8"><title>Labels</title><style>
    *{box-sizing:border-box}html,body{margin:0;padding:0}body{background:#8a8a8a;font-family:Arial,Helvetica,sans-serif}
    .l{background:#fff;display:flex;align-items:center;gap:.08in;padding:.06in .1in;overflow:hidden;${L.stack ? 'flex-direction:column;justify-content:center;text-align:center;' : ''}}
    .l svg{width:${L.qr}in;height:${L.qr}in;flex:none}.t{display:flex;flex-direction:column;min-width:0;line-height:1.2}
    .t b{font-size:${L.f}pt}.t span{font-size:${(L.f * 0.85).toFixed(1)}pt}.t small{font-size:${(L.f * 0.7).toFixed(1)}pt;font-family:monospace;color:#222}
    .bar{background:#222;color:#fff;padding:8px 14px;font-size:14px}.bar button{margin-left:12px;padding:6px 14px}
    ${page}@media print{.bar{display:none}body{background:none}}</style>
    <div class="bar">${labels.length} label${labels.length === 1 ? '' : 's'} ready <button onclick="print()">Print</button></div>${body}
    ${req.query.autoprint ? '<script>addEventListener("load",()=>setTimeout(()=>print(),400))</script>' : ''}`);
}));
