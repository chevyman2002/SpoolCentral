# SpoolCentral — Home Assistant Add-on

Real-time 3D printer filament inventory management and **ESP32-C3 Smart Drybox Node** hub, packaged as a zero-database Home Assistant Supervisor add-on with automatic Mosquitto MQTT discovery.

## Key Features

- **Zero External Database Required:** Runs directly on Node.js 24's built-in `node:sqlite` engine with persistent storage in `/data/spoolcentral.db`.
- **Automatic Home Assistant MQTT Discovery:** When Home Assistant's **Mosquitto broker** add-on is installed, SpoolCentral automatically connects via the Supervisor API and publishes native Home Assistant MQTT Auto-Discovery sensors for every drybox node, spool weight, temperature, and humidity.
- **Direct LAN Access on Port `3000`:** ESP32-C3 Smart Drybox Nodes and Hub Nodes on your local network can immediately POST telemetry to `http://<homeassistant-ip>:3000/api/nodes/telemetry` and pull local LAN OTA firmware updates from `http://<homeassistant-ip>:3000/ota/firmware.bin`.
- **Spoolman-Compatible API:** Drop-in compatibility (`/api/v1/*`) for Moonraker, Mainsail, Fluidd, OrcaSlicer, and OctoPrint.

## Quick Install

1. In Home Assistant, navigate to **Settings → Add-ons → Add-on Store**.
2. Click the **⋮** menu (top right) → **Repositories**.
3. Add `https://github.com/chevyman2002/SpoolCentral` and click **Add**.
4. Find **SpoolCentral** in the Add-on Store, click **Install**, and then click **Start**.
5. Click **Open Web UI** (or visit `http://<homeassistant-ip>:3000`).

See [DOCS.md](./DOCS.md) for detailed configuration options, ESP32-C3 node setup, and MQTT notes.
