#include <Arduino.h>
#include <HX711.h>
#include <esp_idf_version.h>
#include <esp_system.h>
#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
#include <esp_mac.h>
#endif
#include <string.h>
#include "config.h"
#include "nvs_calibration.h"
#include "weight_stabilizer.h"
#include "node_peripherals.h"
#include "telemetry_client.h"
#include "espnow_mesh.h"
#include "captive_portal.h"

namespace {

HX711               scale;
NvsCalibrationStore nvsStore;
WeightStabilizer    stabilizer;
NodePeripherals     peripherals;
TelemetryClient     telemetry;
EspNowMesh          mesh;
CaptivePortal       portal;

NodeProvisioningData prov;
uint8_t              selfMac[6]     = {0};
char                 selfMacStr[18] = {0};
char                 shortMacId[5]  = {0};

uint32_t lastHxPollMs       = 0;
uint32_t lastOtaCheckMs     = 0;
uint32_t lastCmdPollMs      = 0;
uint32_t unprovStartMs      = 0;
uint32_t rebootScheduledMs  = 0;

uint32_t btnPressedMs       = 0;
bool     btnPortalTriggered = false;

uint32_t toastUntilMs       = 0;
const char* activeToast     = nullptr;

uint32_t identifyUntilMs    = 0;

uint32_t activeCfgSeq         = 1;
String   activeTargetTagUrl;
bool     lastUnknownUid       = false;
bool     lastSwapPending      = false;
bool     serverDesiccantAlert = false;
float    activeMaxRhThreshold = 20.0f;
uint32_t localHighRhSinceMs   = 0;
constexpr uint32_t DESICCANT_SUSTAINED_MS = 30UL * 60UL * 1000UL;

String   serialLine;

// Dedup cache for HUB_NODE forwarding 250ms UNPROVISIONED beacons to POST /api/nodes/discovered
struct BeaconCacheEntry {
  uint8_t  mac[6]     = {0};
  uint32_t lastSentMs = 0;
  bool     used       = false;
};
constexpr size_t BEACON_CACHE_SIZE = 8;
BeaconCacheEntry beaconCache[BEACON_CACHE_SIZE];

bool shouldForwardBeacon(const uint8_t mac[6], uint32_t nowMs) {
  size_t freeIdx = BEACON_CACHE_SIZE;
  size_t oldestIdx = 0;
  uint32_t oldestMs = UINT32_MAX;

  for (size_t i = 0; i < BEACON_CACHE_SIZE; ++i) {
    if (beaconCache[i].used && memcmp(beaconCache[i].mac, mac, 6) == 0) {
      if ((nowMs - beaconCache[i].lastSentMs) < BEACON_DEDUP_INTERVAL_MS) {
        return false;
      }
      beaconCache[i].lastSentMs = nowMs;
      return true;
    }
    if (!beaconCache[i].used && freeIdx == BEACON_CACHE_SIZE) {
      freeIdx = i;
    }
    if (beaconCache[i].used && beaconCache[i].lastSentMs < oldestMs) {
      oldestMs = beaconCache[i].lastSentMs;
      oldestIdx = i;
    }
  }
  const size_t slot = (freeIdx < BEACON_CACHE_SIZE) ? freeIdx : oldestIdx;
  memcpy(beaconCache[slot].mac, mac, 6);
  beaconCache[slot].lastSentMs = nowMs;
  beaconCache[slot].used = true;
  return true;
}

void showToast(const char* msg, uint32_t nowMs, uint32_t durationMs = 2000UL) {
  activeToast  = msg;
  toastUntilMs = nowMs + durationMs;
}

void triggerIdentify(uint8_t durationSec, uint32_t nowMs) {
  const uint32_t ms = (durationSec > 0 ? static_cast<uint32_t>(durationSec) * 1000UL : IDENTIFY_DEFAULT_DURATION_MS);
  identifyUntilMs = nowMs + ms;
  Serial.printf("[identify] Flashing OLED for %lu ms\n", static_cast<unsigned long>(ms));
}

void launchCaptivePortal(uint32_t nowMs) {
  if (portal.isActive()) return;
  mesh.stop();
  portal.begin(&nvsStore, String(shortMacId), prov.server_url);
  showToast("SETUP AP!", nowMs, 1500UL);
}

void performTare(uint32_t nowMs) {
  int32_t rawAdc = 0;
  const float liveTemp = peripherals.env().valid ? peripherals.env().temp_c : stabilizer.calibration().tare_temp_c;
  if (stabilizer.captureTare(liveTemp, nowMs, &rawAdc)) {
    nvsStore.saveTareBaseline(rawAdc, liveTemp);
    Serial.printf("[tare] Saved NVS baseline: tare_raw_adc=%ld, tare_temp_c=%.2f C\n",
                  static_cast<long>(rawAdc), liveTemp);
    showToast("TARED!", nowMs);
  }
}

void applyTelemetryResponse(const NodeTelemetryResponse& resp, uint32_t nowMs, bool allowOta) {
  lastUnknownUid  = resp.unknown_uid;
  lastSwapPending = resp.swap_pending;

  if (resp.has_rh_threshold && resp.max_rh_threshold >= 5.0f && resp.max_rh_threshold <= 95.0f) {
    activeMaxRhThreshold = resp.max_rh_threshold;
  }
  if (serverDesiccantAlert && !resp.desiccant_alert) {
    // Server cleared the alert (e.g., operator clicked "Mark Desiccant Refreshed")
    localHighRhSinceMs = 0;
  }
  serverDesiccantAlert = resp.desiccant_alert;

  if (resp.identify_sec > 0) {
    triggerIdentify(resp.identify_sec, nowMs);
  }

  if (resp.has_drift_coeff && fabsf(resp.grams_per_deg_c - stabilizer.calibration().grams_per_deg_c) > 0.0001f) {
    stabilizer.setDriftCoeff(resp.grams_per_deg_c);
    nvsStore.saveDriftCoeff(resp.grams_per_deg_c);
    Serial.printf("[cfg] Updated thermal drift coeff -> %.4f g/C\n", resp.grams_per_deg_c);
  }

  if (resp.target_tag_url.length() > 0 && resp.target_tag_url != activeTargetTagUrl) {
    activeTargetTagUrl = resp.target_tag_url;
  }

  if (resp.cfg_seq > activeCfgSeq) {
    activeCfgSeq = resp.cfg_seq;
    nvsStore.saveConfigSync(activeCfgSeq, activeTargetTagUrl);
    if (allowOta && stabilizer.state() == NodeMotionState::IDLE_SETTLED) {
      telemetry.checkLocalOta(SPOOLCENTRAL_FW_VERSION);
    }
  }
}

void dispatchLocalTelemetry(TelemetryTrigger trigger, uint32_t nowMs) {
  if (trigger == TelemetryTrigger::NONE) return;
  if (prov.role == NodeRole::UNPROVISIONED || portal.isActive()) return;

  NodeTelemetryPayload pkt;
  pkt.node_id          = prov.node_id.c_str();
  pkt.bay_name         = prov.bay_name.c_str();
  pkt.nfc_uid          = peripherals.nfc().present ? peripherals.nfc().uid_hex : "";
  pkt.tag_type         = peripherals.nfc().tag_type;
  pkt.bambu_meta       = peripherals.nfc().bambu;
  pkt.gross_weight_g   = stabilizer.telemetryWeightGrams();
  pkt.humidity_pct     = peripherals.env().humidity_pct;
  pkt.temp_c           = peripherals.env().temp_c;
  pkt.env_valid        = peripherals.env().valid;
  pkt.status           = stabilizer.telemetryStatusString(trigger);
  pkt.firmware_version = SPOOLCENTRAL_FW_VERSION;
  pkt.cfg_seq          = activeCfgSeq;
  pkt.node_mac         = String(selfMacStr);

  if (prov.role == NodeRole::CLUSTER_NODE) {
    // Encrypt with shared AES-128-GCM cluster key and send unicast to Hub node (no Wi-Fi)
    mesh.sendEncryptedTelemetry(pkt);
    return;
  }

  // HUB_NODE: POST directly over HTTP to Node.js backend
  NodeTelemetryResponse resp;
  if (telemetry.sendTelemetry(pkt, resp)) {
    applyTelemetryResponse(resp, nowMs, true);
  }
}

void executeProvisionCommand(const BackendProvisionCmd& cmd) {
  if (cmd.action == BackendProvisionCmd::Action::NONE) return;
  const uint8_t chan = telemetry.wifiChannel();
  char macBuf[18] = {0};
  EspNowMesh::formatMac(cmd.target_mac, macBuf);

  if (cmd.action == BackendProvisionCmd::Action::JOIN_CLUSTER) {
    Serial.printf("[hub] Sending JOIN_CLUSTER -> %s (ch=%u, node_id=%s)\n",
                  macBuf, chan, cmd.assigned_node_id.c_str());
    mesh.sendJoinCluster(cmd.target_mac, chan, prov.cluster_key,
                         cmd.assigned_node_id, cmd.assigned_bay_name);
  } else if (cmd.action == BackendProvisionCmd::Action::PROMOTE_HUB) {
    Serial.printf("[hub] Forwarding ECDH PROMOTE_HUB -> %s (%u B)\n",
                  macBuf, cmd.ciphertext_len);
    mesh.sendPromoteHub(cmd.target_mac, cmd.sender_ecdh_pub,
                        cmd.nonce, cmd.tag, cmd.ciphertext, cmd.ciphertext_len);
  }
}

void handleEspNowEvents(uint32_t nowMs) {
  EspNowEvent ev;
  while (mesh.pollEvent(ev)) {
    if (prov.role == NodeRole::UNPROVISIONED) {
      if (ev.kind == EspNowEventKind::JOIN_CLUSTER) {
        String newNodeId  = ev.join.node_id.length() > 0 ? ev.join.node_id : prov.node_id;
        String newBayName = ev.join.bay_name.length() > 0 ? ev.join.bay_name : prov.bay_name;
        if (nvsStore.saveClusterConfig(ev.join.hub_mac, ev.join.channel,
                                       ev.join.cluster_key, newNodeId, newBayName)) {
          prov.role            = NodeRole::CLUSTER_NODE;
          prov.espnow_channel  = ev.join.channel;
          prov.node_id         = newNodeId;
          prov.bay_name        = newBayName;
          prov.has_cluster_key = true;
          memcpy(prov.hub_mac, ev.join.hub_mac, 6);
          memcpy(prov.cluster_key, ev.join.cluster_key, 16);

          mesh.beginClusterNode(prov.hub_mac, prov.espnow_channel, prov.cluster_key);
          Serial.printf("[pair] Joined cluster as CLUSTER_NODE (%s) on ch %u\n",
                        prov.node_id.c_str(), prov.espnow_channel);
          showToast("PAIRED!", nowMs);
          dispatchLocalTelemetry(TelemetryTrigger::TAG_EVENT_DETECTED, nowMs);
        }
      } else if (ev.kind == EspNowEventKind::PROMOTE_HUB) {
        String newNodeId  = ev.promote.node_id.length() > 0 ? ev.promote.node_id : prov.node_id;
        String newBayName = ev.promote.bay_name.length() > 0 ? ev.promote.bay_name : prov.bay_name;
        String newServer  = ev.promote.server_url.length() > 0 ? ev.promote.server_url : prov.server_url;
        uint8_t newClusterKey[16] = {0};
        esp_fill_random(newClusterKey, sizeof(newClusterKey));
        if (nvsStore.saveHubConfig(ev.promote.ssid, ev.promote.password,
                                   newServer, newNodeId, newBayName, newClusterKey)) {
          Serial.printf("[pair] Promoted to HUB_NODE (SSID='%s', server='%s') -> rebooting\n",
                        ev.promote.ssid.c_str(), newServer.c_str());
          showToast("HUB!", nowMs, 2000UL);
          rebootScheduledMs = nowMs + 700UL;
        }
      }
      continue;
    }

    if (prov.role == NodeRole::CLUSTER_NODE) {
      if (ev.kind == EspNowEventKind::TELEMETRY_ACK) {
        if (ev.identify_sec > 0) ev.ack.identify_sec = ev.identify_sec;
        applyTelemetryResponse(ev.ack, nowMs, false);
      } else if (ev.kind == EspNowEventKind::IDENTIFY) {
        triggerIdentify(ev.identify_sec, nowMs);
      }
      continue;
    }

    if (prov.role == NodeRole::HUB_NODE) {
      if (ev.kind == EspNowEventKind::BEACON) {
        if (telemetry.isConnected() && shouldForwardBeacon(ev.beacon.mac, nowMs)) {
          BackendProvisionCmd immediateCmd;
          if (telemetry.forwardDiscoveredBeacon(ev.beacon.mac, ev.beacon.fw_version,
                                                ev.beacon.ecdh_pub, ev.beacon.rssi,
                                                prov.node_id, telemetry.wifiChannel(),
                                                immediateCmd)) {
            if (immediateCmd.action != BackendProvisionCmd::Action::NONE) {
              executeProvisionCommand(immediateCmd);
            }
          }
        }
      } else if (ev.kind == EspNowEventKind::CLUSTER_TELEMETRY) {
        if (telemetry.isConnected()) {
          char nodeMacBuf[18] = {0};
          EspNowMesh::formatMac(ev.telemetry.src_mac, nodeMacBuf);
          ev.telemetry.payload.relayed_by_node_id = prov.node_id;
          ev.telemetry.payload.node_mac           = String(nodeMacBuf);
          NodeTelemetryResponse relayResp;
          if (telemetry.sendTelemetry(ev.telemetry.payload, relayResp)) {
            mesh.sendTelemetryAck(ev.telemetry.src_mac, relayResp, relayResp.identify_sec);
          }
        }
      }
    }
  }
}

// Non-blocking serial console: "tare", "cal <grams>", "drift <g_per_c>", "identify", "portal", "reset", "status"
void pollSerialConsole(uint32_t nowMs) {
  while (Serial.available()) {
    char c = static_cast<char>(Serial.read());
    if (c == '\r') continue;
    if (c != '\n') {
      if (serialLine.length() < 64) serialLine += c;
      continue;
    }
    serialLine.trim();
    if (serialLine.equalsIgnoreCase("tare")) {
      performTare(nowMs);
    } else if (serialLine.startsWith("cal ")) {
      float knownG = serialLine.substring(4).toFloat();
      float newScale = 0.0f;
      if (stabilizer.calibrateKnownWeight(knownG, peripherals.env().temp_c, &newScale)) {
        nvsStore.saveScaleFactor(newScale);
        Serial.printf("[cal] Scale factor saved: %.3f counts/g (ref %.1fg)\n", newScale, knownG);
        showToast("CAL OK", nowMs);
      } else {
        Serial.println(F("[cal] Failed: place known weight > 1g and ensure node is tared"));
      }
    } else if (serialLine.startsWith("drift ")) {
      float coeff = serialLine.substring(6).toFloat();
      stabilizer.setDriftCoeff(coeff);
      nvsStore.saveDriftCoeff(coeff);
      Serial.printf("[drift] Saved grams_per_deg_c = %.4f\n", coeff);
    } else if (serialLine.equalsIgnoreCase("identify")) {
      triggerIdentify(10, nowMs);
    } else if (serialLine.equalsIgnoreCase("portal")) {
      launchCaptivePortal(nowMs);
    } else if (serialLine.equalsIgnoreCase("reset")) {
      nvsStore.resetProvisioning();
      Serial.println(F("[reset] Provisioning cleared -> rebooting into UNPROVISIONED mode"));
      rebootScheduledMs = nowMs + 300UL;
    } else if (serialLine.equalsIgnoreCase("status")) {
      const auto& cal = stabilizer.calibration();
      Serial.printf("[status] role=%s mac=%s node=%s ch=%u state=%d filt=%.2fg disp=%ldg T=%.2fC RH=%.1f%% drift=%.4f\n",
                    nodeRoleToString(prov.role),
                    selfMacStr,
                    prov.node_id.c_str(),
                    mesh.currentChannel(),
                    static_cast<int>(stabilizer.state()),
                    stabilizer.filteredGrams(),
                    static_cast<long>(stabilizer.idleDisplayGrams()),
                    peripherals.env().temp_c,
                    peripherals.env().humidity_pct,
                    cal.grams_per_deg_c);
    }
    serialLine = "";
  }
}

// Physical button (GPIO 10, active-LOW):
// - Hold 1.5s..4.9s (released before 5s): Tare load cell & capture thermal baseline
// - Hold >= 5.0s: Launch SpoolCentral-Setup AP captive portal for Hub commissioning
void pollPhysicalButton(uint32_t nowMs) {
  if (digitalRead(PIN_TARE_BTN) == LOW) {
    if (btnPressedMs == 0) {
      btnPressedMs       = nowMs == 0 ? 1UL : nowMs;
      btnPortalTriggered = false;
    } else if (!btnPortalTriggered && (nowMs - btnPressedMs) >= PORTAL_BUTTON_HOLD_MS) {
      btnPortalTriggered = true;
      launchCaptivePortal(nowMs);
    }
  } else {
    if (btnPressedMs != 0 && !btnPortalTriggered) {
      const uint32_t heldMs = nowMs - btnPressedMs;
      if (heldMs >= TARE_BUTTON_HOLD_MS && !portal.isActive()) {
        performTare(nowMs);
      }
    }
    btnPressedMs       = 0;
    btnPortalTriggered = false;
  }
}

} // namespace

