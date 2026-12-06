# SpoolSync ESP32-C3 Smart Drybox Pod Firmware

PlatformIO / Arduino-ESP32 firmware for the SpoolSync smart drybox pod (`ESP32-C3` + `HX711` 5 kg load cell + `AHT20` temp/humidity + `PN532` NFC + `SSD1306` 128×64 OLED).

## Smart Weight Stabilization & Thermal Compensation Pipeline

1. **Rolling Median + Adaptive EMA (`WeightStabilizer`)**:
   - Polls `HX711` non-blockingly via `scale.is_ready()` (zero `delay()` calls).
   - Rejects single-sample EMI / vibration spikes with an odd-window (`N = 9`) rolling median filter.
   - Smooths residual noise with an adaptive Exponential Moving Average (`alpha = 0.15` when idle, `0.40` during active printing), snapping rapidly on confirmed `>= 25 g` step changes (spool insertion/removal).
2. **Temperature Drift Baseline (`NvsCalibrationStore`)**:
   - Holding the physical Tare button (`GPIO 10`, >= 1.5 s) or typing `tare` over USB Serial captures `(tare_raw_adc, tare_temp_c)` into ESP32 NVS (`Preferences` namespace `"spoolsync"`).
   - Compensates live readings using the AHT20 temperature:
     `compensated_g = (median_raw - tare_raw_adc) / cal_factor - (live_temp_c - tare_temp_c) * grams_per_deg_c`.
   - `grams_per_deg_c` defaults to `0.0` and automatically syncs from SpoolSync's `POST /api/pods/config` / `POST /api/pods/telemetry` API.
3. **Idle Deadband & Print-State Debouncing**:
   - **Idle Deadband (`±0.5 g`)**: Static loads inside a drybox never churn MariaDB with sub-gram creep or thermal noise.
   - **Active Consumption Trigger**: Enters active reporting immediately when weight drops by `>= 2.0 g` sustained continuously for `15 s`, when a step change `>= 25 g` occurs, or when a PN532 tag event fires.
   - **Settled Commit (`5 s`)**: Returns to `IDLE_SETTLED` after staying within `±0.5 g` for `5 s`, emits a single `"settled"` telemetry commit, and allows safe NTAG215 NDEF storefront URL verification/writes.
   - **Flicker-Free OLED**: Rounds idle display weight to the nearest `1 g` with `±0.35 g` hysteresis so digits never oscillate.

## RFID Tag Compatibility (PN532)
- **Supported (ISO14443A):**
  - **NTAG213 / NTAG215 / NTAG216** (7-byte UID): Dual-layer read-only factory UID identification + rewritable NDEF storefront redirect URI (written only when settled >= 5 s on blank or matching-domain tags).
  - **Bambu Lab MIFARE Classic 1K** (4-byte UID): Derives all 16 sector Key A values via HKDF-SHA256 (`mbedtls`) using the 4-byte UID as IKM, salt `9A759CF2C4F7CAFF222CB9769B41BC96`, and info `RFID-A\0`, reads sectors 0–2 (filament type, detailed material, RGBA hex color, nominal weight, nozzle min/max temps), and submits `tag_metadata` for automatic SpoolSync spool provisioning. Non-Bambu MIFARE tags fall back gracefully to UID-only reporting.
- **Unsupported:** **ISO15693 / NFC-V** tags (such as OpenPrintTag) are **not supported** by the PN532 RF hardware.

## ESP-NOW Zero-Config Onboarding, Cluster Relay & Pod Identify

1. **Dual Operating Roles (Persisted in NVS `Preferences`):**
   - **`UNPROVISIONED`**: Fresh boot displays `Ready to Pair <MAC4>` on the OLED and sweeps Wi-Fi channels `1–11` every `250 ms`, broadcasting a 64-byte ESP-NOW discovery beacon containing its MAC address, firmware version, and an ephemeral Curve25519/X25519 public key.
   - **`CLUSTER_NODE`**: Pairs via ESP-NOW unicast with a `MASTER_POD`'s MAC and Wi-Fi channel, encrypts telemetry (`ClusterTelemetryPlain`: weight, AHT20 temp/RH, PN532/Bambu RFID, status) with **AES-128-GCM** using the shared 16-byte cluster key, and never connects to Wi-Fi.
   - **`MASTER_POD`**: Connects to Wi-Fi, posts its own telemetry to `POST /api/pods/telemetry`, listens for ESP-NOW beacons/cluster packets on the active Wi-Fi channel, forwards beacons to `POST /api/pods/discovered`, relays cluster node telemetry to `POST /api/pods/telemetry`, and polls `GET /api/pods/commands` every `3 s`.
2. **Two-Mode Provisioning & First-Master Captive Portal Fallback:**
   - **`JOIN_CLUSTER`**: Master pod sends its channel and shared 16-byte AES-128 cluster key over ESP-NOW; the unprovisioned pod persists `CLUSTER_NODE` config to NVS and begins relaying immediately.
   - **`PROMOTE_MASTER`**: Master pod relays an ECDH Curve25519 + HKDF-SHA256 (`info = "SpoolSync-Promote-v1"`, AAD = 32-byte sender pubkey) AES-128-GCM encrypted bundle (`ssid\0password\0server_url\0pod_id\0bay_name\0`); the target pod decrypts, saves `MASTER_POD` config to NVS, and reboots onto Wi-Fi.
   - **Captive Portal Fallback (`SpoolSync-Setup`)**: Holding the physical button (`GPIO 10`) for **>= 5 s** (vs. `1.5–4.9 s` for scale Tare) or waiting **45 s** in `UNPROVISIONED` mode with no Master pod automatically launches the `SpoolSync-Setup` SoftAP (`192.168.4.1`) for commissioning the first Master pod.
3. **Pod `IDENTIFY` Command**:
   - Triggered via HTTP (`GET /api/pods/commands` or inline telemetry response) for `MASTER_POD` or encrypted ESP-NOW downlink (`IDENTIFY_CMD` / `TELEMETRY_ACK`) for `CLUSTER_NODE`, inverting/flashing the SSD1306 OLED every `300 ms` for `10 s` to locate the physical pod.

## Building & Local LAN OTA

1. Open `firmware/spoolsync_pod` in PlatformIO. No hardcoded Wi-Fi credentials are required—flash the single unified binary to all pods (`pio run -t upload`).
2. Commission your first `MASTER_POD` via the `SpoolSync-Setup` AP captive portal (45 s auto-fallback or 5 s button hold), then power on additional pods for zero-config ESP-NOW onboarding.
3. For local LAN OTA updates, copy `.pio/build/esp32-c3-pod/firmware.bin` into `E:\SpoolSync\ota\firmware.bin` and bump `"version"` in `E:\SpoolSync\ota\manifest.json`.
