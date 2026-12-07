#include "telemetry_client.h"
#include "espnow_mesh.h"
#include "config.h"
#include <WiFi.h>
#include <esp_wifi.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <ArduinoJson.h>
#include <string.h>

namespace {

bool parseProvisionObject(JsonObjectConst obj, BackendProvisionCmd& out) {
  out = BackendProvisionCmd{};
  const char* act = obj["action"] | "";
  if (strcmp(act, "JOIN_CLUSTER") == 0) {
    out.action = BackendProvisionCmd::Action::JOIN_CLUSTER;
  } else if (strcmp(act, "PROMOTE_HUB") == 0 || strcmp(act, "PROMOTE_MASTER") == 0) {
    out.action = BackendProvisionCmd::Action::PROMOTE_HUB;
  } else {
    return false;
  }

  const char* macStr = obj["target_mac"] | (obj["mac"] | "");
  if (strlen(macStr) > 0 && !EspNowMesh::parseMac(String(macStr), out.target_mac)) {
    return false;
  }
  out.assigned_node_id  = String(obj["assigned_node_id"] | (obj["node_id"] | (obj["assigned_pod_id"] | (obj["pod_id"] | ""))));
  out.assigned_bay_name = String(obj["assigned_bay_name"] | (obj["bay_name"] | ""));

  if (out.action == BackendProvisionCmd::Action::PROMOTE_HUB) {
    size_t pubLen = 0, nonceLen = 0, tagLen = 0, ctLen = 0;
    const String pubHex   = String(obj["sender_ecdh_pub_hex"] | "");
    const String nonceHex = String(obj["nonce_hex"] | "");
    const String tagHex   = String(obj["tag_hex"] | "");
    const String ctHex    = String(obj["ciphertext_hex"] | "");
    if (!EspNowMesh::hexToBytes(pubHex, out.sender_ecdh_pub, 32, &pubLen) || pubLen != 32 ||
        !EspNowMesh::hexToBytes(nonceHex, out.nonce, 12, &nonceLen) || nonceLen != 12 ||
        !EspNowMesh::hexToBytes(tagHex, out.tag, 16, &tagLen) || tagLen != 16 ||
        !EspNowMesh::hexToBytes(ctHex, out.ciphertext, sizeof(out.ciphertext), &ctLen) || ctLen == 0) {
      out.action = BackendProvisionCmd::Action::NONE;
      return false;
    }
    out.ciphertext_len = static_cast<uint16_t>(ctLen);
  }
  return true;
}

} // namespace

void TelemetryClient::begin(const String& wifiSsid, const String& wifiPass, const String& serverBaseUrl) {
  wifiSsid_  = wifiSsid;
  wifiPass_  = wifiPass;
  serverUrl_ = serverBaseUrl.length() > 0 ? serverBaseUrl : String(SPOOLCENTRAL_SERVER_URL);
  while (serverUrl_.endsWith("/")) serverUrl_.remove(serverUrl_.length() - 1);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (wifiSsid_.length() > 0) {
    WiFi.begin(wifiSsid_.c_str(), wifiPass_.c_str());
  }
  lastWifiTry_ = millis();
}

void TelemetryClient::maintainWifi(uint32_t nowMs) {
  if (WiFi.status() == WL_CONNECTED || wifiSsid_.length() == 0) return;
  if ((nowMs - lastWifiTry_) >= 15000UL) {
    lastWifiTry_ = nowMs;
    WiFi.reconnect();
  }
}

bool TelemetryClient::isConnected() const {
  return WiFi.status() == WL_CONNECTED;
}

uint8_t TelemetryClient::wifiChannel() const {
  uint8_t primary = 1;
  wifi_second_chan_t second = WIFI_SECOND_CHAN_NONE;
  esp_wifi_get_channel(&primary, &second);
  return (primary >= BEACON_MIN_CHANNEL && primary <= BEACON_MAX_CHANNEL) ? primary : 1;
}

