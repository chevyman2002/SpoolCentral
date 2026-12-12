# SpoolCentral

**Brand-agnostic 3D printer filament inventory & ESP32-C3 smart drybox ecosystem.**

SpoolCentral pairs standalone **ESP32-C3 SuperMini smart drybox nodes** (5 kg load cell + NFC + temperature/humidity + OLED) with a self-hosted **Node.js** web application (powered by **MariaDB** or embedded zero-DB **SQLite**). Instead of relying on flaky printer APIs or slicer estimates, SpoolCentral tracks true physical filament weight, remaining meters, drybox humidity health, moisture exposure, and real-world material COGS across any 3D printer or multi-toolchanger fleet (single extruder, MMU, AMS, or 8+ toolhead INDX rigs).

---

## Key Features

### Smart Drybox Hardware & Firmware (`esp32-C3-SuperMini/SpoolCentral-Node.ino`)
- **Unified Hub / Node Firmware:** Single Arduino sketch supporting both standalone Wi-Fi Hub Nodes and ESP-NOW Nodes (automatically forwarding fleet telemetry to SpoolCentral).
- **Real Load-Cell Weight Tracking:** HX711 settled-weight filtering with configurable deadband (default `2.0 g`) ignores spool vibration, pulls, and bumps, and automatically calculates net filament remaining (`gross - empty_spool_tare`) and estimated **meters remaining** by material density.
- **Weight-Anchored NFC Latching (Auto-Detect PN5180 / PN532):** Automatically detects **PN5180 (SPI)** or **PN532 (I2C)** at boot to read NTAG215 stickers, OpenSpool, Bambu Lab MIFARE Classic 1K, and **Prusa OpenPrintTag (ISO15693)** — keeping the spool latched to its scale weight even when the tag rotates out of antenna range, and unlatching cleanly on physical lift-off (`< 35 g`), a different tag scan, or a drastic swap jump.
- **Missing-Tag Alerts, Manual Tracking & Optional RFID Disable:** Detects tagless spools on the scale (`!NO TAG` on OLED + dashboard alert banner showing the exact node & linked printer slot), supports 1-click **Manual Spool Identification** with full load-cell tracking, or lets you disable RFID scanning entirely in Settings.
- **Live Net-Weight OLED Display:** Displays net filament grams, a 128 px percentage progress bar, material/color, temperature (`°F` default or `°C`), humidity, desiccant alerts, and prolonged-outage offline indicators.
- **Captive Setup Portal with Wi-Fi Scanning:** Automatically scans nearby 2.4 GHz networks into a signal-sorted dropdown (with manual SSID entry for hidden networks), includes mesh-friendly AP selection, 60 s multi-attempt boot retries, and a 2-minute idle AP auto-recovery loop.
- **Bidirectional LAN Controls:** Instant **Identify** (flashes the node OLED + LED for 10 s), **Remote Tare**, and a **Guided 2-Point Scale Calibration Wizard** directly from the web UI.
- **Local LAN OTA & 1-Click Browser USB Flasher:** Hosts `firmware.bin` and `manifest.json` on `/ota` for cloud-free local firmware rollouts, plus a built-in **ESP Web Tools Browser USB Flasher** at `/flash.html` (`/api/ota/web-manifest.json`) so DIY kit builders can flash ESP32-C3 nodes directly from Chrome/Edge without Arduino IDE.

