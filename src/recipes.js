import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SquareClient, SquareEnvironment } from 'square';
import { pool } from './db.js';
import { loadPrintersWithSlots, resolveColorHex, colorDistanceRgb } from './printers.js';
import { parseSlicerMetadata, normalizeMaterialFamily } from './preflight.js';
import { validatePingTarget } from './security.js';
import { encryptAtRest, decryptAtRest } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const GCODE_STORAGE_DIR = path.resolve(__dirname, '../data/gcode');

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[recipes]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

const COLOR_DISTANCE_MAX = 115;

export async function migrateRecipes() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS print_recipes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      square_item_id VARCHAR(64) NULL,
      square_variation_id VARCHAR(64) NULL,
      square_item_name VARCHAR(160) NULL,
      low_stock_threshold INT NOT NULL DEFAULT 3,
      batch_yield INT NOT NULL DEFAULT 1,
      printer_id VARCHAR(64) NULL,
      gcode_filename VARCHAR(255) NULL,
      gcode_storage_path VARCHAR(255) NULL,
      printer_dispatch_type VARCHAR(32) NOT NULL DEFAULT 'prusalink',
      printer_api_key_enc TEXT NULL,
      required_slots_json TEXT NULL,
      estimated_grams DECIMAL(8,2) NULL,
      estimated_time VARCHAR(64) NULL,
      source_platform VARCHAR(40) NULL,
      source_url VARCHAR(512) NULL,
      designer_name VARCHAR(120) NULL,
      license_type VARCHAR(64) NULL,
      license_expires_at VARCHAR(32) NULL,
      license_notes TEXT NULL,
      last_reprint_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_recipes_square_var (square_variation_id),
      INDEX idx_recipes_printer (printer_id)
    ) ENGINE=InnoDB
  `);
  // Ensure printer_id accepts string printer slugs (e.g. "core_one") on existing MariaDB installs
  try {
    const [[col]] = await pool.query(
      `SELECT DATA_TYPE AS dt FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'print_recipes' AND column_name = 'printer_id'`
    );
    if (col && String(col.dt || '').toLowerCase() === 'int') {
      await pool.query('ALTER TABLE print_recipes MODIFY COLUMN printer_id VARCHAR(64) NULL');
    }
  } catch { /* SQLite or already VARCHAR */ }
}

function getSquareClient() {
  if (!process.env.SQUARE_ACCESS_TOKEN) return null;
  return new SquareClient({
    token: process.env.SQUARE_ACCESS_TOKEN,
    environment: process.env.SQUARE_ENV === 'sandbox' ? SquareEnvironment.Sandbox : SquareEnvironment.Production
  });
}

let _squareClientOverride = null;
export function _setRecipesSquareClient(c) {
  const prev = _squareClientOverride;
  _squareClientOverride = c;
  return prev;
}
function activeSquareClient() {
  return _squareClientOverride || getSquareClient();
}

export function normalizeRequiredSlots(raw) {
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch { arr = []; }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item, idx) => {
      const slot = Number(item.slot ?? item.slot_number ?? (idx + 1));
      if (!Number.isFinite(slot) || slot < 1 || slot > 16) return null;
      const material = String(item.material || '').trim().slice(0, 64);
      const colorName = String(item.color_name || '').trim().slice(0, 64);
      const colorHex = resolveColorHex(item.color_hex, colorName);
      const grams = item.required_grams != null && item.required_grams !== '' && Number.isFinite(Number(item.required_grams))
        ? +Number(item.required_grams).toFixed(2)
        : null;
      return {
        slot: Math.trunc(slot),
        material,
        color_name: colorName,
        color_hex: colorHex,
        required_grams: grams
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.slot - b.slot);
}

export function buildRequiredSlotsFromParsed(parsed) {
  if (!parsed || !Array.isArray(parsed.tools)) return [];
  return parsed.tools.map((t, idx) => ({
    slot: Number(t.tool ?? (idx + 1)) + (Number(t.tool) === 0 ? 1 : 0),
    material: t.material && t.material !== 'UNKNOWN' ? t.material : '',
    color_name: t.color_name || '',
    color_hex: resolveColorHex(t.color_hex, t.color_name),
    required_grams: Number.isFinite(Number(t.required_grams)) ? +Number(t.required_grams).toFixed(2) : null
  }));
}

/**
 * Evaluates whether a printer's currently loaded slots match every color, material,
 * and filament weight requirement for a print recipe.
 */
export function evaluateRecipeSlotReadiness(recipe, printer) {
  const reqSlots = normalizeRequiredSlots(recipe.required_slots ?? recipe.required_slots_json);
  if (!printer) {
    return {
      ready: false,
      status: 'NO_PRINTER',
      summary: 'Assign a target printer to check live slot colors and filament.',
      slots: reqSlots.map(r => ({ ...r, status: 'NO_PRINTER', issue: 'No target printer assigned' })),
      swap_checklist: ['Assign a target printer to this recipe before reprinting.']
    };
  }
  if (!reqSlots.length) {
    return {
      ready: true,
      status: 'NO_SLOTS',
      summary: 'No slot color/material requirements configured yet.',
      slots: [],
      swap_checklist: []
    };
  }

  const slotByNum = new Map((printer.slots || []).map(s => [Number(s.slot_number), s]));
  const slotResults = [];
  const swapChecklist = [];

  for (const req of reqSlots) {
    const loaded = slotByNum.get(req.slot) || null;
    const reqLabel = [req.color_name || req.color_hex || 'Any Color', req.material || 'Any Material'].join(' ').trim();
    const gramsNote = req.required_grams ? ` (${req.required_grams} g needed)` : '';

    if (!loaded || !loaded.spool_id) {
      const msg = `Slot ${req.slot}: Load ${reqLabel}${gramsNote} — slot is currently empty.`;
      swapChecklist.push(msg);
      slotResults.push({
        ...req,
        status: 'EMPTY_SLOT',
        loaded: null,
        issue: 'Empty slot'
      });
      continue;
    }

    const issues = [];
    // 1. Material check
    if (req.material) {
      const reqFam = normalizeMaterialFamily(req.material);
      const loadFam = normalizeMaterialFamily(loaded.material);
      const exact = String(loaded.material || '').trim().toUpperCase() === req.material.toUpperCase();
      if (!exact && (!reqFam || !loadFam || reqFam !== loadFam)) {
        issues.push(`wrong material (loaded: ${loaded.material || 'Unknown'}, need: ${req.material})`);
      }
    }

    // 2. Color check (perceptual hex distance or case-insensitive name match)
    const reqHex = resolveColorHex(req.color_hex, req.color_name);
    const loadHex = resolveColorHex(loaded.color_hex, loaded.color_name);
    const sameName = Boolean(
      req.color_name && loaded.color_name &&
      loaded.color_name.toLowerCase().includes(req.color_name.toLowerCase())
    );
    let colorDist = null;
    if (reqHex && loadHex) {
      colorDist = colorDistanceRgb(reqHex, loadHex);
      if (!sameName && colorDist != null && colorDist > COLOR_DISTANCE_MAX) {
        issues.push(`wrong color (loaded: ${loaded.color_name || loadHex}, need: ${req.color_name || reqHex})`);
      }
    } else if (req.color_name && !sameName) {
      issues.push(`wrong color (loaded: ${loaded.color_name || 'Unknown'}, need: ${req.color_name})`);
    }

    // 3. Remaining filament weight check
    const availG = loaded.net_filament_grams != null ? Number(loaded.net_filament_grams) : (loaded.remaining_weight_g != null ? Number(loaded.remaining_weight_g) : null);
    if (req.required_grams != null && req.required_grams > 0 && availG != null && availG < req.required_grams) {
      issues.push(`insufficient filament (${availG.toFixed(0)} g left, need ${req.required_grams} g)`);
    }

    if (issues.length) {
      const loadedDesc = [loaded.brand, loaded.color_name, loaded.material].filter(Boolean).join(' ');
      swapChecklist.push(`Slot ${req.slot}: Swap to ${reqLabel}${gramsNote} — currently loaded: ${loadedDesc || 'Unknown'} (${issues.join('; ')}).`);
      slotResults.push({
        ...req,
        status: 'MISMATCH',
        color_distance: colorDist,
        loaded: {
          spool_id: loaded.spool_id,
          brand: loaded.brand,
          material: loaded.material,
          color_name: loaded.color_name,
          color_hex: loadHex,
          remaining_weight_g: availG,
          node_bay_name: loaded.node_bay_name
        },
        issue: issues.join('; ')
      });
    } else {
      slotResults.push({
        ...req,
        status: 'OK',
        color_distance: colorDist,
        loaded: {
          spool_id: loaded.spool_id,
          brand: loaded.brand,
          material: loaded.material,
          color_name: loaded.color_name,
          color_hex: loadHex,
          remaining_weight_g: availG,
          node_bay_name: loaded.node_bay_name
        },
        issue: null
      });
    }
  }

  const ready = swapChecklist.length === 0;
  return {
    ready,
    status: ready ? 'READY' : 'SWAP_REQUIRED',
    summary: ready
      ? `All ${slotResults.length} required slot(s) verified on ${printer.name}.`
      : `${swapChecklist.length} slot(s) need attention on ${printer.name} before printing.`,
    slots: slotResults,
    swap_checklist: swapChecklist
  };
}

export function evaluateLicenseStatus(recipe, now = new Date()) {
  const lt = String(recipe.license_type || '').trim();
  if (/personal/i.test(lt)) {
    return {
      status: 'BLOCKED_PERSONAL_ONLY',
      compliant: false,
      label: 'Personal Only — Commercial Sales Restricted'
    };
  }
  const expRaw = String(recipe.license_expires_at || '').trim();
  if (expRaw) {
    const expDate = new Date(`${expRaw}T23:59:59Z`);
    if (!Number.isNaN(expDate.getTime())) {
      const daysLeft = Math.ceil((expDate.getTime() - now.getTime()) / 86_400_000);
      if (daysLeft < 0) {
        return {
          status: 'EXPIRED',
          compliant: false,
          days_left: daysLeft,
          label: `Commercial License Expired (${Math.abs(daysLeft)}d ago)`
        };
      }
      if (daysLeft <= 30) {
        return {
          status: 'EXPIRING_SOON',
          compliant: true,
          days_left: daysLeft,
          label: `Renews in ${daysLeft}d (${expRaw})`
        };
      }
    }
  }
  if (!lt) {
    return {
      status: 'UNSPECIFIED',
      compliant: true,
      label: 'License Not Recorded'
    };
  }
  return {
    status: 'COMPLIANT',
    compliant: true,
    label: lt
  };
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'job.gcode')).replace(/[^a-zA-Z0-9._-]+/g, '_');
  return base.slice(0, 140) || 'job.gcode';
}

function hydrateRecipeRow(row, printerById, stockByVarId = new Map()) {
  const required_slots = normalizeRequiredSlots(row.required_slots_json);
  const pid = row.printer_id != null && String(row.printer_id).trim() !== '' ? String(row.printer_id).trim() : null;
  const printer = pid ? (printerById.get(pid) || null) : null;
  const slot_readiness = evaluateRecipeSlotReadiness({ required_slots }, printer);
  const license_status = evaluateLicenseStatus(row);
  const stockInfo = row.square_variation_id ? (stockByVarId.get(row.square_variation_id) ?? null) : null;
  const lowThreshold = Number(row.low_stock_threshold ?? 3);
  const low_stock = stockInfo != null && Number.isFinite(stockInfo.quantity) && stockInfo.quantity <= lowThreshold;

  return {
    id: row.id,
    name: row.name,
    square_item_id: row.square_item_id || null,
    square_variation_id: row.square_variation_id || null,
    square_item_name: row.square_item_name || null,
    low_stock_threshold: lowThreshold,
    batch_yield: Number(row.batch_yield ?? 1),
    printer_id: pid,
    printer_name: printer?.name || null,
    printer_ip: printer?.ip_address || null,
    gcode_filename: row.gcode_filename || null,
    has_gcode_file: Boolean(row.gcode_storage_path && fs.existsSync(row.gcode_storage_path)),
    printer_dispatch_type: row.printer_dispatch_type || 'prusalink',
    has_printer_api_key: Boolean(row.printer_api_key_enc),
    required_slots,
    estimated_grams: row.estimated_grams != null ? Number(row.estimated_grams) : null,
    estimated_time: row.estimated_time || null,
    source_platform: row.source_platform || null,
    source_url: row.source_url || null,
    designer_name: row.designer_name || null,
    license_type: row.license_type || null,
    license_expires_at: row.license_expires_at || null,
    license_notes: row.license_notes || null,
    last_reprint_at: row.last_reprint_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    slot_readiness,
    license_status,
    square_stock: stockInfo,
    low_stock
  };
}

async function fetchSquareCatalogWithStock() {
  const client = activeSquareClient();
  if (!client) return { configured: false, items: [], stockByVarId: new Map() };

  const items = [];
  const varIds = [];
  const page = await client.catalog.list({ types: 'ITEM' });
  for await (const obj of page) {
    if (obj.type !== 'ITEM') continue;
    const d = obj.itemData || {};
    const variations = (d.variations || []).map(v => {
      varIds.push(v.id);
      return {
        id: v.id,
        name: v.itemVariationData?.name || 'Regular',
        sku: v.itemVariationData?.sku || '',
        price_cents: v.itemVariationData?.priceMoney?.amount != null ? Number(v.itemVariationData.priceMoney.amount) : null
      };
    });
    items.push({
      id: obj.id,
      name: d.name || '',
      variations
    });
  }

  const stockByVarId = new Map();
  if (varIds.length && process.env.SQUARE_LOCATION_ID) {
    try {
      const countsPage = await client.inventory.batchGetCounts({
        catalogObjectIds: varIds,
        locationIds: [process.env.SQUARE_LOCATION_ID],
        states: ['IN_STOCK']
      });
      for await (const c of countsPage) {
        if (c.catalogObjectId) {
          stockByVarId.set(c.catalogObjectId, {
            quantity: Number(c.quantity || 0),
            state: c.state || 'IN_STOCK',
            calculated_at: c.calculatedAt || null
          });
        }
      }
    } catch (e) {
      console.warn('[recipes] Failed to fetch Square inventory counts:', e.message);
    }
  }

  for (const it of items) {
    for (const v of it.variations) {
      v.stock = stockByVarId.get(v.id) || { quantity: 0, state: 'IN_STOCK', calculated_at: null };
    }
  }

  return { configured: true, items, stockByVarId };
}

router.get('/api/recipes/square-catalog', wrap(async (_req, res) => {
  const data = await fetchSquareCatalogWithStock();
  res.json({ configured: data.configured, items: data.items });
}));

router.get('/api/recipes/recent-jobs', wrap(async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, printer_id, printer_name, filename AS job_name, filename, status,
              slicer_estimated_g, measured_grams_used AS actual_scale_g, remote_file_path,
              COALESCE(ended_at, started_at) AS completed_at
       FROM correlated_print_jobs
       ORDER BY COALESCE(ended_at, started_at) DESC, id DESC
       LIMIT 30`
    );
    res.json(rows);
  } catch {
    res.json([]);
  }
}));

