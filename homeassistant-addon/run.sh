#!/usr/bin/env bash
set -euo pipefail

OPTIONS_FILE="/data/options.json"

opt() {
  local key="$1"
  local default_val="${2:-}"
  if [[ -f "${OPTIONS_FILE}" ]]; then
    jq -r --arg k "${key}" --arg d "${default_val}" \
      'if has($k) and .[$k] != null then (.[$k] | tostring) else $d end' \
      "${OPTIONS_FILE}"
  else
    printf '%s' "${default_val}"
  fi
}

# Ensure persistent Home Assistant /data subdirectories exist
mkdir -p /data/ota /data/logs

export NODE_ENV="production"
export PORT="3000"
export DB_CLIENT="sqlite"
export SQLITE_PATH="/data/spoolcentral.db"
export OTA_DIR="/data/ota"
export LOG_DIR="/data/logs"

LOW_SPOOL_PCT="$(opt low_spool_pct 15)"
CONSUMPTION_DEADBAND_G="$(opt consumption_deadband_g 2.0)"
NODE_OFFLINE_THRESHOLD_SEC="$(opt node_offline_threshold_sec 60)"
MQTT_AUTO_CONFIGURE="$(opt mqtt_auto_configure true)"
MQTT_URL="$(opt mqtt_url "")"
MQTT_USER="$(opt mqtt_user "")"
MQTT_PASSWORD="$(opt mqtt_password "")"
MQTT_PREFIX="$(opt mqtt_prefix spoolcentral)"
HA_DISCOVERY_PREFIX="$(opt ha_discovery_prefix homeassistant)"
NODE_API_KEY="$(opt node_api_key "")"
SPOOLCENTRAL_API_KEY="$(opt spoolcentral_api_key "")"

# Auto-discover Home Assistant's Mosquitto MQTT broker when mqtt_auto_configure is enabled
# and no custom mqtt_url was manually configured.
if [[ "${MQTT_AUTO_CONFIGURE}" == "true" && -z "${MQTT_URL}" && -n "${SUPERVISOR_TOKEN:-}" ]]; then
  echo "[spoolcentral-addon] Querying Home Assistant Supervisor for MQTT service..."
  mqtt_resp=""
  if mqtt_resp="$(curl -fsS --max-time 5 \
      -H "Authorization: Bearer ${SUPERVISOR_TOKEN}" \
      http://supervisor/services/mqtt 2>/dev/null)"; then
    mqtt_result="$(printf '%s' "${mqtt_resp}" | jq -r '.result // empty')"
    mqtt_host="$(printf '%s' "${mqtt_resp}" | jq -r '.data.host // empty')"
    mqtt_port="$(printf '%s' "${mqtt_resp}" | jq -r '.data.port // 1883')"
    mqtt_ssl="$(printf '%s' "${mqtt_resp}" | jq -r '.data.ssl // false')"
    mqtt_srv_user="$(printf '%s' "${mqtt_resp}" | jq -r '.data.username // empty')"
    mqtt_srv_pass="$(printf '%s' "${mqtt_resp}" | jq -r '.data.password // empty')"

    if [[ "${mqtt_result}" == "ok" && -n "${mqtt_host}" ]]; then
      mqtt_scheme="mqtt"
      if [[ "${mqtt_ssl}" == "true" ]]; then
        mqtt_scheme="mqtts"
      fi
      MQTT_URL="${mqtt_scheme}://${mqtt_host}:${mqtt_port}"
      if [[ -z "${MQTT_USER}" && -n "${mqtt_srv_user}" ]]; then
        MQTT_USER="${mqtt_srv_user}"
      fi
      if [[ -z "${MQTT_PASSWORD}" && -n "${mqtt_srv_pass}" ]]; then
        MQTT_PASSWORD="${mqtt_srv_pass}"
      fi
      echo "[spoolcentral-addon] Auto-configured Home Assistant MQTT broker: ${MQTT_URL}"
    else
      echo "[spoolcentral-addon] Home Assistant MQTT service unavailable; continuing without MQTT."
    fi
  else
    echo "[spoolcentral-addon] Mosquitto MQTT add-on not detected; continuing without MQTT (you can configure MQTT later in add-on options or SpoolCentral Settings)."
  fi
fi

export LOW_SPOOL_PCT
export CONSUMPTION_DEADBAND_G
export NODE_OFFLINE_THRESHOLD_SEC
export MQTT_URL
export MQTT_USER
export MQTT_PASSWORD
export MQTT_PREFIX
export HA_DISCOVERY_PREFIX
export NODE_API_KEY
export SPOOLCENTRAL_API_KEY

echo "[spoolcentral-addon] Starting SpoolCentral on port ${PORT} (SQLite: ${SQLITE_PATH})"
cd /app
exec node /app/src/server.js