### Inventory, Fleet & Production Management
- **2-Tap SpoolmanDB Catalog Auto-Fill:** Pre-populated with a curated offline starter library (60+ popular real-world filaments across 10 major brands) plus 1-click live **SpoolmanDB** sync to auto-fill brand, material, hex color, density, weight, and spool tare in two taps.
- **Full Spoolman Drop-In Read + Write API:** Drop-in replacement for **Moonraker, Mainsail, Fluidd, OctoPrint, and OrcaSlicer** (`GET/POST/PATCH /api/v1/spool`, `PUT /api/v1/spool/:id/use`, `GET/POST /api/v1/filament`, `GET /api/v1/vendor`) featuring **Smart Scale Protection** — live drybox load cells remain authoritative so slicer estimates never overwrite or double-deduct physical scale weight, while shelved spools deduct cleanly in the database.
- **Home Assistant Native MQTT Auto-Discovery & 1-Click Add-on:** Built-in zero-dependency MQTT 3.1.1 client publishes **7 auto-discovered entities per Smart Drybox Node** (Net Filament, Filament Remaining, Humidity, Temperature, Active Filament, Desiccant Alert, Low Filament Alert) plus a 1-click Home Assistant OS Add-on with automatic Mosquitto detection.
- **Filament Moisture Exposure & Drying Log:** Tracks cumulative humid-hour exposure per spool, applies material-specific drying profiles (Nylon/PA, PVA, PC, TPU, PETG, ABS/ASA, PLA), displays moisture health badges (`DRY`, `EXPOSED`, `DRY RECOMMENDED`), and logs drying cycles.
- **Passive Printer Job Correlation & Scrap Waste Tracker:** Passively ingests print lifecycle webhooks (`POST /api/jobs/event`) from Moonraker, PrusaLink, Bambu LAN MQTT / Home Assistant, or OctoPrint to tag real load-cell drops with G-code filenames, slicer-vs-real purge variance, and failure/scrap cost (`GET /api/jobs/history`, `GET /api/jobs/waste-summary`) — without ever letting printer APIs override physical scale weights.
- **Print Farm Quote & Profit / COGS Calculator:** Built-in SKU pricing engine (`POST /api/quotes/calculate`, `GET/POST /api/quotes`, CSV export) pulling live spool `$/g` or real Production Batch grams to compute material + purge waste + machine rate + electricity + labor + packaging COGS alongside side-by-side **Direct, Square POS, Shopify, and Etsy** fee & profit-margin pricing.
- **Brand-Agnostic Multi-Slot Printers & Smart Matchmaker:** Configure any printer with 1–16+ toolhead slots, link nodes directly to slots for zero-touch automation, 2-click swap slots, and run the RGB color-distance replacement matchmaker when a slot runs low.
- **Tare Weight Library:** Pre-seeded empty spool tare profiles (including `140 g` 1 kg cardboard baselines for Inland, Overture, Elegoo, Polymaker, Generic Cardboard, plus Prusament `201 g` and Bambu Lab Reusable `250 g`) with 1-click live empty-spool calibration.
- **Manual Production Batches (True COGS):** Start/End project or SKU runs per printer or globally across all nodes to capture true real-world grams consumed (including purges/waste) and material cost.
- **Bulk Stock Packs & 1-Click Spool Splitting:** Track unopened multi-packs and open individual spools with pre-filled specs and immediate NFC/QR binding.
- **Shelf & Storage Locations:** Assign partial shelved spools to named locations (e.g., `Rack A - Shelf 2`, `Dry Tote 1`) with scannable location QR codes and status/location filters.
- **G-Code / BGCode Pre-Flight Validator ("Can I Print This?"):** Drag-and-drop PrusaSlicer or OrcaSlicer `.gcode` / `.bgcode` files to validate required per-tool filament weight and drybox humidity before starting a print.
- **Desiccant Saturation & Node Offline Monitoring:** Alerts when humidity stays above threshold (`20%` default, `15%` auto-cap for hygroscopic materials like Nylon/TPU/PC/PVA) for >30 min, tracks 24 h RH% trend, and flags nodes offline after 60 s without telemetry.
- **Hardened Login, TOTP Authenticator MFA & Backup Codes:** Opt-in local authentication (PCI-DSS v4.0 / OWASP ASVS aligned) with `scrypt` password hashing, ≥12-char complexity enforcement, 6-strike 15-minute lockout, 15-minute idle session timeout, RFC 6238 TOTP QR enrollment with replay protection, 10 single-use hashed recovery backup codes, AES-256-GCM at-rest secret encryption, strict CSP/HSTS/`no-store` headers, and a live security audit log.
- **Analytics, Reorder Watchlist & Backups:** Consumption ledger, 30-day burn-rate reorder watchlist with estimated runway, CSV exports, thermal printable QR labels, outbound webhooks (Discord, Slack, Home Assistant, Generic JSON), Square POS weight-threshold sync, daily 7-day rotating request logs, and 1-click full JSON database backups.

---

## Hardware Reference (ESP32-C3 SuperMini Node)

> **Build Documentation:** See the complete **[Hardware Bill of Materials (`docs/HARDWARE_BOM.md`)](docs/HARDWARE_BOM.md)** (parts list, 5V daisy-chain PSU sizing, and DIY/kit cost breakdown), the **[Wiring Diagrams & Assembly Guide (`docs/WIRING_AND_ASSEMBLY.md`)](docs/WIRING_AND_ASSEMBLY.md)** (Mermaid schematics, print settings, and calibration walkthrough), and the **[Solderless Carrier PCB v1.0 Package (`hardware/carrier-pcb/README.md`)](hardware/carrier-pcb/README.md)**.

