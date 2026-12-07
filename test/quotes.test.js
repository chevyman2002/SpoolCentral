import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import {
  migrateQuotes,
  MARKETPLACE_CHANNELS,
  calculateQuote,
  router as quotesRouter
} from '../src/quotes.js';

async function withApiServer(run) {
  const app = express();
  app.use(express.json());
  app.use(quotesRouter);

  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await run(baseUrl);
  } finally {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
}

test('calculateQuote computes exact COGS, break-even, marketplace fees, and channels_comparison', () => {
  assert.equal(MARKETPLACE_CHANNELS.direct.fee_pct, 0);
  assert.equal(MARKETPLACE_CHANNELS.direct.fee_fixed, 0);
  assert.equal(MARKETPLACE_CHANNELS.square.fee_pct, 2.6);
  assert.equal(MARKETPLACE_CHANNELS.square.fee_fixed, 0.10);
  assert.equal(MARKETPLACE_CHANNELS.shopify.fee_pct, 2.9);
  assert.equal(MARKETPLACE_CHANNELS.shopify.fee_fixed, 0.30);
  assert.equal(MARKETPLACE_CHANNELS.etsy.fee_pct, 9.5);
  assert.equal(MARKETPLACE_CHANNELS.etsy.fee_fixed, 0.45);

  const baseInput = {
    grams_used: 100,
    cost_per_gram: 0.03,
    waste_pct: 10,
    print_hours: 2,
    machine_hourly_rate: 1.5,
    printer_watts: 250,
    kwh_rate: 0.2,
    labor_minutes: 15,
    labor_hourly_rate: 24,
    packaging_cost: 1.6,
    shipping_cost: 1.0,
    target_margin_pct: 50
  };

  // Direct channel
  const direct = calculateQuote({ ...baseInput, channel: 'direct' });
  assert.equal(direct.channel, 'direct');
  assert.equal(direct.material_cost, 3);
  assert.equal(direct.waste_cost, 0.3);
  assert.equal(direct.machine_cost, 3);
  assert.equal(direct.electricity_cost, 0.1);
  assert.equal(direct.labor_cost, 6);
  assert.equal(direct.packaging_cost, 1.6);
  assert.equal(direct.shipping_cost, 1);
  assert.equal(direct.total_cogs, 15);
  assert.equal(direct.break_even_price, 15);
  assert.equal(direct.recommended_price, 30);
  assert.equal(direct.marketplace_fees, 0);
  assert.equal(direct.net_profit, 15);
  assert.equal(direct.actual_margin_pct, 50);

  // Square channel (2.6% + $0.10)
  const square = calculateQuote({ ...baseInput, channel: 'square' });
  assert.equal(square.total_cogs, 15);
  assert.equal(square.break_even_price, 15.5);
  assert.equal(square.recommended_price, 31.86);
  assert.equal(square.marketplace_fees, 0.93);
  assert.equal(square.net_profit, 15.93);
  assert.equal(square.actual_margin_pct, 50);

  // Shopify channel (2.9% + $0.30)
  const shopify = calculateQuote({ ...baseInput, channel: 'shopify' });
  assert.equal(shopify.total_cogs, 15);
  assert.equal(shopify.break_even_price, 15.76);
  assert.equal(shopify.recommended_price, 32.48);
  assert.equal(shopify.marketplace_fees, 1.24);
  assert.equal(shopify.net_profit, 16.24);
  assert.equal(shopify.actual_margin_pct, 50);

  // Etsy channel (9.5% + $0.45)
  const etsy = calculateQuote({ ...baseInput, channel: 'etsy' });
  assert.equal(etsy.total_cogs, 15);
  assert.equal(etsy.break_even_price, 17.07);
  assert.equal(etsy.recommended_price, 38.15);
  assert.equal(etsy.marketplace_fees, 4.07);
  assert.equal(etsy.net_profit, 19.07);
  assert.equal(etsy.actual_margin_pct, 50);

  // Custom channel (5% + $0.50)
  const custom = calculateQuote({
    ...baseInput,
    channel: 'custom',
    custom_fee_pct: 5,
    custom_fee_fixed: 0.5
  });
  assert.equal(custom.channel, 'custom');
  assert.equal(custom.fee_pct, 5);
  assert.equal(custom.fee_fixed, 0.5);
  assert.equal(custom.break_even_price, 16.32); // 15.50 / 0.95 = 16.315789...
  assert.equal(custom.recommended_price, 34.44); // 15.50 / 0.45 = 34.444444...
  assert.equal(custom.actual_margin_pct, 50);

  // channels_comparison covers direct, square, shopify, etsy at same COGS & target margin
  assert.equal(direct.channels_comparison.length, 4);
  assert.deepEqual(
    direct.channels_comparison.map(c => c.channel),
    ['direct', 'square', 'shopify', 'etsy']
  );
  assert.equal(direct.channels_comparison[0].recommended_price, direct.recommended_price);
  assert.equal(direct.channels_comparison[1].recommended_price, square.recommended_price);
  assert.equal(direct.channels_comparison[2].recommended_price, shopify.recommended_price);
  assert.equal(direct.channels_comparison[3].recommended_price, etsy.recommended_price);
});

