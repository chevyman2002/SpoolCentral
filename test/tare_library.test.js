import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { router as nodesRouter } from '../src/nodes.js';
import { router as tareRouter, resolveEffectiveTare, computeNetAndPercentage } from '../src/tare.js';
import { pool } from '../src/db.js';

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use(nodesRouter);
  app.use(tareRouter);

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

test('resolveEffectiveTare & computeNetAndPercentage follow precedence and clamp bounds', () => {
  assert.equal(resolveEffectiveTare({ spoolCustomTare: 185, spoolProfileWeight: 140, spoolLegacyTare: 200 }), 185);
  assert.equal(resolveEffectiveTare({ spoolCustomTare: null, spoolProfileWeight: 140, spoolLegacyTare: 200 }), 140);
  assert.equal(resolveEffectiveTare({ spoolCustomTare: null, spoolProfileWeight: null, spoolLegacyTare: 215 }), 215);
  assert.equal(resolveEffectiveTare({ nodeCustomTare: 155 }), 155);
  assert.equal(resolveEffectiveTare({ nodeProfileWeight: 250 }), 250);
  assert.equal(resolveEffectiveTare({}), 200);

  assert.deepEqual(computeNetAndPercentage(640, 140, 1000), {
    empty_tare_grams: 140,
    net_filament_grams: 500,
    remaining_percentage: 50
  });
  assert.deepEqual(computeNetAndPercentage(120, 140, 1000), {
    empty_tare_grams: 140,
    net_filament_grams: 0,
    remaining_percentage: 0
  });
  assert.deepEqual(computeNetAndPercentage(1250, 200, 1000), {
    empty_tare_grams: 200,
    net_filament_grams: 1050,
    remaining_percentage: 100
  });
  assert.deepEqual(computeNetAndPercentage(null, 200, 1000), {
    empty_tare_grams: 200,
    net_filament_grams: null,
    remaining_percentage: null
  });
});