router.post('/api/recipes/parse-gcode', wrap(async (req, res) => {
  const filename = String(req.body?.filename || 'upload.gcode');
  let input = '';
  if (req.body?.content_base64) {
    input = Buffer.from(String(req.body.content_base64), 'base64');
  } else if (typeof req.body?.content === 'string') {
    input = req.body.content;
  } else {
    throw httpError(400, 'Provide content or content_base64 of a .gcode or .bgcode file.');
  }

  const parsed = parseSlicerMetadata(input, filename);
  const required_slots = buildRequiredSlotsFromParsed(parsed);
  res.json({
    filename: parsed.filename,
    format: parsed.format,
    printer_model: parsed.printer_model,
    estimated_time: parsed.estimated_time,
    estimated_grams: parsed.total_filament_g || null,
    required_slots
  });
}));

router.get('/api/recipes', wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM print_recipes ORDER BY updated_at DESC, id DESC');
  const printers = await loadPrintersWithSlots(pool);
  const printerById = new Map(printers.map(p => [String(p.id), p]));

  let stockByVarId = new Map();
  if (req.query.include_square === '1' || req.query.include_square === 'true') {
    try {
      const sq = await fetchSquareCatalogWithStock();
      stockByVarId = sq.stockByVarId;
    } catch (e) {
      console.warn('[recipes] Square stock enrichment failed:', e.message);
    }
  }

  const hydrated = rows.map(r => hydrateRecipeRow(r, printerById, stockByVarId));
  res.json(hydrated);
}));

