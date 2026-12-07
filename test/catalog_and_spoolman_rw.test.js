import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import {
  BUILTIN_CATALOG,
  searchCatalog,
  refreshSpoolmanDb,
  getCatalogStatus,
  resetCatalogCache,
  createCatalogRouter
} from '../src/catalog.js';
import {
  router as spoolmanRouter,
  lengthMmToGrams,
  densityForMaterial
} from '../src/spoolman.js';
import { pool } from '../src/db.js';

async function withServer(routers, run) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  for (const r of routers) app.use(r);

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

test('Built-in curated starter catalog covers 10 major brands and supports offline search + HTTP routes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cat-builtin-'));
  const missingCache = path.join(tmpDir, 'nonexistent-cache.json');

  try {
    assert.ok(BUILTIN_CATALOG.length >= 55 && BUILTIN_CATALOG.length <= 65, `expected 55-65 built-in filaments, got ${BUILTIN_CATALOG.length}`);

    const expectedBrands = [
      'Prusament', 'Bambu Lab', 'Inland', 'Overture', 'Polymaker',
      'Elegoo', 'Sunlu', 'eSUN', 'Hatchbox', 'Proto-Pasta'
    ];
    const presentBrands = new Set(BUILTIN_CATALOG.map(e => e.brand));
    for (const b of expectedBrands) {
      assert.ok(presentBrands.has(b), `missing required brand in built-in catalog: ${b}`);
    }

    for (const e of BUILTIN_CATALOG) {
      assert.ok(e.id && e.brand && e.material && e.color_name);
      assert.match(e.color_hex, /^#[0-9A-F]{6}$/);
      assert.ok(e.density > 0.8 && e.density < 2.0);
      assert.ok(e.weight_g > 0 && e.spool_weight_g > 0);
      assert.ok(e.nozzle_temp_c >= 180 && e.bed_temp_c >= 40);
      assert.equal(e.source, 'builtin');
    }

    // Offline search via direct API
    const status = getCatalogStatus({ cacheFile: missingCache });
    assert.equal(status.source, 'builtin');
    assert.equal(status.total_entries, BUILTIN_CATALOG.length);
    assert.equal(status.last_synced_at, null);

    const orangeSearch = searchCatalog({ q: 'prusament orange', material: 'PETG', limit: 5, cacheFile: missingCache });
    assert.equal(orangeSearch.source, 'builtin');
    assert.equal(orangeSearch.results.length, 1);
    assert.equal(orangeSearch.results[0].brand, 'Prusament');
    assert.equal(orangeSearch.results[0].material, 'PETG');
    assert.equal(orangeSearch.results[0].color_name, 'Prusa Orange');
    assert.equal(orangeSearch.results[0].spool_weight_g, 201);

    // Offline HTTP endpoints
    const catRouter = createCatalogRouter({ cacheFile: missingCache });
    await withServer([catRouter], async baseUrl => {
      const stRes = await fetch(`${baseUrl}/api/catalog/status`);
      assert.equal(stRes.status, 200);
      const stBody = await stRes.json();
      assert.equal(stBody.source, 'builtin');
      assert.equal(stBody.total_entries, BUILTIN_CATALOG.length);

      const sRes = await fetch(`${baseUrl}/api/catalog/search?brand=Bambu&material=PETG&limit=10`);
      assert.equal(sRes.status, 200);
      const sBody = await sRes.json();
      assert.equal(sBody.source, 'builtin');
      assert.ok(sBody.results.length >= 2);
      assert.ok(sBody.results.every(r => r.brand === 'Bambu Lab' && r.material.includes('PETG')));
    });
  } finally {
    resetCatalogCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SpoolmanDB refresh normalizes, caches to disk, persists across cache reset, and serves via HTTP', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cat-sync-'));
  const tmpCacheFile = path.join(tmpDir, 'spoolmandb-cache.json');

  const mockSpoolmanDb = [
    {
      id: 'prusament_petg_signal_orange_1000_175',
      manufacturer: 'Prusament',
      name: 'Signal Orange',
      material: 'PETG',
      density: 1.27,
      weight: 1000,
      spool_weight: 201,
      diameter: 1.75,
      color_hex: 'ff5a00',
      extruder_temp: 250,
      bed_temp: 85
    },
    {
      id: 'polymaker_polylite_asa_teal_1000_175',
      manufacturer: 'Polymaker',
      name: 'PolyLite Teal',
      material: 'ASA',
      density: 1.12,
      weight: 1000,
      spool_weight: 140,
      diameter: 1.75,
      color_hexes: ['008080', '006666'],
      extruder_temp_range: [240, 260],
      bed_temp_range: [90, 100]
    },
    {
      id: 'esun_pla_plus_bone_white_1000_175',
      manufacturer: 'eSUN',
      name: 'Bone White',
      material: 'PLA+',
      density: 1.23,
      weight: 1000,
      spool_weight: 210,
      color_hex: '#EDE6D6',
      extruder_temp: 215,
      bed_temp: 60
    }
  ];

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => mockSpoolmanDb
  });

  try {
    resetCatalogCache();

    // Direct refresh + disk cache verification
    const status = await refreshSpoolmanDb({ fetchImpl: mockFetch, cacheFile: tmpCacheFile });
    assert.equal(status.source, 'spoolmandb');
    assert.equal(status.total_entries, 3);
    assert.ok(status.last_synced_at);
    assert.equal(fs.existsSync(tmpCacheFile), true);

    const diskRaw = JSON.parse(fs.readFileSync(tmpCacheFile, 'utf8'));
    assert.equal(diskRaw.source, 'spoolmandb');
    assert.equal(diskRaw.entries.length, 3);

    // Search normalized entries (including range midpoints and color_hexes normalization)
    const asaRes = searchCatalog({ q: 'teal', material: 'ASA', cacheFile: tmpCacheFile });
    assert.equal(asaRes.source, 'spoolmandb');
    assert.equal(asaRes.results.length, 1);
    assert.deepEqual(asaRes.results[0], {
      id: 'polymaker_polylite_asa_teal_1000_175',
      brand: 'Polymaker',
      material: 'ASA',
      color_name: 'PolyLite Teal',
      color_hex: '#008080',
      density: 1.12,
      weight_g: 1000,
      spool_weight_g: 140,
      nozzle_temp_c: 250,
      bed_temp_c: 95,
      source: 'spoolmandb'
    });

    // Cold reload from disk after resetting in-memory cache
    resetCatalogCache();
    const reloadedStatus = getCatalogStatus({ cacheFile: tmpCacheFile });
    assert.equal(reloadedStatus.source, 'spoolmandb');
    assert.equal(reloadedStatus.total_entries, 3);

    // HTTP POST /api/catalog/refresh + GET /api/catalog/search
    const catRouter = createCatalogRouter({ fetchImpl: mockFetch, cacheFile: tmpCacheFile });
    await withServer([catRouter], async baseUrl => {
      const rRef = await fetch(`${baseUrl}/api/catalog/refresh`, { method: 'POST' });
      assert.equal(rRef.status, 200);
      const refBody = await rRef.json();
      assert.equal(refBody.source, 'spoolmandb');
      assert.equal(refBody.total_entries, 3);

      const rSearch = await fetch(`${baseUrl}/api/catalog/search?q=bone+white`);
      assert.equal(rSearch.status, 200);
      const searchBody = await rSearch.json();
      assert.equal(searchBody.results.length, 1);
      assert.equal(searchBody.results[0].brand, 'eSUN');
      assert.equal(searchBody.results[0].color_hex, '#EDE6D6');
    });
  } finally {
    resetCatalogCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Spoolman full read+write API lifecycle (filament, spool, PATCH, PUT /use shelf vs live Node scale protection)', async () => {
  const createdFilamentIds = [];
  const createdSpoolIds = [];
  const liveNodeId = 'node-sm-rw-live';
  const liveNfcUid = '04998877665544';

  const cleanup = async () => {
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [liveNodeId]);
    await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [liveNodeId, liveNodeId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [liveNodeId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [liveNodeId]);
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [liveNodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [liveNodeId]);
    if (createdSpoolIds.length > 0) {
      await pool.query(`DELETE FROM weight_usage_events WHERE spool_id IN (${createdSpoolIds.map(() => '?').join(',')})`, createdSpoolIds);
      await pool.query(`DELETE FROM spools WHERE id IN (${createdSpoolIds.map(() => '?').join(',')})`, createdSpoolIds);
    }
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [liveNfcUid]);
    if (createdFilamentIds.length > 0) {
      await pool.query(`DELETE FROM filament_types WHERE id IN (${createdFilamentIds.map(() => '?').join(',')})`, createdFilamentIds);
    }
  };

  await cleanup();
  try {
    await withServer([spoolmanRouter], async baseUrl => {
      // 1. Settings & Custom Fields endpoints expected by Mainsail / Fluidd / Moonraker
      const setRes = await fetch(`${baseUrl}/api/v1/setting`);
      assert.equal(setRes.status, 200);
      const settings = await setRes.json();
      assert.equal(typeof settings, 'object');
      assert.ok(settings.currency);

      for (const entity of ['spool', 'filament', 'vendor']) {
        const fRes = await fetch(`${baseUrl}/api/v1/field/${entity}`);
        assert.equal(fRes.status, 200);
        assert.deepEqual(await fRes.json(), []);
      }
      const badField = await fetch(`${baseUrl}/api/v1/field/invalid`);
      assert.equal(badField.status, 400);

      // 2. POST /api/v1/filament -> creates filament_types row & returns Spoolman filament JSON
      const createFilRes = await fetch(`${baseUrl}/api/v1/filament`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Cobalt Blue PETG',
          material: 'PETG',
          vendor: { name: 'Prusament' },
          color_hex: '0047AB',
          weight: 1000,
          spool_weight: 201,
          price: 29.99
        })
      });
      assert.ok(createFilRes.status === 200 || createFilRes.status === 201);
      const fil = await createFilRes.json();
      createdFilamentIds.push(fil.id);
      assert.equal(fil.material, 'PETG');
      assert.equal(fil.name, 'Cobalt Blue PETG');
      assert.equal(fil.vendor.name, 'Prusament');
      assert.equal(fil.color_hex, '0047AB');
      assert.equal(fil.weight, 1000);
      assert.equal(fil.spool_weight, 201);
      assert.equal(fil.price, 29.99);

      // GET /api/v1/vendor/:id
      const venRes = await fetch(`${baseUrl}/api/v1/vendor/${fil.vendor.id}`);
      assert.equal(venRes.status, 200);
      const ven = await venRes.json();
      assert.equal(ven.id, fil.vendor.id);
      assert.equal(ven.name, 'Prusament');

      // 3. POST /api/v1/spool -> creates shelf spool from filament_id
      const createShelfRes = await fetch(`${baseUrl}/api/v1/spool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filament_id: fil.id,
          remaining_weight: 850,
          lot_nr: 'LOT-2026-A1',
          comment: 'Top rack shelf',
          location: 'Rack B2',
          price: 27.5
        })
      });
      assert.ok(createShelfRes.status === 200 || createShelfRes.status === 201);
      const shelfSpool = await createShelfRes.json();
      createdSpoolIds.push(shelfSpool.id);
      assert.equal(shelfSpool.filament.id, fil.id);
      assert.equal(shelfSpool.remaining_weight, 850);
      assert.equal(shelfSpool.initial_weight, 1000);
      assert.equal(shelfSpool.used_weight, 150);
      assert.equal(shelfSpool.spool_weight, 201);
      assert.equal(shelfSpool.lot_nr, 'LOT-2026-A1');
      assert.equal(shelfSpool.comment, 'Top rack shelf');
      assert.equal(shelfSpool.location, 'Rack B2');
      assert.equal(shelfSpool.price, 27.5);
      assert.equal(shelfSpool.archived, false);

      // 4. PATCH /api/v1/spool/:id -> updates remaining_weight, spool_weight, lot_nr, comment, price, archived
      const patchRes = await fetch(`${baseUrl}/api/v1/spool/${shelfSpool.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          remaining_weight: 800,
          spool_weight: 205,
          lot_nr: 'LOT-2026-A2',
          comment: 'Moved to drying cabinet',
          price: 26.0,
          archived: true
        })
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.remaining_weight, 800);
      assert.equal(patched.spool_weight, 205);
      assert.equal(patched.lot_nr, 'LOT-2026-A2');
      assert.equal(patched.comment, 'Moved to drying cabinet');
      assert.equal(patched.price, 26);
      assert.equal(patched.archived, true);

      // Unarchive & update via used_weight
      const unarchRes = await fetch(`${baseUrl}/api/v1/spool/${shelfSpool.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: false, used_weight: 250 })
      });
      assert.equal(unarchRes.status, 200);
      const unarched = await unarchRes.json();
      assert.equal(unarched.archived, false);
      assert.equal(unarched.remaining_weight, 750);
      assert.equal(unarched.used_weight, 250);

      // 5. PUT /api/v1/spool/:id/use on SHELF spool -> deducts grams & logs weight_usage_events
      const useWtRes = await fetch(`${baseUrl}/api/v1/spool/${shelfSpool.id}/use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_weight: 45.5 })
      });
      assert.equal(useWtRes.status, 200);
      const afterWt = await useWtRes.json();
      assert.equal(afterWt.remaining_weight, 704.5);
      assert.equal(afterWt.used_weight, 295.5);

      // Also test use_length (10,000 mm = 10 m of PETG @ density 1.27 g/cm^3, 1.75 mm diameter)
      const expectedLengthGrams = lengthMmToGrams(10000, densityForMaterial('PETG'));
      const useLenRes = await fetch(`${baseUrl}/api/v1/spool/${shelfSpool.id}/use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_length: 10000 })
      });
      assert.equal(useLenRes.status, 200);
      const afterLen = await useLenRes.json();
      const expectedAfterLen = +(704.5 - expectedLengthGrams).toFixed(2);
      assert.equal(afterLen.remaining_weight, expectedAfterLen);

      // Verify weight_usage_events rows were logged for shelf spool
      const [shelfEvents] = await pool.query(
        'SELECT * FROM weight_usage_events WHERE spool_id = ? ORDER BY id ASC',
        [shelfSpool.id]
      );
      assert.equal(shelfEvents.length, 2);
      assert.equal(Number(shelfEvents[0].delta_g), 45.5);
      assert.equal(Number(shelfEvents[0].net_after_g), 704.5);
      assert.equal(shelfEvents[0].event_type, 'consumption');
      assert.equal(Number(shelfEvents[1].delta_g), +(704.5 - expectedAfterLen).toFixed(2));
      assert.equal(Number(shelfEvents[1].net_after_g), expectedAfterLen);

      // 6. PUT /api/v1/spool/:id/use on LIVE NODE spool -> Smart Scale Protection!
      const createLiveRes = await fetch(`${baseUrl}/api/v1/spool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filament_id: fil.id,
          remaining_weight: 600,
          spool_weight: 201,
          nfc_uid: liveNfcUid
        })
      });
      assert.ok(createLiveRes.status === 200 || createLiveRes.status === 201);
      const liveSpool = await createLiveRes.json();
      createdSpoolIds.push(liveSpool.id);

      // Mount spool on a live load-cell Node: 750g gross - 201g tare = 549g true physical net weight!
      await pool.query(
        `INSERT INTO pods (pod_id, bay_name, current_nfc_uid, gross_weight_g, net_filament_g, humidity_pct, temp_c, status, last_seen)
         VALUES (?, 'INDX Bay 1', ?, 750.0, 549.0, 14.5, 23.0, 'settled', NOW())`,
        [liveNodeId, liveNfcUid]
      );

      // Klipper/Moonraker reports 120g slicer estimate -> MUST NOT overwrite physical scale weight!
      const useLiveRes = await fetch(`${baseUrl}/api/v1/spool/${liveSpool.id}/use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_weight: 120 })
      });
      assert.equal(useLiveRes.status, 200);
      const protectedSpool = await useLiveRes.json();
      assert.equal(protectedSpool.remaining_weight, 549); // True physical load-cell net weight preserved!
      assert.equal(protectedSpool.extra.spoolcentral_scale_authoritative, 'true');

      // Confirm DB remaining_weight_g was untouched and NO fake consumption event was logged
      const [[liveDbRow]] = await pool.query('SELECT remaining_weight_g FROM spools WHERE id = ?', [liveSpool.id]);
      assert.equal(Number(liveDbRow.remaining_weight_g), 600);
      const [liveEvents] = await pool.query('SELECT * FROM weight_usage_events WHERE spool_id = ?', [liveSpool.id]);
      assert.equal(liveEvents.length, 0);

      // 7. POST /api/v1/spool with inline specs (no filament_id) + /use validation checks
      const inlineRes = await fetch(`${baseUrl}/api/v1/spool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'Polymaker',
          material: 'ASA',
          color_name: 'Galaxy Grey',
          color_hex: '#555A60',
          initial_weight: 1000,
          used_weight: 100,
          spool_weight: 140
        })
      });
      assert.ok(inlineRes.status === 200 || inlineRes.status === 201);
      const inlineSpool = await inlineRes.json();
      createdSpoolIds.push(inlineSpool.id);
      assert.equal(inlineSpool.remaining_weight, 900);
      assert.equal(inlineSpool.spool_weight, 140);
      assert.equal(inlineSpool.filament.vendor.name, 'Polymaker');
      assert.equal(inlineSpool.filament.material, 'ASA');
      assert.equal(inlineSpool.filament.color_hex, '555A60');

      const badUseBoth = await fetch(`${baseUrl}/api/v1/spool/${inlineSpool.id}/use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_weight: 10, use_length: 1000 })
      });
      assert.equal(badUseBoth.status, 400);

      const badUseNone = await fetch(`${baseUrl}/api/v1/spool/${inlineSpool.id}/use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      assert.equal(badUseNone.status, 400);
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
