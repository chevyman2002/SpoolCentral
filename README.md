# SpoolCentral

**Brand-agnostic 3D printer filament inventory & ESP32-C3 smart drybox ecosystem.**

SpoolCentral pairs standalone **ESP32-C3 SuperMini smart drybox nodes** (5 kg load cell + NFC + temperature/humidity + OLED) with a self-hosted **Node.js + MariaDB** web application. Instead of relying on flaky printer APIs or slicer estimates, SpoolCentral tracks true physical filament weight, remaining meters, drybox humidity health, and real-world material COGS across any 3D printer or multi-toolchanger fleet (single extruder, MMU, AMS, or 8+ toolhead INDX rigs).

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
- **Local LAN OTA Updates:** Hosts `firmware.bin` and `manifest.json` on `/ota` for cloud-free local firmware rollouts.

### Inventory, Fleet & Production Management
- **Brand-Agnostic Multi-Slot Printers & Smart Matchmaker:** Configure any printer with 1–16+ toolhead slots, link nodes directly to slots for zero-touch automation, 2-click swap slots, and run the RGB color-distance replacement matchmaker when a slot runs low.
- **Tare Weight Library:** Pre-seeded empty spool tare profiles (including `140 g` 1 kg cardboard baselines for Inland, Overture, Elegoo, Polymaker, Generic Cardboard, plus Prusament `201 g` and Bambu Lab Reusable `250 g`) with 1-click live empty-spool calibration.
- **Manual Production Batches (True COGS):** Start/End project or SKU runs per printer or globally across all nodes to capture true real-world grams consumed (including purges/waste) and material cost.
- **Bulk Stock Packs & 1-Click Spool Splitting:** Track unopened multi-packs and open individual spools with pre-filled specs and immediate NFC/QR binding.
- **Shelf & Storage Locations:** Assign partial shelved spools to named locations (e.g., `Rack A - Shelf 2`, `Dry Tote 1`) with scannable location QR codes and status/location filters.
- **G-Code / BGCode Pre-Flight Validator ("Can I Print This?"):** Drag-and-drop PrusaSlicer or OrcaSlicer `.gcode` / `.bgcode` files to validate required per-tool filament weight and drybox humidity before starting a print.
- **Desiccant Saturation & Node Offline Monitoring:** Alerts when humidity stays above threshold (`20%` default, `15%` auto-cap for hygroscopic materials like Nylon/TPU/PC/PVA) for >30 min, tracks 24 h RH% trend, and flags nodes offline after 60 s without telemetry.
- **Analytics, Reorder Watchlist & Backups:** Consumption ledger, 30-day burn-rate reorder watchlist with estimated runway, CSV exports, thermal printable QR labels, outbound webhooks (Discord, Slack, Home Assistant, Generic JSON), Spoolman-compatible read API (`/api/v1/spool`, `/api/v1/filament`), Square POS weight-threshold sync, daily 7-day rotating request logs, and 1-click full JSON database backups.

---

## Hardware Reference (ESP32-C3 SuperMini Node)

> **Build Documentation:** See the complete **[Hardware Bill of Materials (`docs/HARDWARE_BOM.md`)](docs/HARDWARE_BOM.md)** (parts list, 5V daisy-chain PSU sizing, and DIY/kit cost breakdown) and the **[Wiring Diagrams & Assembly Guide (`docs/WIRING_AND_ASSEMBLY.md`)](docs/WIRING_AND_ASSEMBLY.md)** (Mermaid power/signal schematics, print settings, and calibration walkthrough).

| Peripheral | Interface | Default ESP32-C3 Pins (`SpoolCentral-Node.ino` v8.8) |
|---|---|---|
| SSD1306 128×64 OLED (`0x3C`) | I2C | `SDA = GPIO 6`, `SCL = GPIO 7` |
| AHT20 Temp / Humidity Sensor (`0x38`) | I2C | Shared `GPIO 6 / 7` |
| **PN5180 RFID Reader** *(Recommended)* | SPI | `BUSY = GPIO 0`, `RST = GPIO 1`, `NSS = GPIO 2`, `MOSI = GPIO 3`, `MISO = GPIO 20`, `SCK = GPIO 21` *(requires both `5V` RF + `3.3V` logic)* |
| **PN532 NFC Reader** *(Budget DIY)* | I2C | Shared `GPIO 6 / 7` *(DIP switches: `SEL0 = ON`, `SEL1 = OFF`)* |
| HX711 + 5 kg Load Cell | 2-Wire | `DOUT = GPIO 4`, `SCK = GPIO 5` |
| Tare / Reset Button | Digital (`INPUT_PULLUP`) | `GPIO 10` (short press = tare, 5 s hold = Setup AP) |
| Status LED | Digital | `GPIO 8` |

> **Automatic RFID Detection & Prusa OpenPrintTag Support:** `SpoolCentral-Node.ino` v8.8 automatically probes and detects either a **PN5180 (SPI)** or **PN532 (I2C)** at boot with no firmware edits. Both readers support **NTAG213/215/216**, **OpenSpool**, and **Bambu Lab MIFARE Classic 1K** (ISO14443A), while the **PN5180** adds full **Prusa OpenPrintTag (ISO15693 / NFC-V)** support.

---

## Quick Start (Self-Hosted Server)

### Prerequisites
- **Node.js 20+**
- **MariaDB 10.6+** (or MySQL 8+)

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/chevyman2002/SpoolCentral.git
   cd SpoolCentral
   ```

2. **Create your environment file:**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` with your MariaDB credentials (and optional Square POS tokens). On Windows, run `npm run secrets:encrypt` to DPAPI-encrypt `DB_PASSWORD` and API tokens in place and restrict `.env` file permissions.

3. **Create the database:**
   ```sql
   CREATE DATABASE IF NOT EXISTS spoolcentral_db CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
   ```
   *(All tables and additive schema migrations run automatically on startup via `src/migrate.js`.)*

4. **Install dependencies, run tests, and start:**
   ```bash
   npm install
   npm test
   npm start
   ```
   Open `http://localhost:3000` (or `http://<your-lan-ip>:3000`) in your browser.

---

## Flashing an ESP32-C3 Node

> For full wiring schematics, 3D printing instructions (`SpoolCentral-Node_v9.21.scad`), and 2-point scale calibration steps, see **[docs/WIRING_AND_ASSEMBLY.md](docs/WIRING_AND_ASSEMBLY.md)** and **[docs/HARDWARE_BOM.md](docs/HARDWARE_BOM.md)**.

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
| `DB_HOST` | `127.0.0.1` | MariaDB host |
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
| `SQUARE_ACCESS_TOKEN` | `""` | Optional Square POS API access token |
| `SQUARE_LOCATION_ID` | `""` | Optional Square POS location ID |
| `SQUARE_ENV` | `sandbox` | `sandbox` or `production` |
| `SQUARE_STORE_URL` | `""` | Optional storefront base URL for NDEF tag redirects |

---

## Repository Layout

```text
SpoolCentral/
├── src/                         # Express REST API, telemetry engine, migrations, analytics, OTA
├── public/                      # Single-page web dashboard UI
├── test/                        # Node.js built-in test runner suite (43 automated tests)
├── docs/                        # Hardware BOM (HARDWARE_BOM.md) & Wiring/Assembly Guide (WIRING_AND_ASSEMBLY.md)
├── esp32-C3-SuperMini/          # Unified Arduino firmware (SpoolCentral-Node.ino)
├── firmware/spoolcentral_node/  # PlatformIO modular firmware source
├── openscad/                    # Parametric drybox node enclosure CAD source (SpoolCentral-Node_v9.22.scad)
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
