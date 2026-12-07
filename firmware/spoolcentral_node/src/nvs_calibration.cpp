#include "nvs_calibration.h"
#include "config.h"
#include <string.h>

bool NvsCalibrationStore::begin(const char* ns) {
  namespace_ = ns;
  return true;
}

NodeCalibrationData NvsCalibrationStore::load() {
  NodeCalibrationData data;
  if (!prefs_.begin(namespace_, true)) {
    return data;
  }
  data.has_tare           = prefs_.getBool("has_tare", false);
  data.tare_raw_adc       = prefs_.getInt("tare_raw", 0);
  data.tare_temp_c        = prefs_.getFloat("tare_temp_c", 22.0f);
  data.scale_counts_per_g = prefs_.getFloat("cal_factor", DEFAULT_SCALE_COUNTS_PER_G);
  data.grams_per_deg_c    = prefs_.getFloat("drift_coeff", DEFAULT_GRAMS_PER_DEG_C);
  data.cfg_seq            = prefs_.getUInt("cfg_seq", 1);
  prefs_.end();

  if (!isfinite(data.scale_counts_per_g) || fabsf(data.scale_counts_per_g) < 1.0f) {
    data.scale_counts_per_g = DEFAULT_SCALE_COUNTS_PER_G;
  }
  if (!isfinite(data.grams_per_deg_c)) {
    data.grams_per_deg_c = DEFAULT_GRAMS_PER_DEG_C;
  }
  if (!isfinite(data.tare_temp_c)) {
    data.tare_temp_c = 22.0f;
  }
  return data;
}

NodeProvisioningData NvsCalibrationStore::loadProvisioning() {
  NodeProvisioningData prov;
  if (!prefs_.begin(namespace_, true)) {
    return prov;
  }

  const uint8_t rawRole = prefs_.getUChar("role", static_cast<uint8_t>(NodeRole::UNPROVISIONED));
  if (rawRole == static_cast<uint8_t>(NodeRole::CLUSTER_NODE)) {
    prov.role = NodeRole::CLUSTER_NODE;
  } else if (rawRole == static_cast<uint8_t>(NodeRole::HUB_NODE)) {
    prov.role = NodeRole::HUB_NODE;
  } else {
    prov.role = NodeRole::UNPROVISIONED;
  }

  prov.node_id        = prefs_.getString("node_id", "");
  if (prov.node_id.length() == 0) {
    prov.node_id = prefs_.getString("pod_id", "");
  }
  prov.bay_name       = prefs_.getString("bay_name", "");
  prov.wifi_ssid      = prefs_.getString("wifi_ssid", "");
  prov.wifi_pass      = prefs_.getString("wifi_pass", "");
  prov.server_url     = prefs_.getString("server_url", SPOOLCENTRAL_SERVER_URL);
  prov.espnow_channel = prefs_.getUChar("en_chan", 1);
  if (prov.espnow_channel < BEACON_MIN_CHANNEL || prov.espnow_channel > BEACON_MAX_CHANNEL) {
    prov.espnow_channel = 1;
  }

  if (prefs_.getBytesLength("h_mac") == 6) {
    prefs_.getBytes("h_mac", prov.hub_mac, 6);
  } else if (prefs_.getBytesLength("m_mac") == 6) {
    prefs_.getBytes("m_mac", prov.hub_mac, 6);
  }
  if (prefs_.getBytesLength("c_key") == 16) {
    prefs_.getBytes("c_key", prov.cluster_key, 16);
    prov.has_cluster_key = true;
  }
  prefs_.end();

  // Safety checks: incomplete role config falls back cleanly to UNPROVISIONED
  if (prov.role == NodeRole::HUB_NODE && prov.wifi_ssid.length() == 0) {
    prov.role = NodeRole::UNPROVISIONED;
  }
  if (prov.role == NodeRole::CLUSTER_NODE && !prov.has_cluster_key) {
    prov.role = NodeRole::UNPROVISIONED;
  }
  return prov;
}

bool NvsCalibrationStore::saveTareBaseline(int32_t tareRawAdc, float tareTempC) {
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putInt("tare_raw", tareRawAdc);
  prefs_.putFloat("tare_temp_c", tareTempC);
  prefs_.putBool("has_tare", true);
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::saveScaleFactor(float countsPerGram) {
  if (!isfinite(countsPerGram) || fabsf(countsPerGram) < 1.0f) return false;
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putFloat("cal_factor", countsPerGram);
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::saveDriftCoeff(float gramsPerDegC) {
  if (!isfinite(gramsPerDegC)) return false;
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putFloat("drift_coeff", gramsPerDegC);
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::saveConfigSync(uint32_t cfgSeq, const String& targetTagUrl) {
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putUInt("cfg_seq", cfgSeq);
  if (targetTagUrl.length() > 0) {
    prefs_.putString("tag_url", targetTagUrl);
  }
  prefs_.end();
  return true;
}

String NvsCalibrationStore::loadTargetTagUrl() {
  if (!prefs_.begin(namespace_, true)) return "";
  String url = prefs_.getString("tag_url", "");
  prefs_.end();
  return url;
}

bool NvsCalibrationStore::saveHubConfig(const String& ssid,
                                        const String& pass,
                                        const String& serverUrl,
                                        const String& nodeId,
                                        const String& bayName,
                                        const uint8_t clusterKey[16]) {
  if (ssid.length() == 0) return false;
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putUChar("role", static_cast<uint8_t>(NodeRole::HUB_NODE));
  prefs_.putString("wifi_ssid", ssid);
  prefs_.putString("wifi_pass", pass);
  prefs_.putString("server_url", serverUrl.length() > 0 ? serverUrl : String(SPOOLCENTRAL_SERVER_URL));
  if (nodeId.length() > 0) prefs_.putString("node_id", nodeId);
  if (bayName.length() > 0) prefs_.putString("bay_name", bayName);
  if (clusterKey != nullptr) {
    prefs_.putBytes("c_key", clusterKey, 16);
  }
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::saveClusterConfig(const uint8_t hubMac[6],
                                            uint8_t channel,
                                            const uint8_t clusterKey[16],
                                            const String& nodeId,
                                            const String& bayName) {
  if (hubMac == nullptr || clusterKey == nullptr) return false;
  if (channel < BEACON_MIN_CHANNEL || channel > BEACON_MAX_CHANNEL) channel = 1;
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putUChar("role", static_cast<uint8_t>(NodeRole::CLUSTER_NODE));
  prefs_.putBytes("h_mac", hubMac, 6);
  prefs_.putUChar("en_chan", channel);
  prefs_.putBytes("c_key", clusterKey, 16);
  if (nodeId.length() > 0) prefs_.putString("node_id", nodeId);
  if (bayName.length() > 0) prefs_.putString("bay_name", bayName);
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::saveClusterKey(const uint8_t clusterKey[16]) {
  if (clusterKey == nullptr) return false;
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putBytes("c_key", clusterKey, 16);
  prefs_.end();
  return true;
}

bool NvsCalibrationStore::resetProvisioning() {
  if (!prefs_.begin(namespace_, false)) return false;
  prefs_.putUChar("role", static_cast<uint8_t>(NodeRole::UNPROVISIONED));
  prefs_.remove("wifi_ssid");
  prefs_.remove("wifi_pass");
  prefs_.remove("h_mac");
  prefs_.remove("m_mac");
  prefs_.remove("c_key");
  prefs_.remove("en_chan");
  prefs_.end();
  return true;
}
