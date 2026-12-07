import express from 'express';
import { pool } from './db.js';
import { computeCostPerGram, toCsv } from './analytics.js';

export const router = express.Router();

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[quotes]', e);
  res.status(e.status || 500).json({ error: e.message });
});

const httpError = (status, message) => Object.assign(new Error(message), { status });

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));
const round2 = v => +Number(v || 0).toFixed(2);
const round4 = v => +Number(v || 0).toFixed(4);
const round6 = v => +Number(v || 0).toFixed(6);

const isBlank = v => v === undefined || v === null || v === '';

function numOrDefault(v, fallback) {
  if (isBlank(v)) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseOptionalNumber(v, fieldName, { min = 0, max = 1e9 } = {}) {
  if (isBlank(v)) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw httpError(400, `${fieldName} must be a number between ${min} and ${max}`);
  }
  return n;
}

function parseOptionalPositiveInt(v, fieldName) {
  if (isBlank(v)) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) {
    throw httpError(400, `${fieldName} must be a positive integer`);
  }
  return n;
}

// ============================================================================
// Additive Schema Migration (MariaDB + SQLite compatible)
// ============================================================================
export async function migrateQuotes() {
  await pool.query(`CREATE TABLE IF NOT EXISTS quote_presets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    sku VARCHAR(64) NULL,
    spool_id INT NULL,
    batch_id INT NULL,
    channel VARCHAR(24) NOT NULL DEFAULT 'direct',
    grams_used DECIMAL(8,2) NOT NULL DEFAULT 0.00,
    cost_per_gram DECIMAL(10,6) NOT NULL DEFAULT 0.025000,
    waste_pct DECIMAL(5,2) NOT NULL DEFAULT 10.00,
    print_hours DECIMAL(7,2) NOT NULL DEFAULT 1.00,
    machine_hourly_rate DECIMAL(8,2) NOT NULL DEFAULT 1.50,
    printer_watts DECIMAL(7,2) NOT NULL DEFAULT 120.00,
    kwh_rate DECIMAL(7,4) NOT NULL DEFAULT 0.1500,
    labor_minutes DECIMAL(7,2) NOT NULL DEFAULT 10.00,
    labor_hourly_rate DECIMAL(8,2) NOT NULL DEFAULT 20.00,
    packaging_cost DECIMAL(8,2) NOT NULL DEFAULT 1.25,
    shipping_cost DECIMAL(8,2) NOT NULL DEFAULT 0.00,
    target_margin_pct DECIMAL(5,2) NOT NULL DEFAULT 50.00,
    custom_fee_pct DECIMAL(5,2) NULL,
    custom_fee_fixed DECIMAL(7,2) NULL,
    total_cogs DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    recommended_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    net_profit DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    notes VARCHAR(500) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_qp_sku (sku),
    INDEX idx_qp_created (created_at),
    CONSTRAINT fk_qp_spool FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE SET NULL,
    CONSTRAINT fk_qp_batch FOREIGN KEY (batch_id) REFERENCES production_batches(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
}

// ============================================================================
// Marketplace Channel Presets & Pure Quote / COGS Engine
// ============================================================================
export const MARKETPLACE_CHANNELS = Object.freeze({
  direct: Object.freeze({ id: 'direct', label: 'Direct / Local Cash', fee_pct: 0, fee_fixed: 0 }),
  square: Object.freeze({ id: 'square', label: 'Square POS (In-Person)', fee_pct: 2.6, fee_fixed: 0.10 }),
  shopify: Object.freeze({ id: 'shopify', label: 'Shopify Basic', fee_pct: 2.9, fee_fixed: 0.30 }),
  etsy: Object.freeze({ id: 'etsy', label: 'Etsy (Listing + Trans + Pay)', fee_pct: 9.5, fee_fixed: 0.45 }),
  custom: Object.freeze({ id: 'custom', label: 'Custom Marketplace', fee_pct: 0, fee_fixed: 0 })
});

const COMPARISON_CHANNEL_IDS = ['direct', 'square', 'shopify', 'etsy'];

export const QUOTE_DEFAULTS = Object.freeze({
  channel: 'direct',
  grams_used: 0,
  cost_per_gram: 0.025,
  waste_pct: 10,
  print_hours: 1,
  machine_hourly_rate: 1.5,
  printer_watts: 120,
  kwh_rate: 0.15,
  labor_minutes: 10,
  labor_hourly_rate: 20,
  packaging_cost: 1.25,
  shipping_cost: 0,
  target_margin_pct: 50,
  custom_fee_pct: null,
  custom_fee_fixed: null
});

function computeChannelPricing(totalCogs, targetMarginPct, feePct, feeFixed) {
  const safeFeePct = clamp(numOrDefault(feePct, 0), 0, 99);
  const safeFeeFixed = Math.max(0, numOrDefault(feeFixed, 0));
  const clampedMarginPct = clamp(numOrDefault(targetMarginPct, QUOTE_DEFAULTS.target_margin_pct), 0, 95);

  const f = safeFeePct / 100;
  const m = clampedMarginPct / 100;
  const rawDenom = 1 - f - m;
  const denom = Math.max(0.01, rawDenom);
  const marginClamped = rawDenom < 0.01 || clampedMarginPct !== numOrDefault(targetMarginPct, QUOTE_DEFAULTS.target_margin_pct);

  const recommendedPrice = (totalCogs + safeFeeFixed) / denom;
  const breakEvenPrice = (totalCogs + safeFeeFixed) / Math.max(0.01, 1 - f);
  const marketplaceFees = recommendedPrice * f + safeFeeFixed;
  const netProfit = recommendedPrice - marketplaceFees - totalCogs;
  const actualMarginPct = recommendedPrice > 0 ? (netProfit / recommendedPrice) * 100 : 0;

  return {
    fee_pct: round2(safeFeePct),
    fee_fixed: round2(safeFeeFixed),
    target_margin_pct: round2(clampedMarginPct),
    break_even_price: round2(breakEvenPrice),
    recommended_price: round2(recommendedPrice),
    marketplace_fees: round2(marketplaceFees),
    net_profit: round2(netProfit),
    actual_margin_pct: round2(actualMarginPct),
    margin_clamped: marginClamped
  };
}

/**
 * Pure print-farm COGS & target-margin pricing calculator.
 */
export function calculateQuote(input = {}) {
  const rawChannel = String(input?.channel || QUOTE_DEFAULTS.channel).trim().toLowerCase();
  const channelPreset = MARKETPLACE_CHANNELS[rawChannel] || MARKETPLACE_CHANNELS.direct;

  const gramsUsed = Math.max(0, numOrDefault(input?.grams_used, QUOTE_DEFAULTS.grams_used));
  const costPerGram = Math.max(0, numOrDefault(input?.cost_per_gram, QUOTE_DEFAULTS.cost_per_gram));
  const wastePct = Math.max(0, numOrDefault(input?.waste_pct, QUOTE_DEFAULTS.waste_pct));
  const printHours = Math.max(0, numOrDefault(input?.print_hours, QUOTE_DEFAULTS.print_hours));
  const machineHourlyRate = Math.max(0, numOrDefault(input?.machine_hourly_rate, QUOTE_DEFAULTS.machine_hourly_rate));
  const printerWatts = Math.max(0, numOrDefault(input?.printer_watts, QUOTE_DEFAULTS.printer_watts));
  const kwhRate = Math.max(0, numOrDefault(input?.kwh_rate, QUOTE_DEFAULTS.kwh_rate));
  const laborMinutes = Math.max(0, numOrDefault(input?.labor_minutes, QUOTE_DEFAULTS.labor_minutes));
  const laborHourlyRate = Math.max(0, numOrDefault(input?.labor_hourly_rate, QUOTE_DEFAULTS.labor_hourly_rate));
  const packagingCost = Math.max(0, numOrDefault(input?.packaging_cost, QUOTE_DEFAULTS.packaging_cost));
  const shippingCost = Math.max(0, numOrDefault(input?.shipping_cost, QUOTE_DEFAULTS.shipping_cost));
  const targetMarginPct = numOrDefault(input?.target_margin_pct, QUOTE_DEFAULTS.target_margin_pct);

  const feePct = channelPreset.id === 'custom'
    ? clamp(numOrDefault(input?.custom_fee_pct ?? input?.fee_pct, 0), 0, 99)
    : channelPreset.fee_pct;
  const feeFixed = channelPreset.id === 'custom'
    ? Math.max(0, numOrDefault(input?.custom_fee_fixed ?? input?.fee_fixed, 0))
    : channelPreset.fee_fixed;

  const materialCost = gramsUsed * costPerGram;
  const wasteCost = materialCost * (wastePct / 100);
  const machineCost = printHours * machineHourlyRate;
  const electricityCost = (printerWatts / 1000) * printHours * kwhRate;
  const laborCost = (laborMinutes / 60) * laborHourlyRate;
  const totalCogs = materialCost + wasteCost + machineCost + electricityCost + laborCost + packagingCost + shippingCost;

  const primary = computeChannelPricing(totalCogs, targetMarginPct, feePct, feeFixed);

  const channelsComparison = COMPARISON_CHANNEL_IDS.map(chId => {
    const ch = MARKETPLACE_CHANNELS[chId];
    const pricing = computeChannelPricing(totalCogs, targetMarginPct, ch.fee_pct, ch.fee_fixed);
    return {
      channel: ch.id,
      label: ch.label,
      fee_pct: pricing.fee_pct,
      fee_fixed: pricing.fee_fixed,
      break_even_price: pricing.break_even_price,
      recommended_price: pricing.recommended_price,
      marketplace_fees: pricing.marketplace_fees,
      net_profit: pricing.net_profit,
      actual_margin_pct: pricing.actual_margin_pct
    };
  });

  return {
    channel: channelPreset.id,
    channel_label: channelPreset.label,
    fee_pct: primary.fee_pct,
    fee_fixed: primary.fee_fixed,
    material_cost: round4(materialCost),
    waste_cost: round4(wasteCost),
    machine_cost: round4(machineCost),
    electricity_cost: round4(electricityCost),
    labor_cost: round4(laborCost),
    packaging_cost: round4(packagingCost),
    shipping_cost: round4(shippingCost),
    total_cogs: round4(totalCogs),
    target_margin_pct: primary.target_margin_pct,
    break_even_price: primary.break_even_price,
    recommended_price: primary.recommended_price,
    marketplace_fees: primary.marketplace_fees,
    net_profit: primary.net_profit,
    actual_margin_pct: primary.actual_margin_pct,
    margin_clamped: primary.margin_clamped,
    channels_comparison: channelsComparison
  };
}

// ============================================================================
// Context Resolution & Row Hydration Helpers
// ============================================================================
function buildSpoolLabel(row) {
  if (!row) return null;
  const parts = [row.brand, row.material, row.color_name].filter(Boolean);
  if (parts.length) return parts.join(' ');
  return row.qr_code_id || (row.id ? `Spool #${row.id}` : null);
}

function resolveSpoolCostPerGram(spool) {
  if (!spool) return null;
  if (spool.cost_per_gram != null && Number(spool.cost_per_gram) > 0) {
    return round6(Number(spool.cost_per_gram));
  }
  const purchasePrice = spool.purchase_price != null && Number(spool.purchase_price) > 0
    ? Number(spool.purchase_price)
    : Number(spool.purchase_cost || 0);
  const initialWeight = Number(spool.initial_weight_g || 1000);
  const cpg = computeCostPerGram(purchasePrice, initialWeight);
  return cpg > 0 ? round6(cpg) : null;
}

async function resolveQuoteRequest(body = {}) {
  const rawChannel = isBlank(body.channel) ? QUOTE_DEFAULTS.channel : String(body.channel).trim().toLowerCase();
  if (!MARKETPLACE_CHANNELS[rawChannel]) {
    throw httpError(400, `channel must be one of: ${Object.keys(MARKETPLACE_CHANNELS).join(', ')}`);
  }

  const spoolId = parseOptionalPositiveInt(body.spool_id, 'spool_id');
  const batchId = parseOptionalPositiveInt(body.batch_id, 'batch_id');

  const explicitGrams = parseOptionalNumber(body.grams_used, 'grams_used', { min: 0, max: 999999.99 });
  const explicitCpg = parseOptionalNumber(body.cost_per_gram, 'cost_per_gram', { min: 0, max: 9999 });
  const wastePct = parseOptionalNumber(body.waste_pct, 'waste_pct', { min: 0, max: 500 }) ?? QUOTE_DEFAULTS.waste_pct;
  const printHours = parseOptionalNumber(body.print_hours, 'print_hours', { min: 0, max: 99999.99 }) ?? QUOTE_DEFAULTS.print_hours;
  const machineHourlyRate = parseOptionalNumber(body.machine_hourly_rate, 'machine_hourly_rate', { min: 0, max: 999999.99 }) ?? QUOTE_DEFAULTS.machine_hourly_rate;
  const printerWatts = parseOptionalNumber(body.printer_watts, 'printer_watts', { min: 0, max: 99999.99 }) ?? QUOTE_DEFAULTS.printer_watts;
  const kwhRate = parseOptionalNumber(body.kwh_rate, 'kwh_rate', { min: 0, max: 999.9999 }) ?? QUOTE_DEFAULTS.kwh_rate;
  const laborMinutes = parseOptionalNumber(body.labor_minutes, 'labor_minutes', { min: 0, max: 99999.99 }) ?? QUOTE_DEFAULTS.labor_minutes;
  const laborHourlyRate = parseOptionalNumber(body.labor_hourly_rate, 'labor_hourly_rate', { min: 0, max: 999999.99 }) ?? QUOTE_DEFAULTS.labor_hourly_rate;
  const packagingCost = parseOptionalNumber(body.packaging_cost, 'packaging_cost', { min: 0, max: 999999.99 }) ?? QUOTE_DEFAULTS.packaging_cost;
  const shippingCost = parseOptionalNumber(body.shipping_cost, 'shipping_cost', { min: 0, max: 999999.99 }) ?? QUOTE_DEFAULTS.shipping_cost;
  const targetMarginPct = parseOptionalNumber(body.target_margin_pct, 'target_margin_pct', { min: 0, max: 95 }) ?? QUOTE_DEFAULTS.target_margin_pct;

  const customFeePctRaw = parseOptionalNumber(body.custom_fee_pct, 'custom_fee_pct', { min: 0, max: 99 });
  const customFeeFixedRaw = parseOptionalNumber(body.custom_fee_fixed, 'custom_fee_fixed', { min: 0, max: 99999.99 });

  let spoolLabel = null;
  let spoolCpg = null;
  if (spoolId !== null) {
    const [[spool]] = await pool.query(
      `SELECT id, qr_code_id, brand, material, color_name,
              cost_per_gram, purchase_price, purchase_cost, initial_weight_g
       FROM spools
       WHERE id = ?`,
      [spoolId]
    );
    if (!spool) throw httpError(404, 'Spool not found');
    spoolLabel = buildSpoolLabel(spool);
    spoolCpg = resolveSpoolCostPerGram(spool);
  }

  let batchName = null;
  let batchGrams = null;
  let batchCpg = null;
  if (batchId !== null) {
    const [[batch]] = await pool.query(
      `SELECT id, name, total_grams_used, estimated_material_cost
       FROM production_batches
       WHERE id = ?`,
      [batchId]
    );
    if (!batch) throw httpError(404, 'Production batch not found');
    batchName = batch.name;
    batchGrams = Number(batch.total_grams_used || 0);
    const estCost = Number(batch.estimated_material_cost || 0);
    if (batchGrams > 0 && estCost > 0) {
      batchCpg = round6(estCost / batchGrams);
    }
  }

  const gramsUsed = explicitGrams !== undefined
    ? explicitGrams
    : (batchGrams !== null ? batchGrams : QUOTE_DEFAULTS.grams_used);

  const costPerGram = explicitCpg !== undefined
    ? explicitCpg
    : (spoolCpg !== null ? spoolCpg : (batchCpg !== null ? batchCpg : QUOTE_DEFAULTS.cost_per_gram));

  const customFeePct = rawChannel === 'custom'
    ? (customFeePctRaw ?? 0)
    : (customFeePctRaw ?? null);
  const customFeeFixed = rawChannel === 'custom'
    ? (customFeeFixedRaw ?? 0)
    : (customFeeFixedRaw ?? null);

  const inputs = {
    spool_id: spoolId,
    batch_id: batchId,
    channel: rawChannel,
    grams_used: round2(gramsUsed),
    cost_per_gram: round6(costPerGram),
    waste_pct: round2(wastePct),
    print_hours: round2(printHours),
    machine_hourly_rate: round2(machineHourlyRate),
    printer_watts: round2(printerWatts),
    kwh_rate: round4(kwhRate),
    labor_minutes: round2(laborMinutes),
    labor_hourly_rate: round2(laborHourlyRate),
    packaging_cost: round2(packagingCost),
    shipping_cost: round2(shippingCost),
    target_margin_pct: round2(targetMarginPct),
    custom_fee_pct: customFeePct !== null ? round2(customFeePct) : null,
    custom_fee_fixed: customFeeFixed !== null ? round2(customFeeFixed) : null
  };

  const quote = calculateQuote(inputs);

  return {
    inputs,
    quote,
    spool_label: spoolLabel,
    batch_name: batchName
  };
}

function formatPresetRow(row) {
  if (!row) return null;
  const spoolLabel = row.spool_id
    ? buildSpoolLabel({
        id: row.spool_id,
        qr_code_id: row.spool_qr_code_id,
        brand: row.spool_brand,
        material: row.spool_material,
        color_name: row.spool_color_name
      })
    : null;

  const base = {
    id: Number(row.id),
    name: row.name,
    sku: row.sku ?? null,
    spool_id: row.spool_id != null ? Number(row.spool_id) : null,
    batch_id: row.batch_id != null ? Number(row.batch_id) : null,
    spool_label: spoolLabel,
    batch_name: row.batch_name ?? null,
    channel: row.channel,
    grams_used: round2(row.grams_used),
    cost_per_gram: round6(row.cost_per_gram),
    waste_pct: round2(row.waste_pct),
    print_hours: round2(row.print_hours),
    machine_hourly_rate: round2(row.machine_hourly_rate),
    printer_watts: round2(row.printer_watts),
    kwh_rate: round4(row.kwh_rate),
    labor_minutes: round2(row.labor_minutes),
    labor_hourly_rate: round2(row.labor_hourly_rate),
    packaging_cost: round2(row.packaging_cost),
    shipping_cost: round2(row.shipping_cost),
    target_margin_pct: round2(row.target_margin_pct),
    custom_fee_pct: row.custom_fee_pct != null ? round2(row.custom_fee_pct) : null,
    custom_fee_fixed: row.custom_fee_fixed != null ? round2(row.custom_fee_fixed) : null,
    total_cogs: round4(row.total_cogs),
    recommended_price: round2(row.recommended_price),
    net_profit: round2(row.net_profit),
    notes: row.notes ?? null,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };

  return {
    ...base,
    quote: calculateQuote(base)
  };
}

const SELECT_PRESETS_SQL = `
  SELECT q.*,
         s.qr_code_id AS spool_qr_code_id,
         s.brand AS spool_brand,
         s.material AS spool_material,
         s.color_name AS spool_color_name,
         b.name AS batch_name
  FROM quote_presets q
  LEFT JOIN spools s ON s.id = q.spool_id
  LEFT JOIN production_batches b ON b.id = q.batch_id
`;

// ============================================================================
// Express Routes
// ============================================================================

// GET /api/quotes/channels — marketplace channel presets
router.get('/api/quotes/channels', (req, res) => {
  res.json(MARKETPLACE_CHANNELS);
});

// POST /api/quotes/calculate — calculate COGS, margin price, break-even, and channel comparison
router.post('/api/quotes/calculate', wrap(async (req, res) => {
  const result = await resolveQuoteRequest(req.body || {});
  res.json(result);
}));

// GET /api/quotes/export.csv — RFC-4180 CSV export of all saved quote presets
router.get('/api/quotes/export.csv', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `${SELECT_PRESETS_SQL}
     ORDER BY q.created_at DESC, q.id DESC`
  );

  const headers = [
    'id', 'name', 'sku', 'channel', 'spool_id', 'spool_label', 'batch_id', 'batch_name',
    'grams_used', 'cost_per_gram', 'waste_pct', 'print_hours', 'machine_hourly_rate',
    'printer_watts', 'kwh_rate', 'labor_minutes', 'labor_hourly_rate',
    'packaging_cost', 'shipping_cost', 'target_margin_pct',
    'custom_fee_pct', 'custom_fee_fixed',
    'total_cogs', 'recommended_price', 'net_profit', 'notes', 'created_at'
  ];

  const csvRows = rows.map(raw => {
    const r = formatPresetRow(raw);
    return [
      r.id, r.name, r.sku, r.channel, r.spool_id, r.spool_label, r.batch_id, r.batch_name,
      r.grams_used, r.cost_per_gram, r.waste_pct, r.print_hours, r.machine_hourly_rate,
      r.printer_watts, r.kwh_rate, r.labor_minutes, r.labor_hourly_rate,
      r.packaging_cost, r.shipping_cost, r.target_margin_pct,
      r.custom_fee_pct, r.custom_fee_fixed,
      r.total_cogs, r.recommended_price, r.net_profit, r.notes, r.created_at
    ];
  });

  const csv = toCsv(headers, csvRows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="spoolcentral-quotes.csv"');
  res.send(csv);
}));

