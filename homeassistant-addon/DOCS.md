# SpoolCentral Home Assistant Add-on Documentation

## Installation

1. Open Home Assistant and go to **Settings → Add-ons → Add-on Store**.
2. Open the overflow menu (**⋮**) in the top-right corner and select **Repositories**.
3. Paste the repository URL:
   ```text
   https://github.com/chevyman2002/SpoolCentral
   ```
4. Reload the Add-on Store, select **SpoolCentral**, and click **Install**.
   > **Note:** The add-on builds from the official `node:24-slim` image (recommended on 64-bit `amd64` / `aarch64` hosts such as Home Assistant Green, Yellow, Raspberry Pi 3/4/5 64-bit, or x86-64 mini-PCs) and downloads the SpoolCentral release archive during installation.
5. Start the add-on and open the Web UI at `http://<homeassistant-ip>:3000`.

## Configuration Options

All options can be adjusted from the add-on's **Configuration** tab in Home Assistant:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `low_spool_pct` | `int (1–95)` | `15` | Remaining filament percentage threshold that triggers low-spool alerts. |
| `consumption_deadband_g` | `float (0.1–50.0)` | `2.0` | Weight deadband (grams) applied to settled scale readings to filter load-cell sensor noise. |
| `node_offline_threshold_sec` | `int (10–3600)` | `60` | Seconds without telemetry before a Smart Drybox Node is marked offline. |
| `mqtt_auto_configure` | `bool` | `true` | Automatically discovers and connects to Home Assistant's Mosquitto MQTT add-on via the Supervisor API when `mqtt_url` is blank. |
| `mqtt_url` | `string` | `""` | Optional custom MQTT broker URL (e.g. `mqtt://192.168.1.50:1883` or `mqtts://broker.local:8883`). Leave blank to use auto-discovery. |
| `mqtt_user` | `string` | `""` | Optional MQTT username (auto-populated from Mosquitto when using `mqtt_auto_configure`). |
| `mqtt_password` | `password` | `""` | Optional MQTT password (masked in UI; auto-populated from Mosquitto when using `mqtt_auto_configure`). |
| `mqtt_prefix` | `string` | `"spoolcentral"` | Base MQTT topic prefix for SpoolCentral state payloads. |
| `ha_discovery_prefix` | `string` | `"homeassistant"` | Home Assistant MQTT Auto-Discovery prefix. |
| `node_api_key` | `password` | `""` | Optional API key required on `/api/nodes/telemetry` and `/api/nodes/heartbeat` (`X-SpoolCentral-Key` or `Authorization: Bearer`). Leave blank for frictionless LAN mode. |
| `spoolcentral_api_key` | `password` | `""` | Optional API key protecting mutating/admin `/api/*` endpoints. Leave blank for frictionless LAN mode. |

## Networking & ESP32-C3 Smart Drybox Nodes

Ingress is intentionally disabled (`ingress: false`) and port **`3000/tcp`** is exposed directly on the Home Assistant host so local hardware and slicers can communicate without proxy friction:

- **Web Dashboard:** `http://<homeassistant-ip>:3000`
- **Node Telemetry Endpoint:** `POST http://<homeassistant-ip>:3000/api/nodes/telemetry`
- **Local LAN OTA Manifest:** `GET http://<homeassistant-ip>:3000/ota/manifest.json`
- **Local LAN OTA Binary:** `GET http://<homeassistant-ip>:3000/ota/firmware.bin`
- **Spoolman API (Moonraker / Mainsail / Fluidd / OrcaSlicer):** `http://<homeassistant-ip>:3000`
- **Health Check:** `GET http://<homeassistant-ip>:3000/api/v1/health`

## Persistent Data & Backups

All add-on state is stored inside Home Assistant's managed `/data` volume and is automatically included in Home Assistant Backups:

- `/data/spoolcentral.db` — SQLite filament inventory, nodes, tare profiles, and telemetry history.
- `/data/ota/` — Local ESP32-C3 OTA `manifest.json` and `firmware.bin` files.
- `/data/logs/` — Daily rotating JSONL request logs (7-day retention).

## Troubleshooting

- **MQTT entities do not appear in Home Assistant:** Confirm the official **Mosquitto broker** add-on is running and the **MQTT** integration is enabled under **Settings → Devices & Services**. Check the SpoolCentral add-on **Log** tab for `[spoolcentral-addon] Auto-configured Home Assistant MQTT broker: ...`.
- **ESP32-C3 nodes cannot connect:** Verify port `3000` is mapped under the add-on's **Network** section and point your Hub Node to your Home Assistant host's LAN IP address (e.g. `http://192.168.1.100:3000/api/nodes/telemetry`).
