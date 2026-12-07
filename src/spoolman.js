import express from 'express';
import { pool } from './db.js';
import { resolveEffectiveTare } from './tare.js';
import { resolveEffectiveMaxRh } from './nodes.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[spoolman]', e);
  res.status(e.status || 500).json({ error: e.message, message: e.message });
});

// Standard filament densities (g/cm^3) for Spoolman length calculations (1.75 mm diameter)
const MATERIAL_DENSITY = {
  PLA: 1.24,
  HTPLA: 1.24,
  PETG: 1.27,
  ABS: 1.04,
  ASA: 1.07,
  TPU: 1.21,
  TPE: 1.20,
  NYLON: 1.14,
  PA: 1.14,
  PC: 1.20,
  HIPS: 1.04,
  PVA: 1.23
};

export function densityForMaterial(material) {
  const up = String(material || '').trim().toUpperCase();
  for (const [key, val] of Object.entries(MATERIAL_DENSITY)) {
    if (up.startsWith(key)) return val;
  }
  return 1.24;
}

export function gramsToLengthMm(grams, density, diameterMm = 1.75) {
  const g = Number(grams);
  if (!Number.isFinite(g) || g <= 0) return 0;
  const radiusMm = diameterMm / 2;
  const areaMm2 = Math.PI * radiusMm * radiusMm;
  // volume (cm^3) = g / density; 1 cm^3 = 1000 mm^3
  const lengthMm = ((g / density) * 1000) / areaMm2;
  return +lengthMm.toFixed(1);
}

export function lengthMmToGrams(lengthMm, density, diameterMm = 1.75) {
  const len = Number(lengthMm);
  if (!Number.isFinite(len)) return NaN;
  const radiusMm = diameterMm / 2;
  const areaMm2 = Math.PI * radiusMm * radiusMm;
  // volume (cm^3) = (lengthMm * areaMm2) / 1000; grams = volume * density
  const grams = ((len * areaMm2) / 1000) * density;
  return +grams.toFixed(4);
}

function toSpoolmanHex(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(clean) ? clean : null;
}

function toDbHex(hex) {
  const clean = toSpoolmanHex(hex);
  return clean ? `#${clean}` : null;
}

function isoDate(val) {
  if (!val) return new Date(0).toISOString();
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function computeCostPerGram(price, initialWeightG) {
  const p = Number(price);
  const w = Number(initialWeightG);
  if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(w) || w <= 0) return null;
  return +(p / w).toFixed(6);
}

function parseExtraString(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'string') return String(raw);
  try {
    const parsed = JSON.parse(raw);
    return parsed == null ? null : String(parsed);
  } catch {
    return raw;
  }
}

let schemaReadyPromise = null;
async function ensureSpoolmanColumns() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      const [rows] = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = 'spools' AND column_name = 'comment' LIMIT 1`
      );
      if (!rows.length) {
        await pool.query('ALTER TABLE spools ADD COLUMN comment VARCHAR(500) COLLATE utf8mb4_general_ci NULL');
      }
    })().catch(err => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

async function nextCode(table, prefix, connOrPool = pool) {
  const [[r]] = await connOrPool.query(
    `SELECT MAX(CAST(SUBSTRING(qr_code_id, ?) AS UNSIGNED)) AS n FROM ${table} WHERE qr_code_id REGEXP ?`,
    [prefix.length + 1, `^${prefix}[0-9]+$`]
  );
  return `${prefix}${(r?.n || 1000) + 1}`;
}

const LIVE_SPOOLS_SQL = `
  SELECT s.*,
         tp.empty_weight_grams AS tp_weight,
         p.pod_id, p.bay_name, p.gross_weight_g AS pod_gross_g, p.net_filament_g AS pod_net_g,
         p.status AS pod_status, p.humidity_pct AS pod_humidity_pct, p.temp_c AS pod_temp_c,
         p.max_rh_threshold AS pod_max_rh_threshold, p.desiccant_alert AS pod_desiccant_alert,
         p.last_seen AS pod_last_seen, p.empty_tare_grams AS pod_empty_tare_grams,
         ptp.empty_weight_grams AS pod_tp_weight,
         aps.printer_id AS loaded_printer, aps.slot_number AS loaded_slot
  FROM spools s
  LEFT JOIN spool_tare_profiles tp ON tp.id = s.tare_profile_id
  LEFT JOIN pods p ON (
    (p.current_nfc_uid = s.nfc_uid AND s.nfc_uid IS NOT NULL)
    OR
    (p.current_nfc_uid IS NULL AND p.manual_spool_id = s.id)
  ) AND s.status NOT IN ('archived', 'shelved', 'empty')
  LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
  LEFT JOIN printer_slots aps ON aps.assigned_spool_id = s.id
  ORDER BY s.id ASC
