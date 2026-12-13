import { pool } from './db.js';
import { migrateQuotes } from './quotes.js';
import { migrateJobCorrelation } from './job-correlation.js';
import { migrateAuth } from './auth.js';
import { migrateRecipes } from './recipes.js';

async function addColumn(table, column, ddl) {
  const [r] = await pool.query(
    'SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
    [table, column]);
  if (!r.length) { await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`); console.log(`[migrate] ${table}.${column}`); }
}

async function columnInfo(table, column) {
  const [[row]] = await pool.query(
    `SELECT column_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`, [table, column]);
  return row || null;
}

async function hasUniqueIndexOn(table, column) {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? AND non_unique = 0 LIMIT 1`, [table, column]);
  return rows.length > 0;
}

async function tableExists(table) {
  const [rows] = await pool.query(
    'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1',
    [table]
  );
  return rows.length > 0;
}

async function dropColumnIfExists(table, column) {
  const info = await columnInfo(table, column);
  if (!info) return false;
  // Drop any indexes specifically referencing this column first
  const [idxs] = await pool.query(
    `SELECT DISTINCT index_name FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? AND index_name <> 'PRIMARY'`,
    [table, column]
  );
  for (const { index_name } of idxs) {
    try { await pool.query(`ALTER TABLE \`${table}\` DROP INDEX \`${index_name}\``); } catch { /* ignore */ }
  }
  await pool.query(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\``);
  console.log(`[migrate] dropped ${table}.${column}`);
  return true;
}

// Swap/shelving support: spool lifecycle status, per-spool + per-bay low-weight alerts, pending tag transfers.
// Additive and idempotent; legacy status values (unopened/depleted/archived) remain valid.
export async function migrateSwapSupport() {
  // spools.nfc_uid: VARCHAR(32) UNIQUE NULL so shelved/retired spools can release their tag.
  const nfc = await columnInfo('spools', 'nfc_uid');
  if (!nfc) {
    await addColumn('spools', 'nfc_uid', 'VARCHAR(32) COLLATE utf8mb4_general_ci UNIQUE NULL');
  } else {
    if (nfc.is_nullable !== 'YES' || !/^varchar\(32\)$/i.test(nfc.column_type)) {
      await pool.query('ALTER TABLE spools MODIFY nfc_uid VARCHAR(32) COLLATE utf8mb4_general_ci NULL');
      console.log('[migrate] spools.nfc_uid -> VARCHAR(32) NULL');
    }
    if (!(await hasUniqueIndexOn('spools', 'nfc_uid'))) {
      await pool.query('ALTER TABLE spools ADD UNIQUE KEY uq_spools_nfc_uid (nfc_uid)');
      console.log('[migrate] spools.nfc_uid unique index');
    }
  }

  // spools.status: VARCHAR(24) NOT NULL DEFAULT 'active' (active / shelved / empty, plus legacy values).
  const st = await columnInfo('spools', 'status');
  if (!st) {
    await addColumn('spools', 'status', "VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active'");
  } else if (!/^varchar\(24\)$/i.test(st.column_type) || st.is_nullable !== 'NO' || !/active/.test(String(st.column_default))) {
    await pool.query("UPDATE spools SET status = 'active' WHERE status IS NULL OR status = ''");
    await pool.query("ALTER TABLE spools MODIFY status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active'");
    console.log('[migrate] spools.status -> VARCHAR(24) NOT NULL DEFAULT active');
  }

  await addColumn('spools', 'low_weight_alert_g', 'DECIMAL(7,2) NULL');
  await addColumn('pods', 'low_weight_alert_g', 'DECIMAL(7,2) NOT NULL DEFAULT 65.00');
  await addColumn('pods', 'pending_swap_gross_g', 'DECIMAL(7,2) NULL');
  await addColumn('pods', 'last_spool_id', 'INT NULL');
}

const BASELINE_TARE_PROFILES = [
  ['Prusament', 'Plastic', 1000, 201.00, 'Prusament 1kg spool (polycarbonate flanges + cardboard core)'],
  ['Overture', 'Cardboard', 1000, 140.00, 'Overture 1kg cardboard spool'],
  ['Inland', 'Cardboard', 1000, 140.00, 'Inland 1kg cardboard spool'],
  ['Elegoo', 'Cardboard', 1000, 140.00, 'Elegoo 1kg cardboard spool'],
  ['Sunlu', 'Plastic', 1000, 140.00, 'Sunlu 1kg lightweight plastic spool'],
  ['Bambu Lab', 'Reusable', 1000, 250.00, 'Bambu Lab 1kg reusable plastic spool'],
  ['Polymaker', 'Cardboard', 1000, 140.00, 'Polymaker 1kg cardboard spool'],
  ['Generic', 'Cardboard', 1000, 140.00, 'Generic 1kg cardboard spool baseline'],
  ['Generic', 'Plastic', 1000, 200.00, 'Generic 1kg plastic spool baseline'],
  ['Generic', 'Plastic', 250, 85.00, 'Generic 250g mini plastic spool'],
  ['Generic', 'Plastic', 2000, 380.00, 'Generic 2kg large plastic spool']
];

