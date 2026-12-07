#pragma once

#include <Arduino.h>
#include "bambu_rfid.h"

/**
 * Compact Node telemetry packet (usable directly over HTTP JSON or
 * forwarded unchanged from an ESP-NOW hub bridge node).
 */
struct NodeTelemetryPayload {
  const char*           node_id          = nullptr;
  const char*           bay_name         = nullptr;
  String                nfc_uid;
  RfidTagType           tag_type         = RfidTagType::NONE;
  BambuFilamentMetadata bambu_meta;
  float                 gross_weight_g   = 0.0f;
  float                 humidity_pct     = 0.0f;
  float                 temp_c           = 0.0f;
  bool                  env_valid        = false;
  const char*           status           = "idle";
  const char*           firmware_version = nullptr;
  uint32_t              cfg_seq          = 1;
  String                relayed_by_node_id; // Non-empty when HUB_NODE relays a CLUSTER_NODE packet
  String                node_mac;           // Optional source MAC for cluster node tracking
};

struct NodeTelemetryResponse {
  bool     ok               = false;
  bool     unknown_uid      = false;
  bool     auto_provisioned = false;
  bool     swap_pending     = false;
  bool     desiccant_alert  = false;
  float    max_rh_threshold = 20.0f;
  bool     has_rh_threshold = false;
  uint32_t cfg_seq          = 1;
  float    grams_per_deg_c  = 0.0f;
  bool     has_drift_coeff  = false;
  uint8_t  identify_sec     = 0;            // >0 flashes/inverts target node's OLED
  String   target_tag_url;
};

/**
 * Provisioning command returned from Node.js backend to a HUB_NODE
 * (either inline from POST /api/nodes/discovered or from GET /api/nodes/commands).
 */
struct BackendProvisionCmd {
  enum class Action : uint8_t { NONE = 0, JOIN_CLUSTER, PROMOTE_HUB };
  Action   action = Action::NONE;
  uint8_t  target_mac[6] = {0};
  String   assigned_node_id;
  String   assigned_bay_name;
  // PROMOTE_HUB ECDH-encrypted bundle fields (hex-decoded by TelemetryClient)
  uint8_t  sender_ecdh_pub[32] = {0};
  uint8_t  nonce[12]           = {0};
  uint8_t  tag[16]             = {0};
  uint8_t  ciphertext[176]     = {0};
  uint16_t ciphertext_len      = 0;
};

struct BackendIdentifyTarget {
  uint8_t target_mac[6] = {0};
  uint8_t duration_sec  = 10;
};

struct HubCommandBatch {
  static constexpr size_t MAX_PROVISION = 4;
  static constexpr size_t MAX_IDENTIFY  = 8;

  uint8_t               identify_self_sec = 0;
  size_t                provision_count   = 0;
  BackendProvisionCmd   provisions[MAX_PROVISION];
  size_t                identify_count    = 0;
  BackendIdentifyTarget identifies[MAX_IDENTIFY];
};

class TelemetryClient {
 public:
  void begin(const String& wifiSsid, const String& wifiPass, const String& serverBaseUrl);

  /** Non-blocking WiFi reconnect supervisor (call from loop in HUB_NODE role). */
  void maintainWifi(uint32_t nowMs);
  bool isConnected() const;
  uint8_t wifiChannel() const;

  /** Posts JSON to POST /api/nodes/telemetry and parses server config & identify fields. */
  bool sendTelemetry(const NodeTelemetryPayload& payload, NodeTelemetryResponse& outResp);

  /**
   * HUB_NODE: Forwards an UNPROVISIONED node's ESP-NOW discovery beacon to
   * POST /api/nodes/discovered and parses an optional immediate provisioning command.
   */
  bool forwardDiscoveredBeacon(const uint8_t beaconMac[6],
                               const char* fwVersion,
                               const uint8_t ecdhPub[32],
                               int8_t rssi,
                               const String& hubNodeId,
                               uint8_t hubChannel,
                               BackendProvisionCmd& outImmediateCmd);

  /**
   * HUB_NODE: Polls GET /api/nodes/commands for queued IDENTIFY, JOIN_CLUSTER,
   * and PROMOTE_HUB commands targeting this Hub node or its Cluster nodes.
   */
  bool pollHubCommands(const String& hubNodeId,
                       uint8_t hubChannel,
                       HubCommandBatch& outBatch);

  /** Checks GET /ota/manifest.json and pulls /ota/firmware.bin via HTTPUpdate if newer. */
  void checkLocalOta(const char* currentVersion);

 private:
  String   wifiSsid_;
  String   wifiPass_;
  String   serverUrl_;
  uint32_t lastWifiTry_ = 0;
};
