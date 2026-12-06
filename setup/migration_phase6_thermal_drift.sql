-- Phase 6 Migration: Thermal Drift Coefficient (grams_per_deg_c) for ESP32-C3 Smart Drybox Pods
-- Idempotent MariaDB migration. Defaults to 0.0000 g/°C (compensation disabled until calibrated).
USE spoolsync_db;

ALTER TABLE pod_config ADD COLUMN IF NOT EXISTS grams_per_deg_c DECIMAL(7,4) NOT NULL DEFAULT 0.0000;
ALTER TABLE pods ADD COLUMN IF NOT EXISTS grams_per_deg_c DECIMAL(7,4) NOT NULL DEFAULT 0.0000;
