import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { migratePrintersAndSlots } from '../src/migrate.js';
import {
  router as printersRouter,
  colorDistanceRgb,
  rankReplacementMatches
} from '../src/printers.js';
import { pool } from '../src/db.js';

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use(printersRouter);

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

test('colorDistanceRgb & rankReplacementMatches rank exact brand+material and closest RGB color first', () => {
  assert.equal(colorDistanceRgb('#FF5500', '#FF5500'), 0);
  const closeDist = colorDistanceRgb('#FF5500', '#FA5A05');
  const farDist = colorDistanceRgb('#FF5500', '#0044FF');
  assert.ok(closeDist < farDist);

  const ranked = rankReplacementMatches(
    { brand: 'Prusament', material: 'PETG', color_name: 'Prusa Orange', color_hex: '#FF5500' },
    [
      { source: 'shelf_spool', brand: 'Overture', material: 'PETG', color_name: 'Orange', color_hex: '#FF5500', net_filament_grams: 900 },
      { source: 'shelf_spool', brand: 'Prusament', material: 'PETG', color_name: 'Blue', color_hex: '#0044FF', net_filament_grams: 950 },
      { source: 'node', brand: 'Prusament', material: 'PETG', color_name: 'Signal Orange', color_hex: '#FA5A05', net_filament_grams: 750 },
      { source: 'shelf_spool', brand: 'Prusament', material: 'PLA', color_name: 'Orange', color_hex: '#FF5500', net_filament_grams: 1000 }
    ]
  );

  // PLA is excluded (different material family)
  assert.equal(ranked.length, 3);
  // Exact brand + exact material + closest orange RGB wins #1
  assert.equal(ranked[0].brand, 'Prusament');
  assert.equal(ranked[0].color_name, 'Signal Orange');
  assert.equal(ranked[0].exact_brand_material, true);
  // Exact brand + material (Blue) ranks ahead of different brand (Overture Orange)
  assert.equal(ranked[1].brand, 'Prusament');
  assert.equal(ranked[1].color_name, 'Blue');
  assert.equal(ranked[2].brand, 'Overture');
  assert.equal(ranked[2].exact_brand_material, false);
});

