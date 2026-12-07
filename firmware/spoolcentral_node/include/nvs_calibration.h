#pragma once

#include <Arduino.h>
#include <Preferences.h>

/**
 * Operating role persisted in ESP32-C3 NVS Preferences.
 */
enum class NodeRole : uint8_t {
  UNPROVISIONED = 0,
  CLUSTER_NODE  = 1,
  HUB_NODE      = 2
};

inline const char* nodeRoleToString(NodeRole role) {
  switch (role) {
    case NodeRole::CLUSTER_NODE: return "CLUSTER_NODE";
    case NodeRole::HUB_NODE:     return "HUB_NODE";
    case NodeRole::UNPROVISIONED:
    default:                     return "UNPROVISIONED";
  }
}

/**
 * Persistent calibration & runtime config stored in ESP32-C3 NVS (Preferences).
 * Stores the (tare_raw_adc, tare_temp_c) baseline captured at tare time so
 * thermal drift compensation survives reboots and deep-sleep cycles.
 */
struct NodeCalibrationData {
  int32_t  tare_raw_adc       = 0;
  float    tare_temp_c        = 22.0f;
  float    scale_counts_per_g = 420.0f;
  float    grams_per_deg_c    = 0.0f;
  uint32_t cfg_seq            = 1;
  bool     has_tare           = false;
};

/**
 * Persistent provisioning & mesh/Wi-Fi configuration stored in NVS.
 */
struct NodeProvisioningData {
  NodeRole role             = NodeRole::UNPROVISIONED;
  String   node_id;
  String   bay_name;
  String   wifi_ssid;
  String   wifi_pass;
  String   server_url;
  uint8_t  hub_mac[6]       = {0, 0, 0, 0, 0, 0};
  uint8_t  espnow_channel   = 1;
  uint8_t  cluster_key[16]  = {0};
  bool     has_cluster_key  = false;
};

class NvsCalibrationStore {
 public:
  bool begin(const char* ns = "spoolcentral");
  NodeCalibrationData load();
  NodeProvisioningData loadProvisioning();

  bool saveTareBaseline(int32_t tareRawAdc, float tareTempC);
  bool saveScaleFactor(float countsPerGram);
  bool saveDriftCoeff(float gramsPerDegC);
  bool saveConfigSync(uint32_t cfgSeq, const String& targetTagUrl);
  String loadTargetTagUrl();

  bool saveHubConfig(const String& ssid,
                     const String& pass,
                     const String& serverUrl,
                     const String& nodeId,
                     const String& bayName,
                     const uint8_t clusterKey[16]);

  bool saveClusterConfig(const uint8_t hubMac[6],
                         uint8_t channel,
                         const uint8_t clusterKey[16],
                         const String& nodeId,
                         const String& bayName);

  bool saveClusterKey(const uint8_t clusterKey[16]);
  bool resetProvisioning();

 private:
  Preferences prefs_;
  const char* namespace_ = "spoolcentral";
};