export async function migrateTareLibrary() {
  await pool.query(`CREATE TABLE IF NOT EXISTS spool_tare_profiles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    brand VARCHAR(100) NOT NULL,
    spool_material VARCHAR(50) NOT NULL,
    spool_size_grams INT NOT NULL DEFAULT 1000,
    empty_weight_grams DECIMAL(7,2) NOT NULL,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tare_profile (brand, spool_material, spool_size_grams)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  for (const row of BASELINE_TARE_PROFILES) {
    await pool.query(
      `INSERT IGNORE INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes)
       VALUES (?, ?, ?, ?, ?)`,
      row
    );
  }

  await addColumn('spools', 'tare_profile_id', 'INT NULL');
  await addColumn('spools', 'empty_tare_grams', 'DECIMAL(7,2) NULL');
  await addColumn('pods', 'tare_profile_id', 'INT NULL');
  await addColumn('pods', 'empty_tare_grams', 'DECIMAL(7,2) NULL');
  await addColumn('pod_config', 'grams_per_deg_c', 'DECIMAL(7,4) NOT NULL DEFAULT 0.0000');
  await addColumn('pods', 'grams_per_deg_c', 'DECIMAL(7,4) NOT NULL DEFAULT 0.0000');
}

export async function migrateEnvironmentalHealth() {
  await addColumn('pods', 'max_rh_threshold', 'DECIMAL(5,2) NOT NULL DEFAULT 20.00');
  await addColumn('pods', 'desiccant_last_recharged_at', 'TIMESTAMP NULL');
  await addColumn('pods', 'rh_exceeded_since', 'TIMESTAMP NULL');
  await addColumn('pods', 'desiccant_alert', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('pods', 'rh_24h_trend', 'DECIMAL(6,2) NULL');

  await pool.query(`CREATE TABLE IF NOT EXISTS pod_env_readings (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    pod_id VARCHAR(32) NOT NULL,
    humidity_pct DECIMAL(5,2) NOT NULL,
    temp_c DECIMAL(5,2) NULL,
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_per_pod_time (pod_id, recorded_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
}

export async function migrateFleetAndDiscovery() {
  await addColumn('pods', 'mac_address', 'VARCHAR(17) COLLATE utf8mb4_general_ci UNIQUE NULL');
  if (!(await hasUniqueIndexOn('pods', 'mac_address'))) {
    await pool.query('ALTER TABLE pods ADD UNIQUE KEY uq_pods_mac_address (mac_address)');
    console.log('[migrate] pods.mac_address unique index');
  }
  await addColumn('pods', 'role', "VARCHAR(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'node'");
  const roleCol = await columnInfo('pods', 'role');
  if (roleCol && (!/^varchar\(20\)$/i.test(roleCol.column_type) || !/node/i.test(String(roleCol.column_default)))) {
    await pool.query("ALTER TABLE pods MODIFY role VARCHAR(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'node'");
    console.log("[migrate] pods.role -> VARCHAR(20) NOT NULL DEFAULT 'node'");
  }
  await pool.query("UPDATE pods SET role = 'hub' WHERE LOWER(role) = 'master'");
  await pool.query("UPDATE pods SET role = 'node' WHERE LOWER(role) IN ('slave', 'cluster_node')");
  await addColumn('pods', 'master_pod_id', 'VARCHAR(32) COLLATE utf8mb4_general_ci NULL');
  await addColumn('pods', 'zone_name', 'VARCHAR(64) COLLATE utf8mb4_general_ci NULL');
  await addColumn('pods', 'rssi', 'SMALLINT NULL');
  await addColumn('pods', 'last_seen_at', 'TIMESTAMP NULL');
  await addColumn('pods', 'pending_ota_version', 'VARCHAR(24) COLLATE utf8mb4_general_ci NULL');

  // Add nullable FK pods.master_pod_id -> pods(pod_id) if not yet present
  const [fks] = await pool.query(
    `SELECT 1 FROM information_schema.table_constraints
     WHERE table_schema = DATABASE() AND table_name = 'pods' AND constraint_name = 'fk_pods_master_pod' LIMIT 1`
  );
  if (!fks.length) {
    try {
      await pool.query(
        `ALTER TABLE pods ADD CONSTRAINT fk_pods_master_pod
         FOREIGN KEY (master_pod_id) REFERENCES pods(pod_id) ON DELETE SET NULL`
      );
      console.log('[migrate] pods.fk_pods_master_pod');
    } catch (e) {
      console.warn('[migrate] skipped fk_pods_master_pod:', e.message);
    }
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS discovered_pods (
    mac_address VARCHAR(17) PRIMARY KEY,
    detected_by_master_id VARCHAR(32) NOT NULL,
    master_channel TINYINT UNSIGNED NOT NULL DEFAULT 1,
    rssi SMALLINT NULL,
    public_key VARCHAR(128) NULL,
    firmware_version VARCHAR(24) NULL,
    discovered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_dp_master (detected_by_master_id),
    INDEX idx_dp_discovered_at (discovered_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS pod_commands (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    master_pod_id VARCHAR(32) NULL,
    target_pod_id VARCHAR(32) NULL,
    target_mac VARCHAR(17) NULL,
    command_type VARCHAR(24) NOT NULL,
    payload_json TEXT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    dispatched_at TIMESTAMP NULL,
    INDEX idx_pc_master_status (master_pod_id, status),
    INDEX idx_pc_target_mac (target_mac, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
}

export async function migratePrintersAndSlots() {
  await pool.query(`CREATE TABLE IF NOT EXISTS printers (
    id VARCHAR(50) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    model VARCHAR(100) NULL,
    slot_count INT NOT NULL DEFAULT 1,
    ip_address VARCHAR(45) NULL,
    notes VARCHAR(500) NULL,
    low_filament_threshold_g DECIMAL(7,2) NOT NULL DEFAULT 50.00
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  const hadSlotCount = Boolean(await columnInfo('printers', 'slot_count'));
  await addColumn('printers', 'model', 'VARCHAR(100) COLLATE utf8mb4_general_ci NULL');
  await addColumn('printers', 'slot_count', 'INT NOT NULL DEFAULT 1');
  await addColumn('printers', 'notes', 'VARCHAR(500) COLLATE utf8mb4_general_ci NULL');
  await addColumn('printers', 'low_filament_threshold_g', 'DECIMAL(7,2) NOT NULL DEFAULT 50.00');

  const ipCol = await columnInfo('printers', 'ip_address');
  if (ipCol && ipCol.is_nullable !== 'YES') {
    await pool.query('ALTER TABLE printers MODIFY ip_address VARCHAR(45) COLLATE utf8mb4_general_ci NULL');
    console.log('[migrate] printers.ip_address -> NULLABLE');
  }

  if (!hadSlotCount && (await columnInfo('printers', 'has_mmu'))) {
    await pool.query('UPDATE printers SET slot_count = IF(has_mmu = 1, 5, 1) WHERE slot_count = 1');
  }

  // Ensure printer_slots table exists with nullable FKs to spools and pods
  await pool.query(`CREATE TABLE IF NOT EXISTS printer_slots (
    id INT AUTO_INCREMENT PRIMARY KEY,
    printer_id VARCHAR(50) COLLATE utf8mb4_general_ci NOT NULL,
    slot_number INT NOT NULL,
    label VARCHAR(50) COLLATE utf8mb4_general_ci NOT NULL,
    assigned_spool_id INT NULL,
    assigned_pod_id VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_printer_slot (printer_id, slot_number),
    INDEX idx_ps_spool (assigned_spool_id),
    INDEX idx_ps_pod (assigned_pod_id),
    CONSTRAINT fk_ps_printer FOREIGN KEY (printer_id) REFERENCES printers(id) ON DELETE CASCADE,
    CONSTRAINT fk_ps_spool FOREIGN KEY (assigned_spool_id) REFERENCES spools(id) ON DELETE SET NULL,
    CONSTRAINT fk_ps_pod FOREIGN KEY (assigned_pod_id) REFERENCES pods(pod_id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  // Idempotent backfill: ensure every existing printer has slots 1..slot_count
  const [printers] = await pool.query('SELECT id, slot_count FROM printers');
  for (const p of printers) {
    const count = Math.max(1, Number(p.slot_count) || 1);
    for (let n = 1; n <= count; n++) {
      await pool.query(
        'INSERT IGNORE INTO printer_slots (printer_id, slot_number, label) VALUES (?, ?, ?)',
        [p.id, n, `Tool ${n}`]
      );
    }
  }
}

export async function migrateCostingAndLedger() {
  await addColumn('spools', 'purchase_price', 'DECIMAL(9,2) NULL');
  await addColumn('spools', 'supplier', 'VARCHAR(100) COLLATE utf8mb4_general_ci NULL');
  await addColumn('spools', 'lot_batch_number', 'VARCHAR(64) COLLATE utf8mb4_general_ci NULL');
  await addColumn('spools', 'cost_per_gram', 'DECIMAL(10,6) NULL');

  // Backfill purchase_price and cost_per_gram from existing purchase_cost where unset
  await pool.query(
    `UPDATE spools
     SET purchase_price = purchase_cost,
         cost_per_gram = IF(initial_weight_g > 0, ROUND(purchase_cost / initial_weight_g, 6), NULL)
     WHERE purchase_price IS NULL AND purchase_cost > 0`
  );

  await addColumn('pods', 'consumption_started_at', 'TIMESTAMP NULL');
  await addColumn('pods', 'offline_alerted_at', 'TIMESTAMP NULL');

  await pool.query(`CREATE TABLE IF NOT EXISTS consumption_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    spool_id INT NOT NULL,
    pod_id VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
    printer_id VARCHAR(50) COLLATE utf8mb4_general_ci NULL,
    grams_used DECIMAL(8,2) NOT NULL,
    estimated_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    notes VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
    INDEX idx_cl_spool (spool_id),
    INDEX idx_cl_pod (pod_id),
    INDEX idx_cl_printer (printer_id),
    INDEX idx_cl_ended (ended_at),
    CONSTRAINT fk_cl_spool FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) COLLATE utf8mb4_general_ci NOT NULL,
    url VARCHAR(512) COLLATE utf8mb4_general_ci NOT NULL,
    format VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'generic',
    events VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'low_filament,desiccant_recharge,node_offline',
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    last_triggered_at TIMESTAMP NULL,
    last_status_code INT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(
    "UPDATE webhook_endpoints SET events = REPLACE(events, 'pod_offline', 'node_offline') WHERE events LIKE '%pod_offline%'"
  );
}

/**
 * Brand-agnostic, weight-driven cleanup migration (idempotent):
 * 1. Creates weight_usage_events table replacing legacy print-job tracking.
 * 2. Migrates historical gram-usage records from legacy print_jobs into weight_usage_events
 *    and remaining active_printer_slots assignments into printer_slots BEFORE dropping tables.
 * 3. Drops obsolete print_jobs, printer_state, and active_printer_slots tables.
 * 4. Drops printer API credential / polling columns (api_key, username, password, has_mmu, etc.)
 *    and legacy square_mappings.gcode_filename.
 */
export async function migrateWeightDrivenCleanup() {
  // 1. Create clean weight_usage_events table
  await pool.query(`CREATE TABLE IF NOT EXISTS weight_usage_events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    spool_id INT NOT NULL,
    pod_id VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
    printer_id VARCHAR(50) COLLATE utf8mb4_general_ci NULL,
    batch_id VARCHAR(64) COLLATE utf8mb4_general_ci NULL,
    delta_g DECIMAL(8,2) NOT NULL,
    gross_before_g DECIMAL(8,2) NULL,
    gross_after_g DECIMAL(8,2) NULL,
    net_after_g DECIMAL(8,2) NOT NULL,
    event_type ENUM('consumption', 'spool_swap', 'manual_adjustment', 'initial_weigh') NOT NULL DEFAULT 'consumption',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_wue_spool (spool_id),
    INDEX idx_wue_pod (pod_id),
    INDEX idx_wue_printer (printer_id),
    INDEX idx_wue_batch (batch_id),
    INDEX idx_wue_created (created_at),
    CONSTRAINT fk_wue_spool FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE CASCADE,
    CONSTRAINT fk_wue_pod FOREIGN KEY (pod_id) REFERENCES pods(pod_id) ON DELETE SET NULL,
    CONSTRAINT fk_wue_printer FOREIGN KEY (printer_id) REFERENCES printers(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  // 2. Migrate historical gram usage from legacy print_jobs BEFORE dropping print_jobs
  if (await tableExists('print_jobs')) {
    const [spools] = await pool.query('SELECT id, remaining_weight_g, lot_batch_number FROM spools');
    const spoolMap = new Map(spools.map(s => [Number(s.id), s]));
    const [printers] = await pool.query('SELECT id FROM printers');
    const printerSet = new Set(printers.map(p => p.id));

    const [legacyJobs] = await pool.query(
      'SELECT id, printer_id, grams_used, completed_at, deducted, slot_spool_ids FROM print_jobs WHERE grams_used > 0 OR deducted IS NOT NULL ORDER BY id ASC'
    );

    let migratedCount = 0;
    for (const job of legacyJobs) {
      let deducted = [];
      let slotSpoolIds = [];
      try { deducted = JSON.parse(job.deducted || '[]'); } catch { deducted = []; }
      try { slotSpoolIds = JSON.parse(job.slot_spool_ids || '[]'); } catch { slotSpoolIds = []; }

      const validPrinterId = job.printer_id && printerSet.has(job.printer_id) ? job.printer_id : null;
      const ts = job.completed_at ? new Date(job.completed_at) : new Date();

      const len = Math.max(Array.isArray(deducted) ? deducted.length : 0, Array.isArray(slotSpoolIds) ? slotSpoolIds.length : 0);
      for (let i = 0; i < len; i++) {
        const g = Number(deducted[i] || 0);
        const sid = slotSpoolIds[i] ? Number(slotSpoolIds[i]) : null;
        if (!(g > 0) || !sid || !spoolMap.has(sid)) continue;
        const sp = spoolMap.get(sid);
        await pool.query(
          `INSERT INTO weight_usage_events
             (spool_id, pod_id, printer_id, batch_id, delta_g, gross_before_g, gross_after_g, net_after_g, event_type, created_at)
           VALUES (?, NULL, ?, ?, ?, NULL, NULL, ?, 'consumption', ?)`,
          [sid, validPrinterId, sp.lot_batch_number || null, +g.toFixed(2), Number(sp.remaining_weight_g || 0), ts]
        );
        migratedCount++;
      }
    }
    console.log(`[migrate] migrated ${migratedCount} historical usage event(s) from print_jobs -> weight_usage_events`);
    await pool.query('DROP TABLE print_jobs');
    console.log('[migrate] dropped legacy table print_jobs');
  }

  // 3. Migrate remaining active_printer_slots into printer_slots BEFORE dropping active_printer_slots
  if (await tableExists('active_printer_slots')) {
    try {
      await pool.query(`
        UPDATE printer_slots ps
        JOIN active_printer_slots aps
          ON aps.printer_id = ps.printer_id AND aps.slot_number = ps.slot_number
        JOIN spools s ON s.id = aps.spool_id
        SET ps.assigned_spool_id = aps.spool_id
        WHERE ps.assigned_spool_id IS NULL AND ps.assigned_pod_id IS NULL AND aps.spool_id IS NOT NULL
      `);
    } catch { /* ignore */ }
    await pool.query('DROP TABLE active_printer_slots');
    console.log('[migrate] dropped legacy table active_printer_slots');
  }

  if (await tableExists('printer_state')) {
    await pool.query('DROP TABLE printer_state');
    console.log('[migrate] dropped legacy table printer_state');
  }

  // 4. Remove printer API credentials, polling columns, and legacy brand-specific flags
  for (const col of ['api_key', 'username', 'password', 'has_mmu', 'prusalink_url', 'prusalink_key', 'poll_interval', 'poll_interval_ms']) {
    await dropColumnIfExists('printers', col);
  }

  // 5. Remove legacy G-code filename column from square_mappings (100% weight-driven POS sync)
  if (await tableExists('square_mappings')) {
    await dropColumnIfExists('square_mappings', 'gcode_filename');
  }
}

/**
 * Weight-driven telemetry refinement migration (additive & idempotent):
 * - Brand-agnostic printer/slot metadata assignment directly on pods (no API required).
 * - Multi-sample stability filter columns on pods to suppress transient lift/bump spikes.
 * - Configurable global consumption threshold (default 2.0g) on pod_config.
 * - Snapshot printer_label on weight_usage_events for printer-grouped usage rollups.
 */
export async function migrateTelemetryRefinement() {
  await addColumn('pods', 'printer_label', 'VARCHAR(100) COLLATE utf8mb4_general_ci NULL');
  await addColumn('pods', 'assigned_printer_id', 'VARCHAR(50) COLLATE utf8mb4_general_ci NULL');
  await addColumn('pods', 'ip_address', 'VARCHAR(45) COLLATE utf8mb4_general_ci NULL');
  await addColumn('pods', 'candidate_gross_g', 'DECIMAL(7,2) NULL');
  await addColumn('pods', 'candidate_count', 'TINYINT UNSIGNED NOT NULL DEFAULT 0');
  await addColumn('pod_config', 'consumption_threshold_g', 'DECIMAL(6,2) NOT NULL DEFAULT 2.00');
  await addColumn('pod_config', 'temp_unit', "VARCHAR(2) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'F'");
  await addColumn('weight_usage_events', 'printer_label', 'VARCHAR(100) COLLATE utf8mb4_general_ci NULL');

  const [fks] = await pool.query(
    `SELECT 1 FROM information_schema.table_constraints
     WHERE table_schema = DATABASE() AND table_name = 'pods' AND constraint_name = 'fk_pods_assigned_printer' LIMIT 1`
  );
  if (!fks.length) {
    try {
      await pool.query(
        `ALTER TABLE pods ADD CONSTRAINT fk_pods_assigned_printer
         FOREIGN KEY (assigned_printer_id) REFERENCES printers(id) ON DELETE SET NULL`
      );
      console.log('[migrate] pods.fk_pods_assigned_printer');
    } catch (e) {
      console.warn('[migrate] skipped fk_pods_assigned_printer:', e.message);
    }
  }
}

async function addIndexIfMissing(table, indexName, columnsSql) {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
    [table, indexName]
  );
  if (!rows.length) {
    await pool.query(`ALTER TABLE \`${table}\` ADD INDEX \`${indexName}\` (${columnsSql})`);
    console.log(`[migrate] ${table}.${indexName}`);
  }
}

async function addForeignKeyIfMissing(table, constraintName, fkSql) {
  const [fks] = await pool.query(
    `SELECT 1 FROM information_schema.table_constraints
     WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = ? LIMIT 1`,
    [table, constraintName]
  );
  if (!fks.length) {
    await pool.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${constraintName}\` ${fkSql}`);
    console.log(`[migrate] ${table}.${constraintName}`);
  }
}

/**
 * Brand-agnostic production & inventory features migration (additive & idempotent):
 * 1. production_batches table + weight_usage_events.production_batch_id FK for true COGS batch runs.
 * 2. bulk_stock table for unopened multi-packs with one-click spool splitting.
 * 3. storage_locations table + spools.storage_location & spools.location_id FK for shelved partial rolls.
 */
export async function migrateProductionFeatures() {
  // 1. Production Batches (Manual Batch / Project Runs & True COGS)
  await pool.query(`CREATE TABLE IF NOT EXISTS production_batches (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) COLLATE utf8mb4_general_ci NOT NULL,
    printer_id VARCHAR(50) COLLATE utf8mb4_general_ci NULL,
    status ENUM('active', 'completed') NOT NULL DEFAULT 'active',
    notes VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMP NULL,
    total_grams_used DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    estimated_material_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
    INDEX idx_pb_status (status),
    INDEX idx_pb_printer_status (printer_id, status),
    INDEX idx_pb_started (started_at),
    CONSTRAINT fk_pb_printer FOREIGN KEY (printer_id) REFERENCES printers(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await addColumn('weight_usage_events', 'production_batch_id', 'INT NULL');
  await addIndexIfMissing('weight_usage_events', 'idx_wue_prod_batch', 'production_batch_id');
  await addForeignKeyIfMissing(
    'weight_usage_events',
    'fk_wue_prod_batch',
    'FOREIGN KEY (production_batch_id) REFERENCES production_batches(id) ON DELETE SET NULL'
  );

  // 2. Bulk Stock Packs (unopened multi-packs & 1-click spool splitting)
  await pool.query(`CREATE TABLE IF NOT EXISTS bulk_stock (
    id INT AUTO_INCREMENT PRIMARY KEY,
    qr_code_id VARCHAR(100) COLLATE utf8mb4_general_ci NULL UNIQUE,
    brand VARCHAR(100) COLLATE utf8mb4_general_ci NOT NULL,
    material VARCHAR(50) COLLATE utf8mb4_general_ci NOT NULL,
    color_name VARCHAR(50) COLLATE utf8mb4_general_ci NOT NULL,
    color_hex VARCHAR(9) COLLATE utf8mb4_general_ci NULL,
    initial_weight_g DECIMAL(7,2) NOT NULL DEFAULT 1000.00,
    default_empty_spool_tare_g DECIMAL(7,2) NOT NULL DEFAULT 200.00,
    tare_profile_id INT NULL,
    cost_per_spool DECIMAL(9,2) NOT NULL DEFAULT 0.00,
    supplier VARCHAR(100) COLLATE utf8mb4_general_ci NULL,
    lot_batch_number VARCHAR(64) COLLATE utf8mb4_general_ci NULL,
    storage_location VARCHAR(100) COLLATE utf8mb4_general_ci NULL,
    quantity_on_hand INT NOT NULL DEFAULT 0,
    notes VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_bs_brand_mat (brand, material, color_name),
    INDEX idx_bs_location (storage_location),
    CONSTRAINT fk_bs_tare_profile FOREIGN KEY (tare_profile_id) REFERENCES spool_tare_profiles(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  // 3. Shelf / Storage Locations for Partial & Sealed Spools
  await pool.query(`CREATE TABLE IF NOT EXISTS storage_locations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) COLLATE utf8mb4_general_ci NOT NULL UNIQUE,
    qr_code_id VARCHAR(64) COLLATE utf8mb4_general_ci NULL UNIQUE,
    notes VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await addColumn('spools', 'storage_location', 'VARCHAR(100) COLLATE utf8mb4_general_ci NULL');
  await addColumn('spools', 'location_id', 'INT NULL');
  await addIndexIfMissing('spools', 'idx_spools_storage_location', 'storage_location');
  await addIndexIfMissing('spools', 'idx_spools_location_id', 'location_id');
  await addForeignKeyIfMissing(
    'spools',
    'fk_spools_location',
    'FOREIGN KEY (location_id) REFERENCES storage_locations(id) ON DELETE SET NULL'
  );
}

/**
 * Additive migration for RFID disable toggle, missing-tag detection, and manual tagless spool assignment.
 */
export async function migrateRfidAndManualTracking() {
  await addColumn('pod_config', 'rfid_enabled', 'TINYINT(1) NOT NULL DEFAULT 1');
  await addColumn('pods', 'manual_spool_id', 'INT NULL');
  await addColumn('pods', 'missing_tag', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('pods', 'rfid_reader', 'VARCHAR(16) COLLATE utf8mb4_general_ci NULL');
  await addIndexIfMissing('pods', 'idx_pods_manual_spool', 'manual_spool_id');
  await addForeignKeyIfMissing(
    'pods',
    'fk_pods_manual_spool',
    'FOREIGN KEY (manual_spool_id) REFERENCES spools(id) ON DELETE SET NULL'
  );
}

/**
 * Additive migration for automatic/confirmable web app & ESP32 OTA update settings.
 */
export async function migrateUpdaterSettings() {
  await addColumn('pod_config', 'auto_update_web', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('pod_config', 'auto_update_pods', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('pod_config', 'update_check_minutes', 'INT NOT NULL DEFAULT 30');
  await addColumn('pod_config', 'last_applied_update_json', 'TEXT NULL');
}

/**
 * Additive migration for filament moisture exposure tracking, spool drying logs,
 * and Home Assistant MQTT integration settings.
 */
export async function migrateDryingAndIntegrations() {
  await addColumn('spools', 'last_dried_at', 'DATETIME NULL');
  await addColumn('spools', 'drying_count', 'INT NOT NULL DEFAULT 0');
  await addColumn('spools', 'moisture_exposure_hours', 'DECIMAL(8,2) NOT NULL DEFAULT 0.00');

  await pool.query(`CREATE TABLE IF NOT EXISTS spool_drying_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    spool_id INT NOT NULL,
    dried_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    temp_c DECIMAL(5,1) NULL,
    duration_hours DECIMAL(5,2) NULL,
    weight_before_g DECIMAL(7,2) NULL,
    weight_after_g DECIMAL(7,2) NULL,
    notes VARCHAR(255) NULL,
    INDEX idx_sdl_spool (spool_id, dried_at),
    CONSTRAINT fk_sdl_spool FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await addColumn('pod_config', 'mqtt_config_json', 'LONGTEXT NULL');
}

export async function migrate() {
  // Zero-SQL-import bootstrapping: ensure baseline tables from setup/schema.sql exist on brand-new databases.
  await pool.query(`CREATE TABLE IF NOT EXISTS spools (
    id INT AUTO_INCREMENT PRIMARY KEY,
    qr_code_id VARCHAR(100) NOT NULL UNIQUE,
    nfc_uid VARCHAR(32) COLLATE utf8mb4_general_ci UNIQUE NULL,
    brand VARCHAR(100) NOT NULL DEFAULT 'Overture',
    material VARCHAR(50),
    color_name VARCHAR(50),
    color_hex VARCHAR(9) NULL,
    type_id INT NULL,
    initial_weight_g DECIMAL(7,2) NOT NULL DEFAULT 1000.00,
    remaining_weight_g DECIMAL(7,2) NOT NULL DEFAULT 1000.00,
    tare_weight_g DECIMAL(7,2) NOT NULL DEFAULT 210.00,
    empty_spool_tare_g DECIMAL(7,2) NOT NULL DEFAULT 200.00,
    tare_profile_id INT NULL,
    empty_tare_grams DECIMAL(7,2) NULL,
    purchase_cost DECIMAL(9,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
    low_weight_alert_g DECIMAL(7,2) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS square_mappings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    weight_threshold_g DECIMAL(7,2) NULL,
    spool_id INT NULL,
    square_variation_id VARCHAR(255) NOT NULL,
    quantity_produced INT NOT NULL DEFAULT 1
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS filament_types (
    id INT AUTO_INCREMENT PRIMARY KEY,
    qr_code_id VARCHAR(100) NOT NULL UNIQUE,
    brand VARCHAR(100) NOT NULL, material VARCHAR(50) NOT NULL, color_name VARCHAR(50) NOT NULL,
    color_hex VARCHAR(9) NULL,
    initial_weight_g DECIMAL(7,2) NOT NULL DEFAULT 1000.00,
    tare_weight_g DECIMAL(7,2) NOT NULL DEFAULT 210.00,
    quantity INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  await addColumn('spools', 'type_id', 'INT NULL');
  await addColumn('spools', 'color_hex', 'VARCHAR(9) NULL');
  await addColumn('spools', 'purchase_cost', 'DECIMAL(9,2) NOT NULL DEFAULT 0.00');
  await addColumn('filament_types', 'purchase_cost', 'DECIMAL(9,2) NOT NULL DEFAULT 0.00');
  await addColumn('spools', 'nfc_uid', 'VARCHAR(32) COLLATE utf8mb4_general_ci UNIQUE NULL');
  await addColumn('spools', 'empty_spool_tare_g', 'DECIMAL(7,2) NOT NULL DEFAULT 200.00');
  await pool.query(`CREATE TABLE IF NOT EXISTS pods (
    pod_id VARCHAR(32) PRIMARY KEY,
    bay_name VARCHAR(64) NOT NULL,
    current_nfc_uid VARCHAR(32) NULL,
    gross_weight_g DECIMAL(7,2) NULL,
    net_filament_g DECIMAL(7,2) NULL,
    humidity_pct DECIMAL(5,2) NULL,
    temp_c DECIMAL(5,2) NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'offline',
    firmware_version VARCHAR(24) NULL,
    cfg_seq INT NOT NULL DEFAULT 1,
    last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS spool_usage_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    spool_id INT NOT NULL,
    pod_id VARCHAR(32) NULL,
    previous_net_g DECIMAL(7,2) NOT NULL,
    new_net_g DECIMAL(7,2) NOT NULL,
    delta_g DECIMAL(7,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sue_spool_id (spool_id),
    INDEX idx_sue_pod_id (pod_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
  await addColumn('square_mappings', 'weight_threshold_g', 'DECIMAL(7,2) NULL');
  await addColumn('square_mappings', 'spool_id', 'INT NULL');
  await pool.query(`CREATE TABLE IF NOT EXISTS pod_config (
    id INT PRIMARY KEY DEFAULT 1,
    target_tag_url VARCHAR(512) NULL,
    cfg_seq INT NOT NULL DEFAULT 1,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
  await pool.query('INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1)');
  await migrateSwapSupport();
  await migrateTareLibrary();
  await migrateEnvironmentalHealth();
  await migrateFleetAndDiscovery();
  await migratePrintersAndSlots();
  await migrateCostingAndLedger();
  await migrateWeightDrivenCleanup();
  await migrateTelemetryRefinement();
  await migrateProductionFeatures();
  await migrateRfidAndManualTracking();
  await migrateUpdaterSettings();
  await migrateDryingAndIntegrations();
  await migrateQuotes();
  await migrateJobCorrelation();
  await migrateAuth();
  await migrateRecipes();
  // Older builds named spools opened from stock like FIL-1001.1; give them standard SPOOL-#### codes.
  const [old] = await pool.query("SELECT id FROM spools WHERE qr_code_id REGEXP '^FIL-[0-9]+[.][0-9]+$' ORDER BY id");
  for (const { id } of old) {
    const [[r]] = await pool.query("SELECT MAX(CAST(SUBSTRING(qr_code_id, 7) AS UNSIGNED)) AS n FROM spools WHERE qr_code_id REGEXP '^SPOOL-[0-9]+$'");
    await pool.query('UPDATE spools SET qr_code_id = ? WHERE id = ?', [`SPOOL-${(r.n || 1000) + 1}`, id]);
    console.log(`[migrate] renamed spool ${id} to the SPOOL-#### format`);
  }
}