test('Printers CRUD (1-16+ slots), Node/Spool Slot Assignment, 2-Click Swap, On-Demand Ping, and Smart Matchmaker', async () => {
  await migratePrintersAndSlots();

  const printerId = 'test_indx_8tool';
  const nodeLow = 'node-ps-low';
  const nodeMatch = 'node-ps-match';
  const uidLow = '0477AA00000001';
  const uidMatch = '0477AA00000002';
  let spoolShelfId = null;
  let spoolLowId = null;
  let spoolMatchId = null;

  const cleanup = async () => {
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id IN (?, ?)', [nodeLow, nodeMatch]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id IN (?, ?)', [nodeLow, nodeMatch]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id IN (?, ?)', [nodeLow, nodeMatch]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id IN (?, ?) OR master_pod_id IN (?, ?)', [nodeLow, nodeMatch, nodeLow, nodeMatch]);
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?)', [nodeLow, nodeMatch]);
    await pool.query('DELETE FROM printer_slots WHERE printer_id = ?', [printerId]);
    try { await pool.query('DELETE FROM active_printer_slots WHERE printer_id = ?', [printerId]); } catch { /* ignore */ }
    await pool.query('DELETE FROM printers WHERE id = ?', [printerId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?)', [nodeLow, nodeMatch]);
    await pool.query('DELETE FROM spools WHERE nfc_uid IN (?, ?) OR qr_code_id = ?', [uidLow, uidMatch, 'SPOOL-PS-SHELF']);
  };

  await cleanup();
  try {
    await withServer(async baseUrl => {
      // 1. Create an 8-tool Bondtech INDX printer with NO IP required and 50g low threshold
      const createRes = await fetch(`${baseUrl}/api/printers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: printerId,
          name: 'CORE One INDX',
          model: 'Bondtech INDX 8-Tool',
          slot_count: 8,
          low_filament_threshold_g: 50,
          notes: 'Bay 1 multi-tool'
        })
      });
      assert.equal(createRes.status, 201);
      const printer = await createRes.json();
      assert.equal(printer.slot_count, 8);
      assert.equal(printer.ip_address, null);
      assert.equal(printer.slots.length, 8);
      assert.equal(printer.slots[0].label, 'Tool 1');
      assert.equal(printer.slots[7].label, 'Tool 8');

      // Seed spools: 1 low PETG (32g live on nodeLow), 1 ready exact match PETG (820g on unassigned nodeMatch), 1 shelf PETG (same brand/mat, farther color)
      const [sLow] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-PS-LOW', ?, 'MatchBrandTest', 'PETG', 'Vibrant Orange', '#FF5500', 1000, 32, 200, 'active')`,
        [uidLow]
      );
      spoolLowId = sLow.insertId;

      const [sMatch] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-PS-MATCH', ?, 'MatchBrandTest', 'PETG', 'Orange', '#FC5802', 1000, 820, 200, 'active')`,
        [uidMatch]
      );
      spoolMatchId = sMatch.insertId;

      const [sShelf] = await pool.query(
        `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, empty_spool_tare_g, status)
         VALUES ('SPOOL-PS-SHELF', 'MatchBrandTest', 'PETG', 'Jet Black', '#181818', 1000, 910, 200, 'shelved')`
      );
      spoolShelfId = sShelf.insertId;

      await pool.query(
        `INSERT INTO pods (pod_id, bay_name, current_nfc_uid, gross_weight_g, net_filament_g, humidity_pct, status, last_seen)
         VALUES
           (?, 'Drybox Low', ?, 232.0, 32.0, 15.0, 'settled', NOW()),
           (?, 'Drybox Spare', ?, 1020.0, 820.0, 14.0, 'settled', NOW())`,
        [nodeLow, uidLow, nodeMatch, uidMatch]
      );

      // 2. Assign nodeLow (live 32g net) to Tool 1 -> triggers low_filament (32g <= 50g threshold)
      const assignRes = await fetch(`${baseUrl}/api/printers/${printerId}/slots/1`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Tool 1 (Main)', assigned_node_id: nodeLow })
      });
      assert.equal(assignRes.status, 200);
      const assignBody = await assignRes.json();
      assert.equal(assignBody.slot.label, 'Tool 1 (Main)');
      assert.equal(assignBody.slot.assigned_node_id, nodeLow);
      assert.equal(assignBody.slot.node_id, nodeLow);
      assert.equal('assigned_pod_id' in assignBody.slot, false);
      assert.equal('pod_id' in assignBody.slot, false);
      assert.equal('pod_bay_name' in assignBody.slot, false);
      assert.equal(assignBody.slot.net_filament_grams, 32);
      assert.equal(assignBody.slot.low_filament, true);

      // 3. Smart Low-Filament Matchmaker on Tool 1 -> finds unassigned nodeMatch (820g, exact brand+mat, close orange RGB) as #1!
      const matchRes = await fetch(`${baseUrl}/api/printer-slots/${assignBody.slot.id}/matches`);
      assert.equal(matchRes.status, 200);
      const matchBody = await matchRes.json();
      assert.ok(matchBody.exact_matches.length >= 2);
      assert.equal(matchBody.exact_matches[0].source, 'node');
      assert.equal(matchBody.exact_matches[0].node_id, nodeMatch);
      assert.equal('pod_id' in matchBody.exact_matches[0], false);
      assert.equal(matchBody.exact_matches[0].net_filament_grams, 820);
      assert.ok(matchBody.exact_matches[0].color_similarity_pct > 95);
      // Shelf spool is also found
      assert.ok(matchBody.exact_matches.some(m => m.spool_id === spoolShelfId && m.source === 'shelf_spool'));

      // 4. Two-click Swap Slots: move Tool 1 -> Tool 3 (labels stay put, assignments swap!)
      const slot1Id = assignBody.printer.slots[0].id;
      const slot3Id = assignBody.printer.slots[2].id;
      const swapRes = await fetch(`${baseUrl}/api/printer-slots/swap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from_slot_id: slot1Id, to_slot_id: slot3Id })
      });
      assert.equal(swapRes.status, 200);
      const swapBody = await swapRes.json();
      const updatedPrinter = swapBody.printers.find(p => p.id === printerId);
      assert.equal(updatedPrinter.slots[0].assigned_node_id, null);
      assert.equal(updatedPrinter.slots[2].assigned_node_id, nodeLow);
      assert.equal(updatedPrinter.slots[2].net_filament_grams, 32);
      assert.equal(updatedPrinter.slots[0].label, 'Tool 1 (Main)'); // Physical slot label preserved

      // 5. On-demand Ping endpoint works cleanly against localhost without background polling
      const pingRes = await fetch(`${baseUrl}/api/printers/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip_address: '127.0.0.1' })
      });
      assert.equal(pingRes.status, 200);
      const pingBody = await pingRes.json();
      assert.equal(pingBody.reachable, true);
      assert.equal(pingBody.ip_address, '127.0.0.1');
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
