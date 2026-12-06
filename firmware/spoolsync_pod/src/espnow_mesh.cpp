#include "espnow_mesh.h"
#include "config.h"

#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_system.h>
#include <esp_idf_version.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <mbedtls/ecp.h>
#include <mbedtls/ecdh.h>
#include <mbedtls/gcm.h>
#include <mbedtls/md.h>
#include <string.h>
#include <stdio.h>

#ifndef MBEDTLS_PRIVATE
#define MBEDTLS_PRIVATE(member) member
#endif

namespace {

constexpr uint8_t BROADCAST_MAC[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

struct RawRxPacket {
  uint8_t src_mac[6];
  uint16_t len;
  int8_t  rssi;
  uint8_t data[ESPNOW_MAX_FRAME_BYTES];
};

QueueHandle_t gRxQueue = nullptr;

int espHwRng(void*, unsigned char* output, size_t len) {
  esp_fill_random(output, len);
  return 0;
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
void onEspNowRecv(const esp_now_recv_info_t* info, const uint8_t* data, int dataLen) {
  if (!gRxQueue || !info || !data || dataLen <= 0 || dataLen > static_cast<int>(ESPNOW_MAX_FRAME_BYTES)) return;
  RawRxPacket pkt;
  memcpy(pkt.src_mac, info->src_addr, 6);
  pkt.len  = static_cast<uint16_t>(dataLen);
  pkt.rssi = info->rx_ctrl ? static_cast<int8_t>(info->rx_ctrl->rssi) : -70;
  memcpy(pkt.data, data, dataLen);
  xQueueSend(gRxQueue, &pkt, 0);
}
#else
void onEspNowRecv(const uint8_t* macAddr, const uint8_t* data, int dataLen) {
  if (!gRxQueue || !macAddr || !data || dataLen <= 0 || dataLen > static_cast<int>(ESPNOW_MAX_FRAME_BYTES)) return;
  RawRxPacket pkt;
  memcpy(pkt.src_mac, macAddr, 6);
  pkt.len  = static_cast<uint16_t>(dataLen);
  pkt.rssi = -65;
  memcpy(pkt.data, data, dataLen);
  xQueueSend(gRxQueue, &pkt, 0);
}
#endif

uint8_t encodeStatus(const char* s) {
  if (!s) return 0;
  if (strcmp(s, "settled") == 0)  return 1;
  if (strcmp(s, "printing") == 0) return 2;
  if (strcmp(s, "moving") == 0)   return 3;
  if (strcmp(s, "offline") == 0)  return 4;
  return 0; // idle
}

const char* decodeStatus(uint8_t code) {
  switch (code) {
    case 1: return "settled";
    case 2: return "printing";
    case 3: return "moving";
    case 4: return "offline";
    default: return "idle";
  }
}

void copyStr(char* dst, size_t dstSize, const char* src) {
  if (!dst || dstSize == 0) return;
  if (!src) { dst[0] = '\0'; return; }
  strncpy(dst, src, dstSize - 1);
  dst[dstSize - 1] = '\0';
}

} // namespace

// ============================================================================
// Static MAC & Hex Formatting Helpers
// ============================================================================
void EspNowMesh::formatMac(const uint8_t mac[6], char out[18]) {
  snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

void EspNowMesh::formatShortMac(const uint8_t mac[6], char out[5]) {
  snprintf(out, 5, "%02X%02X", mac[4], mac[5]);
}

bool EspNowMesh::parseMac(const String& macStr, uint8_t out[6]) {
  uint8_t tmp[6] = {0};
  size_t len = 0;
  String clean;
  clean.reserve(12);
  for (size_t i = 0; i < macStr.length(); ++i) {
    char c = macStr[i];
    if (isxdigit(static_cast<unsigned char>(c))) clean += c;
  }
  if (clean.length() != 12) return false;
  if (!hexToBytes(clean, tmp, 6, &len) || len != 6) return false;
  memcpy(out, tmp, 6);
  return true;
}

bool EspNowMesh::hexToBytes(const String& hex, uint8_t* out, size_t maxLen, size_t* outLen) {
  if (!out || (hex.length() % 2) != 0) return false;
  const size_t n = hex.length() / 2;
  if (n > maxLen) return false;
  for (size_t i = 0; i < n; ++i) {
    auto nib = [](char c) -> int {
      if (c >= '0' && c <= '9') return c - '0';
      if (c >= 'a' && c <= 'f') return c - 'a' + 10;
      if (c >= 'A' && c <= 'F') return c - 'A' + 10;
      return -1;
    };
    const int hi = nib(hex[i * 2]);
    const int lo = nib(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = static_cast<uint8_t>((hi << 4) | lo);
  }
  if (outLen) *outLen = n;
  return true;
}

String EspNowMesh::bytesToHex(const uint8_t* data, size_t len) {
  String out;
  out.reserve(len * 2);
  char buf[3];
  for (size_t i = 0; i < len; ++i) {
    snprintf(buf, sizeof(buf), "%02X", data[i]);
    out += buf;
  }
  return out;
}

// ============================================================================
// Crypto Helpers (Curve25519/X25519 ECDH, HKDF-SHA256, AES-128-GCM)
// ============================================================================
bool EspNowMesh::generateEphemeralCurve25519() {
  mbedtls_ecp_group grp;
  mbedtls_mpi d;
  mbedtls_ecp_point Q;
  mbedtls_ecp_group_init(&grp);
  mbedtls_mpi_init(&d);
  mbedtls_ecp_point_init(&Q);

  bool ok = false;
  if (mbedtls_ecp_group_load(&grp, MBEDTLS_ECP_DP_CURVE25519) == 0 &&
      mbedtls_ecdh_gen_public(&grp, &d, &Q, espHwRng, nullptr) == 0 &&
      mbedtls_mpi_write_binary_le(&d, ecdhPriv_, 32) == 0 &&
      mbedtls_mpi_write_binary_le(&Q.MBEDTLS_PRIVATE(X), ecdhPub_, 32) == 0) {
    ok = true;
    hasEcdhKey_ = true;
  }

  mbedtls_ecp_point_free(&Q);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_group_free(&grp);
  return ok;
}

bool EspNowMesh::hkdfSha256(const uint8_t* ikm, size_t ikmLen,
                            const uint8_t* salt, size_t saltLen,
                            const uint8_t* info, size_t infoLen,
                            uint8_t* okm, size_t okmLen) {
  const mbedtls_md_info_t* mdInfo = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!mdInfo || okmLen == 0 || okmLen > 255 * 32) return false;

  uint8_t zeroSalt[32] = {0};
  const uint8_t* useSalt = (salt && saltLen > 0) ? salt : zeroSalt;
  const size_t useSaltLen = (salt && saltLen > 0) ? saltLen : sizeof(zeroSalt);

  uint8_t prk[32] = {0};
  if (mbedtls_md_hmac(mdInfo, useSalt, useSaltLen, ikm, ikmLen, prk) != 0) {
    return false;
  }

  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  if (mbedtls_md_setup(&ctx, mdInfo, 1) != 0) {
    mbedtls_md_free(&ctx);
    return false;
  }

  uint8_t prev[32] = {0};
  size_t prevLen = 0;
  size_t produced = 0;
  uint8_t counter = 1;
  bool ok = true;

  while (produced < okmLen) {
    if (mbedtls_md_hmac_starts(&ctx, prk, sizeof(prk)) != 0 ||
        (prevLen > 0 && mbedtls_md_hmac_update(&ctx, prev, prevLen) != 0) ||
        (info && infoLen > 0 && mbedtls_md_hmac_update(&ctx, info, infoLen) != 0) ||
        mbedtls_md_hmac_update(&ctx, &counter, 1) != 0 ||
        mbedtls_md_hmac_finish(&ctx, prev) != 0) {
      ok = false;
      break;
    }
    prevLen = sizeof(prev);
    const size_t chunk = (okmLen - produced < 32) ? (okmLen - produced) : 32;
    memcpy(okm + produced, prev, chunk);
    produced += chunk;
    ++counter;
  }

  mbedtls_md_free(&ctx);
  return ok;
}

bool EspNowMesh::aesGcmEncrypt(const uint8_t key[16], const uint8_t nonce[12],
                               const uint8_t* aad, size_t aadLen,
                               const uint8_t* plain, size_t len,
                               uint8_t* cipher, uint8_t tag[16]) {
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  bool ok = false;
  if (mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 128) == 0 &&
      mbedtls_gcm_crypt_and_tag(&gcm, MBEDTLS_GCM_ENCRYPT, len,
                                nonce, 12, aad, aadLen,
                                plain, cipher, 16, tag) == 0) {
    ok = true;
  }
  mbedtls_gcm_free(&gcm);
  return ok;
}

bool EspNowMesh::aesGcmDecrypt(const uint8_t key[16], const uint8_t nonce[12],
                               const uint8_t* aad, size_t aadLen,
                               const uint8_t* cipher, size_t len,
                               const uint8_t tag[16], uint8_t* plain) {
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  bool ok = false;
  if (mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 128) == 0 &&
      mbedtls_gcm_auth_decrypt(&gcm, len, nonce, 12, aad, aadLen,
                               tag, 16, cipher, plain) == 0) {
    ok = true;
  }
  mbedtls_gcm_free(&gcm);
  return ok;
}

bool EspNowMesh::decryptPromotePayload(const EspNowPromoteMasterFrame& frame, DecodedPromoteMaster& out) {
  if (!hasEcdhKey_ || frame.ciphertext_len == 0 || frame.ciphertext_len > ESPNOW_PROMOTE_MAX_CIPHER) {
    return false;
  }

  // 1. Compute Curve25519/X25519 shared secret with backend's ephemeral public key
  mbedtls_ecp_group grp;
  mbedtls_mpi d, z;
  mbedtls_ecp_point peerQ;
  mbedtls_ecp_group_init(&grp);
  mbedtls_mpi_init(&d);
  mbedtls_mpi_init(&z);
  mbedtls_ecp_point_init(&peerQ);

  uint8_t sharedSecret[32] = {0};
  bool ecdhOk = false;
  if (mbedtls_ecp_group_load(&grp, MBEDTLS_ECP_DP_CURVE25519) == 0 &&
      mbedtls_mpi_read_binary_le(&d, ecdhPriv_, 32) == 0 &&
      mbedtls_mpi_read_binary_le(&peerQ.MBEDTLS_PRIVATE(X), frame.sender_ecdh_pub, 32) == 0 &&
      mbedtls_mpi_lset(&peerQ.MBEDTLS_PRIVATE(Z), 1) == 0 &&
      mbedtls_ecdh_compute_shared(&grp, &z, &peerQ, &d, espHwRng, nullptr) == 0 &&
      mbedtls_mpi_write_binary_le(&z, sharedSecret, sizeof(sharedSecret)) == 0) {
    ecdhOk = true;
  }

  mbedtls_ecp_point_free(&peerQ);
  mbedtls_mpi_free(&z);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_group_free(&grp);
  if (!ecdhOk) return false;

  // 2. Derive AES-128-GCM key via HKDF-SHA256
  static const char INFO[] = "SpoolSync-Promote-v1";
  uint8_t aesKey[16] = {0};
  if (!hkdfSha256(sharedSecret, sizeof(sharedSecret),
                  ecdhPub_, sizeof(ecdhPub_),
                  reinterpret_cast<const uint8_t*>(INFO), sizeof(INFO) - 1,
                  aesKey, sizeof(aesKey))) {
    return false;
  }

  // 3. Decrypt null-delimited fields: ssid\0password\0server_url\0pod_id\0bay_name\0
  //    AAD is the 32-byte backend sender_ecdh_pub (independent of Master relay header seq).
  uint8_t plain[ESPNOW_PROMOTE_MAX_CIPHER + 1] = {0};
  if (!aesGcmDecrypt(aesKey, frame.nonce,
                     frame.sender_ecdh_pub, sizeof(frame.sender_ecdh_pub),
                     frame.ciphertext, frame.ciphertext_len,
                     frame.tag, plain)) {
    return false;
  }
  plain[frame.ciphertext_len] = '\0';

  const char* ptr = reinterpret_cast<const char*>(plain);
  const char* end = ptr + frame.ciphertext_len;
  auto nextField = [&]() -> String {
    if (ptr >= end) return "";
    String val(ptr);
    ptr += val.length() + 1;
    return val;
  };

  out.ssid       = nextField();
  out.password   = nextField();
  out.server_url = nextField();
  out.pod_id     = nextField();
  out.bay_name   = nextField();
  return out.ssid.length() > 0;
}

void EspNowMesh::makeNonce(uint8_t nonce[12]) {
  memcpy(nonce, selfMac_, 6);
  const uint32_t seq = txSeq_++;
  nonce[6] = static_cast<uint8_t>(seq & 0xFF);
  nonce[7] = static_cast<uint8_t>((seq >> 8) & 0xFF);
  nonce[8] = static_cast<uint8_t>((seq >> 16) & 0xFF);
  nonce[9] = static_cast<uint8_t>((seq >> 24) & 0xFF);
  uint16_t rnd = 0;
  esp_fill_random(&rnd, sizeof(rnd));
  nonce[10] = static_cast<uint8_t>(rnd & 0xFF);
  nonce[11] = static_cast<uint8_t>((rnd >> 8) & 0xFF);
}

// ============================================================================
// Lifecycle & Peer Management
// ============================================================================
bool EspNowMesh::initCommon(uint8_t channel) {
  if (!gRxQueue) {
    gRxQueue = xQueueCreate(12, sizeof(RawRxPacket));
  } else {
    xQueueReset(gRxQueue);
  }
  if (!gRxQueue) return false;

  esp_wifi_get_mac(WIFI_IF_STA, selfMac_);
  if (esp_now_init() != ESP_OK) {
    esp_now_deinit();
    if (esp_now_init() != ESP_OK) return false;
  }
  esp_now_register_recv_cb(onEspNowRecv);
  currentChannel_ = channel;
  active_ = true;
  return true;
}

bool EspNowMesh::ensurePeer(const uint8_t mac[6], uint8_t channel) {
  if (esp_now_is_peer_exist(mac)) {
    esp_now_peer_info_t existing = {};
    if (esp_now_get_peer(mac, &existing) == ESP_OK && existing.channel != channel) {
      existing.channel = channel;
      esp_now_mod_peer(&existing);
    }
    return true;
  }
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = channel;
  peer.ifidx   = WIFI_IF_STA;
  peer.encrypt = false; // Application-layer AES-128-GCM / ECDH handles encryption
  return esp_now_add_peer(&peer) == ESP_OK;
}

bool EspNowMesh::beginUnprovisioned() {
  stop();
  WiFi.mode(WIFI_STA);
  WiFi.disconnect(false, false);
  delay(20);
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(BEACON_MIN_CHANNEL, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);

  if (!generateEphemeralCurve25519()) {
    Serial.println(F("[espnow] Failed to generate ephemeral Curve25519 keypair"));
    return false;
  }
  if (!initCommon(BEACON_MIN_CHANNEL)) return false;
  ensurePeer(BROADCAST_MAC, 0); // channel 0 = send on current radio channel
  lastBeaconSweepMs_ = 0;
  return true;
}

bool EspNowMesh::beginClusterNode(const uint8_t masterMac[6], uint8_t channel, const uint8_t clusterKey[16]) {
  stop();
  if (channel < BEACON_MIN_CHANNEL || channel > BEACON_MAX_CHANNEL) channel = 1;
  WiFi.mode(WIFI_STA);
  WiFi.disconnect(false, false);
  delay(20);
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);

