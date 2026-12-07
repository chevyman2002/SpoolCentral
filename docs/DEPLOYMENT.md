# SpoolCentral — 60-Second Deployment Guide

Deploy SpoolCentral on Docker, Raspberry Pi, Home Assistant OS, standalone Node.js, or Windows 11 in under a minute. Every installation path automatically runs idempotent database migrations on first boot — no manual SQL imports required.

---

## Choose Your Install Path

| Install Path | Best For | Database | Typical RAM | Startup Time |
|---|---|---|---:|---:|
| **[1. Docker Compose (Full Stack)](#1-60-second-docker-compose-recommended--full-stack-with-mariadb-11)** *(Recommended)* | Home servers, NAS, mini-PCs, multi-printer farms | MariaDB 11 (container) | ~180–250 MB | ~60 s |
| **[2. Single-Container Docker (SQLite)](#2-ultra-light-single-container-docker-raspberry-pi--sqlite-zero-db)** | Raspberry Pi (3/4/5/Zero 2W), low-RAM SBCs, minimal Docker | Embedded `node:sqlite` | ~45 MB | ~30 s |
| **[3. Home Assistant Add-on](#3-home-assistant-add-on-1-click-supervisor-install)** | Home Assistant OS / Supervised users | Embedded `node:sqlite` | ~45 MB | 1-click |
| **[4. Local Standalone Node.js](#4-local-standalone-nodejs-zero-db-sqlite-or-mariadb)** | Instant local testing, Linux/macOS/Windows dev boxes | Embedded `node:sqlite` or MariaDB | ~45–65 MB | ~20 s |
| **[5. Windows 11 Service (NSSM + DPAPI)](#5-windows-11-background-service-nssm--dpapi-encryption)** | Always-on Windows 11 shop PCs with DPAPI secrets & auto-updates | MariaDB 10.6+ / 11 | ~65 MB + DB | ~3 min |

---

## 1. 60-Second Docker Compose (Recommended — Full Stack with MariaDB 11)

This path launches **SpoolCentral** alongside a managed **MariaDB 11** database with persistent named volumes and automatic health checks.

### Quick Start

```bash
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
docker compose up -d
```

Open **`http://<server-ip>:3000`** in your browser. All tables, default tare profiles, and migrations initialize automatically on first boot.

### Persistent Volumes

`docker-compose.yml` provisions four named Docker volumes so your inventory, database, firmware binaries, and logs survive container rebuilds and upgrades:

| Volume | Container Mount | Purpose |
|---|---|---|
| `spoolcentral_mariadb` | `/var/lib/mysql` | MariaDB 11 database files |
| `spoolcentral_data` | `/app/data` | SpoolmanDB catalog cache and app data |
| `spoolcentral_ota` | `/app/ota` | Local LAN OTA `firmware.bin` and `manifest.json` |
| `spoolcentral_logs` | `/app/logs` | 7-day rotating JSONL request logs |

### Customizing with `.env` Overrides

Copy `.env.example` to `.env` before running `docker compose up -d` to override ports, credentials, thresholds, MQTT, Square POS, or optional API keys:

```bash
cp .env.example .env
# Edit .env (e.g., PORT, DB_PASSWORD, MQTT_URL, NODE_API_KEY, SPOOLCENTRAL_API_KEY)
docker compose up -d
```

> **Tip:** Point your ESP32-C3 Smart Drybox Nodes' telemetry URL to `http://<docker-host-ip>:3000/api/nodes/telemetry`.

### Upgrading

```bash
cd SpoolCentral
git pull
docker compose pull
docker compose up -d --build
```

All four named volumes remain intact across upgrades, and any additive schema migrations run automatically on startup.

---

## 2. Ultra-Light Single-Container Docker (Raspberry Pi / SQLite Zero-DB)

Need the smallest possible footprint on a **Raspberry Pi** or micro-server? Use `docker-compose.sqlite.yml` to run SpoolCentral in a **single container** powered by Node's built-in `node:sqlite` engine — **~45 MB RAM** and zero external database container.

### Quick Start

```bash
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
docker compose -f docker-compose.sqlite.yml up -d
```

Open **`http://<pi-ip>:3000`**.

- Runs with `DB_CLIENT=sqlite` and `SQLITE_PATH=/app/data/spoolcentral.db`.
- Persists the SQLite database (`spoolcentral.db`), SpoolmanDB cache, OTA binaries, and logs across restarts via `spoolcentral_data`, `spoolcentral_ota`, and `spoolcentral_logs`.
- Supports both `linux/amd64` and `linux/arm64` (Raspberry Pi 3/4/5, Orange Pi, Apple Silicon).

### Upgrading

```bash
cd SpoolCentral
git pull
docker compose -f docker-compose.sqlite.yml up -d --build
```

---

## 3. Home Assistant Add-on (1-Click Supervisor Install)

Run SpoolCentral directly inside **Home Assistant OS** or **Home Assistant Supervised** with zero manual Docker or database setup and automatic MQTT integration.

### Installation

1. In Home Assistant, navigate to **Settings → Add-ons → Add-on Store**.
2. Click the **⋮** menu (top right) → **Repositories**.
3. Add the SpoolCentral repository URL and click **Add**:
   ```text
   https://github.com/chevyman2002/SpoolCentral
   ```
4. Refresh the Add-on Store, select **SpoolCentral**, and click **Install**.
5. Click **Start** (optionally enable **Start on boot** and **Watchdog**).
6. Open the Web UI from the Add-on page or at `http://<homeassistant-ip>:3000`.

### Automatic MQTT Discovery (7 Entities per Node)

If the official **Mosquitto broker** add-on is installed in Home Assistant, SpoolCentral automatically detects it via the Supervisor service API and publishes retained Home Assistant MQTT Discovery configs (`homeassistant/.../config`) for every Smart Drybox Node:

| Entity | HA Component | Device Class / Unit | Description |
|---|---|---|---|
| **Net Filament** | `sensor` | `weight` (`g`) | Live settled net filament weight (`gross - tare`) |
| **Filament Remaining** | `sensor` | `%` | Percentage of initial spool weight remaining |
| **Humidity** | `sensor` | `humidity` (`%`) | Live drybox relative humidity (AHT20) |
| **Temperature** | `sensor` | `temperature` (`°C`) | Live drybox temperature (AHT20) |
| **Active Filament** | `sensor` | text + JSON attributes | Active spool label plus brand, material, color hex, meters remaining, RFID reader |
| **Desiccant Alert** | `binary_sensor` | `moisture` (`ON`/`OFF`) | Triggers when drybox RH exceeds threshold for >30 min |
| **Low Filament Alert** | `binary_sensor` | `problem` (`ON`/`OFF`) | Triggers when remaining filament drops below `LOW_SPOOL_PCT` |

*(If you run an external MQTT broker instead of Mosquitto, set `mqtt_auto_configure: false` and configure `mqtt_url`, `mqtt_user`, and `mqtt_password` in the Add-on Configuration tab, or configure MQTT directly inside the SpoolCentral Web UI under **Settings → Home Assistant MQTT**.)*

### Connecting ESP32-C3 Nodes to Home Assistant

In each node's Captive Setup Portal (`SpoolCentral-Setup` → `http://192.168.4.1`), set **Telemetry URL** to:

```text
http://<homeassistant-ip>:3000/api/nodes/telemetry
```

---

## 4. Local Standalone Node.js (Zero-DB `SQLite` or MariaDB)

**Prerequisite:** **Node.js 22.13+ or 24 LTS** (required for Node's built-in `node:sqlite` module; MariaDB mode also works on Node.js 20+).

### Option A: Instant Zero-Database Startup (`DB_CLIENT=sqlite`)

No database server install or configuration required:

```bash
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
npm install
DB_CLIENT=sqlite npm start
```

On **Windows PowerShell**:

```powershell
git clone https://github.com/chevyman2002/SpoolCentral.git
cd SpoolCentral
npm install
$env:DB_CLIENT = "sqlite"
npm start
```

SpoolCentral creates `./data/spoolcentral.db` automatically and serves the dashboard on **`http://localhost:3000`**. To make SQLite mode permanent, copy `.env.example` to `.env` and set `DB_CLIENT=sqlite`.

### Option B: Standard Local Node.js + MariaDB

1. Clone and configure `.env`:
   ```bash
   git clone https://github.com/chevyman2002/SpoolCentral.git
   cd SpoolCentral
   cp .env.example .env
   ```
   Ensure `DB_CLIENT=mariadb` and set `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`.
2. Create the database in MariaDB 10.6+ (or MySQL 8+):
   ```sql
   CREATE DATABASE IF NOT EXISTS spoolcentral_db CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
   ```
3. Install dependencies, verify the test suite, and start:
   ```bash
   npm install
   npm test
   npm start
   ```

---

## 5. Windows 11 Background Service (NSSM + DPAPI Encryption)

For dedicated Windows 11 print-farm hosts, run SpoolCentral as a self-healing Windows service using **NSSM** (Non-Sucking Service Manager) with **Windows DPAPI** encrypted secrets and hands-free automatic updates.

### Step 1: Create a Least-Privilege MariaDB User

Avoid running SpoolCentral as `root`. In HeidiSQL or the MariaDB client, create a database and scoped user:

```sql
CREATE DATABASE IF NOT EXISTS spoolcentral_db CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'spoolcentral'@'127.0.0.1' IDENTIFIED BY 'replace-with-strong-random-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON spoolcentral_db.* TO 'spoolcentral'@'127.0.0.1';
FLUSH PRIVILEGES;
```

### Step 2: Configure `.env` & Encrypt Secrets with Windows DPAPI

In an **elevated PowerShell** window inside your SpoolCentral directory (e.g., `C:\SpoolCentral` or `E:\SpoolCentral`):

```powershell
Copy-Item .env.example .env
notepad .env   # Fill in DB_PASSWORD and any optional API keys / MQTT / Square tokens
npm install
npm run secrets:encrypt
```

`npm run secrets:encrypt` encrypts `DB_PASSWORD`, `SQUARE_ACCESS_TOKEN`, `GITHUB_TOKEN`, `MQTT_PASSWORD`, `NODE_API_KEY`, and `SPOOLCENTRAL_API_KEY` in place using Windows DPAPI (`LocalMachine` scope, so both your user account and the `LocalSystem` NSSM service can decrypt them) and locks `.env` NTFS ACLs to `SYSTEM`, `Administrators`, and your user.

### Step 3: Register the NSSM Service

Install NSSM (e.g., `winget install NSSM.NSSM` or download from [nssm.cc](https://nssm.cc)), then run in an **elevated PowerShell**:

```powershell
$nodeExe = (Get-Command node).Source
$appDir  = (Get-Location).Path

nssm install SpoolCentral $nodeExe "src/server.js"
nssm set SpoolCentral AppDirectory $appDir
nssm set SpoolCentral DisplayName "SpoolCentral Filament Inventory Server"
nssm set SpoolCentral Start SERVICE_AUTO_START
nssm set SpoolCentral AppStdout "$appDir\logs\service-stdout.log"
nssm set SpoolCentral AppStderr "$appDir\logs\service-stderr.log"
nssm set SpoolCentral AppRotateFiles 1
nssm set SpoolCentral AppRotateBytes 5242880
nssm set SpoolCentral AppExit Default Restart
nssm set SpoolCentral AppRestartDelay 3000

nssm start SpoolCentral
```

Verify the service is listening at `http://localhost:3000`.

### Step 4: Allow Inbound TCP Port `3000` in Windows Firewall

Allow ESP32-C3 nodes, phones, and Moonraker hosts on your private LAN to reach SpoolCentral:

```powershell
New-NetFirewallRule `
  -DisplayName "SpoolCentral LAN Web & Telemetry (TCP 3000)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 3000 `
  -Profile Private `
  -Action Allow
```

### Step 5: Built-In Hands-Free Automatic Updates

SpoolCentral includes a built-in GitHub updater in **Settings → Software & Firmware Updates**:

- **Auto-Update Web Server:** Periodically checks `GITHUB_REPO` (default `chevyman2002/SpoolCentral`), fast-forwards clean git checkouts (`git pull`), refreshes dependencies if `package.json` changed, and exits cleanly so **NSSM automatically restarts** the updated server within ~3 seconds.
- **Auto-Update Nodes:** Downloads the latest ESP32-C3 release binary + `manifest.json` into `./ota` for local LAN OTA rollouts.

---

## Backups & Migration

### 1-Click Full JSON Backup (All Install Paths)

Download a complete read-only JSON snapshot of all spools, filament types, nodes, printers, tare profiles, production batches, drying logs, and consumption events at any time:

- **Web UI:** **Settings → Backup → Download Full JSON Backup**
- **CLI / Cron:**
  ```bash
  curl -fsSL http://<server-ip>:3000/api/backup/export -o spoolcentral-backup-$(date +%F).json
  # If SPOOLCENTRAL_API_KEY is enabled:
  curl -fsSL -H "X-SpoolCentral-Key: $SPOOLCENTRAL_API_KEY" \
    http://<server-ip>:3000/api/backup/export -o spoolcentral-backup-$(date +%F).json
  ```

### Native Database Backups

- **SQLite (`DB_CLIENT=sqlite`):** Stop the server (or copy during idle) and back up `./data/spoolcentral.db` (plus any `-wal`/`-shm` sidecar files if present).
- **MariaDB (Docker Compose):**
  ```bash
  docker compose exec -T db mariadb-dump -u spoolcentral -p"$DB_PASSWORD" spoolcentral_db \
    > spoolcentral-mariadb-$(date +%F).sql
  ```
- **MariaDB (Local / Windows):**
  ```bash
  mariadb-dump -h 127.0.0.1 -u spoolcentral -p spoolcentral_db > spoolcentral-mariadb.sql
  ```

### Migrating Between SQLite and MariaDB

1. Export a full JSON snapshot from your existing instance via `/api/backup/export` (and keep a copy of `./ota` if you host custom firmware binaries).
2. Provision the new target instance (e.g., moving from Raspberry Pi SQLite to Docker Compose MariaDB 11).
3. Point your ESP32-C3 nodes (or DNS/IP) to the new server URL — nodes automatically re-register on their next telemetry heartbeat.

---

## Connecting Moonraker / Mainsail / Fluidd / OrcaSlicer (Spoolman Drop-In API)

SpoolCentral implements the **Spoolman v1 Read + Write API**, making it a drop-in replacement for Spoolman across Klipper, Mainsail, Fluidd, OctoPrint, and OrcaSlicer — with **physical load-cell accuracy** instead of slicer guesswork.

### Moonraker (`moonraker.conf`)

Add the following block to your printer's `moonraker.conf` and restart Moonraker:

```ini
[spoolman]
server: http://<server-ip>:3000
sync_rate: 5
```

- **Mainsail & Fluidd** automatically pick up SpoolCentral through Moonraker's `[spoolman]` integration (no extra config needed).
- **OrcaSlicer / OctoPrint:** Enter `http://<server-ip>:3000` wherever a Spoolman server URL is requested.

### Supported Spoolman v1 Endpoints

- `GET /api/v1/health` & `GET /api/v1/info` — server health and metadata
- `GET /api/v1/spool`, `GET /api/v1/spool/:id`, `POST /api/v1/spool`, `PATCH /api/v1/spool/:id` — list, inspect, create, and update spools
- `PUT /api/v1/spool/:id/use` — record filament usage by `use_weight` (grams) or `use_length` (mm)
- `GET /api/v1/filament`, `GET /api/v1/filament/:id`, `POST /api/v1/filament` — filament catalog read/write
- `GET /api/v1/vendor`, `GET /api/v1/vendor/:id` — vendor directory

### How Smart Scale Protection Works on Live Nodes

When a slicer or Moonraker calls `PUT /api/v1/spool/:id/use` during or after a print:

- **Spool on an online Smart Drybox Node:** SpoolCentral **protects the physical scale weight**. It returns HTTP `200 OK` with the spool's live load-cell weight and `extra.spoolcentral_scale_authoritative: "true"` — preventing inaccurate slicer estimates from double-deducting or overwriting real HX711 scale readings.
- **Shelved / Non-Node Spool:** SpoolCentral deducts the reported grams (or length converted via material density) directly in the database and logs the event into `weight_usage_events` labeled `Spoolman API`.

---

## Passive Printer Job Correlation & Scrap Tracking

SpoolCentral remains **100% weight-authoritative** via your physical HX711 load cells, while optionally accepting passive print lifecycle webhooks on `POST /api/jobs/event` to tag real load-cell consumption with the exact G-code filename, slicer-vs-real purge variance, and failure/scrap cost:

```bash
# Example: Job started (Moonraker, PrusaLink, Home Assistant, Bambu LAN MQTT, or OctoPrint)
curl -X POST http://<server-ip>:3000/api/jobs/event \
  -H "Content-Type: application/json" \
  -d '{"printer_id":"core_one","source":"prusalink","status":"started","filename":"gridfinity_2x4.bgcode","slicer_estimated_g":42.5}'

# Example: Job completed, cancelled, or failed (correlates physical scale drops & flags scrap)
curl -X POST http://<server-ip>:3000/api/jobs/event \
  -H "Content-Type: application/json" \
  -d '{"printer_id":"core_one","source":"prusalink","status":"completed","filename":"gridfinity_2x4.bgcode","slicer_estimated_g":42.5}'
```

View correlated job history and 30-day failure/scrap reports in **Analytics → Passive Print Job Correlation & Scrap Waste** or via `GET /api/jobs/history` and `GET /api/jobs/waste-summary`.

---

## LAN OTA Firmware Hosting & 1-Click Browser USB Flasher

SpoolCentral hosts local over-the-air (OTA) firmware updates for ESP32-C3 Smart Drybox Nodes with zero cloud dependency, plus an **ESP Web Tools** browser USB flasher:

- **1-Click Browser USB Flasher:** Open `http://<server-ip>:3000/flash.html` in Chrome or Edge (backed by `GET /api/ota/web-manifest.json`, preferring a merged `/ota/factory.bin` at offset `0x0` if staged, or `/ota/firmware.bin` at `0x10000`).
- **Manifest:** `GET http://<server-ip>:3000/ota/manifest.json`
- **Firmware Binary:** `GET http://<server-ip>:3000/ota/firmware.bin`
- **Integrity & Bandwidth:** Every response includes exact `Content-Length`, `Cache-Control: no-cache`, and an `x-MD5` checksum header compatible with ESP32 `HTTPUpdate`. If a node sends a matching `x-ESP32-sketch-md5` header, SpoolCentral responds with `304 Not Modified`.

### Staging New Firmware

- **Web UI (Recommended):** Open **Settings → Software & Firmware Updates** to sync the latest GitHub release directly into `OTA_DIR` (`./ota`) or upload a custom compiled `.bin` file.
- **Manual / Docker Volume:** Place `firmware.bin` and an updated `manifest.json` into `./ota` (or the `spoolcentral_ota` Docker volume).

---

## Security Hardening

SpoolCentral is built for **private local LAN** use out of the box (zero friction on home networks) and includes layered defenses when running on shared networks or behind a reverse proxy.

### Optional API Keys

Leave both blank for frictionless home LAN operation, or set them in `.env` on shared/studio networks:

| Variable | Protects | How Clients Authenticate |
|---|---|---|
| `NODE_API_KEY` | `POST /api/nodes/telemetry`, `POST /api/nodes/heartbeat` | Send `X-SpoolCentral-Key: <value>` or `Authorization: Bearer <value>` |
| `SPOOLCENTRAL_API_KEY` | All mutating `/api/*` requests (`POST`/`PUT`/`PATCH`/`DELETE`) plus sensitive `GET` routes (`/api/backup/export`, `/api/logs*`) | Send `X-SpoolCentral-Key: <value>` or `Authorization: Bearer <value>` |

Generate strong random keys with Node.js:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Reverse Proxy & Remote Access Notes

- **Never expose raw port `3000` directly to the public internet.** For remote access outside your shop LAN, use a private VPN mesh (**Tailscale**, **WireGuard**) or an authenticated HTTPS reverse proxy (**Caddy**, **Nginx Proxy Manager**, **Cloudflare Access**).
- **HTTPS Enables Mobile QR Scanning:** Modern iOS and Android browsers require HTTPS (or `localhost`) to grant camera access for the built-in mobile QR code scanner. Serving SpoolCentral over LAN HTTPS via a reverse proxy unlocks camera QR scanning on phones while preserving SpoolCentral's `Permissions-Policy: camera=(self)` header.
- **Built-In Defenses:** SpoolCentral automatically sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, disables `X-Powered-By`, redacts credentials/tokens from rotating logs, validates webhook URLs and printer ping targets against SSRF, and rate-limits administrative endpoints.
- See [`SECURITY.md`](../SECURITY.md) for vulnerability reporting and additional security guidance.
