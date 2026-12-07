import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SPOOLMANDB_URL = 'https://donkie.github.io/SpoolmanDB/filaments.json';
export const DEFAULT_CACHE_FILE = path.resolve(__dirname, '../data/spoolmandb-cache.json');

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
  PVA: 1.23,
  PET: 1.38,
  PP: 0.90
};

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function defaultDensityForMaterial(material) {
  const up = String(material || '').trim().toUpperCase();
  for (const [key, val] of Object.entries(MATERIAL_DENSITY)) {
    if (up.startsWith(key) || up.includes(key)) return val;
  }
  return 1.24;
}

function normalizeHex(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(clean) || /^[0-9A-F]{8}$/.test(clean)) {
    return `#${clean}`;
  }
  return null;
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function makeBuiltinEntry(brand, material, color_name, color_hex, density, weight_g, spool_weight_g, nozzle_temp_c, bed_temp_c) {
  return {
    id: `builtin:${slugify(brand)}-${slugify(material)}-${slugify(color_name)}-${weight_g}`,
    brand,
    material,
    color_name,
    color_hex: normalizeHex(color_hex),
    density,
    weight_g,
    spool_weight_g,
    nozzle_temp_c,
    bed_temp_c,
    source: 'builtin'
  };
}

// Curated offline starter catalog (61 popular real-world filaments across 10 major brands)
export const BUILTIN_CATALOG = Object.freeze([
  // Prusament (7)
  makeBuiltinEntry('Prusament', 'PLA', 'Prusa Orange', '#FF6B00', 1.24, 1000, 201, 215, 60),
  makeBuiltinEntry('Prusament', 'PLA', 'Galaxy Black', '#28282B', 1.24, 1000, 201, 215, 60),
  makeBuiltinEntry('Prusament', 'PLA', 'Jet Black', '#1B1B1B', 1.24, 1000, 201, 215, 60),
  makeBuiltinEntry('Prusament', 'PLA', 'Vanilla White', '#F4EFE6', 1.24, 1000, 201, 215, 60),
  makeBuiltinEntry('Prusament', 'PETG', 'Prusa Orange', '#FF6A00', 1.27, 1000, 201, 250, 85),
  makeBuiltinEntry('Prusament', 'PETG', 'Jet Black', '#1A1A1A', 1.27, 1000, 201, 250, 85),
  makeBuiltinEntry('Prusament', 'ASA', 'Signal White', '#F5F5F5', 1.07, 850, 201, 260, 105),

  // Bambu Lab (7)
  makeBuiltinEntry('Bambu Lab', 'PLA Basic', 'Jade White', '#FFFFFF', 1.24, 1000, 250, 220, 55),
  makeBuiltinEntry('Bambu Lab', 'PLA Basic', 'Black', '#000000', 1.24, 1000, 250, 220, 55),
  makeBuiltinEntry('Bambu Lab', 'PLA Basic', 'Bambu Green', '#00AE42', 1.24, 1000, 250, 220, 55),
  makeBuiltinEntry('Bambu Lab', 'PLA Matte', 'Charcoal', '#1D1E20', 1.32, 1000, 250, 220, 55),
  makeBuiltinEntry('Bambu Lab', 'PLA Matte', 'Ivory White', '#F8F6F0', 1.32, 1000, 250, 220, 55),
  makeBuiltinEntry('Bambu Lab', 'PETG HF', 'Black', '#161616', 1.28, 1000, 250, 245, 70),
  makeBuiltinEntry('Bambu Lab', 'PETG HF', 'Red', '#D92626', 1.28, 1000, 250, 245, 70),

  // Inland (6)
  makeBuiltinEntry('Inland', 'PLA+', 'Black', '#181818', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Inland', 'PLA+', 'White', '#F7F7F7', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Inland', 'PLA+', 'True Red', '#C81D25', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Inland', 'PLA+', 'Peak Green', '#1F8A4C', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Inland', 'PETG+', 'Black', '#141414', 1.27, 1000, 140, 240, 80),
  makeBuiltinEntry('Inland', 'TPU', 'Black', '#1C1C1C', 1.21, 1000, 140, 225, 50),

  // Overture (6)
  makeBuiltinEntry('Overture', 'PLA Matte', 'Matte White', '#F5F5F3', 1.24, 1000, 140, 210, 60),
  makeBuiltinEntry('Overture', 'PLA Matte', 'Matte Black', '#222222', 1.24, 1000, 140, 210, 60),
  makeBuiltinEntry('Overture', 'PLA', 'Space Gray', '#6C7075', 1.24, 1000, 140, 205, 60),
  makeBuiltinEntry('Overture', 'PETG', 'Black', '#191919', 1.27, 1000, 140, 240, 80),
  makeBuiltinEntry('Overture', 'PETG', 'Transparent', '#E8EEF2', 1.27, 1000, 140, 240, 80),
  makeBuiltinEntry('Overture', 'TPU', 'High Speed Black', '#1E1E1E', 1.21, 1000, 140, 225, 50),

  // Polymaker (7)
  makeBuiltinEntry('Polymaker', 'PolyTerra PLA', 'Charcoal Black', '#262626', 1.31, 1000, 140, 205, 50),
  makeBuiltinEntry('Polymaker', 'PolyTerra PLA', 'Cotton White', '#F2F0EB', 1.31, 1000, 140, 205, 50),
  makeBuiltinEntry('Polymaker', 'PolyTerra PLA', 'Army Green', '#4B5320', 1.31, 1000, 140, 205, 50),
  makeBuiltinEntry('Polymaker', 'PolyLite PLA Pro', 'Metallic Silver', '#A5A9B0', 1.20, 1000, 140, 210, 55),
  makeBuiltinEntry('Polymaker', 'PolyLite PETG', 'Black', '#1A1A1A', 1.25, 1000, 140, 235, 75),
  makeBuiltinEntry('Polymaker', 'PolyLite ASA', 'Black', '#1B1B1B', 1.12, 1000, 140, 250, 95),
  makeBuiltinEntry('Polymaker', 'PolyFlex TPU95', 'Black', '#202020', 1.21, 750, 140, 220, 50),

  // Elegoo (6)
  makeBuiltinEntry('Elegoo', 'Rapid PLA+', 'Black', '#151515', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Elegoo', 'Rapid PLA+', 'White', '#FAFAFA', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Elegoo', 'Rapid PLA+', 'Grey', '#80848A', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Elegoo', 'PLA+', 'Blue', '#1E5AA8', 1.24, 1000, 140, 210, 60),
  makeBuiltinEntry('Elegoo', 'Rapid PETG', 'Black', '#161616', 1.27, 1000, 140, 245, 75),
  makeBuiltinEntry('Elegoo', 'Rapid PETG', 'Grey', '#7B8086', 1.27, 1000, 140, 245, 75),

  // Sunlu (6)
  makeBuiltinEntry('Sunlu', 'PLA+', 'Black', '#171717', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Sunlu', 'PLA+', 'White', '#F8F8F8', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Sunlu', 'PLA Meta', 'Grey', '#8A8E94', 1.24, 1000, 140, 195, 55),
  makeBuiltinEntry('Sunlu', 'PLA Silk', 'Gold', '#D4AF37', 1.24, 1000, 140, 215, 60),
  makeBuiltinEntry('Sunlu', 'PETG', 'Black', '#1B1B1B', 1.27, 1000, 140, 235, 75),
  makeBuiltinEntry('Sunlu', 'ABS', 'Black', '#181818', 1.04, 1000, 140, 245, 100),

  // eSUN (6)
  makeBuiltinEntry('eSUN', 'PLA+', 'Cold White', '#F4F6F8', 1.23, 1000, 210, 215, 60),
  makeBuiltinEntry('eSUN', 'PLA+', 'Black', '#141414', 1.23, 1000, 210, 215, 60),
  makeBuiltinEntry('eSUN', 'PLA+', 'Fire Engine Red', '#C62828', 1.23, 1000, 210, 215, 60),
  makeBuiltinEntry('eSUN', 'PLA+', 'Peak Green', '#2E7D32', 1.23, 1000, 210, 215, 60),
  makeBuiltinEntry('eSUN', 'PETG', 'Solid Black', '#181818', 1.27, 1000, 210, 240, 80),
  makeBuiltinEntry('eSUN', 'ABS+', 'Black', '#1A1A1A', 1.06, 1000, 210, 250, 100),

  // Hatchbox (5)
  makeBuiltinEntry('Hatchbox', 'PLA', 'True Black', '#1C1C1C', 1.24, 1000, 225, 205, 60),
  makeBuiltinEntry('Hatchbox', 'PLA', 'True White', '#F5F5F5', 1.24, 1000, 225, 205, 60),
  makeBuiltinEntry('Hatchbox', 'PLA', 'True Orange', '#FF6600', 1.24, 1000, 225, 205, 60),
  makeBuiltinEntry('Hatchbox', 'PLA Wood', 'Wood', '#B08968', 1.20, 1000, 225, 200, 55),
  makeBuiltinEntry('Hatchbox', 'PETG', 'Black', '#191919', 1.27, 1000, 225, 240, 80),

  // Proto-Pasta (5)
  makeBuiltinEntry('Proto-Pasta', 'HTPLA-CF', 'Carbon Fiber Black', '#202224', 1.30, 500, 140, 220, 60),
  makeBuiltinEntry('Proto-Pasta', 'HTPLA', 'Empire Strikes Metallic Black', '#2D3035', 1.24, 500, 140, 215, 60),
  makeBuiltinEntry('Proto-Pasta', 'HTPLA', 'Candy Apple Metallic Red', '#9E1B24', 1.24, 500, 140, 215, 60),
  makeBuiltinEntry('Proto-Pasta', 'HTPLA Matte', 'Still Colorful Matte Fiber Black', '#262626', 1.25, 500, 140, 215, 60),
  makeBuiltinEntry('Proto-Pasta', 'Conductive PLA', 'Black', '#191919', 1.15, 500, 140, 220, 55)
]);

function midpointFromRange(range) {
  if (!Array.isArray(range) || range.length === 0) return null;
  const first = num(range[0]);
  const last = num(range[range.length - 1]);
  if (first == null && last == null) return null;
  if (first != null && last != null) return Math.round((first + last) / 2);
  return Math.round(first ?? last);
}

/**
 * Normalizes a raw SpoolmanDB filament record into SpoolCentral's unified catalog entry schema.
 */
export function normalizeSpoolmanDbEntry(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const brand = String(raw.manufacturer || raw.brand || raw.vendor?.name || '').trim();
  const material = String(raw.material || '').trim();
  const colorName = String(raw.name || raw.color_name || '').trim();
  if (!brand && !material && !colorName) return null;

  const finalBrand = brand || 'Generic';
  const finalMaterial = material || 'PLA';
  const finalColorName = colorName || finalMaterial;

  const rawHex = raw.color_hex
    ?? (Array.isArray(raw.color_hexes) && raw.color_hexes.length > 0 ? raw.color_hexes[0] : null);
  const density = num(raw.density) ?? defaultDensityForMaterial(finalMaterial);
  const weightG = num(raw.weight ?? raw.weight_g) ?? 1000;
  const spoolWeightG = num(raw.spool_weight ?? raw.spool_weight_g);
  const nozzleTempC = num(raw.extruder_temp ?? raw.nozzle_temp_c ?? raw.settings_extruder_temp)
    ?? midpointFromRange(raw.extruder_temp_range);
  const bedTempC = num(raw.bed_temp ?? raw.bed_temp_c ?? raw.settings_bed_temp)
    ?? midpointFromRange(raw.bed_temp_range);

  const id = String(
    raw.id || `spoolmandb:${slugify(finalBrand)}-${slugify(finalMaterial)}-${slugify(finalColorName)}-${weightG}-${index}`
  ).trim();

  return {
    id,
    brand: finalBrand,
    material: finalMaterial,
    color_name: finalColorName,
    color_hex: normalizeHex(rawHex),
    density: +density.toFixed(3),
    weight_g: +weightG.toFixed(2),
    spool_weight_g: spoolWeightG != null && spoolWeightG > 0 ? +spoolWeightG.toFixed(2) : null,
    nozzle_temp_c: nozzleTempC != null ? Math.round(nozzleTempC) : null,
    bed_temp_c: bedTempC != null ? Math.round(bedTempC) : null,
    source: 'spoolmandb'
  };
}

let activeCatalogState = null;

function loadCacheFromDisk(cacheFile = DEFAULT_CACHE_FILE) {
  try {
    if (!cacheFile || !fs.existsSync(cacheFile)) return null;
    const rawText = fs.readFileSync(cacheFile, 'utf8');
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : null);
    if (!list || list.length === 0) return null;

    const normalized = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item && item.source === 'spoolmandb' && item.brand && item.material && 'color_name' in item) {
        normalized.push(item);
      } else {
        const entry = normalizeSpoolmanDbEntry(item, i);
        if (entry) normalized.push(entry);
      }
    }
    if (normalized.length === 0) return null;

    return {
      source: 'spoolmandb',
      last_synced_at: parsed?.last_synced_at || fs.statSync(cacheFile).mtime.toISOString(),
      entries: normalized,
      cache_file: cacheFile
    };
  } catch {
    return null;
  }
}