  memcpy(masterMac_, masterMac, 6);
  memcpy(clusterKey_, clusterKey, 16);
  hasClusterKey_ = true;

  if (!initCommon(channel)) return false;
  return ensurePeer(masterMac_, channel);
}

bool EspNowMesh::beginMasterRelay(const uint8_t clusterKey[16]) {
  uint8_t primaryChan = 1;
  wifi_second_chan_t secondChan = WIFI_SECOND_CHAN_NONE;
  esp_wifi_get_channel(&primaryChan, &secondChan);
  if (primaryChan < BEACON_MIN_CHANNEL || primaryChan > BEACON_MAX_CHANNEL) primaryChan = 1;

  memcpy(clusterKey_, clusterKey, 16);
  hasClusterKey_ = true;

  if (active_) {
    currentChannel_ = primaryChan;
    return true;
  }
  return initCommon(primaryChan);
}

void EspNowMesh::stop() {
  if (active_) {
    esp_now_deinit();
    active_ = false;
  }
}

// ============================================================================
// Transmitters
// ============================================================================
uint8_t EspNowMesh::tickBeaconSweep(uint32_t nowMs, const char* fwVersion) {
  if (!active_ || !hasEcdhKey_) return currentChannel_;
  if (lastBeaconSweepMs_ != 0 && (nowMs - lastBeaconSweepMs_) < BEACON_SWEEP_INTERVAL_MS) {
    return currentChannel_;
  }
  lastBeaconSweepMs_ = nowMs;

  uint8_t nextChan = currentChannel_ + 1;
  if (nextChan > BEACON_MAX_CHANNEL || nextChan < BEACON_MIN_CHANNEL) {
    nextChan = BEACON_MIN_CHANNEL;
  }
  currentChannel_ = nextChan;

  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(currentChannel_, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);

  EspNowBeaconFrame frame = {};
  frame.hdr.magic   = ESPNOW_PROTO_MAGIC;
  frame.hdr.version = ESPNOW_PROTO_VERSION;
  frame.hdr.type    = static_cast<uint8_t>(EspNowMsgType::BEACON);
  frame.hdr.seq     = txSeq_++;
  memcpy(frame.mac, selfMac_, 6);
  copyStr(frame.fw_version, sizeof(frame.fw_version), fwVersion);
  memcpy(frame.ecdh_pub, ecdhPub_, 32);
  frame.channel     = currentChannel_;

  esp_now_send(BROADCAST_MAC, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame));
  return currentChannel_;
}