### Modular Hardware Ecosystem
- **Flagship Smart Drybox Node (`openscad/SpoolCentral-Node_v9.31.scad`):** 100% support-free airtight filament drybox (`<= 249 mm` print bed) with integrated 4-roller load-cell cradle, removable desiccant cartridge, PC4-M10 Bowden coupler, and parametric side-wall PN5180 / PN532 RFID pocket.
- **Universal Drop-In Scale Puck (`openscad/SpoolCentral-ScalePuck_v1.0.scad`):** Ultra-compact drop-in load-cell & telemetry base (`~90–140 g` filament) that retrofits **4L cereal dryboxes**, **IKEA Samla tubs**, **Polymaker PolyDryer boxes**, and **open filament shelf racks** using the exact same ESP32-C3 firmware and calibration wizard.
- **SpoolCentral Carrier PCB v1.0 (`hardware/carrier-pcb/`):** Solderless `54 × 38 mm` 2-layer JLCPCB-ready carrier board (`4 × M2.5` @ `48 × 32 mm` pitch — drops into both the Flagship Drybox and Scale Puck!). Includes KiCad 8 schematic (`SpoolCentral-Carrier-v1.0.kicad_sch`), JLCPCB SMT BOM (`bom_jlcpcb.csv`), `SMBJ5.0A` TVS + `470 µF / 16V` bulk filtering, `>= 4 A` 5V daisy-chain bus, dual 8-pin ESP32-C3 SuperMini sockets, and keyed `JST-XH` headers (`J1`–`J8`) for zero-soldering kit assembly (`~$2.80–$3.50/board` in qty 50).

| Peripheral | Interface | Carrier PCB Header | Default ESP32-C3 Pins (`SpoolCentral-Node.ino` v8.8) |
|---|---|---|---|
| SSD1306 128×64 OLED (`0x3C`) | I2C | `J4` (4-pin JST-XH) | `SDA = GPIO 6`, `SCL = GPIO 7` |
| AHT20 Temp / Humidity Sensor (`0x38`) | I2C | `J5` (4-pin JST-XH) | Shared `GPIO 6 / 7` |
| **PN5180 RFID Reader** *(Recommended)* | SPI | `J6` (9-pin JST-XH) | `BUSY = GPIO 0`, `RST = GPIO 1`, `NSS = GPIO 2`, `MOSI = GPIO 3`, `MISO = GPIO 20`, `SCK = GPIO 21` *(requires both `5V` RF + `3.3V` logic)* |
| **PN532 NFC Reader** *(Budget DIY)* | I2C | `J7` (4-pin JST-XH) | Shared `GPIO 6 / 7` *(DIP switches: `SEL0 = ON`, `SEL1 = OFF`)* |
| HX711 + 5 kg Load Cell | 2-Wire | `J3` (4-pin JST-XH) | `DOUT = GPIO 4`, `SCK = GPIO 5` |
| Tare / Reset Button | Digital (`INPUT_PULLUP`) | `J8` (2-pin JST-XH) | `GPIO 10` (short press = tare, 5 s hold = Setup AP) |
| Status LED | Digital | Onboard (`U1`) | `GPIO 8` |

> **Automatic RFID Detection & Prusa OpenPrintTag Support:** `SpoolCentral-Node.ino` v8.8 automatically probes and detects either a **PN5180 (SPI)** or **PN532 (I2C)** at boot with no firmware edits. Both readers support **NTAG213/215/216**, **OpenSpool**, and **Bambu Lab MIFARE Classic 1K** (ISO14443A), while the **PN5180** adds full **Prusa OpenPrintTag (ISO15693 / NFC-V)** support.

---

## Quick Start (Self-Hosted Server)

> **Full Setup & Operations Guide:** See **[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)** for complete instructions covering all 5 install paths (Docker Compose, Raspberry Pi / SQLite, Home Assistant Add-on, Local Node.js, and Windows 11 NSSM + DPAPI service), Moonraker/Mainsail/Fluidd/OrcaSlicer setup, backups, LAN OTA, and security hardening.

