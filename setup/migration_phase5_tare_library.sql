-- Phase 5 Migration: Empty-Spool Tare Library & Net Filament Calculation
-- Idempotent MariaDB migration (10.0+ IF NOT EXISTS syntax). Preserves all existing columns.
USE spoolsync_db;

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

-- Seed common baseline empty-spool tare profiles (idempotent; won't overwrite calibrated values)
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

-- Link spools and pods to optional tare_profile_id or custom empty_tare_grams override
ALTER TABLE spools ADD COLUMN IF NOT EXISTS tare_profile_id INT NULL;
ALTER TABLE spools ADD COLUMN IF NOT EXISTS empty_tare_grams DECIMAL(7,2) NULL;

ALTER TABLE pods ADD COLUMN IF NOT EXISTS tare_profile_id INT NULL;
ALTER TABLE pods ADD COLUMN IF NOT EXISTS empty_tare_grams DECIMAL(7,2) NULL;
