import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSqlitePool } from '../src/db-sqlite.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function runNodeScript(code, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', exitCode => resolve({ exitCode, stdout, stderr }));
  });
}

async function waitForServer(url, child, timeoutMs = 15000) {
  const start = Date.now();
  let exited = null;
  child.once('exit', (code, signal) => { exited = { code, signal }; });

  while (Date.now() - start < timeoutMs) {
    if (exited) {
      throw new Error(`Server process exited early (code=${exited.code}, signal=${exited.signal})`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

describe('SQLite Adapter (createSqlitePool unit & SQL translation tests)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-sqlite-unit-'));
  const nestedDbPath = path.join(tmpDir, 'nested', 'dir', 'unit.db');
  const pool = createSqlitePool(nestedDbPath);

  after(async () => {
    await pool.end();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('auto-creates parent directories, enables WAL and foreign_keys, and reports metadata', async () => {
    assert.equal(pool.dbClient, 'sqlite');
    assert.equal(fs.existsSync(nestedDbPath), true);

    const [[jm]] = await pool.query('PRAGMA journal_mode');
    assert.equal(String(jm.journal_mode).toLowerCase(), 'wal');

    const [[fk]] = await pool.query('PRAGMA foreign_keys');
    assert.equal(Number(fk.foreign_keys), 1);
  });

  it('supports custom scalar functions (NOW, DATABASE, IF, LEAST, GREATEST, CONCAT, REGEXP, DATE_FORMAT)', async () => {
    const [[row]] = await pool.query(`
      SELECT
        NOW() AS now_ts,
        DATABASE() AS db_name,
        IF(5 > 2, 'yes', 'no') AS if_true,
        IF(0, 'yes', 'no') AS if_false,
        LEAST(COALESCE(NULL, '2026-01-01 10:00:00'), '2026-01-01 12:00:00') AS least_ts,
        LEAST(10, 3, 25) AS least_num,
        GREATEST(0, -15) AS greatest_zero,
        GREATEST(1, 9, 4) AS greatest_num,
        CONCAT('Prusament', ' ', 'Plastic', ' (', 1000, 'g)') AS concat_ok,
        CONCAT('Prusament', NULL, 'g') AS concat_null,
        ('SPOOL-1042' REGEXP '^SPOOL-[0-9]+$') AS re_match,
        ('FIL-1042' REGEXP '^SPOOL-[0-9]+$') AS re_nomatch,
        DATE_FORMAT('2026-12-07 15:30:45', '%Y-%m-%d') AS fmt_day,
        CAST(SUBSTRING('SPOOL-1042', 7) AS UNSIGNED) AS spool_num
    `);

    assert.ok(row.now_ts instanceof Date);
    assert.equal(row.db_name, 'main');
    assert.equal(row.if_true, 'yes');
    assert.equal(row.if_false, 'no');
    assert.ok(row.least_ts instanceof Date);
    assert.equal(row.least_ts.toISOString(), '2026-01-01T10:00:00.000Z');
    assert.equal(row.least_num, 3);
    assert.equal(row.greatest_zero, 0);
    assert.equal(row.greatest_num, 9);
    assert.equal(row.concat_ok, 'Prusament Plastic (1000g)');
    assert.equal(row.concat_null, null);
    assert.equal(row.re_match, 1);
    assert.equal(row.re_nomatch, 0);
    assert.equal(row.fmt_day, '2026-12-07');
    assert.equal(row.spool_num, 1042);
  });

  it('translates DATE_SUB and DATE_ADD intervals with both bound params and literals', async () => {
    const [[row]] = await pool.query(
      `SELECT
         DATE_SUB('2026-06-15 12:00:00', INTERVAL ? DAY) AS sub_days,
         DATE_SUB('2026-06-15 12:00:00', INTERVAL 3 HOUR) AS sub_hours,
         DATE_SUB('2026-06-15 12:00:00', INTERVAL ? MINUTE) AS sub_mins`,
      [5, 30]
    );
    assert.equal(row.sub_days.toISOString(), '2026-06-10T12:00:00.000Z');
    assert.equal(row.sub_hours.toISOString(), '2026-06-15T09:00:00.000Z');
    assert.equal(row.sub_mins.toISOString(), '2026-06-15T11:30:00.000Z');
  });

  it('translates DDL, emulates information_schema, handles UNIQUE errors as ER_DUP_ENTRY, and supports ON DUPLICATE KEY UPDATE', async () => {
    // 1. CREATE TABLE with MySQL-isms + inline INDEX + UNIQUE KEY
    await pool.query(`CREATE TABLE IF NOT EXISTS spool_tare_profiles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      brand VARCHAR(100) NOT NULL,
      spool_material VARCHAR(50) NOT NULL,
      spool_size_grams INT NOT NULL DEFAULT 1000,
      empty_weight_grams DECIMAL(7,2) NOT NULL,
      notes VARCHAR(255) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tare_profile (brand, spool_material, spool_size_grams),
      INDEX idx_tp_brand (brand)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

    await pool.query(`CREATE TABLE IF NOT EXISTS pod_config (
      id INT PRIMARY KEY DEFAULT 1,
      target_tag_url VARCHAR(512) NULL,
      cfg_seq INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

    await pool.query(`CREATE TABLE IF NOT EXISTS printers (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      model VARCHAR(100) NULL,
      slot_count INT NOT NULL DEFAULT 1,
      ip_address VARCHAR(45) NULL,
      notes VARCHAR(500) NULL,
      low_filament_threshold_g DECIMAL(7,2) NOT NULL DEFAULT 50.00
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

    // 2. ALTER TABLE ADD COLUMN with UNIQUE (rewritten to ADD COLUMN + CREATE UNIQUE INDEX)
    await pool.query('ALTER TABLE printers ADD COLUMN serial_code VARCHAR(32) COLLATE utf8mb4_general_ci UNIQUE NULL');
    await pool.query('ALTER TABLE printers MODIFY name VARCHAR(120) NOT NULL');
    await pool.query('ALTER TABLE printers ADD CONSTRAINT fk_dummy FOREIGN KEY (id) REFERENCES printers(id)');

    // 3. information_schema checks
    const [tblRows] = await pool.query(
      'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1',
      ['spool_tare_profiles']
    );
    assert.equal(tblRows.length, 1);

    const [[colInfo]] = await pool.query(
      `SELECT column_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
      ['printers', 'slot_count']
    );
    assert.match(colInfo.column_type, /^int$/i);
    assert.equal(colInfo.is_nullable, 'NO');
    assert.equal(colInfo.column_default, '1');

    const [uqRows] = await pool.query(
      `SELECT 1 FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? AND non_unique = 0 LIMIT 1`,
      ['printers', 'serial_code']
    );
    assert.equal(uqRows.length, 1);

    // 4. ON DUPLICATE KEY UPDATE on pod_config (PK conflict)
    await pool.query(
      'INSERT INTO pod_config (id, cfg_seq) VALUES (1, ?) ON DUPLICATE KEY UPDATE cfg_seq = VALUES(cfg_seq)',
      [1]
    );
    await pool.query(
      'INSERT INTO pod_config (id, cfg_seq) VALUES (1, ?) ON DUPLICATE KEY UPDATE cfg_seq = VALUES(cfg_seq)',
      [7]
    );
    const [[cfg]] = await pool.query('SELECT cfg_seq FROM pod_config WHERE id = 1');
    assert.equal(cfg.cfg_seq, 7);

    // 5. ON DUPLICATE KEY UPDATE on spool_tare_profiles (composite UNIQUE index conflict)
    await pool.query(
      `INSERT INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE empty_weight_grams = VALUES(empty_weight_grams), notes = COALESCE(VALUES(notes), notes)`,
      ['Prusament', 'Plastic', 1000, 201.0, 'Initial']
    );
    await pool.query(
      `INSERT INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE empty_weight_grams = VALUES(empty_weight_grams), notes = COALESCE(VALUES(notes), notes)`,
      ['Prusament', 'Plastic', 1000, 198.5, null]
    );
    const [profiles] = await pool.query('SELECT * FROM spool_tare_profiles WHERE brand = ?', ['Prusament']);
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].empty_weight_grams, 198.5);
    assert.equal(profiles[0].notes, 'Initial');

    // 6. ON DUPLICATE KEY UPDATE on printers (PK conflict)
    await pool.query(
      `INSERT INTO printers (id, name, model, slot_count, serial_code)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), slot_count = VALUES(slot_count)`,
      ['core_one', 'CORE One', 'Prusa CORE One', 1, 'SN-001']
    );
    await pool.query(
      `INSERT INTO printers (id, name, model, slot_count, serial_code)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), slot_count = VALUES(slot_count)`,
      ['core_one', 'CORE One+', 'Prusa CORE One+', 8, 'SN-001']
    );
    const [[pr]] = await pool.query('SELECT name, slot_count FROM printers WHERE id = ?', ['core_one']);
    assert.equal(pr.name, 'CORE One+');
    assert.equal(pr.slot_count, 8);

    // 7. Duplicate UNIQUE constraint raises ER_DUP_ENTRY
    await assert.rejects(
      () => pool.query(
        'INSERT INTO printers (id, name, serial_code) VALUES (?, ?, ?)',
        ['mk4s', 'MK4S', 'SN-001']
      ),
      err => err.code === 'ER_DUP_ENTRY' && String(err.sqlMessage || '').includes('serial_code')
    );
  });

  it('serializes concurrent getConnection() transactions and handles rollback cleanly', async () => {
    const order = [];
    const tx1 = (async () => {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        order.push('tx1:start');
        await conn.query('INSERT INTO printers (id, name) VALUES (?, ?)', ['tx-keep', 'TX Keep']);
        await new Promise(r => setTimeout(r, 40));
        await conn.commit();
        order.push('tx1:commit');
      } finally {
        conn.release();
      }
    })();

    const tx2 = (async () => {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        order.push('tx2:start');
        await conn.query('INSERT INTO printers (id, name) VALUES (?, ?)', ['tx-drop', 'TX Drop']);
        await conn.rollback();
        order.push('tx2:rollback');
      } finally {
        conn.release();
      }
    })();

    await Promise.all([tx1, tx2]);
    assert.deepEqual(order, ['tx1:start', 'tx1:commit', 'tx2:start', 'tx2:rollback']);

    const [kept] = await pool.query('SELECT id FROM printers WHERE id = ?', ['tx-keep']);
    const [dropped] = await pool.query('SELECT id FROM printers WHERE id = ?', ['tx-drop']);
    assert.equal(kept.length, 1);
    assert.equal(dropped.length, 0);
  });
});

describe('SpoolCentral End-to-End SQLite Mode (DB_CLIENT=sqlite)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-sqlite-e2e-'));
  const dbPath = path.join(tmpDir, 'data', 'spoolcentral.db');
  let serverProc = null;
  let baseUrl = '';
  let serverLogs = '';
  let createdSpoolId = null;

  after(async () => {
    if (serverProc && serverProc.exitCode === null) {
      const closed = new Promise(resolve => serverProc.once('exit', resolve));
      serverProc.kill();
      await Promise.race([closed, new Promise(r => setTimeout(r, 3000))]);
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Retry briefly on Windows file lock release
      await new Promise(r => setTimeout(r, 250));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bootstraps a brand-new empty SQLite database via migrate() idempotently and boots src/server.js', async () => {
    // 1. Run migrate() TWICE via child process against a completely empty SQLite path
    const migRes = await runNodeScript(
      `
        import { migrate } from './src/migrate.js';
        import { pool, DB_CLIENT } from './src/db.js';
        if (DB_CLIENT !== 'sqlite') throw new Error('Expected DB_CLIENT=sqlite, got ' + DB_CLIENT);
        await migrate();
        await migrate();
        const [tables] = await pool.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
        const [[tares]] = await pool.query('SELECT COUNT(*) AS cnt FROM spool_tare_profiles');
        console.log(JSON.stringify({ tables: tables.map(t => t.name), tareCount: tares.cnt }));
        await pool.end();
      `,
      { DB_CLIENT: 'sqlite', SQLITE_PATH: dbPath }
    );
    assert.equal(migRes.exitCode, 0, `migrate() failed:\n${migRes.stderr}\n${migRes.stdout}`);
    const lastLine = migRes.stdout.trim().split(/\r?\n/).pop();
    const summary = JSON.parse(lastLine);
    for (const tbl of [
      'spools', 'square_mappings', 'filament_types', 'pods', 'pod_config',
      'pod_env_readings', 'spool_tare_profiles', 'printers', 'printer_slots',
      'consumption_logs', 'weight_usage_events', 'spool_drying_logs'
    ]) {
      assert.ok(summary.tables.includes(tbl), `Missing expected table: ${tbl}`);
    }
    assert.ok(summary.tareCount >= 11, `Expected >= 11 seeded tare profiles, got ${summary.tareCount}`);

    // 2. Boot the full Express server on an ephemeral port using the SQLite DB
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: dbPath,
        PORT: String(port)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    serverProc.stdout.on('data', d => { serverLogs += d.toString(); });
    serverProc.stderr.on('data', d => { serverLogs += d.toString(); });

    await waitForServer(`${baseUrl}/api/v1/health`, serverProc);
  });

  it('creates spools via POST /api/spools, lists them, and rejects duplicate NFC UIDs', async () => {
    const createRes = await fetch(`${baseUrl}/api/spools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qr_code_id: 'SPOOL-1001',
        nfc_uid: '04:A1:B2:C3:D4:E5:01',
        brand: 'Prusament',
        material: 'PETG',
        color_name: 'Prusa Orange',
        color_hex: '#FF6600',
        initial_weight_g: 1000,
        remaining_weight_g: 1000,
        empty_spool_tare_g: 201,
        purchase_price: 29.99,
        supplier: 'Prusa Research'
      })
    });
    assert.equal(createRes.status, 201, `Unexpected status ${createRes.status}: ${serverLogs}`);
    const spool = await createRes.json();
    createdSpoolId = spool.id;
    assert.equal(spool.qr_code_id, 'SPOOL-1001');
    assert.equal(spool.nfc_uid, '04A1B2C3D4E501');
    assert.equal(spool.effective_tare_grams, 201);

    const listRes = await fetch(`${baseUrl}/api/spools`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, createdSpoolId);

    // Duplicate NFC UID must fail (ER_DUP_ENTRY mapped cleanly)
    const dupRes = await fetch(`${baseUrl}/api/spools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qr_code_id: 'SPOOL-1002',
        nfc_uid: '04A1B2C3D4E501',
        brand: 'Prusament',
        material: 'PLA',
        color_name: 'Jet Black'
      })
    });
    assert.ok(dupRes.status >= 400, `Expected duplicate NFC insert to fail, got ${dupRes.status}`);
  });

  it('processes POST /api/nodes/telemetry with weight settling, 2.0g deadband, depletion, and humidity storage', async () => {
    const postTelemetry = async (payload) => {
      const res = await fetch(`${baseUrl}/api/nodes/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      assert.equal(res.status, 200, `Telemetry failed (${res.status}): ${JSON.stringify(json)}`);
      return json;
    };

    // 1. Initial settled reading: gross 1201g - 201g tare = 1000g net
    const t1 = await postTelemetry({
      node_id: 'drybox-01',
      bay_name: 'Drybox Bay 1',
      nfc_uid: '04A1B2C3D4E501',
      gross_weight_g: 1201.0,
      humidity_pct: 18.5,
      temp_c: 23.4,
      status: 'settled',
      firmware_version: '2.1.0'
    });
    assert.equal(t1.ok, true);
    assert.equal(t1.net_filament_g, 1000);
    assert.equal(t1.empty_tare_grams, 201);

    // 2. Small noise within 2.0g deadband (1199.5g => 1.5g diff) must be ignored
    await postTelemetry({
      node_id: 'drybox-01',
      nfc_uid: '04A1B2C3D4E501',
      gross_weight_g: 1199.5,
      humidity_pct: 18.6,
      temp_c: 23.5,
      status: 'settled'
    });
    const afterDeadband = (await (await fetch(`${baseUrl}/api/spools`)).json()).find(s => s.id === createdSpoolId);
    assert.equal(afterDeadband.remaining_weight_g, 1000);

    // 3. Significant settled weight drop (1151.0g => 50g consumed) updates remaining_weight_g and logs consumption
    const t3 = await postTelemetry({
      node_id: 'drybox-01',
      nfc_uid: '04A1B2C3D4E501',
      gross_weight_g: 1151.0,
      humidity_pct: 19.2,
      temp_c: 23.8,
      status: 'settled'
    });
    assert.equal(t3.ok, true);
    assert.equal(t3.net_filament_g, 950);

    // Verify spool remaining weight updated to 950g
    const spRes = await fetch(`${baseUrl}/api/spools`);
    const spools = await spRes.json();
    const updated = spools.find(s => s.id === createdSpoolId);
    assert.equal(updated.remaining_weight_g, 950);
  });

  it('logs and retrieves spool drying sessions via /api/spools/:id/dry and /drying-logs', async () => {
    const dryRes = await fetch(`${baseUrl}/api/spools/${createdSpoolId}/dry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        temp_c: 65,
        duration_hours: 6,
        weight_before_g: 1151,
        weight_after_g: 1149.2,
        notes: 'Overnight PETG dry'
      })
    });
    assert.equal(dryRes.status, 201);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.spool.drying_count, 1);
    assert.equal(dryJson.spool.moisture_exposure_hours, 0);
    assert.ok(dryJson.log && dryJson.log.id > 0);

    const logsRes = await fetch(`${baseUrl}/api/spools/${createdSpoolId}/drying-logs`);
    assert.equal(logsRes.status, 200);
    const logsJson = await logsRes.json();
    assert.equal(logsJson.drying_count, 1);
    assert.equal(logsJson.logs.length, 1);
    assert.equal(logsJson.logs[0].temp_c, 65);
    assert.equal(logsJson.logs[0].notes, 'Overnight PETG dry');
  });

  it('serves analytics endpoints (/api/analytics/environment, /api/analytics/consumption, /api/export/inventory.csv)', async () => {
    const envRes = await fetch(`${baseUrl}/api/analytics/environment?timeframe=24h`);
    assert.equal(envRes.status, 200);
    const envData = await envRes.json();
    assert.ok(Array.isArray(envData.series));
    const drybox = envData.series.find(n => n.node_id === 'drybox-01');
    assert.ok(drybox, 'Expected drybox-01 in environmental analytics series');
    assert.ok(drybox.points.length >= 1, 'Expected stored humidity readings for drybox-01');

    const consRes = await fetch(`${baseUrl}/api/analytics/consumption?timeframe=30d`);
    assert.equal(consRes.status, 200);
    const consData = await consRes.json();
    assert.equal(consData.summary.total_grams, 50);
    assert.equal(consData.by_spool.length, 1);
    assert.equal(consData.by_day.length, 1);
    assert.match(consData.by_day[0].day, /^\d{4}-\d{2}-\d{2}$/);

    const csvRes = await fetch(`${baseUrl}/api/export/inventory.csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('SPOOL-1001'));
  });

  it('supports the Spoolman v1 API (health, POST /spool, PUT /spool/:id/use, GET /spool)', async () => {
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'healthy');

    const filRes = await fetch(`${baseUrl}/api/v1/filament`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Signal White PLA',
        material: 'PLA',
        weight: 1000,
        spool_weight: 200,
        color_hex: 'FFFFFF',
        vendor: { name: 'Prusament' }
      })
    });
    assert.equal(filRes.status, 201);
    const fil = await filRes.json();
    assert.ok(fil.id > 0);

    const spCreateRes = await fetch(`${baseUrl}/api/v1/spool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filament_id: fil.id,
        initial_weight: 1000,
        remaining_weight: 1000,
        spool_weight: 200,
        comment: 'Created via Spoolman API on SQLite'
      })
    });
    assert.equal(spCreateRes.status, 201);
    const smSpool = await spCreateRes.json();
    assert.ok(smSpool.id > 0);
    assert.equal(smSpool.remaining_weight, 1000);
    assert.equal(smSpool.comment, 'Created via Spoolman API on SQLite');

    const useRes = await fetch(`${baseUrl}/api/v1/spool/${smSpool.id}/use`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ use_weight: 37.5 })
    });
    assert.equal(useRes.status, 200);
    const afterUse = await useRes.json();
    assert.equal(afterUse.remaining_weight, 962.5);

    const listRes = await fetch(`${baseUrl}/api/v1/spool`);
    assert.equal(listRes.status, 200);
    const allSpools = await listRes.json();
    assert.ok(allSpools.length >= 2);
    const found = allSpools.find(s => s.id === smSpool.id);
    assert.ok(found);
    assert.equal(found.remaining_weight, 962.5);
  });
});