`;

function isLiveNodeScaleRow(s) {
  return Boolean(
    s.pod_id &&
    s.pod_gross_g != null &&
    s.pod_status !== 'swap_pending' &&
    s.pod_status !== 'offline'
  );
}

function buildSpoolmanCatalog(spoolRows, typeRows) {
  // Build deterministic vendor map
  const vendorByKey = new Map();
  let nextVendorId = 1;
  const getVendor = (brandName, registeredAt) => {
    const name = String(brandName || 'Generic').trim() || 'Generic';
    const key = name.toLowerCase();
    if (!vendorByKey.has(key)) {
      vendorByKey.set(key, {
        id: nextVendorId++,
        registered: isoDate(registeredAt),
        name,
        extra: {}
      });
    }
    return vendorByKey.get(key);
  };

  // Build deterministic filament catalog from filament_types + distinct spool specs
  const filamentByKey = new Map();
  const filamentById = new Map();

  for (const t of typeRows) {
    const vendor = getVendor(t.brand, t.created_at);
    const key = `${vendor.name.toLowerCase()}|${String(t.material || '').toLowerCase()}|${String(t.color_name || '').toLowerCase()}`;
    const density = densityForMaterial(t.material);
    const fil = {
      id: Number(t.id),
      registered: isoDate(t.created_at),
      name: `${t.color_name} ${t.material}`.trim(),
      vendor,
      material: t.material,
      price: Number(t.purchase_cost || 0) || null,
      density,
      diameter: 1.75,
      weight: Number(t.initial_weight_g || 1000),
      spool_weight: Number(t.tare_weight_g || 200),
      color_hex: toSpoolmanHex(t.color_hex),
      extra: {
        spoolcentral_type_id: JSON.stringify(Number(t.id)),
        spoolcentral_qr_code: JSON.stringify(t.qr_code_id)
      }
    };
    filamentByKey.set(key, fil);
    filamentById.set(fil.id, fil);
  }

  const spools = [];
  const spoolMetaById = new Map();

  for (const s of spoolRows) {
    const vendor = getVendor(s.brand, s.created_at);
    const effectiveTare = resolveEffectiveTare({
      spoolCustomTare: s.empty_tare_grams,
      spoolProfileWeight: s.tp_weight,
      spoolLegacyTare: s.empty_spool_tare_g ?? s.tare_weight_g,
      nodeCustomTare: s.pod_empty_tare_grams,
      nodeProfileWeight: s.pod_tp_weight
    });

    const key = `${vendor.name.toLowerCase()}|${String(s.material || '').toLowerCase()}|${String(s.color_name || '').toLowerCase()}`;
    let filament = (s.type_id && filamentById.get(Number(s.type_id))) || filamentByKey.get(key);
    if (!filament) {
      const syntheticId = 100000 + Number(s.id);
      const density = densityForMaterial(s.material);
      const spoolPrice = s.purchase_price != null ? Number(s.purchase_price) : (Number(s.purchase_cost || 0) || null);
      filament = {
        id: syntheticId,
        registered: isoDate(s.created_at),
        name: `${s.color_name} ${s.material}`.trim(),
        vendor,
        material: s.material,
        price: spoolPrice,
        density,
        diameter: 1.75,
        weight: Number(s.initial_weight_g || 1000),
        spool_weight: effectiveTare,
        color_hex: toSpoolmanHex(s.color_hex),
        extra: {
          spoolcentral_brand: JSON.stringify(vendor.name),
          spoolcentral_color_name: JSON.stringify(s.color_name || '')
        }
      };
      filamentByKey.set(key, filament);
      filamentById.set(filament.id, filament);
    }

    // Live physical scale weight from active drybox node takes precedence over stored remaining_weight_g
    const hasLiveNodeScale = isLiveNodeScaleRow(s);
    const remainingWeight = hasLiveNodeScale
      ? Math.max(0, +(Number(s.pod_gross_g) - effectiveTare).toFixed(2))
      : Math.max(0, +(Number(s.remaining_weight_g || 0)).toFixed(2));
    const initialWeight = Math.max(remainingWeight, Number(s.initial_weight_g || 1000));
    const usedWeight = Math.max(0, +(initialWeight - remainingWeight).toFixed(2));
    const density = filament.density;

    const location = s.bay_name
      || (s.loaded_printer ? `${s.loaded_printer} slot ${s.loaded_slot || 1}` : null)
      || s.storage_location
      || (s.status === 'shelved' ? 'Shelved (No Tag)' : 'Shelf');

    const extra = {
      spoolcentral_qr_code: JSON.stringify(s.qr_code_id || ''),
      spoolcentral_status: JSON.stringify(s.status || 'active')
    };
    if (s.nfc_uid) extra.spoolcentral_nfc_uid = JSON.stringify(s.nfc_uid);
    if (s.pod_id) {
      const rhCfg = resolveEffectiveMaxRh(s.pod_max_rh_threshold, s.material);
      const envStatus = Boolean(s.pod_desiccant_alert) || s.pod_status === 'RECHARGE_DESICCANT'
        ? 'RECHARGE_DESICCANT'
        : 'OK';
      extra.spoolcentral_node_id = JSON.stringify(s.pod_id);
      extra.spoolcentral_live_scale = JSON.stringify(hasLiveNodeScale);
      if (hasLiveNodeScale) {
        extra.spoolcentral_scale_authoritative = 'true';
      }
      if (s.pod_humidity_pct != null) extra.spoolcentral_humidity_pct = JSON.stringify(Number(s.pod_humidity_pct));
      extra.spoolcentral_max_rh_threshold = JSON.stringify(rhCfg.effective_max_rh_threshold);
      extra.spoolcentral_env_status = JSON.stringify(envStatus);
    }

    const effectivePrice = s.purchase_price != null
      ? Number(s.purchase_price)
      : (Number(s.purchase_cost || 0) || null);
    const comment = s.comment != null && s.comment !== ''
      ? s.comment
      : (s.pod_id ? `Live drybox weight from ${s.bay_name || s.pod_id}` : null);

    const spoolObj = {
      id: Number(s.id),
      registered: isoDate(s.created_at),
      first_used: s.status === 'unopened' ? null : isoDate(s.created_at),
      last_used: s.pod_last_seen ? isoDate(s.pod_last_seen) : (s.updated_at ? isoDate(s.updated_at) : null),
      filament,
      price: effectivePrice,
      remaining_weight: remainingWeight,
      initial_weight: initialWeight,
      spool_weight: effectiveTare,
      used_weight: usedWeight,
      remaining_length: gramsToLengthMm(remainingWeight, density),
      used_length: gramsToLengthMm(usedWeight, density),
      location,
      lot_nr: s.lot_batch_number || s.qr_code_id || null,
      comment,
      archived: ['archived', 'empty', 'depleted'].includes(s.status),
      extra
    };

    spools.push(spoolObj);
    spoolMetaById.set(spoolObj.id, { row: s, spool: spoolObj, hasLiveNodeScale });
  }

  return {
    vendors: [...vendorByKey.values()],
    filaments: [...filamentById.values()].sort((a, b) => a.id - b.id),
    spools,
    spoolMetaById
  };
}

async function loadCatalog() {
  await ensureSpoolmanColumns();
  const [[spoolRows], [typeRows]] = await Promise.all([
    pool.query(LIVE_SPOOLS_SQL),
    pool.query('SELECT * FROM filament_types ORDER BY id ASC')
  ]);
  return buildSpoolmanCatalog(spoolRows, typeRows);
}

const SPOOLMAN_SETTINGS = Object.freeze({
  currency: { value: '"USD"', is_set: true, type: 'string' },
  base_url: { value: '""', is_set: false, type: 'string' }
});

const VALID_FIELD_ENTITIES = new Set(['spool', 'filament', 'vendor']);

// Handshake & metadata endpoints expected by Moonraker / Mainsail / Fluidd / OrcaSlicer / OctoPrint
router.get('/api/v1/health', (req, res) => {
  res.json({ status: 'healthy' });
});

router.get('/api/v1/info', (req, res) => {
  res.json({
    version: '0.19.0-spoolcentral',
    debug_mode: false,
    automatic_backups: false,
    data_dir: '',
    logs_dir: '',
    backups_dir: '',
    db_type: 'mariadb',
    git_commit: 'spoolcentral'
  });
});

router.get('/api/v1/setting', (req, res) => {
  res.json(SPOOLMAN_SETTINGS);
});

router.get('/api/v1/setting/:key', (req, res) => {
  const key = String(req.params.key || '').trim();
  if (Object.prototype.hasOwnProperty.call(SPOOLMAN_SETTINGS, key)) {
    return res.json(SPOOLMAN_SETTINGS[key]);
  }
  return res.status(404).json({ message: 'Setting not found' });
});

router.get('/api/v1/field/:entity', (req, res) => {
  const entity = String(req.params.entity || '').trim().toLowerCase();
  if (!VALID_FIELD_ENTITIES.has(entity)) {
    return res.status(400).json({ message: `Invalid entity type: ${entity}` });
  }
  res.json([]);
});

// ---- Spools (Read + Write) ----
router.get('/api/v1/spool', wrap(async (req, res) => {
  const { spools } = await loadCatalog();
  const allowArchived = String(req.query.allow_archived || 'false').toLowerCase() === 'true';
  const materialFilter = String(req.query['filament.material'] || req.query.material || '').trim().toLowerCase();
  const vendorFilter = String(req.query['filament.vendor.name'] || req.query.vendor || '').trim().toLowerCase();
  const locationFilter = String(req.query.location || '').trim().toLowerCase();

  let list = spools.filter(sp => allowArchived || !sp.archived);
  if (materialFilter) list = list.filter(sp => String(sp.filament.material || '').toLowerCase().includes(materialFilter));
  if (vendorFilter) list = list.filter(sp => String(sp.filament.vendor?.name || '').toLowerCase().includes(vendorFilter));
  if (locationFilter) list = list.filter(sp => String(sp.location || '').toLowerCase().includes(locationFilter));

  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const limit = Number.parseInt(req.query.limit, 10);
  const sliced = Number.isInteger(limit) && limit > 0 ? list.slice(offset, offset + limit) : list.slice(offset);

  res.setHeader('X-Total-Count', String(list.length));
  res.json(sliced);
}));

router.get('/api/v1/spool/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Spool not found' });
  const { spools } = await loadCatalog();
  const found = spools.find(s => s.id === id);
  if (!found) return res.status(404).json({ message: 'Spool not found' });
  res.json(found);
}));

router.post('/api/v1/spool', wrap(async (req, res) => {
  await ensureSpoolmanColumns();
  const b = req.body || {};

  let typeId = null;
  let brand = null;
  let material = null;
  let colorName = null;
  let colorHex = null;
  let defaultInitial = 1000;
  let defaultTare = 200;
  let defaultPrice = 0;

  if (b.filament_id != null && b.filament_id !== '') {
    const filId = Number(b.filament_id);
    if (!Number.isInteger(filId) || filId <= 0) {
      return res.status(400).json({ message: 'filament_id must be a positive integer' });
    }
    const [[ftRow]] = await pool.query('SELECT * FROM filament_types WHERE id = ?', [filId]);
    if (ftRow) {
      typeId = Number(ftRow.id);
      brand = ftRow.brand;
      material = ftRow.material;
      colorName = ftRow.color_name;
      colorHex = ftRow.color_hex;
      defaultInitial = Number(ftRow.initial_weight_g || 1000);
      defaultTare = Number(ftRow.tare_weight_g || 200);
      defaultPrice = Number(ftRow.purchase_cost || 0);
    } else {
      const { filaments } = await loadCatalog();
      const synth = filaments.find(f => f.id === filId);
      if (!synth) {
        return res.status(404).json({ message: 'Filament not found' });
      }
      brand = synth.vendor?.name || 'Generic';
      material = synth.material || 'PLA';
      colorName = parseExtraString(synth.extra?.spoolcentral_color_name) || synth.name || 'Unnamed';
      colorHex = toDbHex(synth.color_hex);
      defaultInitial = Number(synth.weight || 1000);
      defaultTare = Number(synth.spool_weight || 200);
      defaultPrice = Number(synth.price || 0);
    }
  } else {
    const inlineFil = b.filament && typeof b.filament === 'object' ? b.filament : {};
    brand = b.brand || b.vendor?.name || (typeof b.vendor === 'string' ? b.vendor : null)
      || inlineFil.brand || inlineFil.vendor?.name || 'Generic';
    material = b.material || inlineFil.material || null;
    colorName = b.color_name || inlineFil.color_name || b.name || inlineFil.name || null;
    colorHex = toDbHex(b.color_hex ?? inlineFil.color_hex ?? null);
    if (inlineFil.weight != null && Number.isFinite(Number(inlineFil.weight))) defaultInitial = Number(inlineFil.weight);
    if (inlineFil.spool_weight != null && Number.isFinite(Number(inlineFil.spool_weight))) defaultTare = Number(inlineFil.spool_weight);
    if (inlineFil.price != null && Number.isFinite(Number(inlineFil.price))) defaultPrice = Number(inlineFil.price);
    if (!material) {
      return res.status(400).json({ message: 'filament_id or material is required' });
    }
  }

  const finalBrand = String(b.brand || brand || 'Generic').trim().slice(0, 100) || 'Generic';
  const finalMaterial = String(b.material || material || 'PLA').trim().slice(0, 50) || 'PLA';
  const rawColor = b.color_name || colorName || 'Unnamed';
  const finalColorName = String(rawColor).trim().slice(0, 50) || 'Unnamed';
  const finalColorHex = b.color_hex !== undefined ? toDbHex(b.color_hex) : colorHex;

  const initialWeight = b.initial_weight != null && b.initial_weight !== ''
    ? Number(b.initial_weight)
    : (b.initial_weight_g != null && b.initial_weight_g !== '' ? Number(b.initial_weight_g) : defaultInitial);
  if (!Number.isFinite(initialWeight) || initialWeight <= 0) {
    return res.status(400).json({ message: 'initial_weight must be a positive number' });
  }

  let remainingWeight;
  if (b.remaining_weight != null && b.remaining_weight !== '') {
    remainingWeight = Number(b.remaining_weight);
    if (!Number.isFinite(remainingWeight) || remainingWeight < 0) {
      return res.status(400).json({ message: 'remaining_weight must be a non-negative number' });
    }
  } else if (b.used_weight != null && b.used_weight !== '') {
    const used = Number(b.used_weight);
    if (!Number.isFinite(used) || used < 0) {
      return res.status(400).json({ message: 'used_weight must be a non-negative number' });
    }
    remainingWeight = Math.max(0, +(initialWeight - used).toFixed(2));
  } else {
    remainingWeight = initialWeight;
  }

  const explicitSpoolWeight = b.spool_weight != null && b.spool_weight !== '' ? Number(b.spool_weight) : null;
  if (explicitSpoolWeight !== null && (!Number.isFinite(explicitSpoolWeight) || explicitSpoolWeight <= 0 || explicitSpoolWeight > 5000)) {
    return res.status(400).json({ message: 'spool_weight must be between 0.01 and 5000' });
  }
  const effectiveTare = +(explicitSpoolWeight ?? defaultTare).toFixed(2);

  const rawPrice = b.price !== undefined ? b.price : (defaultPrice > 0 ? defaultPrice : null);
  let purchasePrice = null;
  let purchaseCost = 0;
  if (rawPrice !== null && rawPrice !== '') {
    const p = Number(rawPrice);
    if (!Number.isFinite(p) || p < 0 || p > 9999999.99) {
      return res.status(400).json({ message: 'price must be between 0 and 9999999.99' });
    }
    purchasePrice = +p.toFixed(2);
    purchaseCost = purchasePrice;
  }
  const costPerGram = computeCostPerGram(purchaseCost, initialWeight);

  const lotBatch = b.lot_nr != null && String(b.lot_nr).trim() !== ''
    ? String(b.lot_nr).trim().slice(0, 64)
    : null;
  const comment = b.comment != null && String(b.comment).trim() !== ''
    ? String(b.comment).trim().slice(0, 500)
    : null;
  const storageLocation = b.location != null && String(b.location).trim() !== ''
    ? String(b.location).trim().slice(0, 100)
    : null;
  const status = b.archived === true ? 'archived' : 'active';

  const rawNfc = b.nfc_uid ?? parseExtraString(b.extra?.spoolcentral_nfc_uid);
  const cleanNfc = rawNfc && typeof rawNfc === 'string'
    ? (rawNfc.replace(/[^a-fA-F0-9]/g, '').toUpperCase() || null)
    : null;

  let insertId = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const qrCodeId = attempt === 0
      ? await nextCode('spools', 'SPOOL-')
      : `SPOOL-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    try {
      const [ins] = await pool.query(
        `INSERT INTO spools
          (qr_code_id, type_id, nfc_uid, brand, material, color_name, color_hex,
           initial_weight_g, remaining_weight_g, tare_weight_g, empty_spool_tare_g, empty_tare_grams,
           purchase_cost, purchase_price, cost_per_gram, lot_batch_number, storage_location, comment, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          qrCodeId, typeId, cleanNfc, finalBrand, finalMaterial, finalColorName, finalColorHex,
          +initialWeight.toFixed(2), +remainingWeight.toFixed(2), effectiveTare, effectiveTare,
          explicitSpoolWeight != null ? effectiveTare : null,
          purchaseCost, purchasePrice, costPerGram, lotBatch, storageLocation, comment, status
        ]
      );
      insertId = ins.insertId;
      break;
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && String(e.message || '').includes('qr_code_id') && attempt < 4) {
        continue;
      }
      if (e.code === 'ER_DUP_ENTRY') {
        e.status = 409;
      }
      throw e;
    }
  }

  const { spools } = await loadCatalog();
  const created = spools.find(s => s.id === insertId);
  res.status(201).json(created);
}));

router.patch('/api/v1/spool/:id', wrap(async (req, res) => {
  await ensureSpoolmanColumns();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Spool not found' });

  const [[existing]] = await pool.query('SELECT * FROM spools WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ message: 'Spool not found' });

  const b = req.body || {};
  const sets = [];
  const values = [];

  let nextInitial = Number(existing.initial_weight_g || 1000);
  if (b.initial_weight !== undefined && b.initial_weight !== null && b.initial_weight !== '') {
    const v = Number(b.initial_weight);
    if (!Number.isFinite(v) || v <= 0) {
      return res.status(400).json({ message: 'initial_weight must be a positive number' });
    }
    nextInitial = +v.toFixed(2);
    sets.push('initial_weight_g = ?');
    values.push(nextInitial);
  }

  if (b.remaining_weight !== undefined && b.remaining_weight !== null && b.remaining_weight !== '') {
    const v = Number(b.remaining_weight);
    if (!Number.isFinite(v) || v < 0) {
      return res.status(400).json({ message: 'remaining_weight must be a non-negative number' });
    }
    sets.push('remaining_weight_g = ?');
    values.push(+v.toFixed(2));
  } else if (b.used_weight !== undefined && b.used_weight !== null && b.used_weight !== '') {
    const used = Number(b.used_weight);
    if (!Number.isFinite(used) || used < 0) {
      return res.status(400).json({ message: 'used_weight must be a non-negative number' });
    }
    const nextRem = Math.max(0, +(nextInitial - used).toFixed(2));
    sets.push('remaining_weight_g = ?');
    values.push(nextRem);
  }

  if (b.spool_weight !== undefined) {
    if (b.spool_weight === null || b.spool_weight === '') {
      sets.push('empty_tare_grams = ?');
      values.push(null);
    } else {
      const v = Number(b.spool_weight);
      if (!Number.isFinite(v) || v <= 0 || v > 5000) {
        return res.status(400).json({ message: 'spool_weight must be between 0.01 and 5000' });
      }
      const rounded = +v.toFixed(2);
      sets.push('empty_tare_grams = ?', 'empty_spool_tare_g = ?', 'tare_weight_g = ?');
      values.push(rounded, rounded, rounded);
    }
  }

  if (b.archived !== undefined) {
    const archived = Boolean(b.archived);
    if (archived) {
      sets.push('status = ?');
      values.push('archived');
    } else if (['archived', 'empty', 'depleted'].includes(existing.status)) {
      sets.push('status = ?');
      values.push('active');
    }
  }

  if (b.lot_nr !== undefined) {
    const lot = b.lot_nr != null && String(b.lot_nr).trim() !== ''
      ? String(b.lot_nr).trim().slice(0, 64)
      : null;
    sets.push('lot_batch_number = ?');
    values.push(lot);
  }

  if (b.comment !== undefined) {
    const comment = b.comment != null && String(b.comment).trim() !== ''
      ? String(b.comment).trim().slice(0, 500)
      : null;
    sets.push('comment = ?');
    values.push(comment);
  }

  if (b.location !== undefined) {
    const loc = b.location != null && String(b.location).trim() !== ''
      ? String(b.location).trim().slice(0, 100)
      : null;
    sets.push('storage_location = ?');
    values.push(loc);
  }

  let priceUpdated = false;
  let nextPriceVal = existing.purchase_price != null ? Number(existing.purchase_price) : Number(existing.purchase_cost || 0);
  if (b.price !== undefined) {
    priceUpdated = true;
    if (b.price === null || b.price === '') {
      nextPriceVal = 0;
      sets.push('purchase_price = ?', 'purchase_cost = ?');
      values.push(null, 0);
    } else {
      const p = Number(b.price);
      if (!Number.isFinite(p) || p < 0 || p > 9999999.99) {
        return res.status(400).json({ message: 'price must be between 0 and 9999999.99' });
      }
      nextPriceVal = +p.toFixed(2);
      sets.push('purchase_price = ?', 'purchase_cost = ?');
      values.push(nextPriceVal, nextPriceVal);
    }
  }

  if (priceUpdated || b.initial_weight !== undefined) {
    sets.push('cost_per_gram = ?');
    values.push(computeCostPerGram(nextPriceVal, nextInitial));
  }

  if (sets.length > 0) {
    await pool.query(`UPDATE spools SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
  }

  const { spools } = await loadCatalog();
  const updated = spools.find(s => s.id === id);
  res.json(updated);
}));