// GET /api/quotes — list saved quote presets ordered by created_at DESC
router.get('/api/quotes', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `${SELECT_PRESETS_SQL}
     ORDER BY q.created_at DESC, q.id DESC`
  );
  res.json(rows.map(formatPresetRow));
}));

// POST /api/quotes — validate, calculate, and save a quote preset
router.post('/api/quotes', wrap(async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (!name) throw httpError(400, 'Quote name is required');
  if (name.length > 120) throw httpError(400, 'Quote name must be 120 characters or fewer');

  const sku = !isBlank(body.sku) ? String(body.sku).trim().slice(0, 64) : null;
  const notes = !isBlank(body.notes) ? String(body.notes).trim().slice(0, 500) : null;

  const { inputs, quote } = await resolveQuoteRequest(body);

  const [ins] = await pool.query(
    `INSERT INTO quote_presets (
      name, sku, spool_id, batch_id, channel,
      grams_used, cost_per_gram, waste_pct,
      print_hours, machine_hourly_rate, printer_watts, kwh_rate,
      labor_minutes, labor_hourly_rate, packaging_cost, shipping_cost,
      target_margin_pct, custom_fee_pct, custom_fee_fixed,
      total_cogs, recommended_price, net_profit, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      name, sku, inputs.spool_id, inputs.batch_id, inputs.channel,
      inputs.grams_used, inputs.cost_per_gram, inputs.waste_pct,
      inputs.print_hours, inputs.machine_hourly_rate, inputs.printer_watts, inputs.kwh_rate,
      inputs.labor_minutes, inputs.labor_hourly_rate, inputs.packaging_cost, inputs.shipping_cost,
      inputs.target_margin_pct, inputs.custom_fee_pct, inputs.custom_fee_fixed,
      quote.total_cogs, quote.recommended_price, quote.net_profit, notes
    ]
  );

  const [[created]] = await pool.query(
    `${SELECT_PRESETS_SQL} WHERE q.id = ?`,
    [ins.insertId]
  );

  res.status(201).json(formatPresetRow(created));
}));

// DELETE /api/quotes/:id — delete a saved quote preset
router.delete('/api/quotes/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'Invalid quote preset id');
  }
  const [r] = await pool.query('DELETE FROM quote_presets WHERE id = ?', [id]);
  if (!r.affectedRows) throw httpError(404, 'Quote preset not found');
  res.json({ ok: true, id });
}));
