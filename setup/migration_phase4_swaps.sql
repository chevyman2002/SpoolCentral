-- Phase 4 Migration: Spool/tag transfers, partial shelving, low-weight swap alerts.
-- Idempotent (MariaDB 10.0+ IF NOT EXISTS syntax). Never drops columns; legacy status values stay valid.
USE spoolsync_db;

-- spools.status: ENUM -> VARCHAR(24) NOT NULL DEFAULT 'active' (active / shelved / empty + legacy unopened/depleted/archived)
UPDATE spools SET status = 'active' WHERE status IS NULL OR status = '';
ALTER TABLE spools MODIFY status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active';

-- spools.nfc_uid: VARCHAR(32) UNIQUE NULL so shelved/retired spools release their tag clip
ALTER TABLE spools ADD COLUMN IF NOT EXISTS nfc_uid VARCHAR(32) COLLATE utf8mb4_general_ci NULL;
ALTER TABLE spools MODIFY nfc_uid VARCHAR(32) COLLATE utf8mb4_general_ci NULL;
-- Run only if no unique index exists on nfc_uid yet (src/migrate.js checks this automatically):
-- ALTER TABLE spools ADD UNIQUE KEY uq_spools_nfc_uid (nfc_uid);

ALTER TABLE spools ADD COLUMN IF NOT EXISTS low_weight_alert_g DECIMAL(7,2) NULL;

ALTER TABLE pods ADD COLUMN IF NOT EXISTS low_weight_alert_g DECIMAL(7,2) NOT NULL DEFAULT 65.00;
ALTER TABLE pods ADD COLUMN IF NOT EXISTS pending_swap_gross_g DECIMAL(7,2) NULL;
ALTER TABLE pods ADD COLUMN IF NOT EXISTS last_spool_id INT NULL;