/**
 * PUT /api/v1/spool/:id/use
 * Called by Moonraker / Klipper / OctoPrint during or after prints to report filament usage.
 * Smart Scale Protection: if this spool is currently active on a live SpoolCentral load-cell Node,
 * preserve the authoritative physical scale reading instead of overwriting with slicer estimates.
 */
router.put('/api/v1/spool/:id/use', wrap(async (req, res) => {
  await ensureSpoolmanColumns();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Spool not found' });

  const b = req.body || {};
  const hasWeight = b.use_weight !== undefined && b.use_weight !== null && b.use_weight !== '';
  const hasLength = b.use_length !== undefined && b.use_length !== null && b.use_length !== '';
  if (hasWeight && hasLength) {
    return res.status(400).json({ message: 'Provide either use_weight or use_length, not both' });
  }
  if (!hasWeight && !hasLength) {
    return res.status(400).json({ message: 'use_weight or use_length is required' });
  }

  const catalog = await loadCatalog();
  const meta = catalog.spoolMetaById.get(id);
  if (!meta) return res.status(404).json({ message: 'Spool not found' });

  let gramsUsed;
  if (hasWeight) {
    gramsUsed = Number(b.use_weight);
    if (!Number.isFinite(gramsUsed)) {
      return res.status(400).json({ message: 'use_weight must be a finite number' });
    }
  } else {
    const lengthMm = Number(b.use_length);
    if (!Number.isFinite(lengthMm)) {
      return res.status(400).json({ message: 'use_length must be a finite number' });
    }
    const density = meta.spool.filament?.density || densityForMaterial(meta.row.material);
    const diameter = meta.spool.filament?.diameter || 1.75;
    gramsUsed = lengthMmToGrams(lengthMm, density, diameter);
  }

  // Smart Scale Protection: physical load-cell weight on a live Node is authoritative!
  if (meta.hasLiveNodeScale) {
    const protectedSpool = {
      ...meta.spool,
      extra: {
        ...meta.spool.extra,
        spoolcentral_scale_authoritative: 'true'
      }
    };
    return res.status(200).json(protectedSpool);
  }

  // Shelf / non-node spool: deduct cleanly from DB and log into weight_usage_events
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[locked]] = await conn.query('SELECT * FROM spools WHERE id = ? FOR UPDATE', [id]);
    if (!locked) {
      await conn.rollback();
      return res.status(404).json({ message: 'Spool not found' });
    }

    const prevRemaining = Number(locked.remaining_weight_g || 0);
    const nextRemaining = Math.max(0, +(prevRemaining - gramsUsed).toFixed(2));
    const actualDelta = +(prevRemaining - nextRemaining).toFixed(2);

    await conn.query('UPDATE spools SET remaining_weight_g = ? WHERE id = ?', [nextRemaining, id]);

    if (actualDelta !== 0) {
      const eventType = actualDelta > 0 ? 'consumption' : 'manual_adjustment';
      await conn.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type, printer_label)
         VALUES (?, NULL, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
        [
          id,
          meta.row.loaded_printer || null,
          locked.lot_batch_number || null,
          actualDelta,
          nextRemaining,
          eventType,
          'Spoolman API'
        ]
      );
    }

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const refreshed = await loadCatalog();
  const updated = refreshed.spools.find(s => s.id === id);
  res.json(updated);
}));