function resolveCatalogState(cacheFile) {
  if (cacheFile) {
    if (activeCatalogState && activeCatalogState.cache_file === cacheFile) {
      return activeCatalogState;
    }
    const disk = loadCacheFromDisk(cacheFile);
    if (disk) return disk;
    return {
      source: 'builtin',
      last_synced_at: null,
      entries: BUILTIN_CATALOG,
      cache_file: cacheFile
    };
  }

  if (activeCatalogState) return activeCatalogState;

  const disk = loadCacheFromDisk(DEFAULT_CACHE_FILE);
  if (disk) {
    activeCatalogState = disk;
    return activeCatalogState;
  }

  return {
    source: 'builtin',
    last_synced_at: null,
    entries: BUILTIN_CATALOG,
    cache_file: DEFAULT_CACHE_FILE
  };
}

export function resetCatalogCache() {
  activeCatalogState = null;
}

export function getCatalogStatus({ cacheFile } = {}) {
  const state = resolveCatalogState(cacheFile);
  return {
    total_entries: state.entries.length,
    total: state.entries.length,
    source: state.source,
    last_synced_at: state.last_synced_at,
    builtin_count: BUILTIN_CATALOG.length
  };
}

function scoreEntry(entry, tokens, brandQ, materialQ) {
  let score = 0;
  const brand = entry.brand.toLowerCase();
  const material = entry.material.toLowerCase();
  const color = entry.color_name.toLowerCase();

  if (brandQ && brand === brandQ) score += 20;
  if (materialQ && material === materialQ) score += 15;

  for (const tok of tokens) {
    if (brand === tok) score += 30;
    else if (brand.startsWith(tok)) score += 18;
    else if (brand.includes(tok)) score += 8;

    if (material === tok) score += 25;
    else if (material.startsWith(tok)) score += 15;
    else if (material.includes(tok)) score += 8;

    if (color === tok) score += 28;
    else if (color.startsWith(tok)) score += 16;
    else if (color.includes(tok)) score += 8;
  }
  return score;
}

