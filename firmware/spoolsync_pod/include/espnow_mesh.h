#pragma once

#include <Arduino.h>
#include <stdint.h>
#include <stddef.h>
#include "bambu_rfid.h"
#include "telemetry_client.h"

// ============================================================================
// SpoolSync ESP-NOW Binary Wire Protocol (v1, <= 250 bytes per ESP-NOW frame)
// ============================================================================
constexpr uint16_t ESPNOW_PROTO_MAGIC        = 0x5350; // "SP"
constexpr uint8_t  ESPNOW_PROTO_VERSION      = 1;
constexpr size_t   ESPNOW_MAX_FRAME_BYTES    = 250;
constexpr size_t   ESPNOW_PROMOTE_MAX_CIPHER = 176;
constexpr size_t   ESPNOW_TARGET_URL_MAX     = 84;

enum class EspNowMsgType : uint8_t {
  BEACON          = 0x01, // UNPROVISIONED -> Broadcast: MAC + FW + Curve25519 pubkey
  JOIN_CLUSTER    = 0x02, // MASTER_POD -> UNPROVISIONED: channel + cluster AES-128 key + IDs
  PROMOTE_MASTER  = 0x03, // MASTER_POD -> UNPROVISIONED: ECDH-encrypted Wi-Fi & server URL
  PROVISION_ACK   = 0x04, // UNPROVISIONED -> MASTER_POD: ACK before saving/rebooting
  TELEMETRY_ENC   = 0x10, // CLUSTER_NODE -> MASTER_POD: AES-128-GCM encrypted telemetry
  TELEMETRY_ACK   = 0x11, // MASTER_POD -> CLUSTER_NODE: AES-128-GCM encrypted downlink sync
  IDENTIFY_CMD    = 0x20  // MASTER_POD -> CLUSTER_NODE: AES-128-GCM authenticated 10s OLED flash
};

#pragma pack(push, 1)
struct EspNowHeader {
  uint16_t magic   = ESPNOW_PROTO_MAGIC;
  uint8_t  version = ESPNOW_PROTO_VERSION;
  uint8_t  type    = 0;
  uint32_t seq     = 0;
};

struct EspNowBeaconFrame {
  EspNowHeader hdr;
  uint8_t      mac[6];
  char         fw_version[16];
  uint8_t      ecdh_pub[32];    // Ephemeral Curve25519/X25519 public key (RFC 7748 LE)
  uint8_t      channel;
  uint8_t      reserved;
};

struct EspNowJoinClusterFrame {
  EspNowHeader hdr;
  uint8_t      master_mac[6];
  uint8_t      channel;
  uint8_t      reserved;
  uint8_t      cluster_key[16]; // Shared AES-128-GCM cluster key
  char         assigned_pod_id[20];
  char         assigned_bay_name[28];
};

struct EspNowPromoteMasterFrame {
  EspNowHeader hdr;
  uint8_t      sender_ecdh_pub[32]; // Backend ephemeral Curve25519 public key
  uint8_t      nonce[12];           // AES-128-GCM nonce
  uint8_t      tag[16];             // AES-128-GCM auth tag
  uint16_t     ciphertext_len;
  uint8_t      ciphertext[ESPNOW_PROMOTE_MAX_CIPHER];
};

struct EspNowProvisionAckFrame {
  EspNowHeader hdr;
  uint8_t      acked_type;
  uint8_t      ok;
  uint8_t      mac[6];
};

// Plaintext telemetry struct encrypted inside TELEMETRY_ENC (150 bytes)
struct ClusterTelemetryPlain {
  char     pod_id[20];
  char     bay_name[24];
  char     fw_version[12];
  float    gross_weight_g;
  float    humidity_pct;
  float    temp_c;
  uint32_t cfg_seq;
  uint8_t  status_code;         // 0=idle, 1=settled, 2=printing, 3=moving, 4=offline
  uint8_t  flags;               // bit0=env_valid, bit1=nfc_present, bit2=bambu_valid
  uint8_t  tag_type;            // RfidTagType
  uint8_t  reserved;
  char     nfc_uid[15];
  char     bambu_filament_type[12];
  char     bambu_detailed_type[24];
  char     bambu_color_hex[10];
  uint16_t bambu_nominal_weight_g;
  uint16_t bambu_nozzle_min_c;
  uint16_t bambu_nozzle_max_c;
};