// ---- Filaments (Read + Write) ----
router.get('/api/v1/filament', wrap(async (req, res) => {
  const { filaments } = await loadCatalog();
  const materialFilter = String(req.query.material || '').trim().toLowerCase();
  const vendorFilter = String(req.query['vendor.name'] || req.query.vendor || '').trim().toLowerCase();
  const nameFilter = String(req.query.name || '').trim().toLowerCase();

  let list = filaments;
  if (materialFilter) list = list.filter(f => String(f.material || '').toLowerCase().includes(materialFilter));
  if (vendorFilter) list = list.filter(f => String(f.vendor?.name || '').toLowerCase().includes(vendorFilter));
  if (nameFilter) list = list.filter(f => String(f.name || '').toLowerCase().includes(nameFilter));

  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const limit = Number.parseInt(req.query.limit, 10);
  const sliced = Number.isInteger(limit) && limit > 0 ? list.slice(offset, offset + limit) : list.slice(offset);

  res.setHeader('X-Total-Count', String(list.length));
  res.json(sliced);
}));

router.get('/api/v1/filament/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Filament not found' });
  const { filaments } = await loadCatalog();
  const found = filaments.find(f => f.id === id);
  if (!found) return res.status(404).json({ message: 'Filament not found' });
  res.json(found);
}));