export function searchCatalog({ q = '', brand = '', material = '', limit = 20, cacheFile } = {}) {
  const state = resolveCatalogState(cacheFile);
  const brandFilter = String(brand || '').trim().toLowerCase();
  const materialFilter = String(material || '').trim().toLowerCase();
  const queryStr = String(q || '').trim().toLowerCase();
  const tokens = queryStr ? queryStr.split(/\s+/).filter(Boolean) : [];
  const parsedLimit = Number.parseInt(limit, 10);
  const clampedLimit = Number.isInteger(parsedLimit) && parsedLimit > 0
    ? Math.min(parsedLimit, 100)
    : 20;

  const matched = [];
  for (const entry of state.entries) {
    if (brandFilter && !entry.brand.toLowerCase().includes(brandFilter)) continue;
    if (materialFilter && !entry.material.toLowerCase().includes(materialFilter)) continue;
    if (tokens.length > 0) {
      const haystack = `${entry.brand} ${entry.material} ${entry.color_name} ${entry.id}`.toLowerCase();
      let allMatch = true;
      for (const tok of tokens) {
        if (!haystack.includes(tok)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }
    matched.push({
      entry,
      score: scoreEntry(entry, tokens, brandFilter, materialFilter)
    });
  }

  if (tokens.length > 0 || brandFilter || materialFilter) {
    matched.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return `${a.entry.brand} ${a.entry.material} ${a.entry.color_name}`
        .localeCompare(`${b.entry.brand} ${b.entry.material} ${b.entry.color_name}`);
    });
  }

  const results = matched.slice(0, clampedLimit).map(m => m.entry);
  return {
    total: matched.length,
    returned: results.length,
    source: state.source,
    last_synced_at: state.last_synced_at,
    results
  };
}