router.post('/api/recipes', wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || b.square_item_name || '').trim().slice(0, 160);
  if (!name) throw httpError(400, 'Recipe name is required.');

  const reqSlots = normalizeRequiredSlots(b.required_slots);
  const apiKeyEnc = b.printer_api_key && String(b.printer_api_key).trim()
    ? encryptAtRest(String(b.printer_api_key).trim())
    : null;

  let storagePath = null;
  let gcodeFilename = b.gcode_filename ? sanitizeFilename(b.gcode_filename) : null;
  if (b.gcode_base64 && gcodeFilename) {
    fs.mkdirSync(GCODE_STORAGE_DIR, { recursive: true });
    const safeDiskName = `${Date.now()}-${gcodeFilename}`;
    storagePath = path.join(GCODE_STORAGE_DIR, safeDiskName);
    fs.writeFileSync(storagePath, Buffer.from(String(b.gcode_base64), 'base64'));
  }

  const [r] = await pool.query(
    `INSERT INTO print_recipes
      (name, square_item_id, square_variation_id, square_item_name, low_stock_threshold, batch_yield,
       printer_id, gcode_filename, gcode_storage_path, printer_dispatch_type, printer_api_key_enc,
       required_slots_json, estimated_grams, estimated_time,
       source_platform, source_url, designer_name, license_type, license_expires_at, license_notes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      name,
      b.square_item_id ? String(b.square_item_id).trim().slice(0, 64) : null,
      b.square_variation_id ? String(b.square_variation_id).trim().slice(0, 64) : null,
      b.square_item_name ? String(b.square_item_name).trim().slice(0, 160) : null,
      Number.isFinite(Number(b.low_stock_threshold)) ? Math.max(0, Math.trunc(Number(b.low_stock_threshold))) : 3,
      Number.isFinite(Number(b.batch_yield)) ? Math.max(1, Math.trunc(Number(b.batch_yield))) : 1,
      b.printer_id ? String(b.printer_id).trim().slice(0, 64) : null,
      gcodeFilename,
      storagePath,
      ['prusalink', 'moonraker', 'manual'].includes(b.printer_dispatch_type) ? b.printer_dispatch_type : 'prusalink',
      apiKeyEnc,
      JSON.stringify(reqSlots),
      b.estimated_grams != null && b.estimated_grams !== '' && Number.isFinite(Number(b.estimated_grams)) ? +Number(b.estimated_grams).toFixed(2) : null,
      b.estimated_time ? String(b.estimated_time).trim().slice(0, 64) : null,
      b.source_platform ? String(b.source_platform).trim().slice(0, 40) : null,
      b.source_url ? String(b.source_url).trim().slice(0, 512) : null,
      b.designer_name ? String(b.designer_name).trim().slice(0, 120) : null,
      b.license_type ? String(b.license_type).trim().slice(0, 64) : null,
      b.license_expires_at ? String(b.license_expires_at).trim().slice(0, 32) : null,
      b.license_notes ? String(b.license_notes).trim().slice(0, 2000) : null
    ]
  );

  const [[created]] = await pool.query('SELECT * FROM print_recipes WHERE id = ?', [r.insertId]);
  const printers = await loadPrintersWithSlots(pool);
  res.status(201).json(hydrateRecipeRow(created, new Map(printers.map(p => [String(p.id), p]))));
}));

router.patch('/api/recipes/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const [[existing]] = await pool.query('SELECT * FROM print_recipes WHERE id = ?', [id]);
  if (!existing) throw httpError(404, 'Recipe not found.');

  const b = req.body || {};
  const nextName = b.name !== undefined ? String(b.name).trim().slice(0, 160) : existing.name;
  if (!nextName) throw httpError(400, 'Recipe name cannot be empty.');

  const reqSlotsJson = b.required_slots !== undefined
    ? JSON.stringify(normalizeRequiredSlots(b.required_slots))
    : existing.required_slots_json;

  let storagePath = existing.gcode_storage_path;
  let gcodeFilename = b.gcode_filename !== undefined
    ? (b.gcode_filename ? sanitizeFilename(b.gcode_filename) : null)
    : existing.gcode_filename;

  if (b.gcode_base64 && gcodeFilename) {
    fs.mkdirSync(GCODE_STORAGE_DIR, { recursive: true });
    const safeDiskName = `${Date.now()}-${gcodeFilename}`;
    storagePath = path.join(GCODE_STORAGE_DIR, safeDiskName);
    fs.writeFileSync(storagePath, Buffer.from(String(b.gcode_base64), 'base64'));
  }

  const apiKeyEnc = b.printer_api_key !== undefined
    ? (String(b.printer_api_key).trim() ? encryptAtRest(String(b.printer_api_key).trim()) : null)
    : existing.printer_api_key_enc;

  await pool.query(
    `UPDATE print_recipes SET
      name = ?, square_item_id = ?, square_variation_id = ?, square_item_name = ?,
      low_stock_threshold = ?, batch_yield = ?, printer_id = ?,
      gcode_filename = ?, gcode_storage_path = ?, printer_dispatch_type = ?, printer_api_key_enc = ?,
      required_slots_json = ?, estimated_grams = ?, estimated_time = ?,
      source_platform = ?, source_url = ?, designer_name = ?,
      license_type = ?, license_expires_at = ?, license_notes = ?
     WHERE id = ?`,
    [
      nextName,
      b.square_item_id !== undefined ? (b.square_item_id ? String(b.square_item_id).trim().slice(0, 64) : null) : existing.square_item_id,
      b.square_variation_id !== undefined ? (b.square_variation_id ? String(b.square_variation_id).trim().slice(0, 64) : null) : existing.square_variation_id,
      b.square_item_name !== undefined ? (b.square_item_name ? String(b.square_item_name).trim().slice(0, 160) : null) : existing.square_item_name,
      b.low_stock_threshold !== undefined ? Math.max(0, Math.trunc(Number(b.low_stock_threshold))) : existing.low_stock_threshold,
      b.batch_yield !== undefined ? Math.max(1, Math.trunc(Number(b.batch_yield))) : existing.batch_yield,
      b.printer_id !== undefined ? (b.printer_id ? String(b.printer_id).trim().slice(0, 64) : null) : existing.printer_id,
      gcodeFilename,
      storagePath,
      b.printer_dispatch_type !== undefined && ['prusalink', 'moonraker', 'manual'].includes(b.printer_dispatch_type)
        ? b.printer_dispatch_type : existing.printer_dispatch_type,
      apiKeyEnc,
      reqSlotsJson,
      b.estimated_grams !== undefined ? (b.estimated_grams != null && b.estimated_grams !== '' ? +Number(b.estimated_grams).toFixed(2) : null) : existing.estimated_grams,
      b.estimated_time !== undefined ? (b.estimated_time ? String(b.estimated_time).trim().slice(0, 64) : null) : existing.estimated_time,
      b.source_platform !== undefined ? (b.source_platform ? String(b.source_platform).trim().slice(0, 40) : null) : existing.source_platform,
      b.source_url !== undefined ? (b.source_url ? String(b.source_url).trim().slice(0, 512) : null) : existing.source_url,
      b.designer_name !== undefined ? (b.designer_name ? String(b.designer_name).trim().slice(0, 120) : null) : existing.designer_name,
      b.license_type !== undefined ? (b.license_type ? String(b.license_type).trim().slice(0, 64) : null) : existing.license_type,
      b.license_expires_at !== undefined ? (b.license_expires_at ? String(b.license_expires_at).trim().slice(0, 32) : null) : existing.license_expires_at,
      b.license_notes !== undefined ? (b.license_notes ? String(b.license_notes).trim().slice(0, 2000) : null) : existing.license_notes,
      id
    ]
  );

  const [[updated]] = await pool.query('SELECT * FROM print_recipes WHERE id = ?', [id]);
  const printers = await loadPrintersWithSlots(pool);
  res.json(hydrateRecipeRow(updated, new Map(printers.map(p => [String(p.id), p]))));
}));

router.delete('/api/recipes/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const [[existing]] = await pool.query('SELECT * FROM print_recipes WHERE id = ?', [id]);
  if (!existing) throw httpError(404, 'Recipe not found.');
  await pool.query('DELETE FROM print_recipes WHERE id = ?', [id]);
  if (existing.gcode_storage_path && fs.existsSync(existing.gcode_storage_path)) {
    try { fs.unlinkSync(existing.gcode_storage_path); } catch { /* ignore */ }
  }
  res.json({ ok: true, id });
}));

/**
 * Safety-gated reprint endpoint:
 * 1) Checks commercial license compliance (blocks Personal Only / Expired unless force_override).
 * 2) Runs live slot color/material/filament pre-flight check (returns HTTP 409 + swap_checklist if mismatched).
 * 3) Dispatches G-code to PrusaLink / Moonraker if configured, or confirms pre-flight pass for manual start.
 */
router.post('/api/recipes/:id/reprint', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const forceOverride = Boolean(req.body?.force_override);
  const [[row]] = await pool.query('SELECT * FROM print_recipes WHERE id = ?', [id]);
  if (!row) throw httpError(404, 'Recipe not found.');

  const printers = await loadPrintersWithSlots(pool);
  const printerById = new Map(printers.map(p => [String(p.id), p]));
  const hydrated = hydrateRecipeRow(row, printerById);

  if (!hydrated.license_status.compliant && !forceOverride) {
    return res.status(409).json({
      ok: false,
      blocked_by: 'license',
      error: hydrated.license_status.label,
      license_status: hydrated.license_status,
      slot_readiness: hydrated.slot_readiness
    });
  }

  if (!hydrated.slot_readiness.ready && !forceOverride) {
    return res.status(409).json({
      ok: false,
      blocked_by: 'slot_preflight',
      error: hydrated.slot_readiness.summary,
      swap_checklist: hydrated.slot_readiness.swap_checklist,
      slot_readiness: hydrated.slot_readiness
    });
  }

  const printer = row.printer_id ? printerById.get(String(row.printer_id)) : null;
  const dispatchType = row.printer_dispatch_type || 'prusalink';
  const hasFile = Boolean(row.gcode_storage_path && fs.existsSync(row.gcode_storage_path));
  const apiKey = row.printer_api_key_enc ? decryptAtRest(row.printer_api_key_enc) : (req.body?.printer_api_key || '');

  let dispatchResult = {
    mode: 'preflight_approved',
    dispatched: false,
    message: `Pre-flight passed! Load/start ${row.gcode_filename || row.name} on ${printer?.name || 'your printer'}.`
  };

  if (dispatchType === 'prusalink' && printer?.ip_address && hasFile && apiKey) {
    const check = validatePingTarget(printer.ip_address);
    if (!check.ok) throw httpError(400, `Invalid printer host: ${check.error}`);
    const gcodeBuf = fs.readFileSync(row.gcode_storage_path);
    const safeName = encodeURIComponent(sanitizeFilename(row.gcode_filename));
    const url = `http://${check.host}/api/v1/files/usb/${safeName}`;
    const resp = await fetch(url, {
      method: 'PUT',
      headers: {
        'X-Api-Key': apiKey,
        'Print-After-Upload': '?1',
        'Overwrite': '?1',
        'Content-Type': 'application/octet-stream'
      },
      body: gcodeBuf,
      signal: AbortSignal.timeout(15_000)
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw httpError(502, `PrusaLink rejected upload (${resp.status}): ${errTxt.slice(0, 200)}`);
    }
    dispatchResult = {
      mode: 'prusalink_dispatched',
      dispatched: true,
      message: `Uploaded & started ${row.gcode_filename} on ${printer.name} (${check.host}) via PrusaLink.`
    };
  } else if (dispatchType === 'moonraker' && printer?.ip_address && hasFile) {
    const check = validatePingTarget(printer.ip_address);
    if (!check.ok) throw httpError(400, `Invalid printer host: ${check.error}`);
    const gcodeBuf = fs.readFileSync(row.gcode_storage_path);
    const form = new FormData();
    form.append('file', new Blob([gcodeBuf]), sanitizeFilename(row.gcode_filename));
    form.append('print', 'true');
    const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
    const resp = await fetch(`http://${check.host}/server/files/upload`, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(15_000)
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw httpError(502, `Moonraker rejected upload (${resp.status}): ${errTxt.slice(0, 200)}`);
    }
    dispatchResult = {
      mode: 'moonraker_dispatched',
      dispatched: true,
      message: `Uploaded & started ${row.gcode_filename} on ${printer.name} (${check.host}) via Moonraker.`
    };
  }

  await pool.query('UPDATE print_recipes SET last_reprint_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
  res.json({
    ok: true,
    ...dispatchResult,
    slot_readiness: hydrated.slot_readiness,
    license_status: hydrated.license_status
  });
}));

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

router.get('/api/recipes/compliance.csv', wrap(async (_req, res) => {
  const [rows] = await pool.query('SELECT * FROM print_recipes ORDER BY name ASC');
  const header = ['Recipe', 'Square Item', 'Source Platform', 'Designer', 'Source URL', 'License Type', 'License Status', 'License Expires', 'License Notes'];
  const lines = [header.join(',')];
  for (const r of rows) {
    const ls = evaluateLicenseStatus(r);
    lines.push([
      r.name,
      r.square_item_name || '',
      r.source_platform || '',
      r.designer_name || '',
      r.source_url || '',
      r.license_type || '',
      ls.label,
      r.license_expires_at || '',
      r.license_notes || ''
    ].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="spoolcentral-commercial-licenses.csv"');
  res.send(lines.join('\r\n'));
}));