bool EspNowMesh::sendEncryptedTelemetry(const PodTelemetryPayload& payload) {
  if (!active_ || !hasClusterKey_) return false;

  ClusterTelemetryPlain plain = {};
  copyStr(plain.pod_id, sizeof(plain.pod_id), payload.pod_id);
  copyStr(plain.bay_name, sizeof(plain.bay_name), payload.bay_name);
  copyStr(plain.fw_version, sizeof(plain.fw_version), payload.firmware_version);
  plain.gross_weight_g = payload.gross_weight_g;
  plain.humidity_pct   = payload.humidity_pct;
  plain.temp_c         = payload.temp_c;
  plain.cfg_seq        = payload.cfg_seq;
  plain.status_code    = encodeStatus(payload.status);
  plain.flags          = (payload.env_valid ? 1u : 0u) |
                         (payload.nfc_uid.length() > 0 ? 2u : 0u) |
                         (payload.bambu_meta.valid ? 4u : 0u);
  plain.tag_type       = static_cast<uint8_t>(payload.tag_type);
  copyStr(plain.nfc_uid, sizeof(plain.nfc_uid), payload.nfc_uid.c_str());
  if (payload.bambu_meta.valid) {
    copyStr(plain.bambu_filament_type, sizeof(plain.bambu_filament_type), payload.bambu_meta.filament_type);
    copyStr(plain.bambu_detailed_type, sizeof(plain.bambu_detailed_type), payload.bambu_meta.detailed_type);
    copyStr(plain.bambu_color_hex, sizeof(plain.bambu_color_hex), payload.bambu_meta.color_hex);
    plain.bambu_nominal_weight_g = payload.bambu_meta.nominal_weight_g;
    plain.bambu_nozzle_min_c     = payload.bambu_meta.nozzle_temp_min_c;
    plain.bambu_nozzle_max_c     = payload.bambu_meta.nozzle_temp_max_c;
  }

  EspNowTelemetryEncFrame frame = {};
  frame.hdr.magic   = ESPNOW_PROTO_MAGIC;
  frame.hdr.version = ESPNOW_PROTO_VERSION;
  frame.hdr.type    = static_cast<uint8_t>(EspNowMsgType::TELEMETRY_ENC);
  frame.hdr.seq     = txSeq_++;
  makeNonce(frame.nonce);

  if (!aesGcmEncrypt(clusterKey_, frame.nonce,
                     reinterpret_cast<const uint8_t*>(&frame.hdr), sizeof(frame.hdr),
                     reinterpret_cast<const uint8_t*>(&plain), sizeof(plain),
                     frame.ciphertext, frame.tag)) {
    return false;
  }

  ensurePeer(masterMac_, currentChannel_);
  return esp_now_send(masterMac_, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)) == ESP_OK;
}

