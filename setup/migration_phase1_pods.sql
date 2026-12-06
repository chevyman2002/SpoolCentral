-- SpoolSync - Phase 1 Migration: Smart Drybox Pods & Weight Telemetry
-- Idempotent schema migration for MariaDB

USE spoolsync_db;

-- 1. Alter spools table to store NTAG215 factory UID and empty spool tare weight
ALTER TABLE spools
  ADD COLUMN IF NOT EXISTS nfc_uid VARCHAR(32) COLLATE utf8mb4_general_ci UNIQUE NULL,
  ADD COLUMN IF NOT EXISTS empty_spool_tare_g DECIMAL(7,2) NOT NULL DEFAULT 200.00;

-- 2. Create pods table for drybox bays
CREATE TABLE IF NOT EXISTS pods (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 3. Create spool_usage_events table for tracking weight transitions and consumption history
CREATE TABLE IF NOT EXISTS spool_usage_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  spool_id INT NOT NULL,
  pod_id VARCHAR(32) NULL,
  previous_net_g DECIMAL(7,2) NOT NULL,
  new_net_g DECIMAL(7,2) NOT NULL,
  delta_g DECIMAL(7,2) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sue_spool_id (spool_id),
  INDEX idx_sue_pod_id (pod_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
