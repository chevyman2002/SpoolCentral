import express from 'express';
import { pool } from './db.js';
import { resolveEffectiveTare } from './tare.js';
import { resolveEffectiveMaxRh } from './nodes.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[spoolman]', e);
  res.status(e.status || 500).json({ error: e.message });
});

// Standard filament densities (g/cm^3) for Spoolman length calculations (1.75 mm diameter)
const MATERIAL_DENSITY = {
  PLA: 1.24,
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

function densityForMaterial(material) {
  const up = String(material || '').trim().toUpperCase();
  for (const [key, val] of Object.entries(MATERIAL_DENSITY)) {
    if (up.startsWith(key)) return val;
  }
  return 1.24;
}

function gramsToLengthMm(grams, density, diameterMm = 1.75) {
  const g = Number(grams);
  if (!Number.isFinite(g) || g <= 0) return 0;
  const radiusMm = diameterMm / 2;
  const areaMm2 = Math.PI * radiusMm * radiusMm;
  // volume (cm^3) = g / density; 1 cm^3 = 1000 mm^3
  const lengthMm = ((g / density) * 1000) / areaMm2;
  return +lengthMm.toFixed(1);
}

function toSpoolmanHex(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(clean) ? clean : null;
}

function isoDate(val) {
  if (!val) return new Date(0).toISOString();
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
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
  LEFT JOIN pods p ON p.current_nfc_uid = s.nfc_uid AND s.nfc_uid IS NOT NULL AND s.status NOT IN ('archived', 'shelved', 'empty')
  LEFT JOIN spool_tare_profiles ptp ON ptp.id = p.tare_profile_id
  LEFT JOIN printer_slots aps ON aps.assigned_spool_id = s.id
  ORDER BY s.id ASC
`;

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
      filament = {
        id: syntheticId,
        registered: isoDate(s.created_at),
        name: `${s.color_name} ${s.material}`.trim(),
        vendor,
        material: s.material,
        price: Number(s.purchase_cost || 0) || null,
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

    // Live physical scale weight from active drybox pod takes precedence over stored remaining_weight_g
    const hasLivePodScale = Boolean(s.pod_id && s.pod_gross_g != null && s.pod_status !== 'swap_pending');
    const remainingWeight = hasLivePodScale
      ? Math.max(0, +(Number(s.pod_gross_g) - effectiveTare).toFixed(2))
      : Math.max(0, +(Number(s.remaining_weight_g || 0)).toFixed(2));
    const initialWeight = Math.max(remainingWeight, Number(s.initial_weight_g || 1000));
    const usedWeight = Math.max(0, +(initialWeight - remainingWeight).toFixed(2));
    const density = filament.density;

    const location = s.bay_name
      || (s.loaded_printer ? `${s.loaded_printer} slot ${s.loaded_slot || 1}` : null)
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
      extra.spoolcentral_live_scale = JSON.stringify(hasLivePodScale);
      if (s.pod_humidity_pct != null) extra.spoolcentral_humidity_pct = JSON.stringify(Number(s.pod_humidity_pct));
      extra.spoolcentral_max_rh_threshold = JSON.stringify(rhCfg.effective_max_rh_threshold);
      extra.spoolcentral_env_status = JSON.stringify(envStatus);
    }

    spools.push({
      id: Number(s.id),
      registered: isoDate(s.created_at),
      first_used: s.status === 'unopened' ? null : isoDate(s.created_at),
      last_used: s.pod_last_seen ? isoDate(s.pod_last_seen) : (s.updated_at ? isoDate(s.updated_at) : null),
      filament,
      price: Number(s.purchase_cost || 0) || null,
      remaining_weight: remainingWeight,
      initial_weight: initialWeight,
      spool_weight: effectiveTare,
      used_weight: usedWeight,
      remaining_length: gramsToLengthMm(remainingWeight, density),
      used_length: gramsToLengthMm(usedWeight, density),
      location,
      lot_nr: s.qr_code_id || null,
      comment: s.pod_id ? `Live drybox weight from ${s.bay_name || s.pod_id}` : null,
      archived: ['archived', 'empty', 'depleted'].includes(s.status),
      extra
    });
  }

  return {
    vendors: [...vendorByKey.values()],
    filaments: [...filamentById.values()].sort((a, b) => a.id - b.id),
    spools
  };
}

async function loadCatalog() {
  const [[spoolRows], [typeRows]] = await Promise.all([
    pool.query(LIVE_SPOOLS_SQL),
    pool.query('SELECT * FROM filament_types ORDER BY id ASC')
  ]);
  return buildSpoolmanCatalog(spoolRows, typeRows);
}

// Handshake endpoints expected by Moonraker / Mainsail / Fluidd / OctoPrint Spoolman integrations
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

// Read-only Spoolman-compatible spool endpoints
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

// Read-only Spoolman-compatible filament endpoints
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

router.get('/api/v1/vendor', wrap(async (req, res) => {
  const { vendors } = await loadCatalog();
  res.setHeader('X-Total-Count', String(vendors.length));
  res.json(vendors);
}));