test('Tare Library: baseline profiles seeded and CRUD works cleanly', async () => {
  await withServer(async baseUrl => {
    const listRes = await fetch(`${baseUrl}/api/tare-profiles`);
    assert.equal(listRes.status, 200);
    const profiles = await listRes.json();
    const has = (brand, mat) => profiles.find(p => p.brand === brand && p.spool_material === mat);
    assert.ok(has('Prusament', 'Plastic'));
    assert.ok(has('Overture', 'Cardboard'));
    assert.ok(has('Inland', 'Cardboard'));
    assert.ok(has('Sunlu', 'Plastic'));
    assert.ok(has('Bambu Lab', 'Reusable'));
    assert.ok(has('Generic', 'Plastic'));

    // Create custom profile
    let createdId = null;
    try {
      const createRes = await fetch(`${baseUrl}/api/tare-profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'TestBrandTare',
          spool_material: 'Cardboard',
          spool_size_grams: 1000,
          empty_weight_grams: 148.5,
          notes: 'Unit test profile'
        })
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      createdId = created.id;
      assert.equal(created.empty_weight_grams, 148.5);
      assert.equal(created.label, 'TestBrandTare Cardboard (1000g)');

      // Update profile
      const patchRes = await fetch(`${baseUrl}/api/tare-profiles/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empty_weight_grams: 151.2 })
      });
      assert.equal(patchRes.status, 200);
      assert.equal((await patchRes.json()).empty_weight_grams, 151.2);

      // Delete profile
      const delRes = await fetch(`${baseUrl}/api/tare-profiles/${created.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      createdId = null;
    } finally {
      if (createdId) await pool.query('DELETE FROM spool_tare_profiles WHERE id = ?', [createdId]);
      await pool.query("DELETE FROM spool_tare_profiles WHERE brand = 'TestBrandTare'");
    }
  });
});

test('Telemetry & GET /api/nodes calculate net_filament_grams & remaining_percentage from tare profile + record-empty-tare calibrates live', async () => {
  await withServer(async baseUrl => {
    const nodeId = 'node-tare-cal-01';
    const uid = '04CA11B8A7E001';
    let spoolId = null;
    let customProfileId = null;

    await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [nodeId]);
    await pool.query('DELETE FROM pods WHERE pod_id = ?', [nodeId]);
    await pool.query('DELETE FROM spools WHERE nfc_uid = ?', [uid]);
    await pool.query("DELETE FROM spool_tare_profiles WHERE brand = 'CalibTestBrand'");

    try {
      // Find Overture Cardboard 1000g baseline profile (140g)
      const [[overtureProf]] = await pool.query(
        "SELECT * FROM spool_tare_profiles WHERE brand = 'Overture' AND spool_material = 'Cardboard' AND spool_size_grams = 1000"
      );
      assert.ok(overtureProf);

      // Insert active spool linked to Overture Cardboard profile (no custom empty_tare_grams override)
      const [spRes] = await pool.query(
        `INSERT INTO spools (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g, empty_spool_tare_g, tare_profile_id, empty_tare_grams, status)
         VALUES ('SPOOL-TARE-1', ?, 'Overture', 'PLA', 'Matte White', 1000.00, 900.00, ?, ?, NULL, 'active')`,
        [uid, overtureProf.empty_weight_grams, overtureProf.id]
      );
      spoolId = spRes.insertId;

      // 1. Send telemetry with gross = 640g -> net = 640 - 140 = 500g (50.0%)
      const t1 = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: nodeId, nfc_uid: uid, gross_weight_g: 640.0, status: 'settled' })
      });
      assert.equal(t1.status, 200);
      const b1 = await t1.json();
      assert.equal(b1.empty_tare_grams, Number(overtureProf.empty_weight_grams));
      assert.equal(b1.net_filament_grams, +(640 - Number(overtureProf.empty_weight_grams)).toFixed(2));
      assert.equal(b1.remaining_percentage, +(((640 - Number(overtureProf.empty_weight_grams)) / 1000) * 100).toFixed(1));

      // Verify GET /api/nodes/:id also computes live net_filament_grams and remaining_percentage
      const g1 = await (await fetch(`${baseUrl}/api/nodes/${nodeId}`)).json();
      assert.equal(g1.net_filament_grams, b1.net_filament_grams);
      assert.equal(g1.remaining_percentage, b1.remaining_percentage);
      assert.equal(g1.tare_profile_id, overtureProf.id);
      assert.equal(g1.tare_profile_label, 'Overture Cardboard (1000g)');

      // 2. Spool runs empty; scale now reads 143.5g live
      await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: nodeId, nfc_uid: uid, gross_weight_g: 143.5, status: 'settled' })
      });

      // 3. Call POST /api/nodes/:id/record-empty-tare to create a new calibrated tare profile from live scale reading
      const calRes = await fetch(`${baseUrl}/api/nodes/${nodeId}/record-empty-tare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          create_new_profile: true,
          brand: 'CalibTestBrand',
          spool_material: 'Cardboard',
          spool_size_grams: 1000,
          notes: 'Measured empty on bay scale'
        })
      });
      assert.equal(calRes.status, 200);
      const cal = await calRes.json();
      assert.equal(cal.ok, true);
      assert.equal('pod' in cal, false);
      assert.equal(cal.recorded_tare_grams, 143.5);
      assert.equal(cal.profile.brand, 'CalibTestBrand');
      assert.equal(cal.profile.empty_weight_grams, 143.5);
      assert.equal(cal.node.effective_tare_grams, 143.5);
      assert.equal(cal.node.net_filament_grams, 0);
      assert.equal(cal.node.remaining_percentage, 0);
      customProfileId = cal.profile.id;

      // 4. Updating that newly created profile via record-empty-tare with a slightly adjusted reading (144.2g)
      await pool.query('UPDATE pods SET gross_weight_g = 144.2 WHERE pod_id = ?', [nodeId]);
      const calRes2 = await fetch(`${baseUrl}/api/nodes/${nodeId}/record-empty-tare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      assert.equal(calRes2.status, 200);
      const cal2 = await calRes2.json();
      assert.equal(cal2.profile.id, customProfileId);
      assert.equal(cal2.profile.empty_weight_grams, 144.2);
      assert.equal(cal2.node.effective_tare_grams, 144.2);
      assert.equal(cal2.node.net_filament_grams, 0);
    } finally {
      await pool.query('DELETE FROM weight_usage_events WHERE pod_id = ?', [nodeId]);
      await pool.query('DELETE FROM consumption_logs WHERE pod_id = ?', [nodeId]);
      await pool.query('DELETE FROM spool_usage_events WHERE pod_id = ?', [nodeId]);
      await pool.query('DELETE FROM pod_env_readings WHERE pod_id = ?', [nodeId]);
      await pool.query('DELETE FROM pod_commands WHERE target_pod_id = ? OR master_pod_id = ?', [nodeId, nodeId]);
      await pool.query('DELETE FROM pods WHERE pod_id = ?', [nodeId]);
      if (spoolId) await pool.query('DELETE FROM spools WHERE id = ?', [spoolId]);
      if (customProfileId) await pool.query('DELETE FROM spool_tare_profiles WHERE id = ?', [customProfileId]);
      await pool.query("DELETE FROM spool_tare_profiles WHERE brand = 'CalibTestBrand'");
    }
  });
});

test.after(async () => {
  await pool.end();
});
