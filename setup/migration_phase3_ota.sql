-- Phase 3 Migration: Pod Configuration & Local OTA Support
USE spoolsync_db;

CREATE TABLE IF NOT EXISTS pod_config (
  id INT PRIMARY KEY DEFAULT 1,
  target_tag_url VARCHAR(512) NULL,
  cfg_seq INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT IGNORE INTO pod_config (id, target_tag_url, cfg_seq) VALUES (1, NULL, 1);
