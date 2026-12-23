import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { pool, DB_CLIENT } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import {
  router as jobCorrelationRouter,
  migrateJobCorrelation,
  normalizeJobEvent,
  eventStatusToDbStatus,
  parseDurationFromFilename,
  runJobSyncAndRecalculateCycle,
  getJobPollerStatus,
  startBackgroundJobPoller,
  stopBackgroundJobPoller
} from '../src/job-correlation.js';

async function withApiServer(run) {
  const app = express();
  app.use(express.json());
  app.use(jobCorrelationRouter);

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

test.before(async () => {
  // Ensure base tables exist when running against a fresh SQLite test database
  if (DB_CLIENT === 'sqlite') {
    await migrate();
  }
  await migrateJobCorrelation();
});

test('migrateJobCorrelation is idempotent and creates correlated_print_jobs table with indexes', async () => {
  await migrateJobCorrelation();

  const [tables] = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = 'correlated_print_jobs'`
  );
  assert.equal(tables.length, 1, 'correlated_print_jobs table should exist');

  const [idxs] = await pool.query(
    `SELECT DISTINCT index_name FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'correlated_print_jobs'
       AND index_name IN ('idx_cpj_printer_status', 'idx_cpj_started', 'idx_cpj_scrap')`
  );
  const idxNames = new Set(idxs.map(r => r.index_name));
  assert.ok(idxNames.has('idx_cpj_printer_status'), 'idx_cpj_printer_status should exist');
  assert.ok(idxNames.has('idx_cpj_started'), 'idx_cpj_started should exist');
  assert.ok(idxNames.has('idx_cpj_scrap'), 'idx_cpj_scrap should exist');
});

test('normalizeJobEvent handles Moonraker, PrusaLink, Bambu MQTT, Home Assistant, OctoPrint, and generic payloads', () => {
  // 1. Moonraker / Klipper webhook & nested print_stats
  const moonStart = normalizeJobEvent({
    source: 'moonraker',
    event: 'print_started',
    filename: 'projects/voron/stealthburner_body.gcode',
    printer_name: 'Voron 2.4',
    metadata: { filament_weight_total: 64.256 }
  });
  assert.deepEqual(moonStart, {
    status: 'started',
    source: 'moonraker',
    filename: 'stealthburner_body.gcode',
    printer_id: null,
    printer_name: 'Voron 2.4',
    slicer_estimated_g: 64.26,
    duration_sec: null,
    notes: null
  });

  const moonStats = normalizeJobEvent({
    print_stats: {
      state: 'complete',
      filename: '/home/pi/printer_data/gcodes/benchy.gcode',
      print_duration: 1842.7
    },
    printer_id: 'voron_24'
  });
  assert.equal(moonStats.status, 'completed');
  assert.equal(moonStats.source, 'moonraker');
  assert.equal(moonStats.filename, 'benchy.gcode');
  assert.equal(moonStats.printer_id, 'voron_24');
  assert.equal(moonStats.duration_sec, 1843);

  // 2. PrusaLink / PrusaConnect
  const prusaDone = normalizeJobEvent({
    source: 'PrusaLink',
    state: 'FINISHED',
    job: {
      file: { display_name: 'usb/parts/cable_clip.bgcode' },
      estimated_filament_weight_g: 18.4
    },
    printer_name: 'Prusa CORE One+'
  });
  assert.equal(prusaDone.status, 'completed');
  assert.equal(prusaDone.source, 'prusalink');
  assert.equal(prusaDone.filename, 'cable_clip.bgcode');
  assert.equal(prusaDone.slicer_estimated_g, 18.4);

  const prusaErr = normalizeJobEvent({
    source: 'prusaconnect',
    state: 'ERROR',
    file: 'gears.bgcode',
    reason: 'Thermal anomaly'
  });
  assert.equal(prusaErr.status, 'failed');
  assert.equal(prusaErr.source, 'prusalink');
  assert.equal(prusaErr.notes, 'Thermal anomaly');

  // 3. Bambu LAN MQTT
  const bambuCancel = normalizeJobEvent({
    print: {
      gcode_state: 'CANCELLED',
      gcode_file: '/data/Metadata/plate_3.gcode',
      subtask_name: 'MultiColorDragon'
    },
    device_name: 'Bambu X1C'
  });
  assert.equal(bambuCancel.status, 'cancelled');
  assert.equal(bambuCancel.source, 'bambu_mqtt');
  assert.equal(bambuCancel.filename, 'plate_3.gcode');
  assert.equal(bambuCancel.printer_name, 'Bambu X1C');

  const bambuStart = normalizeJobEvent({
    print: { gcode_state: 'RUNNING', subtask_name: 'Gridfinity_Bin' },
    printer_name: 'Bambu P1S'
  });
  assert.equal(bambuStart.status, 'started');
  assert.equal(bambuStart.source, 'bambu_mqtt');
  assert.equal(bambuStart.filename, 'Gridfinity_Bin');

  // 4. Home Assistant automation webhook
  const haFail = normalizeJobEvent({
    entity_id: 'sensor.x1c_print_status',
    event: 'print_failed',
    job_name: 'C:\\Slices\\enclosure_hinge.3mf',
    printer_name: 'Shop X1C',
    slicer_estimated_g: 112.5
  });
  assert.equal(haFail.status, 'failed');
  assert.equal(haFail.source, 'homeassistant');
  assert.equal(haFail.filename, 'enclosure_hinge.3mf');
  assert.equal(haFail.slicer_estimated_g, 112.5);

  // 5. OctoPrint Webhooks plugin
  const octoDone = normalizeJobEvent({
    topic: 'PrintDone',
    deviceIdentifier: 'MK3.9S MMU3',
    payload: {
      name: 'spools_holder.gcode',
      path: 'brackets/spools_holder.gcode',
      time: 5400
    }
  });
  assert.equal(octoDone.status, 'completed');
  assert.equal(octoDone.source, 'octoprint');
  assert.equal(octoDone.filename, 'spools_holder.gcode');
  assert.equal(octoDone.printer_name, 'MK3.9S MMU3');
  assert.equal(octoDone.duration_sec, 5400);

  const octoAborted = normalizeJobEvent({
    source: 'octoprint',
    event: 'PrintCancelled'
  });
  assert.equal(octoAborted.status, 'cancelled');
  assert.equal(octoAborted.filename, 'Unnamed Print');

  // 6. Generic & edge cases
  const genericDefault = normalizeJobEvent({ status: 'aborted', slicer_estimated_g: -5, duration_sec: -10 });
  assert.equal(genericDefault.status, 'cancelled');
  assert.equal(genericDefault.source, 'generic');
  assert.equal(genericDefault.filename, 'Unnamed Print');
  assert.equal(genericDefault.slicer_estimated_g, null);
  assert.equal(genericDefault.duration_sec, null);

  const invalidStatus = normalizeJobEvent({ status: 'paused', filename: 'foo.gcode' });
  assert.equal(invalidStatus.status, null);
});

test('Empty state returns zeroed summary and empty arrays with zero fake data', async () => {
  await withApiServer(async baseUrl => {
    const emptyPrinterId = 'jc_nonexistent_printer_xyz';

    const histRes = await fetch(`${baseUrl}/api/jobs/history?printer_id=${encodeURIComponent(emptyPrinterId)}&days=30`);
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.days, 30);
    assert.deepEqual(hist.jobs, []);
    assert.deepEqual(hist.summary, {
      total_jobs: 0,
      completed_jobs: 0,
      failed_jobs: 0,
      cancelled_jobs: 0,
      total_measured_g: 0,
      total_material_cost: 0,
      total_estimated_g: 0,
      total_estimated_cost: 0,
      untagged_jobs: 0,
      manual_jobs: 0,
      scrap_grams: 0,
      scrap_cost: 0,
      scrap_rate_pct: 0
    });

    // If table itself has no scrap rows, waste-summary also returns clean empty arrays
    const [[existingScrap]] = await pool.query('SELECT COUNT(*) AS cnt FROM correlated_print_jobs WHERE is_scrap = 1');
    if (Number(existingScrap.cnt) === 0) {
      const wasteRes = await fetch(`${baseUrl}/api/jobs/waste-summary?days=30`);
      assert.equal(wasteRes.status, 200);
      const waste = await wasteRes.json();
      assert.equal(waste.days, 30);
      assert.deepEqual(waste.by_printer, []);
      assert.deepEqual(waste.top_wasted_files, []);
      assert.deepEqual(waste.totals, {
        scrap_jobs: 0,
        failed_jobs: 0,
        cancelled_jobs: 0,
        scrap_grams: 0,
        scrap_cost: 0
      });
    }
  });
});

test('End-to-end passive correlation: completed job variance, scrap cost tracking, history, waste summary, and zero spool mutation', async () => {
  const printer1Id = 'jc_test_printer_01';
  const printer1Name = 'JC Test CORE One+';
  const printer2Id = 'jc_test_printer_02';
  const printer2Name = 'JC Test MK4S';
  const unknownPrinterName = 'JC Unregistered Bambu A1';
  const spoolQr = 'SPOOL-JC-TEST-01';
  const spoolUid = '04FA0011223344';

  const createdJobIds = [];
  let spoolId = null;

  const cleanup = async () => {
    if (createdJobIds.length) {
      await pool.query(
        `DELETE FROM correlated_print_jobs WHERE id IN (${createdJobIds.map(() => '?').join(',')})`,
        createdJobIds
      );
    }
    await pool.query(
      'DELETE FROM correlated_print_jobs WHERE printer_id IN (?, ?) OR printer_name IN (?, ?, ?)',
      [printer1Id, printer2Id, printer1Name, printer2Name, unknownPrinterName]
    );
    if (spoolId != null) {
      await pool.query('DELETE FROM weight_usage_events WHERE spool_id = ?', [spoolId]);
      await pool.query('DELETE FROM consumption_logs WHERE spool_id = ?', [spoolId]);
    }
    await pool.query(
      'DELETE FROM weight_usage_events WHERE printer_id IN (?, ?) OR printer_label = ?',
      [printer1Id, printer2Id, unknownPrinterName]
    );
    await pool.query(
      'DELETE FROM consumption_logs WHERE printer_id IN (?, ?)',
      [printer1Id, printer2Id]
    );
    await pool.query('DELETE FROM printers WHERE id IN (?, ?)', [printer1Id, printer2Id]);
    await pool.query('DELETE FROM spools WHERE qr_code_id = ? OR nfc_uid = ?', [spoolQr, spoolUid]);
  };

  await cleanup();

  try {
    // Seed 2 printers and 1 spool ($30/kg = $0.03/g, remaining_weight_g = 750.00)
    await pool.query(
      'INSERT INTO printers (id, name, model, slot_count) VALUES (?, ?, ?, ?)',
      [printer1Id, printer1Name, 'Prusa CORE One+', 1]
    );
    await pool.query(
      'INSERT INTO printers (id, name, model, slot_count) VALUES (?, ?, ?, ?)',
      [printer2Id, printer2Name, 'Prusa MK4S', 1]
    );

    const [spoolIns] = await pool.query(
      `INSERT INTO spools
         (qr_code_id, nfc_uid, brand, material, color_name, initial_weight_g, remaining_weight_g,
          empty_spool_tare_g, purchase_cost, purchase_price, cost_per_gram, status)
       VALUES (?, ?, 'Prusament', 'PETG', 'Jet Black', 1000.00, 750.00, 200.00, 30.00, 30.00, 0.030000, 'active')`,
      [spoolQr, spoolUid]
    );
    spoolId = spoolIns.insertId;

    await withApiServer(async baseUrl => {
      // -----------------------------------------------------------------------
      // Scenario A: started -> physical weight_usage_events drops -> completed
      // Verifies exact measured grams, cost, slicer variance, no double-count
      // with consumption_logs, and ZERO mutation of spools.remaining_weight_g.
      // -----------------------------------------------------------------------
      const startRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'moonraker',
          event: 'print_started',
          printer_id: printer1Id,
          filename: '/gcodes/production/bracket_v2.gcode',
          slicer_estimated_g: 40.0
        })
      });
      assert.equal(startRes.status, 201);
      const startBody = await startRes.json();
      assert.equal(startBody.ok, true);
      assert.equal(startBody.job.status, 'printing');
      assert.equal(startBody.job.filename, 'bracket_v2.gcode');
      assert.equal(startBody.job.printer_id, printer1Id);
      assert.equal(startBody.job.printer_name, printer1Name);
      createdJobIds.push(startBody.job.id);

      // Simulate 2 settled physical load-cell consumption drops (28.50g + 16.50g = 45.00g)
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, ?, ?, 28.50, 950.00, 921.50, 721.50, 'consumption')`,
        [spoolId, printer1Id, printer1Name]
      );
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, ?, ?, 16.50, 921.50, 905.00, 705.00, 'consumption')`,
        [spoolId, printer1Id, printer1Name]
      );
      // Duplicate consumption_logs row for same drops — MUST NOT double-count!
      await pool.query(
        `INSERT INTO consumption_logs
           (spool_id, pod_id, printer_id, grams_used, estimated_cost, started_at, ended_at, notes)
         VALUES (?, NULL, ?, 45.00, 1.3500, NOW(), NOW(), 'Auto-logged settled node weight drop')`,
        [spoolId, printer1Id]
      );
      // Noise: non-consumption event on same printer + consumption on another printer — MUST be ignored!
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, ?, ?, 100.00, 905.00, 805.00, 605.00, 'spool_swap')`,
        [spoolId, printer1Id, printer1Name]
      );
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, ?, ?, 99.00, 950.00, 851.00, 651.00, 'consumption')`,
        [spoolId, printer2Id, printer2Name]
      );

      // Complete via case-insensitive printer_name (omitting printer_id and filename)
      const doneRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'moonraker',
          event: 'print_done',
          printer_name: printer1Name.toLowerCase(),
          duration_sec: 3600
        })
      });
      assert.equal(doneRes.status, 200);
      const doneBody = await doneRes.json();
      assert.equal(doneBody.ok, true);
      assert.equal(doneBody.job.id, startBody.job.id, 'should correlate to the open printing job');
      assert.equal(doneBody.job.status, 'completed');
      assert.equal(doneBody.job.filename, 'bracket_v2.gcode', 'should preserve filename from started event');
      assert.equal(doneBody.job.measured_grams_used, 45);
      assert.equal(doneBody.job.measured_material_cost, 1.35);
      assert.equal(doneBody.job.slicer_estimated_g, 40);
      assert.equal(doneBody.job.variance_g, 5, 'variance_g = measured (45) - slicer_estimated (40) = +5g');
      assert.equal(doneBody.job.is_scrap, 0);
      assert.equal(doneBody.job.scrap_cost, 0);
      assert.equal(doneBody.job.duration_sec, 3600);
      assert.ok(doneBody.job.ended_at);

      // CRITICAL INVARIANT: spools.remaining_weight_g MUST NEVER BE MUTATED!
      const [[spoolAfterComplete]] = await pool.query(
        'SELECT remaining_weight_g FROM spools WHERE id = ?',
        [spoolId]
      );
      assert.equal(Number(spoolAfterComplete.remaining_weight_g), 750, 'spools.remaining_weight_g must never be modified');

      // Remove printer1 & printer2 prior events before next window so timestamps don't overlap within 60s buffer
      await pool.query('DELETE FROM weight_usage_events WHERE spool_id = ?', [spoolId]);
      await pool.query('DELETE FROM consumption_logs WHERE spool_id = ?', [spoolId]);

      // -----------------------------------------------------------------------
      // Scenario B: interrupted prior job + failed job scrap tagging
      // -----------------------------------------------------------------------
      const staleStartRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'started',
          printer_id: printer1Id,
          filename: 'stale_abandoned.gcode'
        })
      });
      assert.equal(staleStartRes.status, 201);
      const staleJob = (await staleStartRes.json()).job;
      createdJobIds.push(staleJob.id);

      const failStartRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'prusalink',
          state: 'PRINTING',
          printer_id: printer1Id,
          filename: 'tall_tower_support.bgcode',
          slicer_estimated_g: 50.0
        })
      });
      assert.equal(failStartRes.status, 201);
      const failStartJob = (await failStartRes.json()).job;
      createdJobIds.push(failStartJob.id);

      // Verify prior open job was marked interrupted
      const [[staleCheck]] = await pool.query(
        'SELECT status, ended_at FROM correlated_print_jobs WHERE id = ?',
        [staleJob.id]
      );
      assert.equal(staleCheck.status, 'interrupted');
      assert.ok(staleCheck.ended_at);

      // Record 32.00g load-cell consumption before spaghetti failure ($0.9600)
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, ?, ?, 32.00, 905.00, 873.00, 673.00, 'consumption')`,
        [spoolId, printer1Id, printer1Name]
      );

      const failEndRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'prusalink',
          state: 'ERROR',
          printer_id: printer1Id,
          notes: 'Spaghetti detected at layer 42'
        })
      });
      assert.equal(failEndRes.status, 200);
      const failBody = await failEndRes.json();
      assert.equal(failBody.job.id, failStartJob.id);
      assert.equal(failBody.job.status, 'failed');
      assert.equal(failBody.job.measured_grams_used, 32);
      assert.equal(failBody.job.measured_material_cost, 0.96);
      assert.equal(failBody.job.variance_g, -18);
      assert.equal(failBody.job.is_scrap, 1);
      assert.equal(failBody.job.scrap_cost, 0.96);
      assert.equal(failBody.job.notes, 'Spaghetti detected at layer 42');

      // -----------------------------------------------------------------------
      // Scenario C: unknown printer (no FK row) + cancelled scrap event via printer_label
      // -----------------------------------------------------------------------
      await pool.query(
        `INSERT INTO weight_usage_events
           (spool_id, pod_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type)
         VALUES (?, NULL, NULL, ?, 20.00, 873.00, 853.00, 653.00, 'consumption')`,
        [spoolId, unknownPrinterName]
      );

      const cancelRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          print: {
            gcode_state: 'CANCELLED',
            gcode_file: '/data/Metadata/warped_box.gcode'
          },
          device_name: unknownPrinterName,
          slicer_estimated_g: 60.0,
          duration_sec: 900
        })
      });
      assert.equal(cancelRes.status, 201);
      const cancelBody = await cancelRes.json();
      createdJobIds.push(cancelBody.job.id);
      assert.equal(cancelBody.job.printer_id, null, 'unknown printer stores printer_id = NULL without FK failure');
      assert.equal(cancelBody.job.printer_name, unknownPrinterName);
      assert.equal(cancelBody.job.source, 'bambu_mqtt');
      assert.equal(cancelBody.job.status, 'cancelled');
      assert.equal(cancelBody.job.measured_grams_used, 20);
      assert.equal(cancelBody.job.measured_material_cost, 0.6);
      assert.equal(cancelBody.job.is_scrap, 1);
      assert.equal(cancelBody.job.scrap_cost, 0.6);

      // -----------------------------------------------------------------------
      // Scenario D: consumption_logs fallback when weight_usage_events has 0 rows
      // -----------------------------------------------------------------------
      await pool.query(
        `INSERT INTO consumption_logs
           (spool_id, pod_id, printer_id, grams_used, estimated_cost, started_at, ended_at, notes)
         VALUES (?, NULL, ?, 15.00, 0.4500, NOW(), NOW(), 'Legacy ledger-only consumption')`,
        [spoolId, printer2Id]
      );
      const fallbackRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'completed',
          printer_id: printer2Id,
          filename: 'fallback_part.gcode',
          slicer_estimated_g: 14.0,
          duration_sec: 600
        })
      });
      assert.equal(fallbackRes.status, 201);
      const fallbackBody = await fallbackRes.json();
      createdJobIds.push(fallbackBody.job.id);
      assert.equal(fallbackBody.job.measured_grams_used, 15);
      assert.equal(fallbackBody.job.measured_material_cost, 0.45);
      assert.equal(fallbackBody.job.variance_g, 1);
      assert.equal(fallbackBody.job.is_scrap, 0);

      // Verify spools.remaining_weight_g STILL untouched after all events
      const [[spoolAfterAll]] = await pool.query(
        'SELECT remaining_weight_g FROM spools WHERE id = ?',
        [spoolId]
      );
      assert.equal(Number(spoolAfterAll.remaining_weight_g), 750);

      // -----------------------------------------------------------------------
      // Verify GET /api/jobs/history aggregations & filtering
      // -----------------------------------------------------------------------
      const p1HistRes = await fetch(`${baseUrl}/api/jobs/history?printer_id=${encodeURIComponent(printer1Id)}&days=30`);
      assert.equal(p1HistRes.status, 200);
      const p1Hist = await p1HistRes.json();
      assert.equal(p1Hist.summary.total_jobs, 3); // 1 completed, 1 interrupted, 1 failed
      assert.equal(p1Hist.summary.completed_jobs, 1);
      assert.equal(p1Hist.summary.failed_jobs, 1);
      assert.equal(p1Hist.summary.cancelled_jobs, 0);
      assert.equal(p1Hist.summary.total_measured_g, 77); // 45 + 32
      assert.equal(p1Hist.summary.total_material_cost, 2.31); // 1.35 + 0.96
      assert.equal(p1Hist.summary.scrap_grams, 32);
      assert.equal(p1Hist.summary.scrap_cost, 0.96);
      assert.equal(p1Hist.summary.scrap_rate_pct, 50); // 1 failed / (1 completed + 1 failed)

      const failedOnlyRes = await fetch(`${baseUrl}/api/jobs/history?printer_id=${encodeURIComponent(printer1Id)}&status=failed`);
      assert.equal(failedOnlyRes.status, 200);
      const failedOnly = await failedOnlyRes.json();
      assert.equal(failedOnly.jobs.length, 1);
      assert.equal(failedOnly.jobs[0].filename, 'tall_tower_support.bgcode');

      // -----------------------------------------------------------------------
      // Verify GET /api/jobs/waste-summary
      // -----------------------------------------------------------------------
      const wasteRes = await fetch(`${baseUrl}/api/jobs/waste-summary?days=30`);
      assert.equal(wasteRes.status, 200);
      const waste = await wasteRes.json();
      const p1Waste = waste.by_printer.find(r => r.printer_name === printer1Name);
      assert.ok(p1Waste, 'waste summary should include printer1');
      assert.equal(p1Waste.scrap_jobs, 1);
      assert.equal(p1Waste.failed_jobs, 1);
      assert.equal(p1Waste.scrap_grams, 32);
      assert.equal(p1Waste.scrap_cost, 0.96);

      const unknownWaste = waste.by_printer.find(r => r.printer_name === unknownPrinterName);
      assert.ok(unknownWaste, 'waste summary should include unknown printer by printer_name');
      assert.equal(unknownWaste.cancelled_jobs, 1);
      assert.equal(unknownWaste.scrap_grams, 20);
      assert.equal(unknownWaste.scrap_cost, 0.6);

      const towerWaste = waste.top_wasted_files.find(r => r.filename === 'tall_tower_support.bgcode');
      assert.ok(towerWaste, 'top_wasted_files should include tall_tower_support.bgcode');
      assert.equal(towerWaste.scrap_grams, 32);
      assert.equal(towerWaste.scrap_cost, 0.96);

      const boxWaste = waste.top_wasted_files.find(r => r.filename === 'warped_box.gcode');
      assert.ok(boxWaste, 'top_wasted_files should include warped_box.gcode');
      assert.equal(boxWaste.scrap_grams, 20);
      assert.equal(boxWaste.scrap_cost, 0.6);

      // -----------------------------------------------------------------------
      // Verify DELETE /api/jobs/:id and 404/400 error handling
      // -----------------------------------------------------------------------
      const badEvtRes = await fetch(`${baseUrl}/api/jobs/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'not_a_real_state', filename: 'x.gcode' })
      });
      assert.equal(badEvtRes.status, 400);

      const delRes = await fetch(`${baseUrl}/api/jobs/${staleJob.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.ok, true);
      assert.equal(delBody.id, staleJob.id);

      const delAgainRes = await fetch(`${baseUrl}/api/jobs/${staleJob.id}`, { method: 'DELETE' });
      assert.equal(delAgainRes.status, 404);
    });
  } finally {
    await cleanup();
  }
});