test('calculateQuote handles extreme margins and explicit zero inputs without NaN/Infinity', () => {
  // 95% margin on Etsy (9.5% fee) => 1 - 0.095 - 0.95 < 0 -> denom clamped to 0.01
  const extreme = calculateQuote({
    channel: 'etsy',
    grams_used: 50,
    cost_per_gram: 0.02,
    waste_pct: 0,
    print_hours: 0,
    labor_minutes: 0,
    packaging_cost: 0,
    shipping_cost: 0,
    target_margin_pct: 99
  });
  assert.equal(extreme.total_cogs, 1);
  assert.equal(extreme.margin_clamped, true);
  assert.ok(Number.isFinite(extreme.recommended_price));
  assert.equal(extreme.recommended_price, 145); // (1.00 + 0.45) / 0.01 = 145.00
  assert.ok(Number.isFinite(extreme.net_profit));
  assert.ok(Number.isFinite(extreme.actual_margin_pct));

  // All-zero direct quote
  const zeros = calculateQuote({
    channel: 'direct',
    grams_used: 0,
    cost_per_gram: 0,
    waste_pct: 0,
    print_hours: 0,
    labor_minutes: 0,
    packaging_cost: 0,
    shipping_cost: 0,
    target_margin_pct: 0
  });
  assert.equal(zeros.total_cogs, 0);
  assert.equal(zeros.recommended_price, 0);
  assert.equal(zeros.break_even_price, 0);
  assert.equal(zeros.net_profit, 0);
  assert.equal(zeros.actual_margin_pct, 0);
});