bool EspNowMesh::sendTelemetryAck(const uint8_t nodeMac[6], const PodTelemetryResponse& resp, uint8_t identifySec) {
  if (!active_ || !hasClusterKey_) return false;

  ClusterAckPlain plain = {};
  plain.flags = (resp.ok ? 1u : 0u) |
                (resp.unknown_uid ? 2u : 0u) |
                (resp.swap_pending ? 4u : 0u) |
                (resp.desiccant_alert ? 8u : 0u) |
                (resp.has_drift_coeff ? 16u : 0u) |
                (resp.has_rh_threshold ? 32u : 0u);
  plain.identify_sec     = identifySec;
  plain.cfg_seq          = resp.cfg_seq;
  plain.grams_per_deg_c  = resp.grams_per_deg_c;
  plain.max_rh_threshold = resp.max_rh_threshold;
  copyStr(plain.target_tag_url, sizeof(plain.target_tag_url), resp.target_tag_url.c_str());

  EspNowTelemetryAckFrame frame = {};
  frame.hdr.magic   = ESPNOW_PROTO_MAGIC;
  frame.hdr.version = ESPNOW_PROTO_VERSION;
  frame.hdr.type    = static_cast<uint8_t>(EspNowMsgType::TELEMETRY_ACK);
  frame.hdr.seq     = txSeq_++;
  makeNonce(frame.nonce);

  if (!aesGcmEncrypt(clusterKey_, frame.nonce,
                     reinterpret_cast<const uint8_t*>(&frame.hdr), sizeof(frame.hdr),
                     reinterpret_cast<const uint8_t*>(&plain), sizeof(plain),
                     frame.ciphertext, frame.tag)) {
    return false;
  }

  ensurePeer(nodeMac, currentChannel_);
  return esp_now_send(nodeMac, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)) == ESP_OK;
}