/**
 * Fetches live SpoolmanDB filaments.json, normalizes all entries, writes them to disk cache,
 * and activates them in memory.
 */
export async function refreshSpoolmanDb({
  fetchImpl = globalThis.fetch,
  cacheFile = DEFAULT_CACHE_FILE,
  url = SPOOLMANDB_URL
} = {}) {
  if (typeof fetchImpl !== 'function') {
    const err = new Error('Fetch implementation is not available');
    err.status = 500;
    throw err;
  }

  let res;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'SpoolCentral-Catalog/1.0' }
    });
  } catch (e) {
    const err = new Error(`Failed to fetch SpoolmanDB: ${e.message}`);
    err.status = 502;
    throw err;
  }

  if (!res || !res.ok) {
    const err = new Error(`SpoolmanDB request failed with HTTP ${res?.status ?? 'unknown'}`);
    err.status = 502;
    throw err;
  }

  let payload;
  try {
    payload = await res.json();
  } catch (e) {
    const err = new Error(`Invalid JSON from SpoolmanDB: ${e.message}`);
    err.status = 502;
    throw err;
  }

  const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.filaments) ? payload.filaments : null);
  if (!rawList) {
    const err = new Error('Unexpected SpoolmanDB payload format (expected array of filaments)');
    err.status = 502;
    throw err;
  }

  const entries = [];
  for (let i = 0; i < rawList.length; i++) {
    const normalized = normalizeSpoolmanDbEntry(rawList[i], i);
    if (normalized) entries.push(normalized);
  }

  if (entries.length === 0) {
    const err = new Error('SpoolmanDB returned zero valid filament entries');
    err.status = 502;
    throw err;
  }

  const syncedAt = new Date().toISOString();
  const cachePayload = {
    source: 'spoolmandb',
    url,
    last_synced_at: syncedAt,
    count: entries.length,
    entries
  };

  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(cachePayload, null, 2), 'utf8');

  activeCatalogState = {
    source: 'spoolmandb',
    last_synced_at: syncedAt,
    entries,
    cache_file: cacheFile
  };

  return getCatalogStatus({ cacheFile });
}

export function createCatalogRouter({ fetchImpl, cacheFile } = {}) {
  const r = express.Router();
  const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => {
    if (!e.status) console.error('[catalog]', e);
    res.status(e.status || 500).json({ error: e.message });
  });

  r.get('/api/catalog/search', wrap((req, res) => {
    const { q, brand, material, limit } = req.query;
    const out = searchCatalog({ q, brand, material, limit, cacheFile });
    res.json(out);
  }));

  r.get('/api/catalog/status', wrap((req, res) => {
    res.json(getCatalogStatus({ cacheFile }));
  }));

  r.post('/api/catalog/refresh', wrap(async (req, res) => {
    const status = await refreshSpoolmanDb({ fetchImpl, cacheFile });
    res.json(status);
  }));

  return r;
}

export const router = createCatalogRouter();