void setup() {
  Serial.begin(115200);
  pinMode(PIN_TARE_BTN, INPUT_PULLUP);

  esp_read_mac(selfMac, ESP_MAC_WIFI_STA);
  EspNowMesh::formatMac(selfMac, selfMacStr);
  EspNowMesh::formatShortMac(selfMac, shortMacId);

  nvsStore.begin("spoolcentral");
  NodeCalibrationData cal = nvsStore.load();
  prov                    = nvsStore.loadProvisioning();
  activeCfgSeq            = cal.cfg_seq;
  activeTargetTagUrl      = nvsStore.loadTargetTagUrl();

  if (prov.node_id.length() == 0)  prov.node_id  = String("node-") + shortMacId;
  if (prov.bay_name.length() == 0) prov.bay_name = String("Node ") + shortMacId;

  stabilizer.begin(cal);
  peripherals.begin();
  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);

  if (prov.role == NodeRole::HUB_NODE) {
    if (!prov.has_cluster_key) {
      esp_fill_random(prov.cluster_key, sizeof(prov.cluster_key));
      prov.has_cluster_key = true;
      nvsStore.saveClusterKey(prov.cluster_key);
    }
    telemetry.begin(prov.wifi_ssid, prov.wifi_pass, prov.server_url);
  } else if (prov.role == NodeRole::CLUSTER_NODE) {
    mesh.beginClusterNode(prov.hub_mac, prov.espnow_channel, prov.cluster_key);
  } else {
    unprovStartMs = millis();
    mesh.beginUnprovisioned();
  }

  Serial.printf("[boot] SpoolCentral Node role=%s id=%s mac=%s fw=%s tare_raw=%ld drift=%.4f\n",
                nodeRoleToString(prov.role), prov.node_id.c_str(), selfMacStr,
                SPOOLCENTRAL_FW_VERSION, static_cast<long>(cal.tare_raw_adc), cal.grams_per_deg_c);
}