bool TelemetryClient::sendTelemetry(const NodeTelemetryPayload& payload, NodeTelemetryResponse& outResp) {
  if (!isConnected() || serverUrl_.length() == 0) return false;

  JsonDocument doc;
  doc["node_id"]          = payload.node_id;
  doc["pod_id"]           = payload.node_id;
  doc["bay_name"]         = payload.bay_name;
  doc["gross_weight_g"]   = roundf(payload.gross_weight_g * 100.0f) / 100.0f;
  doc["status"]           = payload.status;
  doc["firmware_version"] = payload.firmware_version;
  doc["cfg_seq"]          = payload.cfg_seq;
  if (payload.relayed_by_node_id.length() > 0) {
    doc["relayed_by"] = payload.relayed_by_node_id;
  }
  if (payload.node_mac.length() > 0) {
    doc["mac"] = payload.node_mac;
  }
  if (payload.nfc_uid.length() > 0) {
    doc["nfc_uid"]  = payload.nfc_uid;
    doc["tag_type"] = rfidTagTypeString(payload.tag_type);
  } else {
    doc["nfc_uid"]  = nullptr;
    doc["tag_type"] = nullptr;
  }
  if (payload.bambu_meta.valid) {
    JsonObject meta = doc["tag_metadata"].to<JsonObject>();
    meta["brand"]             = "Bambu Lab";
    meta["filament_type"]     = payload.bambu_meta.filament_type;
    meta["detailed_material"] = payload.bambu_meta.detailed_type;
    meta["color_hex"]         = payload.bambu_meta.color_hex;
    meta["nominal_weight_g"]  = payload.bambu_meta.nominal_weight_g;
    if (payload.bambu_meta.nozzle_temp_min_c > 0) meta["nozzle_temp_min_c"] = payload.bambu_meta.nozzle_temp_min_c;
    if (payload.bambu_meta.nozzle_temp_max_c > 0) meta["nozzle_temp_max_c"] = payload.bambu_meta.nozzle_temp_max_c;
  }
  if (payload.env_valid) {
    doc["humidity_pct"] = roundf(payload.humidity_pct * 10.0f) / 10.0f;
    doc["temp_c"]       = roundf(payload.temp_c * 10.0f) / 10.0f;
  }

  String jsonBody;
  serializeJson(doc, jsonBody);

  WiFiClient client;
  HTTPClient http;
  String endpoint = serverUrl_ + "/api/nodes/telemetry";
  http.setTimeout(2500);
  if (!http.begin(client, endpoint)) return false;
  http.addHeader("Content-Type", "application/json");

  const int code = http.POST(jsonBody);
  if (code != HTTP_CODE_OK) {
    http.end();
    return false;
  }

  String respStr = http.getString();
  http.end();

  JsonDocument respDoc;
  if (deserializeJson(respDoc, respStr) != DeserializationError::Ok) {
    return false;
  }

  outResp.ok               = respDoc["ok"] | false;
  outResp.unknown_uid      = respDoc["unknown_uid"] | false;
  outResp.auto_provisioned = respDoc["auto_provisioned"] | false;
  outResp.swap_pending     = respDoc["swap_pending"] | false;
  const char* envSt        = respDoc["env_status"] | "";
  outResp.desiccant_alert  = (respDoc["desiccant_alert"] | false) || (strcmp(envSt, "RECHARGE_DESICCANT") == 0);
  if (!respDoc["effective_max_rh_threshold"].isNull()) {
    outResp.max_rh_threshold = respDoc["effective_max_rh_threshold"].as<float>();
    outResp.has_rh_threshold = true;
  }
  outResp.cfg_seq          = respDoc["cfg_seq"] | payload.cfg_seq;
  if (!respDoc["grams_per_deg_c"].isNull()) {
    outResp.grams_per_deg_c = respDoc["grams_per_deg_c"].as<float>();
    outResp.has_drift_coeff = true;
  }
  if (!respDoc["target_tag_url"].isNull()) {
    outResp.target_tag_url = respDoc["target_tag_url"].as<String>();
  }
  if (respDoc["identify"] | false) {
    outResp.identify_sec = respDoc["identify_seconds"] | 10;
  } else {
    outResp.identify_sec = respDoc["identify_seconds"] | 0;
  }
  return outResp.ok;
}