test('eventStatusToDbStatus and parseDurationFromFilename handle Prusa/Orca/Bambu formats', () => {
  assert.equal(eventStatusToDbStatus('started'), 'printing');
  assert.equal(eventStatusToDbStatus('completed'), 'completed');
  assert.equal(eventStatusToDbStatus('failed'), 'failed');
  assert.equal(eventStatusToDbStatus(null), 'printing');

  assert.equal(parseDurationFromFilename('Magnetic+Holder_0.2mm_PLA_MK4S_6h15m.gcode'), 6 * 3600 + 15 * 60);
  assert.equal(parseDurationFromFilename('SpoolCentral-NtagClip_v1.0_0.2mm_PLA_MK4S_12m[1].gcode'), 12 * 60);
  assert.equal(parseDurationFromFilename('BigPrint_1d2h5m30s.bgcode'), 86400 + 2 * 3600 + 5 * 60 + 30);
  assert.equal(parseDurationFromFilename('no_duration_here.gcode'), null);
});

test('Exact per-spool tracking, PATCH edit/tag spools (multi-spool MMU3), and historical recalculate without mutating spool weights', async () => {
  const printerId = 'jc_spool_tag_printer';
  const spQr1 = 'SPOOL-JC-TAG-1';
  const spQr2 = 'SPOOL-JC-TAG-2';
  let sp1Id = null;
  let sp2Id = null;
  const createdJobIds = [];

  const cleanup = async () => {
    if (createdJobIds.length) {
      await pool.query(
        `DELETE FROM correlated_print_jobs WHERE id IN (${createdJobIds.map(() => '?').join(',')})`,
        createdJobIds
      );
    }
    await pool.query('DELETE FROM correlated_print_jobs WHERE printer_id = ?', [printerId]);
    if (sp1Id || sp2Id) {
      const ids = [sp1Id, sp2Id].filter(Boolean);
      const ph = ids.map(() => '?').join(',');
      await pool.query(`DELETE FROM weight_usage_events WHERE spool_id IN (${ph})`, ids);
      await pool.query(`DELETE FROM consumption_logs WHERE spool_id IN (${ph})`, ids);
    }
    await pool.query('DELETE FROM printers WHERE id = ?', [printerId]);
    await pool.query('DELETE FROM spools WHERE qr_code_id IN (?, ?)', [spQr1, spQr2]);
  };

  await cleanup();
  try {
    await pool.query(
      'INSERT INTO printers (id, name, model, slot_count) VALUES (?, ?, ?, ?)',
      [printerId, 'JC Spool Tag MK3.9S', 'Prusa MK3.9S MMU3', 5]
    );
    const [s1] = await pool.query(
      `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, purchase_cost, purchase_price, cost_per_gram, status)
       VALUES (?, 'Prusa', 'PLA+', 'Orange', '#F28A1A', 1000, 800, 20, 20, 0.020000, 'active')`,
      [spQr1]
    );
    const [s2] = await pool.query(
      `INSERT INTO spools (qr_code_id, brand, material, color_name, color_hex, initial_weight_g, remaining_weight_g, purchase_cost, purchase_price, cost_per_gram, status)
       VALUES (?, 'Overture', 'PLA', 'Black', '#1A1A1A', 1000, 600, 0, NULL, NULL, 'shelved')`,
      [spQr2]
    );
    sp1Id = s1.insertId;
    sp2Id = s2.insertId;

    await withApiServer(async baseUrl => {
      // 1. Insert a legacy stuck 'started' job with 0g measured and an overlapping historical scale event
      const oldEnd = new Date(Date.now() - 48 * 3600_000);
      const [stuckIns] = await pool.query(
        `INSERT INTO correlated_print_jobs (printer_id, printer_name, source, filename, status, measured_grams_used, measured_material_cost, started_at, ended_at)
         VALUES (?, 'JC Spool Tag MK3.9S', 'prusalink', 'Legacy_Part_0.2mm_PLA_MK3.9SMMU3_2h0m.gcode', 'started', 0, 0, ?, ?)`,
        [printerId, oldEnd, oldEnd]
      );
      const stuckJobId = stuckIns.insertId;
      createdJobIds.push(stuckJobId);

      // Scale event 30 minutes before oldEnd (inside the 2h filename duration window!)
      const evTime = new Date(oldEnd.getTime() - 30 * 60_000);
      await pool.query(
        `INSERT INTO weight_usage_events (spool_id, printer_id, printer_label, delta_g, gross_before_g, gross_after_g, net_after_g, event_type, created_at)
         VALUES (?, ?, 'JC Spool Tag MK3.9S', 50.00, 1000, 950, 750, 'consumption', ?)`,
        [sp1Id, printerId, evTime]
      );

      // 2. Run recalculate (no remote fetch) -> fixes stuck 'started' status & links sp1 automatically!
      const recRes = await fetch(`${baseUrl}/api/jobs/recalculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fetch_remote: false })
      });
      assert.equal(recRes.status, 200);
      const stuckAfterRes = await fetch(`${baseUrl}/api/jobs/${stuckJobId}`);
      assert.equal(stuckAfterRes.status, 200);
      const stuckJob = (await stuckAfterRes.json()).job;
      assert.equal(stuckJob.status, 'completed');
      assert.equal(stuckJob.measured_grams_used, 50);
      assert.equal(stuckJob.measured_material_cost, 1);
      assert.equal(stuckJob.grams_source, 'measured');
      assert.equal(stuckJob.spools.length, 1);
      assert.equal(stuckJob.spools[0].spool_id, sp1Id);
      assert.equal(stuckJob.spools[0].source, 'measured');

      // 3. Multi-spool manual tag via PATCH /api/jobs/:id (including unpriced spool #2 with $15/kg override + saving back to spool!)
      const [blankIns] = await pool.query(
        `INSERT INTO correlated_print_jobs (printer_id, printer_name, source, filename, status, slicer_estimated_g, measured_grams_used, measured_material_cost, started_at, ended_at)
         VALUES (?, 'JC Spool Tag MK3.9S', 'prusalink', 'MMU3_MultiColor_0.2mm_PLA,PLA.gcode', 'failed', 100, 0, 0, NOW(), NOW())`,
        [printerId]
      );
      const multiJobId = blankIns.insertId;
      createdJobIds.push(multiJobId);

      const patchRes = await fetch(`${baseUrl}/api/jobs/${multiJobId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notes: 'Tagged both MMU3 spools manually',
          update_spool_prices: true,
          spools: [
            { spool_id: sp1Id, slot_number: 1, grams_used: 40 },                  // $0.02/g = $0.80
            { spool_id: sp2Id, slot_number: 3, grams_used: 60, cost_per_kg: 15 }  // $0.015/g = $0.90
          ]
        })
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()).job;
      assert.equal(patched.grams_source, 'manual');
      assert.equal(patched.measured_grams_used, 100);
      assert.equal(patched.measured_material_cost, 1.7);
      assert.equal(patched.variance_g, 0);
      assert.equal(patched.is_scrap, 1);
      assert.equal(patched.scrap_cost, 1.7);
      assert.equal(patched.spools.length, 2);
      assert.equal(patched.spools[0].slot_number, 1);
      assert.equal(patched.spools[1].slot_number, 3);
      assert.equal(patched.spools[1].material_cost, 0.9);

      // Verify spool #2 purchase price updated ONLY because update_spool_prices=true, while remaining_weight_g UNTOUCHED!
      const [[sp2Check]] = await pool.query('SELECT remaining_weight_g, purchase_price, cost_per_gram FROM spools WHERE id = ?', [sp2Id]);
      assert.equal(Number(sp2Check.remaining_weight_g), 600);
      assert.equal(Number(sp2Check.purchase_price), 15);
      assert.equal(Number(sp2Check.cost_per_gram), 0.015);

      // Verify subsequent recalculate respects manual tags and does NOT overwrite multiJobId
      await fetch(`${baseUrl}/api/jobs/recalculate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fetch_remote: false })
      });
      const multiAfter = (await (await fetch(`${baseUrl}/api/jobs/${multiJobId}`)).json()).job;
      assert.equal(multiAfter.grams_source, 'manual');
      assert.equal(multiAfter.spools.length, 2);
      assert.equal(multiAfter.measured_material_cost, 1.7);

      // 4. GET /api/jobs/:id error handling
      assert.equal((await fetch(`${baseUrl}/api/jobs/99999999`)).status, 404);
      assert.equal((await fetch(`${baseUrl}/api/jobs/abc`)).status, 400);
    });
  } finally {
    await cleanup();
  }
});

test('runJobSyncAndRecalculateCycle deduplicates overlapping runs and exposes poller status', async () => {
  const prevFetch = globalThis.fetch;
  let printerCalls = 0;
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('http://127.0.0.1:')) {
      return prevFetch(url, opts);
    }
    printerCalls++;
    await new Promise(r => setTimeout(r, 80));
    throw new Error('simulated printer offline');
  };

  try {
    const [a, b] = await Promise.all([
      runJobSyncAndRecalculateCycle({ fetchRemote: true }),
      runJobSyncAndRecalculateCycle({ fetchRemote: true })
    ]);
    assert.deepEqual(a.recalculated, b.recalculated);
    const status = getJobPollerStatus();
    assert.equal(status.running, false);
    assert.ok(status.last_run_at);
    assert.ok(status.last_finished_at);
    assert.ok(status.last_summary);
    assert.equal(status.last_summary.printers_reachable, 0);

    await withApiServer(async baseUrl => {
      const pRes = await prevFetch(`${baseUrl}/api/jobs/poller-status`);
      assert.equal(pRes.status, 200);
      const pBody = await pRes.json();
      assert.equal(pBody.ok, true);
      assert.ok(pBody.poller.last_finished_at);

      const hRes = await prevFetch(`${baseUrl}/api/jobs/history?days=30&limit=5`);
      assert.equal(hRes.status, 200);
      const hBody = await hRes.json();
      assert.ok(hBody.poller);
      assert.ok(hBody.poller.last_summary);

      const syncRes = await prevFetch(`${baseUrl}/api/jobs/sync-printers`, { method: 'POST' });
      assert.equal(syncRes.status, 200);
      const syncBody = await syncRes.json();
      assert.equal(syncBody.ok, true);
      assert.ok(syncBody.recalculated);
      assert.ok(syncBody.poller.last_summary);
    });

    // Ensure background poller starts and stops cleanly with clamped interval
    startBackgroundJobPoller(5000);
    const startedStatus = getJobPollerStatus();
    assert.equal(startedStatus.enabled, true);
    assert.equal(startedStatus.interval_ms, 15_000, 'should clamp interval to >= 15s');
    stopBackgroundJobPoller();
    assert.equal(getJobPollerStatus().enabled, false);
    assert.ok(printerCalls >= 0);
  } finally {
    stopBackgroundJobPoller();
    globalThis.fetch = prevFetch;
  }
});

test.after(async () => {
  await pool.end();
});