bool EspNowMesh::sendIdentify(const uint8_t nodeMac[6], uint8_t durationSec) {
  if (!active_ || !hasClusterKey_) return false;

  IdentifyPlain plain = {};
  plain.duration_sec = durationSec > 0 ? durationSec : 10;

  EspNowIdentifyFrame frame = {};
  frame.hdr.magic   = ESPNOW_PROTO_MAGIC;
  frame.hdr.version = ESPNOW_PROTO_VERSION;
  frame.hdr.type    = static_cast<uint8_t>(EspNowMsgType::IDENTIFY_CMD);
  frame.hdr.seq     = txSeq_++;
  makeNonce(frame.nonce);

  if (!aesGcmEncrypt(clusterKey_, frame.nonce,
                     reinterpret_cast<const uint8_t*>(&frame.hdr), sizeof(frame.hdr),
                     reinterpret_cast<const uint8_t*>(&plain), sizeof(plain),
                     frame.ciphertext, frame.tag)) {
    return false;
  }

  ensurePeer(nodeMac, currentChannel_);
  return esp_now_send(nodeMac, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)) == ESP_OK;
}

bool EspNowMesh::sendJoinCluster(const uint8_t targetMac[6],
                                 uint8_t channel,
                                 const uint8_t clusterKey[16],
                                 const String& podId,
                                 const String& bayName) {
  if (!active_) return false;
  EspNowJoinClusterFrame frame = {};
  frame.hdr.magic   = ESPNOW_PROTO_MAGIC;
  frame.hdr.version = ESPNOW_PROTO_VERSION;
  frame.hdr.type    = static_cast<uint8_t>(EspNowMsgType::JOIN_CLUSTER);
  frame.hdr.seq     = txSeq_++;
  memcpy(frame.master_mac, selfMac_, 6);
  frame.channel     = channel;
  memcpy(frame.cluster_key, clusterKey, 16);
  copyStr(frame.assigned_pod_id, sizeof(frame.assigned_pod_id), podId.c_str());
  copyStr(frame.assigned_bay_name, sizeof(frame.assigned_bay_name), bayName.c_str());

  ensurePeer(targetMac, channel);
  return esp_now_send(targetMac, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)) == ESP_OK;
}