### Option 1: 60-Second Docker Compose (Recommended — Full Stack + MariaDB 11)
```bash
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
docker compose up -d
```
Open `http://<server-ip>:3000`. Persistent volumes (`spoolcentral_mariadb`, `spoolcentral_data`, `spoolcentral_ota`, `spoolcentral_logs`) and automatic schema migrations are handled for you.

### Option 2: Single-Container Docker (Raspberry Pi / SQLite Zero-DB)
Runs in a single lightweight container (~45 MB RAM, zero external database container) using Node's built-in `node:sqlite`:
```bash
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
docker compose -f docker-compose.sqlite.yml up -d
```

### Option 3: Home Assistant Add-on (1-Click Supervisor Install)
1. In Home Assistant, go to **Settings → Add-ons → Add-on Store → ⋮ → Repositories**.
2. Add `https://github.com/chevyman2002/SpoolCentral`, install **SpoolCentral**, and click **Start**.
3. Mosquitto MQTT auto-discovery (7 entities per Smart Drybox Node) connects automatically; point your ESP32-C3 nodes to `http://<homeassistant-ip>:3000/api/nodes/telemetry`.

### Option 4: Manual Local Node.js (Zero-DB SQLite or MariaDB)
- **Prerequisites:** **Node.js 22.13+ / 24 LTS** (for embedded `node:sqlite`) or **Node.js 20+ + MariaDB 10.6+** (or MySQL 8+).
- **Instant Zero-DB Startup (`SQLite`):**
  ```bash
  git clone https://github.com/chevyman2002/SpoolCentral.git
  cd SpoolCentral
  npm install
  DB_CLIENT=sqlite npm start
  ```
- **MariaDB Setup:** Copy `.env.example` to `.env`, create `spoolcentral_db` (`CREATE DATABASE IF NOT EXISTS spoolcentral_db CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;`), optionally run `npm run secrets:encrypt` on Windows to DPAPI-encrypt credentials in place, then run `npm install && npm test && npm start`. *(All tables and additive schema migrations run automatically on startup via `src/migrate.js`.)*

---

## Flashing an ESP32-C3 Node

> For full wiring schematics, 3D printing instructions (`SpoolCentral-Node_v9.31.scad` & `SpoolCentral-ScalePuck_v1.0.scad`), and 2-point scale calibration steps, see **[docs/WIRING_AND_ASSEMBLY.md](docs/WIRING_AND_ASSEMBLY.md)** and **[docs/HARDWARE_BOM.md](docs/HARDWARE_BOM.md)**.

### Option A: 1-Click Browser USB Flasher (Recommended — No IDE Required)
1. Stage the latest ESP32-C3 release in **Settings → Automatic Software & ESP32 OTA Updates** (or upload a `.bin`).
2. Plug your ESP32-C3 SuperMini into your computer via USB-C and open **`http://<server-ip>:3000/flash.html`** in Chrome or Edge.
3. Click **Flash ESP32-C3 via USB** to flash directly from your browser via ESP Web Tools.