void loop() {
  const uint32_t nowMs = millis();

  if (rebootScheduledMs != 0 && static_cast<int32_t>(nowMs - rebootScheduledMs) >= 0) {
    ESP.restart();
  }

  // 1. Non-blocking serial console & dual-threshold physical button (1.5s Tare / 5s Setup AP)
  pollSerialConsole(nowMs);
  pollPhysicalButton(nowMs);

  // 2. Captive portal SoftAP mode (when commissioned via 5s hold or 45s UNPROVISIONED timeout)
  if (portal.isActive()) {
    portal.loop(nowMs);
  } else if (prov.role == NodeRole::UNPROVISIONED) {
    // Drain any JOIN_CLUSTER / PROMOTE_HUB replies on the current channel BEFORE hopping
    handleEspNowEvents(nowMs);
    if (prov.role == NodeRole::UNPROVISIONED) {
      // Sweep Wi-Fi channels 1..11 every 250ms broadcasting discovery beacon + Curve25519 pubkey
      mesh.tickBeaconSweep(nowMs, SPOOLCENTRAL_FW_VERSION);
      if ((nowMs - unprovStartMs) >= UNPROVISIONED_PORTAL_TIMEOUT) {
        Serial.println(F("[pair] 45s timeout with no Hub node found -> launching SpoolCentral-Setup AP"));
        launchCaptivePortal(nowMs);
      }
    }
  } else if (prov.role == NodeRole::HUB_NODE) {
    telemetry.maintainWifi(nowMs);
    if (telemetry.isConnected()) {
      const uint8_t curChan = telemetry.wifiChannel();
      if (!mesh.isActive() || mesh.currentChannel() != curChan) {
        mesh.beginHubRelay(prov.cluster_key);
      }
      handleEspNowEvents(nowMs);

      // Poll backend for IDENTIFY and queued JOIN_CLUSTER / PROMOTE_HUB commands
      if ((nowMs - lastCmdPollMs) >= HUB_CMD_POLL_INTERVAL_MS) {
        lastCmdPollMs = nowMs;
        HubCommandBatch batch;
        if (telemetry.pollHubCommands(prov.node_id, curChan, batch)) {
          if (batch.identify_self_sec > 0) {
            triggerIdentify(batch.identify_self_sec, nowMs);
          }
          for (size_t i = 0; i < batch.identify_count; ++i) {
            mesh.sendIdentify(batch.identifies[i].target_mac, batch.identifies[i].duration_sec);
          }
          for (size_t i = 0; i < batch.provision_count; ++i) {
            executeProvisionCommand(batch.provisions[i]);
          }
        }
      }
    }
  } else if (prov.role == NodeRole::CLUSTER_NODE) {
    // Pure ESP-NOW mode (never connects to Wi-Fi); drain ACKs & IDENTIFY downlinks
    handleEspNowEvents(nowMs);
  }

  // 3. Non-blocking AHT20 temperature/humidity sampling (2s cadence) + local 30m saturation failsafe
  if (peripherals.pollAht20(nowMs) && peripherals.env().valid) {
    if (peripherals.env().humidity_pct > activeMaxRhThreshold) {
      if (localHighRhSinceMs == 0) localHighRhSinceMs = (nowMs == 0 ? 1UL : nowMs);
    } else {
      localHighRhSinceMs = 0;
    }
  }

  // 4. Non-blocking HX711 burst sampling -> Median -> Thermal Drift -> EMA -> Debouncer
  if ((nowMs - lastHxPollMs) >= HX711_POLL_INTERVAL_MS && scale.is_ready()) {
    lastHxPollMs = nowMs;
    const int32_t raw = scale.read();
    const float tempC = peripherals.env().valid ? peripherals.env().temp_c : stabilizer.calibration().tare_temp_c;
    const TelemetryTrigger trig = stabilizer.pushRawSample(raw, tempC, nowMs);
    if (trig != TelemetryTrigger::NONE) {
      dispatchLocalTelemetry(trig, nowMs);
    }
  }

  // 5. Non-blocking PN532 NFC polling (500ms cadence); tag event triggers immediate telemetry
  if (peripherals.pollNfc(nowMs)) {
    const TelemetryTrigger trig = stabilizer.notifyTagEvent(nowMs);
    if (trig != TelemetryTrigger::NONE) {
      dispatchLocalTelemetry(trig, nowMs);
    }
  }

  // 6. Idle heartbeat timer (sends anchored weight to avoid MariaDB creep noise)
  const TelemetryTrigger tickTrig = stabilizer.tick(nowMs);
  if (tickTrig != TelemetryTrigger::NONE) {
    dispatchLocalTelemetry(tickTrig, nowMs);
  }

  // 7. Safe dual-layer NTAG215 storefront NDEF rewrite ONLY when settled >= 5s
  if (prov.role != NodeRole::UNPROVISIONED &&
      !portal.isActive() &&
      peripherals.nfc().present &&
      !peripherals.nfc().ndef_synced &&
      activeTargetTagUrl.length() > 0 &&
      stabilizer.isSafeForNdefWrite(nowMs)) {
    peripherals.verifyAndWriteNdefUrl(activeTargetTagUrl);
  }

  // 8. Periodic local LAN OTA check while idle (HUB_NODE on Wi-Fi)
  if (prov.role == NodeRole::HUB_NODE &&
      !portal.isActive() &&
      stabilizer.state() == NodeMotionState::IDLE_SETTLED &&
      (nowMs - lastOtaCheckMs) >= OTA_CHECK_INTERVAL_MS) {
    lastOtaCheckMs = nowMs;
    telemetry.checkLocalOta(SPOOLCENTRAL_FW_VERSION);
  }

  // 9. Flicker-free OLED display refresh (with 10s IDENTIFY invert flash, Setup AP, and Ready-to-Pair views)
  if (activeToast != nullptr && static_cast<int32_t>(nowMs - toastUntilMs) >= 0) {
    activeToast = nullptr;
  }
  const bool identifyActive      = (identifyUntilMs != 0) && (static_cast<int32_t>(identifyUntilMs - nowMs) > 0);
  if (!identifyActive && identifyUntilMs != 0) identifyUntilMs = 0;
  const bool identifyInvertPhase = identifyActive && (((nowMs / IDENTIFY_BLINK_INTERVAL_MS) & 1u) != 0);

  const bool localDesiccantAlert = (localHighRhSinceMs != 0) &&
                                   ((nowMs - localHighRhSinceMs) > DESICCANT_SUSTAINED_MS);

  OledViewModel vm;
  vm.role                  = prov.role;
  vm.bay_name              = prov.bay_name.c_str();
  vm.short_mac_id          = shortMacId;
  vm.sweep_channel         = mesh.currentChannel();
  vm.portal_active         = portal.isActive();
  vm.identify_active       = identifyActive;
  vm.identify_invert_phase = identifyInvertPhase;
  vm.motion_state          = stabilizer.state();
  vm.idle_grams            = stabilizer.idleDisplayGrams();
  vm.active_grams          = stabilizer.filteredGrams();
  vm.env                   = peripherals.env();
  vm.nfc                   = peripherals.nfc();
  vm.wifi_connected        = (prov.role == NodeRole::HUB_NODE) ? telemetry.isConnected() : mesh.isActive();
  vm.swap_pending          = lastSwapPending;
  vm.unknown_uid           = lastUnknownUid;
  vm.desiccant_alert       = serverDesiccantAlert || localDesiccantAlert;
  vm.max_rh_threshold      = activeMaxRhThreshold;
  vm.toast_message         = activeToast;
  peripherals.renderOled(vm, nowMs);
}