bool EspNowMesh::sendPromoteMaster(const uint8_t targetMac[6],
                                   const uint8_t senderEcdhPub[32],
                                   const uint8_t nonce[12],
                                   const uint8_t tag[16],
                                   const uint8_t* ciphertext,
                                   uint16_t ciphertextLen) {
  if (!active_ || !ciphertext || ciphertextLen == 0 || ciphertextLen > ESPNOW_PROMOTE_MAX_CIPHER) {
    return false;
  }
  EspNowPromoteMasterFrame frame = {};
  frame.hdr.magic      = ESPNOW_PROTO_MAGIC;
  frame.hdr.version    = ESPNOW_PROTO_VERSION;
  frame.hdr.type       = static_cast<uint8_t>(EspNowMsgType::PROMOTE_MASTER);
  frame.hdr.seq        = txSeq_++;
  memcpy(frame.sender_ecdh_pub, senderEcdhPub, 32);
  memcpy(frame.nonce, nonce, 12);
  memcpy(frame.tag, tag, 16);
  frame.ciphertext_len = ciphertextLen;
  memcpy(frame.ciphertext, ciphertext, ciphertextLen);

  ensurePeer(targetMac, currentChannel_);
  return esp_now_send(targetMac, reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)) == ESP_OK;
}

void EspNowMesh::sendProvisionAck(const uint8_t targetMac[6], EspNowMsgType ackedType, bool ok) {
  EspNowProvisionAckFrame ack = {};
  ack.hdr.magic   = ESPNOW_PROTO_MAGIC;
  ack.hdr.version = ESPNOW_PROTO_VERSION;
  ack.hdr.type    = static_cast<uint8_t>(EspNowMsgType::PROVISION_ACK);
  ack.hdr.seq     = txSeq_++;
  ack.acked_type  = static_cast<uint8_t>(ackedType);
  ack.ok          = ok ? 1 : 0;
  memcpy(ack.mac, selfMac_, 6);

  ensurePeer(targetMac, currentChannel_);
  esp_now_send(targetMac, reinterpret_cast<const uint8_t*>(&ack), sizeof(ack));
}