### Option B: Arduino IDE
1. Open `esp32-C3-SuperMini/SpoolCentral-Node.ino` in the **Arduino IDE** (ESP32 board package 3.x, board: `ESP32C3 Dev Module` with `USB CDC On Boot: Enabled` for Serial Monitor).
2. Install required libraries: `Adafruit GFX`, `Adafruit SSD1306`, `Adafruit AHTX0`, `Adafruit PN532`, `HX711`, `ArduinoJson` (v7).
3. Flash the board. On first boot, the node broadcasts `SpoolCentral-Setup` (password: `spoolcentral`).
4. Connect to `SpoolCentral-Setup`, open `http://192.168.4.1`, select your 2.4 GHz Wi-Fi network from the scanned dropdown, set your SpoolCentral Telemetry URL (`http://<server-ip>:3000/api/nodes/telemetry`), and click **Save & Reboot**.
5. Serial Monitor commands (`115200` baud): send `d` to toggle live network debug output or `status` to print diagnostics.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Web server port |
| `DB_CLIENT` | `mariadb` | Database engine: `mariadb` (default) or `sqlite` (zero-DB embedded `node:sqlite`) |
| `SQLITE_PATH` | `./data/spoolcentral.db` | SQLite database file path (used when `DB_CLIENT=sqlite`) |
| `DB_HOST` | `127.0.0.1` | MariaDB host (used when `DB_CLIENT=mariadb`) |
| `DB_PORT` | `3306` | MariaDB port |
| `DB_USER` | `spoolcentral` | MariaDB user |
| `DB_PASSWORD` | `""` | MariaDB password |
| `DB_NAME` | `spoolcentral_db` | MariaDB database name |
| `LOW_SPOOL_PCT` | `15` | Low-filament percentage warning threshold |
| `CONSUMPTION_DEADBAND_G` | `2.0` | Settled-weight consumption deadband (grams) |
| `NODE_OFFLINE_THRESHOLD_SEC` | `60` | Seconds without telemetry before a node is flagged offline |
| `OTA_DIR` | `./ota` | Local directory serving `/ota/firmware.bin` and `manifest.json` |
| `LOG_DIR` | `./logs` | Daily rotating JSONL request log directory |
| `LOG_RETENTION_DAYS` | `7` | Automatic log retention window (days) |
| `MQTT_URL` | `""` | Optional MQTT broker URL (e.g., `mqtt://192.168.1.50:1883`) for Home Assistant discovery |
| `MQTT_USER` | `""` | Optional MQTT broker username |
| `MQTT_PASSWORD` | `""` | Optional MQTT broker password |
| `MQTT_PREFIX` | `spoolcentral` | Base MQTT state topic prefix (`<prefix>/nodes/<id>/state`) |
| `HA_DISCOVERY_PREFIX` | `homeassistant` | Home Assistant MQTT discovery topic prefix |
| `NODE_API_KEY` | `""` | Optional API key protecting `/api/nodes/telemetry` and `/api/nodes/heartbeat` |
| `SPOOLCENTRAL_API_KEY` | `""` | Optional API key protecting mutating `/api/*`, `/api/backup/export`, and `/api/logs*` routes |
| `SQUARE_ACCESS_TOKEN` | `""` | Optional Square POS API access token |
| `SQUARE_LOCATION_ID` | `""` | Optional Square POS location ID |
| `SQUARE_ENV` | `sandbox` | `sandbox` or `production` |
| `SQUARE_STORE_URL` | `""` | Optional storefront base URL for NDEF tag redirects |

---

## Repository Layout

```text
SpoolCentral/
├── Dockerfile                   # Multi-arch Node.js 24 LTS container image (amd64 / arm64)
├── docker-compose.yml           # 60-second full stack (SpoolCentral + MariaDB 11 + named volumes)
├── docker-compose.sqlite.yml    # Ultra-light single-container SQLite stack (~45 MB RAM / Raspberry Pi)
├── homeassistant-addon/         # 1-click Home Assistant OS / Supervised Add-on manifest & config
├── src/                         # Express REST API, telemetry, SQLite/MariaDB, Spoolman API, MQTT, drying, quotes, job correlation, OTA
├── public/                      # Single-page web dashboard UI (`index.html`) & Browser USB Flasher (`flash.html`)
├── test/                        # Node.js built-in test runner suite (90+ automated tests)
├── docs/                        # Deployment Guide (DEPLOYMENT.md), Hardware BOM & Wiring/Assembly Guide
├── esp32-C3-SuperMini/          # Unified Arduino firmware (SpoolCentral-Node.ino)
├── firmware/spoolcentral_node/  # PlatformIO modular firmware source
├── hardware/carrier-pcb/        # Solderless JLCPCB Carrier PCB v1.0 (KiCad 8 schematic, bom_jlcpcb.csv, README)
├── openscad/                    # Parametric CAD: Drybox (v9.31), Sidecar Dry-Buffer (v1.0), Scale Puck, NTAG215 Clip & MK4S Guide
├── ota/                         # Local LAN OTA manifest & firmware staging folder
└── setup/                       # Reference SQL schema & migration scripts
```

---

## License & Commercial Use

SpoolCentral — including **all source code, ESP32 firmware, OpenSCAD scripts, STL/3MF CAD files, and documentation in this repository** — is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)**.

- **Personal, hobby, educational, and noncommercial use:** Free to clone, fork, self-host, modify, and 3D print enclosures / build DIY drybox nodes.
- **Commercial hardware & resale:** Commercial packaging, bundling with hardware for sale, selling printed enclosures/kits, or commercial redistribution is reserved exclusively to the copyright holder.
- **Official SpoolCentral hardware buyers:** Purchasing official SpoolCentral hardware kits or assembled nodes includes a commercial license for print-farm use.
- **Contributions:** Pull requests are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for details.