test('Quotes HTTP API: calculate with spool/batch lookup, CRUD presets, CSV export, and zero-leak cleanup', async () => {
  await migrate();
  await migrateQuotes();

  const testQr = `SPOOL-QUOTE-TEST-${Date.now()}`;
  const testUid = `04FE${String(Date.now()).slice(-10)}`;
  let testSpoolId = null;
  let testBatchId = null;
  const createdQuoteIds = [];

  try {
    // Seed temporary spool ($32.00 / 1000g => $0.032/g) and batch (85g, $2.55 material cost)
    const [spIns] = await pool.query(
      `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, purchase_price, purchase_cost, cost_per_gram, status)
       VALUES (?, ?, 'Prusament', 'PETG', 'Galaxy Black', 1000.00, 920.00, 201.00, 32.00, 32.00, 0.032000, 'active')`,
      [testQr, testUid]
    );
    testSpoolId = spIns.insertId;

    const [batchIns] = await pool.query(
      `INSERT INTO production_batches (name, status, total_grams_used, estimated_material_cost)
       VALUES ('Quote Test Batch', 'completed', 85.00, 2.5500)`
    );
    testBatchId = batchIns.insertId;

    await withApiServer(async baseUrl => {
      // 1. GET /api/quotes/channels
      const chRes = await fetch(`${baseUrl}/api/quotes/channels`);
      assert.equal(chRes.status, 200);
      const channels = await chRes.json();
      assert.equal(channels.etsy.fee_pct, 9.5);
      assert.equal(channels.square.fee_fixed, 0.1);

      // 2. POST /api/quotes/calculate with real spool_id (cost_per_gram omitted -> auto-resolved to 0.032)
      const calcSpoolRes = await fetch(`${baseUrl}/api/quotes/calculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spool_id: testSpoolId,
          channel: 'etsy',
          grams_used: 50,
          waste_pct: 10,
          print_hours: 1.5,
          machine_hourly_rate: 1.5,
          printer_watts: 120,
          kwh_rate: 0.15,
          labor_minutes: 10,
          labor_hourly_rate: 20,
          packaging_cost: 1.25,
          shipping_cost: 0,
          target_margin_pct: 50
        })
      });
      assert.equal(calcSpoolRes.status, 200);
      const calcSpoolBody = await calcSpoolRes.json();
      assert.equal(calcSpoolBody.inputs.cost_per_gram, 0.032);
      assert.equal(calcSpoolBody.spool_label, 'Prusament PETG Galaxy Black');
      assert.equal(calcSpoolBody.batch_name, null);
      assert.equal(calcSpoolBody.quote.material_cost, 1.6); // 50 * 0.032
      assert.equal(calcSpoolBody.quote.waste_cost, 0.16);
      assert.equal(calcSpoolBody.quote.channels_comparison.length, 4);

      // 3. POST /api/quotes/calculate with real batch_id (grams_used & cost_per_gram omitted -> 85g, 0.03/g)
      const calcBatchRes = await fetch(`${baseUrl}/api/quotes/calculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch_id: testBatchId,
          channel: 'square'
        })
      });
      assert.equal(calcBatchRes.status, 200);
      const calcBatchBody = await calcBatchRes.json();
      assert.equal(calcBatchBody.inputs.grams_used, 85);
      assert.equal(calcBatchBody.inputs.cost_per_gram, 0.03);
      assert.equal(calcBatchBody.batch_name, 'Quote Test Batch');
      assert.equal(calcBatchBody.quote.material_cost, 2.55);

      // 4. Validation checks on calculate & create
      const badChanRes = await fetch(`${baseUrl}/api/quotes/calculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'nonexistent_market' })
      });
      assert.equal(badChanRes.status, 400);

      const missingNameRes = await fetch(`${baseUrl}/api/quotes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grams_used: 40 })
      });
      assert.equal(missingNameRes.status, 400);

      // 5. POST /api/quotes creates saved preset with spool_id + batch_id + RFC-4180 special chars in notes
      const createRes = await fetch(`${baseUrl}/api/quotes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Gridfinity 2x3 Bin, "Pro" Edition',
          sku: 'GF-2X3-PRO',
          spool_id: testSpoolId,
          batch_id: testBatchId,
          channel: 'shopify',
          grams_used: 100,
          waste_pct: 10,
          print_hours: 2,
          machine_hourly_rate: 1.5,
          printer_watts: 120,
          kwh_rate: 0.15,
          labor_minutes: 10,
          labor_hourly_rate: 20,
          packaging_cost: 1.25,
          shipping_cost: 4.5,
          target_margin_pct: 50,
          notes: 'Includes magnets, foam, and "fragile" sticker'
        })
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      createdQuoteIds.push(created.id);

      assert.ok(Number.isInteger(created.id) && created.id > 0);
      assert.equal(created.name, 'Gridfinity 2x3 Bin, "Pro" Edition');
      assert.equal(created.sku, 'GF-2X3-PRO');
      assert.equal(created.spool_id, testSpoolId);
      assert.equal(created.batch_id, testBatchId);
      assert.equal(created.spool_label, 'Prusament PETG Galaxy Black');
      assert.equal(created.batch_name, 'Quote Test Batch');
      assert.equal(created.cost_per_gram, 0.032);
      assert.equal(created.total_cogs, created.quote.total_cogs);
      assert.equal(created.recommended_price, created.quote.recommended_price);
      assert.equal(created.net_profit, created.quote.net_profit);
      assert.equal(created.quote.channels_comparison.length, 4);

      // 6. GET /api/quotes lists saved presets ordered by created_at DESC
      const listRes = await fetch(`${baseUrl}/api/quotes`);
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      assert.ok(Array.isArray(listBody));
      const found = listBody.find(q => q.id === created.id);
      assert.ok(found, 'created quote preset should appear in GET /api/quotes');
      assert.equal(found.sku, 'GF-2X3-PRO');

      // 7. GET /api/quotes/export.csv returns RFC-4180 CSV with proper headers and escaping
      const csvRes = await fetch(`${baseUrl}/api/quotes/export.csv`);
      assert.equal(csvRes.status, 200);
      assert.ok(
        (csvRes.headers.get('content-type') || '').toLowerCase().includes('text/csv'),
        'Content-Type must be text/csv'
      );
      assert.equal(
        csvRes.headers.get('content-disposition'),
        'attachment; filename="spoolcentral-quotes.csv"'
      );
      const csvText = await csvRes.text();
      assert.ok(csvText.startsWith('id,name,sku,channel,'));
      assert.ok(csvText.includes('"Gridfinity 2x3 Bin, ""Pro"" Edition"'));
      assert.ok(csvText.includes('"Includes magnets, foam, and ""fragile"" sticker"'));
      assert.ok(csvText.includes('GF-2X3-PRO'));

      // 8. DELETE /api/quotes/:id deletes preset and returns 404 on repeat
      const delRes = await fetch(`${baseUrl}/api/quotes/${created.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.ok, true);

      const delAgainRes = await fetch(`${baseUrl}/api/quotes/${created.id}`, { method: 'DELETE' });
      assert.equal(delAgainRes.status, 404);
    });
  } finally {
    for (const qid of createdQuoteIds) {
      await pool.query('DELETE FROM quote_presets WHERE id = ?', [qid]);
    }
    if (testBatchId) {
      await pool.query('DELETE FROM production_batches WHERE id = ?', [testBatchId]);
    }
    if (testSpoolId) {
      await pool.query('DELETE FROM spools WHERE id = ?', [testSpoolId]);
    }
  }

  // Verify zero test rows remain
  const [remQuotes] = await pool.query('SELECT id FROM quote_presets WHERE sku = ?', ['GF-2X3-PRO']);
  assert.equal(remQuotes.length, 0);
  const [remSpools] = await pool.query('SELECT id FROM spools WHERE qr_code_id = ?', [testQr]);
  assert.equal(remSpools.length, 0);
  const [remBatches] = await pool.query('SELECT id FROM production_batches WHERE name = ?', ['Quote Test Batch']);
  assert.equal(remBatches.length, 0);
});

test.after(async () => {
  await pool.end();
});