bool TelemetryClient::forwardDiscoveredBeacon(const uint8_t beaconMac[6],
                                              const char* fwVersion,
                                              const uint8_t ecdhPub[32],
                                              int8_t rssi,
                                              const String& hubNodeId,
                                              uint8_t hubChannel,
                                              BackendProvisionCmd& outImmediateCmd) {
  outImmediateCmd = BackendProvisionCmd{};
  if (!isConnected() || serverUrl_.length() == 0) return false;

  char macStr[18] = {0};
  char shortId[5] = {0};
  EspNowMesh::formatMac(beaconMac, macStr);
  EspNowMesh::formatShortMac(beaconMac, shortId);

  JsonDocument doc;
  doc["mac"]                 = macStr;
  doc["short_id"]            = shortId;
  doc["firmware_version"]    = fwVersion ? fwVersion : "";
  doc["ecdh_public_key_hex"] = EspNowMesh::bytesToHex(ecdhPub, 32);
  doc["rssi"]                = rssi;
  doc["discovered_by"]       = hubNodeId;
  doc["hub_channel"]         = hubChannel;

  String jsonBody;
  serializeJson(doc, jsonBody);

  WiFiClient client;
  HTTPClient http;
  http.setTimeout(2500);
  if (!http.begin(client, serverUrl_ + "/api/nodes/discovered")) return false;
  http.addHeader("Content-Type", "application/json");
  const int code = http.POST(jsonBody);
  if (code != HTTP_CODE_OK && code != HTTP_CODE_CREATED) {
    http.end();
    return false;
  }

  String respStr = http.getString();
  http.end();

  JsonDocument respDoc;
  if (deserializeJson(respDoc, respStr) == DeserializationError::Ok) {
    JsonObjectConst cmdObj = respDoc["command"].is<JsonObjectConst>()
      ? respDoc["command"].as<JsonObjectConst>()
      : respDoc.as<JsonObjectConst>();
    if (parseProvisionObject(cmdObj, outImmediateCmd)) {
      memcpy(outImmediateCmd.target_mac, beaconMac, 6);
    }
  }
  return true;
}

bool TelemetryClient::pollHubCommands(const String& hubNodeId,
                                      uint8_t hubChannel,
                                      HubCommandBatch& outBatch) {
  outBatch = HubCommandBatch{};
  if (!isConnected() || serverUrl_.length() == 0) return false;

  WiFiClient client;
  HTTPClient http;
  http.setTimeout(2000);
  String url = serverUrl_ + "/api/nodes/commands?hub_node_id=" + hubNodeId +
               "&channel=" + String(hubChannel);
  if (!http.begin(client, url)) return false;

  const int code = http.GET();
  if (code != HTTP_CODE_OK) {
    http.end();
    return false;
  }

  String respStr = http.getString();
  http.end();

  JsonDocument doc;
  if (deserializeJson(doc, respStr) != DeserializationError::Ok) return false;

  if (doc["identify_self"] | false) {
    outBatch.identify_self_sec = doc["identify_seconds"] | 10;
  } else {
    outBatch.identify_self_sec = doc["identify_self_seconds"] | 0;
  }

  if (doc["identify_nodes"].is<JsonArrayConst>()) {
    for (JsonObjectConst item : doc["identify_nodes"].as<JsonArrayConst>()) {
      if (outBatch.identify_count >= HubCommandBatch::MAX_IDENTIFY) break;
      const char* macStr = item["mac"] | (item["target_mac"] | "");
      uint8_t mac[6] = {0};
      if (EspNowMesh::parseMac(String(macStr), mac)) {
        auto& dst = outBatch.identifies[outBatch.identify_count++];
        memcpy(dst.target_mac, mac, 6);
        dst.duration_sec = item["duration_sec"] | (item["duration_seconds"] | 10);
      }
    }
  }

  if (doc["provision"].is<JsonArrayConst>()) {
    for (JsonObjectConst item : doc["provision"].as<JsonArrayConst>()) {
      if (outBatch.provision_count >= HubCommandBatch::MAX_PROVISION) break;
      BackendProvisionCmd cmd;
      if (parseProvisionObject(item, cmd)) {
        outBatch.provisions[outBatch.provision_count++] = cmd;
      }
    }
  }

  return true;
}

void TelemetryClient::checkLocalOta(const char* currentVersion) {
  if (!isConnected() || serverUrl_.length() == 0) return;

  WiFiClient client;
  HTTPClient http;
  http.setTimeout(3000);
  if (!http.begin(client, serverUrl_ + "/ota/manifest.json")) return;
  const int code = http.GET();
  if (code != HTTP_CODE_OK) {
    http.end();
    return;
  }

  JsonDocument manifest;
  const bool parsed = deserializeJson(manifest, http.getString()) == DeserializationError::Ok;
  http.end();
  if (!parsed) return;

  const char* remoteVer = manifest["version"] | "";
  if (strlen(remoteVer) == 0 || strcmp(remoteVer, currentVersion) == 0) {
    return; // Already up to date
  }

  Serial.printf("[ota] Updating %s -> %s from local LAN /ota/firmware.bin\n", currentVersion, remoteVer);
  WiFiClient otaClient;
  httpUpdate.rebootOnUpdate(true);
  t_httpUpdate_return ret = httpUpdate.update(otaClient, serverUrl_ + "/ota/firmware.bin");
  if (ret == HTTP_UPDATE_FAILED) {
    Serial.printf("[ota] Failed (%d): %s\n", httpUpdate.getLastError(), httpUpdate.getLastErrorString().c_str());
  }
}