struct EspNowTelemetryEncFrame {
  EspNowHeader hdr;
  uint8_t      nonce[12];
  uint8_t      tag[16];
  uint8_t      ciphertext[sizeof(ClusterTelemetryPlain)];
};

struct ClusterAckPlain {
  uint8_t  flags;               // bit0=ok, bit1=unknown_uid, bit2=swap_pending, bit3=desiccant_alert, bit4=has_drift, bit5=has_rh
  uint8_t  identify_sec;        // >0 triggers immediate OLED identify flash
  uint16_t reserved;
  uint32_t cfg_seq;
  float    grams_per_deg_c;
  float    max_rh_threshold;
  char     target_tag_url[ESPNOW_TARGET_URL_MAX];
};

struct EspNowTelemetryAckFrame {
  EspNowHeader hdr;
  uint8_t      nonce[12];
  uint8_t      tag[16];
  uint8_t      ciphertext[sizeof(ClusterAckPlain)];
};

struct IdentifyPlain {
  uint8_t duration_sec;
  uint8_t reserved[3];
};

struct EspNowIdentifyFrame {
  EspNowHeader hdr;
  uint8_t      nonce[12];
  uint8_t      tag[16];
  uint8_t      ciphertext[sizeof(IdentifyPlain)];
};
#pragma pack(pop)

static_assert(sizeof(EspNowBeaconFrame)       <= ESPNOW_MAX_FRAME_BYTES, "Beacon frame exceeds 250B ESP-NOW MTU");
static_assert(sizeof(EspNowJoinClusterFrame)  <= ESPNOW_MAX_FRAME_BYTES, "JoinCluster frame exceeds 250B ESP-NOW MTU");
static_assert(sizeof(EspNowPromoteMasterFrame)<= ESPNOW_MAX_FRAME_BYTES, "PromoteMaster frame exceeds 250B ESP-NOW MTU");
static_assert(sizeof(EspNowTelemetryEncFrame) <= ESPNOW_MAX_FRAME_BYTES, "TelemetryEnc frame exceeds 250B ESP-NOW MTU");
static_assert(sizeof(EspNowTelemetryAckFrame) <= ESPNOW_MAX_FRAME_BYTES, "TelemetryAck frame exceeds 250B ESP-NOW MTU");
static_assert(sizeof(EspNowIdentifyFrame)     <= ESPNOW_MAX_FRAME_BYTES, "Identify frame exceeds 250B ESP-NOW MTU");

// High-level decoded events drained by loop()
struct DecodedBeacon {
  uint8_t mac[6];
  char    fw_version[16];
  uint8_t ecdh_pub[32];
  uint8_t channel = 1;
  int8_t  rssi    = -70;
};

struct DecodedJoinCluster {
  uint8_t master_mac[6];
  uint8_t channel = 1;
  uint8_t cluster_key[16];
  String  pod_id;
  String  bay_name;
};

struct DecodedPromoteMaster {
  String ssid;
  String password;
  String server_url;
  String pod_id;
  String bay_name;
};

struct DecodedClusterTelemetry {
  uint8_t               src_mac[6];
  PodTelemetryPayload   payload;
  String                pod_id_buf;
  String                bay_name_buf;
  String                fw_buf;
  String                status_buf;
};

enum class EspNowEventKind : uint8_t {
  NONE = 0,
  BEACON,
  JOIN_CLUSTER,
  PROMOTE_MASTER,
  CLUSTER_TELEMETRY,
  TELEMETRY_ACK,
  IDENTIFY
};

struct EspNowEvent {
  EspNowEventKind         kind = EspNowEventKind::NONE;
  DecodedBeacon           beacon;
  DecodedJoinCluster      join;
  DecodedPromoteMaster    promote;
  DecodedClusterTelemetry telemetry;
  PodTelemetryResponse    ack;
  uint8_t                 identify_sec = 0;
};

class EspNowMesh {
 public:
  /** Starts ESP-NOW in UNPROVISIONED beacon-sweep mode (generates ephemeral Curve25519 keypair). */
  bool beginUnprovisioned();

