#include "captive_portal.h"
#include "config.h"
#include <WiFi.h>
#include <esp_system.h>

namespace {

constexpr uint16_t DNS_PORT = 53;

String htmlEscape(const String& in) {
  String out;
  out.reserve(in.length() + 8);
  for (size_t i = 0; i < in.length(); ++i) {
    char c = in[i];
    if (c == '&') out += F("&amp;");
    else if (c == '<') out += F("&lt;");
    else if (c == '>') out += F("&gt;");
    else if (c == '"') out += F("&quot;");
    else out += c;
  }
  return out;
}

} // namespace

void CaptivePortal::begin(NvsCalibrationStore* nvsStore, const String& shortMacId, const String& defaultServerUrl) {
  if (active_) return;
  nvsStore_         = nvsStore;
  shortMacId_       = shortMacId;
  defaultServerUrl_ = defaultServerUrl.length() > 0 ? defaultServerUrl : String(SPOOLCENTRAL_SERVER_URL);
  rebootAtMs_       = 0;

  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_AP);
  WiFi.softAP(SPOOLCENTRAL_SETUP_AP_SSID);
  delay(50);

  IPAddress apIp = WiFi.softAPIP();
  dns_.start(DNS_PORT, "*", apIp);

  server_.on("/", HTTP_GET, [this]() { handleRoot(); });
  server_.on("/save", HTTP_POST, [this]() { handleSave(); });
  server_.on("/generate_204", HTTP_GET, [this]() { handleRoot(); });
  server_.on("/hotspot-detect.html", HTTP_GET, [this]() { handleRoot(); });
  server_.on("/fwlink", HTTP_GET, [this]() { handleRoot(); });
  server_.onNotFound([this]() { handleRedirect(); });
  server_.begin();

  active_ = true;
  Serial.printf("[portal] Captive portal active: SSID='%s' IP=%s ID=%s\n",
                SPOOLCENTRAL_SETUP_AP_SSID, apIp.toString().c_str(), shortMacId_.c_str());
}

void CaptivePortal::stop() {
  if (!active_) return;
  server_.stop();
  dns_.stop();
  WiFi.softAPdisconnect(true);
  active_ = false;
  rebootAtMs_ = 0;
}

void CaptivePortal::loop(uint32_t nowMs) {
  if (!active_) return;
  dns_.processNextRequest();
  server_.handleClient();
  if (rebootAtMs_ != 0 && static_cast<int32_t>(nowMs - rebootAtMs_) >= 0) {
    Serial.println(F("[portal] Rebooting into HUB_NODE mode..."));
    ESP.restart();
  }
}

void CaptivePortal::handleRedirect() {
  server_.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
  server_.send(302, "text/plain", "");
}

void CaptivePortal::handleRoot() {
  String defaultNodeId  = String("node-") + shortMacId_;
  String defaultBayName = String("Hub Bay ") + shortMacId_;

  String page;
  page.reserve(1600);
  page += F("<!doctype html><html><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>SpoolCentral Hub Setup</title>"
            "<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:24px auto;padding:0 16px;background:#14181a;color:#e8ecee}"
            "h2{margin:0 0 6px}p{color:#9aa4a8;font-size:.9rem}label{display:block;margin:12px 0 4px;font-size:.85rem}"
            "input{width:100%;box-sizing:border-box;padding:10px;border-radius:7px;border:1px solid #30393d;background:#1d2225;color:#fff;font-size:1rem}"
            "button{width:100%;margin-top:16px;padding:12px;border:0;border-radius:8px;background:#0b6e5f;color:#fff;font-weight:700;font-size:1rem;cursor:pointer}"
            "</style></head><body><h2>SpoolCentral Hub Setup</h2><p>Node ID: <b>");
  page += htmlEscape(shortMacId_);
  page += F("</b> &middot; Commission as Wi-Fi Hub Node &amp; ESP-NOW Cluster Bridge.</p>"
            "<form method='POST' action='/save'>"
            "<label>Wi-Fi SSID</label><input name='ssid' required placeholder='Your 2.4 GHz Wi-Fi'>"
            "<label>Wi-Fi Password</label><input name='pass' type='password' placeholder='Wi-Fi password'>"
            "<label>SpoolCentral Server URL</label><input name='server' required value='");
  page += htmlEscape(defaultServerUrl_);
  page += F("'><label>Node ID</label><input name='node_id' value='");
  page += htmlEscape(defaultNodeId);
  page += F("'><label>Bay Name</label><input name='bay_name' value='");
  page += htmlEscape(defaultBayName);
  page += F("'><button type='submit'>Save &amp; Reboot as Hub Node</button></form></body></html>");

  server_.send(200, "text/html", page);
}

void CaptivePortal::handleSave() {
  String ssid      = server_.arg("ssid");
  String pass      = server_.arg("pass");
  String serverUrl = server_.arg("server");
  String nodeId    = server_.hasArg("node_id") ? server_.arg("node_id") : server_.arg("pod_id");
  String bayName   = server_.arg("bay_name");

  ssid.trim();
  serverUrl.trim();
  nodeId.trim();
  bayName.trim();

  if (ssid.length() == 0) {
    server_.send(400, "text/plain", "Wi-Fi SSID is required.");
    return;
  }
  if (serverUrl.length() == 0) serverUrl = defaultServerUrl_;
  if (nodeId.length() == 0)    nodeId    = String("node-") + shortMacId_;
  if (bayName.length() == 0)   bayName   = String("Hub Bay ") + shortMacId_;

  // Generate a fresh 16-byte AES-128 shared cluster key for pairing downstream CLUSTER_NODE nodes
  uint8_t clusterKey[16] = {0};
  esp_fill_random(clusterKey, sizeof(clusterKey));

  if (nvsStore_ && nvsStore_->saveHubConfig(ssid, pass, serverUrl, nodeId, bayName, clusterKey)) {
    server_.send(200, "text/html",
      "<!doctype html><html><body style='font-family:system-ui;background:#14181a;color:#e8ecee;padding:24px'>"
      "<h2>Saved!</h2><p>Rebooting into <b>HUB_NODE</b> mode and connecting to Wi-Fi...</p></body></html>");
    rebootAtMs_ = millis() + 1500UL;
  } else {
    server_.send(500, "text/plain", "Failed to persist configuration to NVS.");
  }
}