// ============================================================================
// Receiver Queue Drain & Decoder
// ============================================================================
bool EspNowMesh::pollEvent(EspNowEvent& outEvent) {
  outEvent.kind = EspNowEventKind::NONE;
  if (!active_ || !gRxQueue) return false;

  RawRxPacket pkt;
  if (xQueueReceive(gRxQueue, &pkt, 0) != pdTRUE) return false;
  if (pkt.len < sizeof(EspNowHeader)) return false;

  EspNowHeader hdr;
  memcpy(&hdr, pkt.data, sizeof(hdr));
  if (hdr.magic != ESPNOW_PROTO_MAGIC || hdr.version != ESPNOW_PROTO_VERSION) return false;

  const auto type = static_cast<EspNowMsgType>(hdr.type);

  if (type == EspNowMsgType::BEACON && pkt.len >= sizeof(EspNowBeaconFrame)) {
    EspNowBeaconFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    outEvent.kind = EspNowEventKind::BEACON;
    memcpy(outEvent.beacon.mac, f.mac, 6);
    copyStr(outEvent.beacon.fw_version, sizeof(outEvent.beacon.fw_version), f.fw_version);
    memcpy(outEvent.beacon.ecdh_pub, f.ecdh_pub, 32);
    outEvent.beacon.channel = f.channel;
    outEvent.beacon.rssi    = pkt.rssi;
    return true;
  }

  if (type == EspNowMsgType::JOIN_CLUSTER && pkt.len >= sizeof(EspNowJoinClusterFrame)) {
    EspNowJoinClusterFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    sendProvisionAck(pkt.src_mac, EspNowMsgType::JOIN_CLUSTER, true);
    outEvent.kind = EspNowEventKind::JOIN_CLUSTER;
    memcpy(outEvent.join.master_mac, f.master_mac, 6);
    outEvent.join.channel = f.channel;
    memcpy(outEvent.join.cluster_key, f.cluster_key, 16);
    outEvent.join.pod_id   = String(f.assigned_pod_id);
    outEvent.join.bay_name = String(f.assigned_bay_name);
    return true;
  }

  if (type == EspNowMsgType::PROMOTE_MASTER && pkt.len >= sizeof(EspNowPromoteMasterFrame)) {
    EspNowPromoteMasterFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    if (decryptPromotePayload(f, outEvent.promote)) {
      sendProvisionAck(pkt.src_mac, EspNowMsgType::PROMOTE_MASTER, true);
      outEvent.kind = EspNowEventKind::PROMOTE_MASTER;
      return true;
    }
    sendProvisionAck(pkt.src_mac, EspNowMsgType::PROMOTE_MASTER, false);
    return false;
  }

  if (type == EspNowMsgType::TELEMETRY_ENC && hasClusterKey_ && pkt.len >= sizeof(EspNowTelemetryEncFrame)) {
    EspNowTelemetryEncFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    ClusterTelemetryPlain plain = {};
    if (!aesGcmDecrypt(clusterKey_, f.nonce,
                       reinterpret_cast<const uint8_t*>(&f.hdr), sizeof(f.hdr),
                       f.ciphertext, sizeof(plain), f.tag,
                       reinterpret_cast<uint8_t*>(&plain))) {
      return false;
    }
    outEvent.kind = EspNowEventKind::CLUSTER_TELEMETRY;
    memcpy(outEvent.telemetry.src_mac, pkt.src_mac, 6);
    outEvent.telemetry.pod_id_buf   = String(plain.pod_id);
    outEvent.telemetry.bay_name_buf = String(plain.bay_name);
    outEvent.telemetry.fw_buf       = String(plain.fw_version);
    outEvent.telemetry.status_buf   = String(decodeStatus(plain.status_code));

    auto& pl = outEvent.telemetry.payload;
    pl.pod_id           = outEvent.telemetry.pod_id_buf.c_str();
    pl.bay_name         = outEvent.telemetry.bay_name_buf.c_str();
    pl.firmware_version = outEvent.telemetry.fw_buf.c_str();
    pl.status           = outEvent.telemetry.status_buf.c_str();
    pl.gross_weight_g   = plain.gross_weight_g;
    pl.humidity_pct     = plain.humidity_pct;
    pl.temp_c           = plain.temp_c;
    pl.cfg_seq          = plain.cfg_seq;
    pl.env_valid        = (plain.flags & 1u) != 0;
    pl.nfc_uid          = (plain.flags & 2u) != 0 ? String(plain.nfc_uid) : String("");
    pl.tag_type         = static_cast<RfidTagType>(plain.tag_type);
    pl.bambu_meta       = BambuFilamentMetadata{};
    if ((plain.flags & 4u) != 0) {
      pl.bambu_meta.valid             = true;
      copyStr(pl.bambu_meta.filament_type, sizeof(pl.bambu_meta.filament_type), plain.bambu_filament_type);
      copyStr(pl.bambu_meta.detailed_type, sizeof(pl.bambu_meta.detailed_type), plain.bambu_detailed_type);
      copyStr(pl.bambu_meta.color_hex, sizeof(pl.bambu_meta.color_hex), plain.bambu_color_hex);
      pl.bambu_meta.nominal_weight_g  = plain.bambu_nominal_weight_g;
      pl.bambu_meta.nozzle_temp_min_c = plain.bambu_nozzle_min_c;
      pl.bambu_meta.nozzle_temp_max_c = plain.bambu_nozzle_max_c;
    }
    return true;
  }

  if (type == EspNowMsgType::TELEMETRY_ACK && hasClusterKey_ && pkt.len >= sizeof(EspNowTelemetryAckFrame)) {
    EspNowTelemetryAckFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    ClusterAckPlain plain = {};
    if (!aesGcmDecrypt(clusterKey_, f.nonce,
                       reinterpret_cast<const uint8_t*>(&f.hdr), sizeof(f.hdr),
                       f.ciphertext, sizeof(plain), f.tag,
                       reinterpret_cast<uint8_t*>(&plain))) {
      return false;
    }
    outEvent.kind                 = EspNowEventKind::TELEMETRY_ACK;
    outEvent.ack.ok               = (plain.flags & 1u) != 0;
    outEvent.ack.unknown_uid      = (plain.flags & 2u) != 0;
    outEvent.ack.swap_pending     = (plain.flags & 4u) != 0;
    outEvent.ack.desiccant_alert  = (plain.flags & 8u) != 0;
    outEvent.ack.has_drift_coeff  = (plain.flags & 16u) != 0;
    outEvent.ack.has_rh_threshold = (plain.flags & 32u) != 0;
    outEvent.ack.cfg_seq          = plain.cfg_seq;
    outEvent.ack.grams_per_deg_c  = plain.grams_per_deg_c;
    outEvent.ack.max_rh_threshold = plain.max_rh_threshold;
    outEvent.ack.target_tag_url   = String(plain.target_tag_url);
    outEvent.identify_sec         = plain.identify_sec;
    return true;
  }

  if (type == EspNowMsgType::IDENTIFY_CMD && hasClusterKey_ && pkt.len >= sizeof(EspNowIdentifyFrame)) {
    EspNowIdentifyFrame f;
    memcpy(&f, pkt.data, sizeof(f));
    IdentifyPlain plain = {};
    if (!aesGcmDecrypt(clusterKey_, f.nonce,
                       reinterpret_cast<const uint8_t*>(&f.hdr), sizeof(f.hdr),
                       f.ciphertext, sizeof(plain), f.tag,
                       reinterpret_cast<uint8_t*>(&plain))) {
      return false;
    }
    outEvent.kind         = EspNowEventKind::IDENTIFY;
    outEvent.identify_sec = plain.duration_sec > 0 ? plain.duration_sec : 10;
    return true;
  }

  return false;
}