  /** Starts ESP-NOW in CLUSTER_NODE mode paired to masterMac on channel with AES-128 clusterKey. */
  bool beginClusterNode(const uint8_t masterMac[6], uint8_t channel, const uint8_t clusterKey[16]);

  /** Starts ESP-NOW in MASTER_POD relay mode on the active Wi-Fi STA channel. */
  bool beginMasterRelay(const uint8_t clusterKey[16]);

  void stop();
  bool isActive() const { return active_; }

  /** UNPROVISIONED: advances channel 1..11 every 250 ms and broadcasts discovery beacon. */
  uint8_t tickBeaconSweep(uint32_t nowMs, const char* fwVersion);
  uint8_t currentChannel() const { return currentChannel_; }

  /** CLUSTER_NODE: encrypts & sends telemetry unicast to Master pod. */
  bool sendEncryptedTelemetry(const PodTelemetryPayload& payload);

  /** MASTER_POD: sends encrypted telemetry ACK back to Cluster node. */
  bool sendTelemetryAck(const uint8_t nodeMac[6], const PodTelemetryResponse& resp, uint8_t identifySec = 0);

  /** MASTER_POD: sends authenticated IDENTIFY command (default 10s) to Cluster node. */
  bool sendIdentify(const uint8_t nodeMac[6], uint8_t durationSec = 10);

  /** MASTER_POD: sends JOIN_CLUSTER provisioning frame to an unprovisioned pod. */
  bool sendJoinCluster(const uint8_t targetMac[6],
                       uint8_t channel,
                       const uint8_t clusterKey[16],
                       const String& podId,
                       const String& bayName);

  /** MASTER_POD: forwards ECDH-encrypted PROMOTE_MASTER payload to an unprovisioned pod. */
  bool sendPromoteMaster(const uint8_t targetMac[6],
                         const uint8_t senderEcdhPub[32],
                         const uint8_t nonce[12],
                         const uint8_t tag[16],
                         const uint8_t* ciphertext,
                         uint16_t ciphertextLen);

  /** Drains one received packet from the ISR-safe FreeRTOS queue and decodes/decrypts it. */
  bool pollEvent(EspNowEvent& outEvent);

  const uint8_t* ecdhPublicKey() const { return ecdhPub_; }
  static void formatMac(const uint8_t mac[6], char out[18]);
  static void formatShortMac(const uint8_t mac[6], char out[5]);
  static bool parseMac(const String& macStr, uint8_t out[6]);
  static bool hexToBytes(const String& hex, uint8_t* out, size_t maxLen, size_t* outLen = nullptr);
  static String bytesToHex(const uint8_t* data, size_t len);

 private:
  bool initCommon(uint8_t channel);
  bool ensurePeer(const uint8_t mac[6], uint8_t channel);
  bool generateEphemeralCurve25519();
  bool decryptPromotePayload(const EspNowPromoteMasterFrame& frame, DecodedPromoteMaster& out);
  bool aesGcmEncrypt(const uint8_t key[16], const uint8_t nonce[12],
                     const uint8_t* aad, size_t aadLen,
                     const uint8_t* plain, size_t len,
                     uint8_t* cipher, uint8_t tag[16]);
  bool aesGcmDecrypt(const uint8_t key[16], const uint8_t nonce[12],
                     const uint8_t* aad, size_t aadLen,
                     const uint8_t* cipher, size_t len,
                     const uint8_t tag[16], uint8_t* plain);
  bool hkdfSha256(const uint8_t* ikm, size_t ikmLen,
                  const uint8_t* salt, size_t saltLen,
                  const uint8_t* info, size_t infoLen,
                  uint8_t* okm, size_t okmLen);
  void makeNonce(uint8_t nonce[12]);
  void sendProvisionAck(const uint8_t targetMac[6], EspNowMsgType ackedType, bool ok);

  bool     active_             = false;
  bool     hasClusterKey_      = false;
  bool     hasEcdhKey_         = false;
  uint8_t  currentChannel_     = 1;
  uint8_t  selfMac_[6]         = {0};
  uint8_t  masterMac_[6]       = {0};
  uint8_t  clusterKey_[16]     = {0};
  uint8_t  ecdhPriv_[32]       = {0};
  uint8_t  ecdhPub_[32]        = {0};
  uint32_t txSeq_              = 1;
  uint32_t lastBeaconSweepMs_  = 0;
};
