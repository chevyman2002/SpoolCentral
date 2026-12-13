import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import {
  migrateRecipes,
  evaluateRecipeSlotReadiness,
  evaluateLicenseStatus,
  router as recipesRouter
} from '../src/recipes.js';

test('evaluateRecipeSlotReadiness blocks wrong color, wrong material, empty slot, and low filament', () => {
  const printer = {
    id: 1,
    name: 'Prusa MK3.9S',
    slots: [
      { slot_number: 1, spool_id: 10, brand: 'Prusament', material: 'PLA', color_name: 'Red', color_hex: '#D32F2F', remaining_weight_g: 420 },
      { slot_number: 2, spool_id: 11, brand: 'Overture', material: 'PETG', color_name: 'Green', color_hex: '#2E9E4F', remaining_weight_g: 300 },
      { slot_number: 3, spool_id: 12, brand: 'Prusament', material: 'PLA', color_name: 'White', color_hex: '#F5F5F5', remaining_weight_g: 8 },
      { slot_number: 4, spool_id: null }
    ]
  };

  // All good on Slot 1
  const ok = evaluateRecipeSlotReadiness({
    required_slots: [{ slot: 1, material: 'PLA', color_name: 'Red', color_hex: '#D32F2F', required_grams: 20 }]
  }, printer);
  assert.equal(ok.ready, true);
  assert.equal(ok.status, 'READY');
  assert.equal(ok.swap_checklist.length, 0);

  // Mismatches on Slots 2 (wrong material + color), 3 (insufficient filament), 4 (empty)
  const bad = evaluateRecipeSlotReadiness({
    required_slots: [
      { slot: 1, material: 'PLA', color_name: 'Red', color_hex: '#D32F2F', required_grams: 20 },
      { slot: 2, material: 'PLA', color_name: 'White', color_hex: '#F5F5F5', required_grams: 15 },
      { slot: 3, material: 'PLA', color_name: 'White', color_hex: '#F5F5F5', required_grams: 25 },
      { slot: 4, material: 'PLA', color_name: 'Black', color_hex: '#1A1A1A', required_grams: 10 }
    ]
  }, printer);
  assert.equal(bad.ready, false);
  assert.equal(bad.status, 'SWAP_REQUIRED');
  assert.equal(bad.swap_checklist.length, 3);
  assert.match(bad.swap_checklist[0], /Slot 2/);
  assert.match(bad.swap_checklist[1], /Slot 3.*insufficient filament/i);
  assert.match(bad.swap_checklist[2], /Slot 4.*empty/i);
});

test('evaluateLicenseStatus flags Personal Only, Expired, and Expiring Soon', () => {
  const now = new Date('2026-12-13T12:00:00Z');
  assert.equal(evaluateLicenseStatus({ license_type: 'Personal Only' }, now).compliant, false);
  assert.equal(evaluateLicenseStatus({ license_type: 'Commercial Membership', license_expires_at: '2026-12-01' }, now).status, 'EXPIRED');
  assert.equal(evaluateLicenseStatus({ license_type: 'Commercial Membership', license_expires_at: '2026-12-25' }, now).status, 'EXPIRING_SOON');
  assert.equal(evaluateLicenseStatus({ license_type: 'CC-BY 4.0', license_expires_at: '' }, now).status, 'COMPLIANT');
});

test('Recipes HTTP lifecycle: G-code parse, CRUD, 409 slot pre-flight block, override, and compliance CSV', async () => {
  await migrate();
  await migrateRecipes();

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use(recipesRouter);

  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  let createdId = null;

  try {
    // 1. Parse G-code snippet
    const sampleGcode = [
      '; filament_type = PLA;PLA',
      '; filament_colour = #D32F2F;#F5F5F5',
      '; filament used [g] = 18.5, 9.2',
      '; estimated printing time (normal mode) = 1h 24m'
    ].join('\n');
    const pRes = await fetch(`${base}/api/recipes/parse-gcode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'test_clicker.gcode', content: sampleGcode })
    });
    assert.equal(pRes.status, 200);
    const parsed = await pRes.json();
    assert.equal(parsed.required_slots.length, 2);
    assert.equal(parsed.required_slots[0].material, 'PLA');
    assert.equal(parsed.required_slots[0].color_hex, '#D32F2F');

    // 2. Create recipe without a printer (triggers 409 NO_PRINTER pre-flight block)
    const cRes = await fetch(`${base}/api/recipes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '__TEST_RECIPE_CLICKER__',
        square_item_name: 'Clicker Bar',
        gcode_filename: 'test_clicker.gcode',
        required_slots: parsed.required_slots,
        source_platform: 'MakerWorld',
        source_url: 'https://makerworld.com/en/models/12345',
        designer_name: 'TestDesigner',
        license_type: 'Commercial Membership',
        license_expires_at: '2027-06-01'
      })
    });
    assert.equal(cRes.status, 201);
    const created = await cRes.json();
    createdId = created.id;
    assert.equal(created.slot_readiness.ready, false);

    // 3. Reprint without override -> 409 slot_preflight
    const r409 = await fetch(`${base}/api/recipes/${createdId}/reprint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force_override: false })
    });
    assert.equal(r409.status, 409);
    const b409 = await r409.json();
    assert.equal(b409.blocked_by, 'slot_preflight');

    // 4. Reprint with force_override -> 200 preflight_approved
    const r200 = await fetch(`${base}/api/recipes/${createdId}/reprint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force_override: true })
    });
    assert.equal(r200.status, 200);
    const b200 = await r200.json();
    assert.equal(b200.ok, true);

    // 5. Compliance CSV export includes our recipe
    const csvRes = await fetch(`${base}/api/recipes/compliance.csv`);
    assert.equal(csvRes.status, 200);
    const csvTxt = await csvRes.text();
    assert.match(csvTxt, /__TEST_RECIPE_CLICKER__/);
    assert.match(csvTxt, /MakerWorld/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (createdId) {
      await pool.query('DELETE FROM print_recipes WHERE id = ?', [createdId]);
    }
  }
});

after(async () => {
  await pool.end();
});
