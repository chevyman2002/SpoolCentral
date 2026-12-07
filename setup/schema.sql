-- SpoolCentral Reference Database Schema
CREATE DATABASE IF NOT EXISTS spoolcentral_db;
USE spoolcentral_db;

CREATE TABLE IF NOT EXISTS printers (
  id VARCHAR(50) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  ip_address VARCHAR(45) NOT NULL,
  username VARCHAR(100) NOT NULL DEFAULT 'maker',
  password VARCHAR(255) NULL,
  api_key VARCHAR(255) NOT NULL DEFAULT '',
  has_mmu BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS spools (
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
);

CREATE TABLE IF NOT EXISTS filament_types (
  id INT AUTO_INCREMENT PRIMARY KEY,
  qr_code_id VARCHAR(100) NOT NULL UNIQUE,
  brand VARCHAR(100) NOT NULL, material VARCHAR(50) NOT NULL, color_name VARCHAR(50) NOT NULL,
  color_hex VARCHAR(9) NULL,
  initial_weight_g DECIMAL(7,2) NOT NULL DEFAULT 1000.00,
  tare_weight_g DECIMAL(7,2) NOT NULL DEFAULT 210.00,
  purchase_cost DECIMAL(9,2) NOT NULL DEFAULT 0.00,
  quantity INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS active_printer_slots (
  id INT AUTO_INCREMENT PRIMARY KEY,
  printer_id VARCHAR(50) NOT NULL,
  slot_number INT NOT NULL,
  spool_id INT NULL,
  last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_printer_slot (printer_id, slot_number),
  FOREIGN KEY (printer_id) REFERENCES printers(id),
  FOREIGN KEY (spool_id) REFERENCES spools(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  printer_id VARCHAR(50) NOT NULL,
  filename VARCHAR(255),
  pl_job_id INT NULL,
  last_progress DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  file_download_path VARCHAR(1024) NULL,
  deducted TEXT NULL,
  slot_spool_ids TEXT NULL,
  grams_used DECIMAL(7,2) NOT NULL DEFAULT 0,
  filament_cost DECIMAL(10,4) NOT NULL DEFAULT 0.0000,
  status VARCHAR(50) NOT NULL DEFAULT 'printing',
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL,
  claimed_at TIMESTAMP NULL
);

CREATE TABLE IF NOT EXISTS printer_state (
  printer_id VARCHAR(50) PRIMARY KEY,
  last_job_id INT NULL,
  last_state VARCHAR(50) NOT NULL DEFAULT 'UNKNOWN',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS square_mappings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  gcode_filename VARCHAR(255) NULL,
  weight_threshold_g DECIMAL(7,2) NULL,
  spool_id INT NULL,
  square_variation_id VARCHAR(255) NOT NULL,
  quantity_produced INT NOT NULL DEFAULT 1
);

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
  low_weight_alert_g DECIMAL(7,2) NOT NULL DEFAULT 65.00,
  pending_swap_gross_g DECIMAL(7,2) NULL,
  last_spool_id INT NULL,
  tare_profile_id INT NULL,
  empty_tare_grams DECIMAL(7,2) NULL,
  grams_per_deg_c DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS spool_tare_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  brand VARCHAR(100) NOT NULL,
  spool_material VARCHAR(50) NOT NULL,
  spool_size_grams INT NOT NULL DEFAULT 1000,
  empty_weight_grams DECIMAL(7,2) NOT NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_tare_profile (brand, spool_material, spool_size_grams)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT IGNORE INTO spool_tare_profiles (brand, spool_material, spool_size_grams, empty_weight_grams, notes) VALUES
  ('Prusament', 'Plastic', 1000, 201.00, 'Prusament 1kg spool (polycarbonate flanges + cardboard core)'),
  ('Overture', 'Cardboard', 1000, 140.00, 'Overture 1kg cardboard spool'),
  ('Inland', 'Cardboard', 1000, 145.00, 'Inland 1kg cardboard spool'),
  ('Sunlu', 'Plastic', 1000, 135.00, 'Sunlu 1kg lightweight plastic spool'),
  ('Bambu Lab', 'Reusable', 1000, 250.00, 'Bambu Lab 1kg reusable plastic spool'),
  ('Polymaker', 'Cardboard', 1000, 140.00, 'Polymaker 1kg cardboard spool'),
  ('Generic', 'Plastic', 1000, 200.00, 'Generic 1kg plastic spool baseline'),
  ('Generic', 'Plastic', 250, 85.00, 'Generic 250g mini plastic spool'),
  ('Generic', 'Plastic', 2000, 380.00, 'Generic 2kg large plastic spool');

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

CREATE TABLE IF NOT EXISTS pod_config (
  id INT PRIMARY KEY DEFAULT 1,
  target_tag_url VARCHAR(512) NULL,
  cfg_seq INT NOT NULL DEFAULT 1,
  grams_per_deg_c DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1);

-- Seed printers: set IPs and passwords in the app (Settings tab) after first run.
INSERT IGNORE INTO printers (id, name, ip_address, username, password, has_mmu) VALUES
  ('core_one', 'Core One+', '192.168.1.50', 'maker', '', FALSE),
  ('mk4s', 'MK4S + MMU3', '192.168.1.51', 'maker', '', TRUE);

INSERT IGNORE INTO active_printer_slots (printer_id, slot_number) VALUES
  ('core_one', 1), ('mk4s', 1), ('mk4s', 2), ('mk4s', 3), ('mk4s', 4), ('mk4s', 5);