router.post('/api/v1/filament', wrap(async (req, res) => {
  const b = req.body || {};
  let brand = b.brand || b.vendor?.name || (typeof b.vendor === 'string' ? b.vendor : null);

  if (!brand && b.vendor_id != null && b.vendor_id !== '') {
    const vid = Number(b.vendor_id);
    if (Number.isInteger(vid) && vid > 0) {
      const { vendors } = await loadCatalog();
      const matchedVendor = vendors.find(v => v.id === vid);
      if (matchedVendor) brand = matchedVendor.name;
    }
  }
  brand = String(brand || 'Generic').trim().slice(0, 100) || 'Generic';

  const rawMaterial = b.material != null ? String(b.material).trim() : '';
  const rawName = b.name != null ? String(b.name).trim() : '';
  const rawColorName = b.color_name != null ? String(b.color_name).trim() : '';
  if (!rawMaterial && !rawName && !rawColorName) {
    return res.status(400).json({ message: 'material or name is required' });
  }

  const material = (rawMaterial || 'PLA').slice(0, 50);
  let colorName = rawColorName;
  if (!colorName) {
    if (rawName) {
      // Avoid doubling material suffix (e.g. "Orange PETG" + "PETG" -> "Orange")
      const suffixRe = new RegExp(`\\s+${material.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      colorName = rawName.replace(suffixRe, '').trim() || rawName;
    } else {
      colorName = 'Unnamed';
    }
  }
  colorName = colorName.slice(0, 50);

  const colorHex = toDbHex(b.color_hex ?? null);
  const weight = b.weight != null && b.weight !== '' ? Number(b.weight) : 1000;
  if (!Number.isFinite(weight) || weight <= 0) {
    return res.status(400).json({ message: 'weight must be a positive number' });
  }
  const spoolWeight = b.spool_weight != null && b.spool_weight !== '' ? Number(b.spool_weight) : 200;
  if (!Number.isFinite(spoolWeight) || spoolWeight <= 0 || spoolWeight > 5000) {
    return res.status(400).json({ message: 'spool_weight must be between 0.01 and 5000' });
  }
  const price = b.price != null && b.price !== '' ? Number(b.price) : 0;
  if (!Number.isFinite(price) || price < 0 || price > 9999999.99) {
    return res.status(400).json({ message: 'price must be between 0 and 9999999.99' });
  }

  let insertId = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const qrCodeId = attempt === 0
      ? await nextCode('filament_types', 'FIL-')
      : `FIL-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    try {
      const [ins] = await pool.query(
        `INSERT INTO filament_types
          (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, tare_weight_g, quantity, purchase_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [qrCodeId, brand, material, colorName, colorHex, +weight.toFixed(2), +spoolWeight.toFixed(2), +price.toFixed(2)]
      );
      insertId = ins.insertId;
      break;
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && String(e.message || '').includes('qr_code_id') && attempt < 4) {
        continue;
      }
      throw e;
    }
  }

  const { filaments } = await loadCatalog();
  const created = filaments.find(f => f.id === insertId);
  res.status(201).json(created);
}));

// ---- Vendors ----
router.get('/api/v1/vendor', wrap(async (req, res) => {
  const { vendors } = await loadCatalog();
  res.setHeader('X-Total-Count', String(vendors.length));
  res.json(vendors);
}));

router.get('/api/v1/vendor/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Vendor not found' });
  const { vendors } = await loadCatalog();
  const found = vendors.find(v => v.id === id);
  if (!found) return res.status(404).json({ message: 'Vendor not found' });
  res.json(found);
}));
