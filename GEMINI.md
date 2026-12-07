# SpoolCentral — Project Context & Architecture Rules

## Project Overview
SpoolCentral is a self-hosted Node.js + MariaDB web application running on Windows 11 that tracks 3D printer filament inventory in real time and syncs stock levels with Square POS. It supports a multi-printer Prusa fleet (Prusa CORE One+, Prusa MK4S, Prusa MK3.9S with MMU3) and scales up to an 8-node Bondtech INDX toolchanger setup, while also serving as the companion software for commercialized smart drybox nodes.

## Hardware & Telemetry Architecture
- **Smart Drybox Nodes:** Standalone ESP32-C3 nodes equipped with a 5 kg load cell (HX711), PN532 NFC reader/writer, and temperature/humidity sensor.
- **Communication:** Nodes communicate over ESP-NOW with a Hub Node, which forwards JSON telemetry over HTTP (`POST /api/nodes/telemetry`) to this Node.js backend.
- **Weight-Based Inventory:** Inventory depletion is calculated from settled physical scale weight minus each spool's empty tare weight (`net_filament_g = gross_weight_g - empty_spool_tare_g`), replacing legacy PrusaLink API polling and G-code filament parsing. Use a 2.0 g deadband on settled readings to ignore sensor noise.
- **ESP32-C3-SuperMini:** The brain of each node is the ESP32-C3 board, and the Arduino .ino file is stored within the folder 'esp32-C3-SuperMini' as SpoolCentral-Node.ino.

## Dual-Layer NTAG215 Tag Model
1. **Inventory Tracking (Read-Only):** Every spool carries a 25 mm NTAG215 sticker. SpoolCentral identifies spools using the tag's immutable 7-byte factory UID (`nfc_uid`).
2. **Storefront Redirect (Rewritable NDEF):** Nodes verify and update the tag's NDEF URI record (`target_tag_url`) only when the spool weight has been settled (idle/not spinning) for at least 5 seconds, and only if the tag is blank or already matches our Square store domain prefix.

## Coding & Refactor Guardrails
- **Preserve Existing Features:** Keep Square POS inventory sync, mobile QR code scanning, and manual spool weight overrides intact as working fallback paths.
- **Additive Database Changes:** Write idempotent MariaDB `ALTER TABLE` / `CREATE TABLE IF NOT EXISTS` migrations; never drop existing spool metadata columns.
- **Local LAN OTA:** Support serving compiled ESP32-C3 firmware binaries (`firmware.bin` and `manifest.json`) from `/ota` so nodes can pull updates locally without external cloud dependencies.
- **Scope Discipline:** Only modify files directly relevant to the requested phase. Do not reformat unrelated frontend templates or CSS.