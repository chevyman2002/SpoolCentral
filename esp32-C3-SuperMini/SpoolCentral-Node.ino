// ============================================================================
// SPOOLCENTRAL SMART PASSIVE DESICCANT DRYBOX - UNIFIED FIRMWARE (v8.9)
// Single Binary for Hub Bridge + Nodes | ESP-NOW + SpoolCentral HTTP
// Dual-RFID Auto-Detect: PN532 (I2C) + PN5180 (SPI, ISO15693 OpenPrintTag & ISO14443A)
// Improv Wi-Fi Serial Provisioning (1-Click Web Flasher / install.wled.me UX)
// ============================================================================
#define FW_VERSION "8.9"

#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_mac.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <ArduinoOTA.h>
#include <Update.h>
#include <Wire.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Adafruit_AHTX0.h>
#include <Adafruit_PN532.h>
#include <HX711.h>
#include <ArduinoJson.h>
#include <vector>

// --- Safe ESP32-C3 SuperMini GPIO Map (No Boot Strapping Conflicts) ---
#define PIN_I2C_SDA   6
#define PIN_I2C_SCL   7
#define PIN_HX_DOUT   4
#define PIN_HX_SCK    5
#define PIN_BTN_RST   10
#define PIN_LED       8

// --- Optional PN5180 SPI RFID Pins (6 Free SuperMini GPIOs; Untouched if PN532 Present) ---
#define PIN_PN5180_BUSY 0
#define PIN_PN5180_RST  1
#define PIN_PN5180_NSS  2   // Idle HIGH -> safe with ESP32-C3 GPIO2 boot strapping
#define PIN_PN5180_MOSI 3
#define PIN_PN5180_MISO 20  // Safe: SuperMini uses native USB CDC on GPIO 18/19
#define PIN_PN5180_SCK  21

// --- Universal Setup Portal Credentials ---
#define SETUP_AP_SSID "SpoolCentral-Setup"
#define SETUP_AP_PASS "spoolcentral"   // Must be >= 8 characters

// --- Hardware Objects ---
Adafruit_SSD1306 display(128, 64, &Wire, -1);
Adafruit_AHTX0 aht;
Adafruit_PN532 nfc(-1, -1); // I2C mode without IRQ/RST pins
HX711 scale;
Preferences prefs;
WebServer server(80);
DNSServer dnsServer;
WiFiClient telemetryClient; // Reusable client explicitly stopped after every POST

// --- Persistent Configuration ---
struct NodeConfig {
  bool isHub;
  uint8_t wifiChannel;
  float scaleFactor;
  long scaleOffset;
  char nodeName[24];       // Stable Node ID (defaults to "SpoolCentral-XXXX" from MAC)
  char displayName[24];    // Friendly display name (editable at setup or from SpoolCentral web UI)
  char printerName[24];    // Optional assigned printer name (empty until linked on web UI)
  uint8_t bayNum;
  char wifiSsid[33];
  char wifiPass[65];
  char spoolCentralUrl[96];// e.g. "http://<server-ip>:3000/api/nodes/telemetry"
  bool useFahrenheit;      // true = °F (default), false = °C (synced with SpoolCentral Settings)
  bool rfidEnabled;        // true = scan NFC tags & alert on missing tag; false = scale-only mode
} cfg;

// --- ESP-NOW Telemetry Packet (<= 250 bytes) ---
typedef struct __attribute__((packed)) {
  uint8_t msgType;          // 1 = Telemetry
  uint8_t mac[6];
  char nodeName[24];
  char printerName[24];
  uint8_t bayNum;
  float rawGrams;
  float settledGrams;
  float tempC;
  float humidity;
  char nfcUid[20];
  char spoolMeta[48];       // Optional NDEF "Brand|Material|Color|Tare"
} DryboxPacket;
static_assert(sizeof(DryboxPacket) <= 250, "DryboxPacket exceeds ESP-NOW 250-byte MTU");

// --- ESP-NOW Hub -> Node Command Packet ---
typedef struct __attribute__((packed)) {
  uint8_t msgType;          // 2 = Command
  uint8_t targetMac[6];     // Specific node MAC or FF:FF:FF:FF:FF:FF
  uint8_t cmdType;          // 1 = IDENTIFY (flash OLED), 2 = TARE, 3 = FW_UPDATE_AVAIL (param 1/0)
  uint8_t param;            // Duration in seconds for IDENTIFY
} DryboxCmdPacket;

struct NodeRecord {
  DryboxPacket pkt;
  unsigned long lastSeenMs;
};

struct ScannedNet {
  char ssid[33];
  int32_t rssi;
  bool encrypted;
};

std::vector<NodeRecord> fleetNodes;
std::vector<ScannedNet> scannedNets;
bool setupPortalActive = false;
unsigned long setupPortalStartedMs = 0;
unsigned long setupPortalIdleSinceMs = 0;
bool setupPortalWasFallback = false;
#define WIFI_BOOT_MAX_ATTEMPTS  4
#define WIFI_BOOT_ATTEMPT_MS    15000UL  // 4 x 15s = 60s total Wi-Fi retry window on boot
#define SETUP_AP_RETRY_MS       120000UL // 2 minutes with 0 AP clients -> reboot & retry Wi-Fi
bool netDebugEnabled = false; // Disabled by default; send 'd' or 'debug' in Serial Monitor to toggle

// --- Sensor & Settled-Weight State ---
float rawGrams = 0.0f;
float settledGrams = 0.0f;
float stableAnchorGrams = 0.0f;
unsigned long stableSinceMs = 0;

float tempC = 0.0f;
float humidity = 0.0f;
char currentUid[20] = "NONE";
char currentMeta[48] = "";
char currentTagProtocol[12] = "";
char currentOpenPrintTagHex[129] = ""; // Up to 64 bytes (16 ISO15693 blocks) hex-encoded
unsigned long lastTagSeenMs = 0;
uint8_t tagMissCount = 0;
float latchedWeightG = 0.0f;           // Weight when currentUid was last seen (tracks gradual print depletion)
unsigned long scaleEmptySinceMs = 0;   // When rawGrams dropped below SPOOL_REMOVED_G
unsigned long untaggedSpoolSinceMs = 0;// When a spool >= SPOOL_PRESENT_G has sat with no NFC tag
bool serverSpoolIdentified = false;    // True when web UI manually identified a tagless spool
bool wasMissingTagAlert = false;

#define TAG_ABSENT_TIMEOUT_MS 5000UL
#define TAG_MISS_THRESHOLD    5
#define SPOOL_PRESENT_G       50.0f    // >= 50g on load cell indicates a spool is loaded
#define SPOOL_REMOVED_G       35.0f    // < 35g indicates spool was lifted off scale
#define SPOOL_REMOVED_HOLD_MS 2000UL   // Continuous < 35g hold to confirm physical removal
#define SWAP_JUMP_UP_G        50.0f    // Sudden +50g increase while tag unseen -> spool swapped
#define SWAP_DROP_SUDDEN_G    80.0f    // Sudden -80g drop while tag unseen -> swapped to lighter spool
#define MISSING_TAG_GRACE_MS  5000UL   // Wait 5s for NFC read before showing !NO TAG on OLED

bool isMissingTagAlert() {
  if (!cfg.rfidEnabled || setupPortalActive) return false;
  if (strcmp(currentUid, "NONE") != 0) return false;
  if (serverSpoolIdentified) return false;
  if (rawGrams < SPOOL_PRESENT_G) return false;
  return untaggedSpoolSinceMs > 0 && (millis() - untaggedSpoolSinceMs) >= MISSING_TAG_GRACE_MS;
}

enum RfidReaderType {
  RFID_NONE = 0,
  RFID_PN532 = 1,
  RFID_PN5180 = 2
};

RfidReaderType activeRfid = RFID_NONE;
uint8_t pn5180FwVer[2] = {0, 0};
uint8_t pn5180ProdVer[2] = {0, 0};

const char *rfidReaderName() {
  if (activeRfid == RFID_PN532) return "PN532";
  if (activeRfid == RFID_PN5180) return "PN5180";
  return "NONE";
}

bool hasOled = false, hasAht = false, hasPn532 = false;
bool oledSleeping = false;
unsigned long lastActivityMs = 0;
unsigned long lastSensorMs = 0;
unsigned long lastTxMs = 0;
unsigned long lastSyncMs = 0;
int lastHttpCode = 0;
unsigned long lastSyncAttemptMs = 0;
char lastSyncStatus[48] = "Not sent yet";

// --- Bidirectional Server Command / Alert State ---
unsigned long identifyUntilMs = 0;
bool identifyInverted = false;
unsigned long lastIdentifyBlinkMs = 0;
bool serverDesiccantAlert = false;
bool serverLowFilamentAlert = false;
bool hasServerNet = false;
float serverNetG = 0.0f;
float serverPct = 0.0f;
char serverSpoolLabel[24] = "";
bool pendingRemoteTare = false;
bool pendingOtaUpdate = false;
char pendingOtaPath[64] = "/ota/firmware.bin";
char pendingOtaVersion[24] = "";
unsigned long lastOtaAttemptMs = 0;
bool fwUpdateAvailable = false;
char latestFwVersion[16] = "";
bool serverUnreachable = false;
bool badTelemetryUrl = false;
uint8_t consecutiveSyncFailures = 0;
unsigned long lastSyncOkMs = 0;
unsigned long wifiDownSinceMs = 0;
unsigned long lastWifiReconnectMs = 0;
bool wasProlongedOffline = false;
bool wifiPsApplied = false;

// Require a prolonged outage before alerting OFFLINE on the OLED (ignores brief Wi-Fi/LAN blips)
#define OFFLINE_FAIL_THRESHOLD  4        // 4+ consecutive failed sync cycles (~60s+)
#define OFFLINE_GRACE_MS        60000UL  // AND >= 60s since last successful HTTP 200
#define WIFI_OFFLINE_GRACE_MS   30000UL  // Wi-Fi disconnected continuously >= 30s

bool isProlongedOutage() {
  if (!cfg.isHub || setupPortalActive) return false;
  unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiDownSinceMs == 0) wifiDownSinceMs = now;
    return (now - wifiDownSinceMs) >= WIFI_OFFLINE_GRACE_MS;
  }
  wifiDownSinceMs = 0;
  if (badTelemetryUrl) return true;
  if (!serverUnreachable) return false;
  return (consecutiveSyncFailures >= OFFLINE_FAIL_THRESHOLD) &&
         ((now - lastSyncOkMs) >= OFFLINE_GRACE_MS);
}

// ============================================================================
// NETWORK & SERIAL DEBUG HELPERS
// ============================================================================
#define NET_LOG(fmt, ...) do { \
  if (netDebugEnabled) { \
    Serial.printf("[NET %lu ms] " fmt "\n", millis(), ##__VA_ARGS__); \
  } \
} while (0)

void triggerIdentify(uint8_t seconds) {
  uint8_t dur = constrain(seconds, 1, 60);
  identifyUntilMs = millis() + ((unsigned long)dur * 1000UL);
  lastActivityMs = millis();
  lastIdentifyBlinkMs = 0;
  NET_LOG("IDENTIFY triggered for %u seconds", dur);
}

void scanWifiNetworks();
void saveConfig();

void performTare() {
  scale.tare(10);
  cfg.scaleOffset = scale.get_offset();
  saveConfig();
  rawGrams = settledGrams = stableAnchorGrams = 0.0f;
  lastActivityMs = millis();
  NET_LOG("Scale tared (offset=%ld)", cfg.scaleOffset);
}

void formatMacStr(const uint8_t *mac, char *out, size_t outSize) {
  snprintf(out, outSize, "%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

void sendNodeCommand(const uint8_t *targetMac, uint8_t cmdType, uint8_t param) {
  if (!cfg.isHub) return;
  DryboxCmdPacket cmd = {};
  cmd.msgType = 2;
  memcpy(cmd.targetMac, targetMac, 6);
  cmd.cmdType = cmdType;
  cmd.param = param;
  uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  esp_now_send(bcast, (uint8_t *)&cmd, sizeof(cmd));
  NET_LOG("ESP-NOW cmd=%u param=%u forwarded to node", cmdType, param);
}

void printNetDiagnostics() {
  Serial.println("=== SpoolCentral Network Diagnostics ===");
  Serial.printf("Debug Output : %s (send 'debug' or 'd' to toggle)\n", netDebugEnabled ? "ON" : "OFF");
  Serial.printf("Role         : %s | Portal: %s\n", cfg.isHub ? "HUB" : "NODE", setupPortalActive ? "ACTIVE" : "OFF");
  Serial.printf("Wi-Fi Mode   : %d | Status: %d | Ch: %d\n", WiFi.getMode(), WiFi.status(), WiFi.channel());
  Serial.printf("SSID         : '%s'\n", cfg.wifiSsid);
  Serial.printf("STA IP       : %s | AP IP: %s\n", WiFi.localIP().toString().c_str(), WiFi.softAPIP().toString().c_str());
  Serial.printf("Sync URL     : '%s'\n", cfg.spoolCentralUrl);
  Serial.printf("Last Sync    : %s (code=%d)\n", lastSyncStatus, lastHttpCode);
  Serial.printf("RFID Reader  : %s", rfidReaderName());
  if (activeRfid == RFID_PN5180) {
    Serial.printf(" (FW %u.%u, Prod %u.%u)", pn5180FwVer[1], pn5180FwVer[0], pn5180ProdVer[1], pn5180ProdVer[0]);
  }
  Serial.printf(" | Proto: %s | UID: %s\n",
                currentTagProtocol[0] ? currentTagProtocol : "NONE", currentUid);
  Serial.println("========================================");
}

// ============================================================================
// IMPROV WI-FI SERIAL v1 PROVISIONING (WLED / ESP Web Tools Native Setup)
// Enables configuring Wi-Fi directly inside Chrome/Edge right after USB flash.
// ============================================================================
static const uint8_t IMPROV_HEADER[6] = {'I', 'M', 'P', 'R', 'O', 'V'};
static const uint8_t IMPROV_VERSION = 0x01;
static const uint8_t IMPROV_TYPE_CURRENT_STATE = 0x01;
static const uint8_t IMPROV_TYPE_ERROR_STATE   = 0x02;
static const uint8_t IMPROV_TYPE_RPC_CMD       = 0x03;
static const uint8_t IMPROV_TYPE_RPC_RESULT    = 0x04;

static const uint8_t IMPROV_STATE_READY        = 0x02;
static const uint8_t IMPROV_STATE_PROVISIONING = 0x03;
static const uint8_t IMPROV_STATE_PROVISIONED  = 0x04;

static const uint8_t IMPROV_ERR_NONE           = 0x00;
static const uint8_t IMPROV_ERR_INVALID_RPC    = 0x01;
static const uint8_t IMPROV_ERR_UNKNOWN_RPC    = 0x02;
static const uint8_t IMPROV_ERR_UNABLE_CONNECT = 0x03;

static const uint8_t IMPROV_CMD_WIFI_SETTINGS  = 0x01;
static const uint8_t IMPROV_CMD_GET_STATE      = 0x02;
static const uint8_t IMPROV_CMD_GET_INFO       = 0x03;
static const uint8_t IMPROV_CMD_GET_NETWORKS   = 0x04;

unsigned long improvRebootAtMs = 0;

void improvSendPacket(uint8_t type, const uint8_t *payload, uint8_t len) {
  uint8_t sum = 0;
  uint8_t hdr[9];
  memcpy(hdr, IMPROV_HEADER, 6);
  hdr[6] = IMPROV_VERSION;
  hdr[7] = type;
  hdr[8] = len;
  for (int i = 0; i < 9; i++) sum += hdr[i];
  for (uint8_t i = 0; i < len; i++) sum += payload[i];
  Serial.write(hdr, 9);
  if (len > 0 && payload) Serial.write(payload, len);
  Serial.write(sum);
  Serial.write((uint8_t)'\n');
}

void improvSendState(uint8_t state) {
  improvSendPacket(IMPROV_TYPE_CURRENT_STATE, &state, 1);
}

void improvSendError(uint8_t err) {
  improvSendPacket(IMPROV_TYPE_ERROR_STATE, &err, 1);
}

void improvSendRpcResult(uint8_t cmd, const std::vector<String> &items) {
  uint8_t buf[240];
  uint8_t dataLen = 0;
  for (const auto &s : items) {
    size_t sl = s.length();
    if (sl > 64) sl = 64;
    if ((size_t)(2 + dataLen + 1 + sl) > sizeof(buf)) break;
    buf[2 + dataLen] = (uint8_t)sl;
    if (sl > 0) memcpy(&buf[2 + dataLen + 1], s.c_str(), sl);
    dataLen += (uint8_t)(1 + sl);
  }
  buf[0] = cmd;
  buf[1] = dataLen;
  improvSendPacket(IMPROV_TYPE_RPC_RESULT, buf, (uint8_t)(2 + dataLen));
}

bool improvIsProvisioned() {
  return (WiFi.status() == WL_CONNECTED && strlen(cfg.wifiSsid) > 0);
}

String improvDeviceUrl() {
  return "http://" + WiFi.localIP().toString() + "/";
}

void improvHandleRpc(const uint8_t *data, uint8_t len) {
  if (len < 2) {
    improvSendError(IMPROV_ERR_INVALID_RPC);
    return;
  }
  uint8_t cmd = data[0];
  uint8_t argsLen = data[1];
  if ((size_t)(2 + argsLen) > len) {
    improvSendError(IMPROV_ERR_INVALID_RPC);
    return;
  }

  if (cmd == IMPROV_CMD_GET_STATE) {
    improvSendError(IMPROV_ERR_NONE);
    if (improvIsProvisioned()) {
      improvSendState(IMPROV_STATE_PROVISIONED);
      improvSendRpcResult(cmd, { improvDeviceUrl() });
    } else {
      improvSendState(IMPROV_STATE_READY);
    }
    return;
  }

  if (cmd == IMPROV_CMD_GET_INFO) {
    improvSendError(IMPROV_ERR_NONE);
    improvSendRpcResult(cmd, {
      "SpoolCentral",
      FW_VERSION,
      "ESP32-C3",
      cfg.displayName[0] ? String(cfg.displayName) : String(cfg.nodeName)
    });
    return;
  }

  if (cmd == IMPROV_CMD_GET_NETWORKS) {
    improvSendError(IMPROV_ERR_NONE);
    if (setupPortalActive) {
      WiFi.mode(WIFI_AP_STA);
      delay(80);
      WiFi.setTxPower(WIFI_POWER_8_5dBm);
    }
    scanWifiNetworks();
    size_t sent = 0;
    for (const auto &net : scannedNets) {
      if (sent >= 15) break;
      improvSendRpcResult(cmd, {
        String(net.ssid),
        String(net.rssi),
        net.encrypted ? "YES" : "NO"
      });
      sent++;
    }
    improvSendRpcResult(cmd, {}); // Empty terminator ends scan list
    return;
  }

  if (cmd == IMPROV_CMD_WIFI_SETTINGS) {
    if (argsLen < 2) {
      improvSendError(IMPROV_ERR_INVALID_RPC);
      return;
    }
    uint8_t ssidLen = data[2];
    if (ssidLen == 0 || ssidLen > 32 || (size_t)(1 + ssidLen + 1) > argsLen) {
      improvSendError(IMPROV_ERR_INVALID_RPC);
      return;
    }
    uint8_t passLen = data[3 + ssidLen];
    if (passLen > 64 || (size_t)(1 + ssidLen + 1 + passLen) > argsLen) {
      improvSendError(IMPROV_ERR_INVALID_RPC);
      return;
    }
    char ssid[33] = {0};
    char pass[65] = {0};
    memcpy(ssid, &data[3], ssidLen);
    if (passLen > 0) memcpy(pass, &data[4 + ssidLen], passLen);

    improvSendError(IMPROV_ERR_NONE);
    improvSendState(IMPROV_STATE_PROVISIONING);

    WiFi.mode(setupPortalActive ? WIFI_AP_STA : WIFI_STA);
    delay(50);
    WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
    WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    esp_wifi_set_max_tx_power(34);
    WiFi.disconnect(false, false);
    delay(100);
    WiFi.begin(ssid, pass);

    unsigned long t0 = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - t0) < 15000UL) {
      delay(100);
    }

    if (WiFi.status() == WL_CONNECTED) {
      WiFi.setSleep(false);
      esp_wifi_set_ps(WIFI_PS_NONE);
      cfg.isHub = true;
      strlcpy(cfg.wifiSsid, ssid, sizeof(cfg.wifiSsid));
      strlcpy(cfg.wifiPass, pass, sizeof(cfg.wifiPass));
      saveConfig();

      improvSendState(IMPROV_STATE_PROVISIONED);
      improvSendRpcResult(cmd, { improvDeviceUrl() });
      // Allow browser to click "Visit Device", then reboot cleanly into full Hub mode
      if (setupPortalActive) {
        improvRebootAtMs = millis() + 4000UL;
      }
    } else {
      WiFi.disconnect(false, false);
      improvSendError(IMPROV_ERR_UNABLE_CONNECT);
      improvSendState(IMPROV_STATE_READY);
    }
    return;
  }

  improvSendError(IMPROV_ERR_UNKNOWN_RPC);
}

void handleSerialCommands() {
  static char cmdBuf[64];
  static size_t cmdIdx = 0;

  // Binary Improv Serial frame parser state
  static uint8_t impPos = 0;      // 0..5 header, 6 ver, 7 type, 8 len, 9.. payload, checksum
  static uint8_t impType = 0;
  static uint8_t impLen = 0;
  static uint8_t impSum = 0;
  static uint8_t impPayload[140];
  static unsigned long impLastByteMs = 0;

  if (impPos > 0 && (millis() - impLastByteMs) > 1000UL) {
    impPos = 0;
  }

  while (Serial.available() > 0) {
    uint8_t b = (uint8_t)Serial.read();
    impLastByteMs = millis();

    // Advance Improv binary frame parser
    if (impPos < 6) {
      if (b == IMPROV_HEADER[impPos]) {
        if (impPos == 0) impSum = 0;
        impSum += b;
        impPos++;
        continue;
      }
      if (impPos > 0) {
        // Replay false prefix mismatch safely into CLI parser
        impPos = 0;
        if (b == IMPROV_HEADER[0]) {
          impSum = b;
          impPos = 1;
          continue;
        }
      }
    } else if (impPos == 6) {
      if (b == IMPROV_VERSION) {
        impSum += b;
        impPos = 7;
      } else {
        impPos = 0;
      }
      continue;
    } else if (impPos == 7) {
      impType = b;
      impSum += b;
      impPos = 8;
      continue;
    } else if (impPos == 8) {
      impLen = b;
      impSum += b;
      if (impLen > sizeof(impPayload)) {
        impPos = 0;
      } else {
        impPos = 9;
      }
      continue;
    } else if (impPos >= 9 && impPos < (9 + impLen)) {
      impPayload[impPos - 9] = b;
      impSum += b;
      impPos++;
      continue;
    } else if (impPos == (9 + impLen)) {
      uint8_t expected = impSum;
      impPos = 0;
      if (b == expected && impType == IMPROV_TYPE_RPC_CMD) {
        improvHandleRpc(impPayload, impLen);
      }
      continue;
    }

    // Standard printable ASCII serial commands (debug / status)
    char c = (char)b;
    if (c == '\r' || c == '\n') {
      cmdBuf[cmdIdx] = '\0';
      String cmd = String(cmdBuf);
      cmd.trim();
      cmd.toLowerCase();
      cmdIdx = 0;

      if (cmd == "debug" || cmd == "d") {
        netDebugEnabled = !netDebugEnabled;
        Serial.printf("Serial net debug is now %s.\n", netDebugEnabled ? "ENABLED" : "DISABLED");
        if (netDebugEnabled) printNetDiagnostics();
      } else if (cmd == "status" || cmd == "diag") {
        printNetDiagnostics();
      } else if (cmd.length() > 0) {
        Serial.printf("Unknown command '%s'. Commands: debug (d), status\n", cmd.c_str());
      }
    } else if (c >= 0x20 && c < 0x7F && cmdIdx < sizeof(cmdBuf) - 1) {
      cmdBuf[cmdIdx++] = c;
    }
  }
}

// ============================================================================
// ESP-NOW RECEIVE CALLBACK (Hub Collects Telemetry / Nodes Receive Commands)
// ============================================================================
void onEspNowRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  if (len <= 0 || !data) return;

  // Regular Node receiving Hub command (IDENTIFY / TARE)
  if (!cfg.isHub && len == sizeof(DryboxCmdPacket) && data[0] == 2) {
    DryboxCmdPacket cmd;
    memcpy(&cmd, data, sizeof(DryboxCmdPacket));
    uint8_t myMac[6] = {0};
    WiFi.macAddress(myMac);
    bool isBroadcast = true;
    for (int i = 0; i < 6; i++) if (cmd.targetMac[i] != 0xFF) isBroadcast = false;
    if (isBroadcast || memcmp(cmd.targetMac, myMac, 6) == 0) {
      if (cmd.cmdType == 1) triggerIdentify(cmd.param ? cmd.param : 10);
      else if (cmd.cmdType == 2) pendingRemoteTare = true;
      else if (cmd.cmdType == 3) fwUpdateAvailable = (cmd.param != 0);
    }
    return;
  }

  if (!cfg.isHub || len != sizeof(DryboxPacket)) return;
  DryboxPacket incoming;
  memcpy(&incoming, data, sizeof(DryboxPacket));
  if (incoming.msgType != 1) return;

  NET_LOG("ESP-NOW rx node='%s' bay=%u weight=%.1fg RH=%.0f%%",
          incoming.nodeName, incoming.bayNum, incoming.settledGrams, incoming.humidity);

  for (auto &node : fleetNodes) {
    if (memcmp(node.pkt.mac, incoming.mac, 6) == 0) {
      node.pkt = incoming;
      node.lastSeenMs = millis();
      return;
    }
  }
  NodeRecord rec;
  rec.pkt = incoming;
  rec.lastSeenMs = millis();
  fleetNodes.push_back(rec);
}

// ============================================================================
// PREFERENCES LOAD / SAVE (Brand-Agnostic MAC-Based Default Naming)
// NOTE: NVS namespace "drybox" and existing key names ("isMaster", "pod", etc.)
//       are preserved unchanged so live nodes retain Wi-Fi, calibration,
//       and identity across LAN OTA upgrades to v8.7.
// ============================================================================
void buildDefaultNodeName(char *out, size_t outSize) {
  uint8_t mac[6] = {0};
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  snprintf(out, outSize, "SpoolCentral-%02X%02X", mac[4], mac[5]);
}

void loadConfig() {
  char defaultNode[24];
  buildDefaultNodeName(defaultNode, sizeof(defaultNode));

  prefs.begin("drybox", true);
  cfg.isHub       = prefs.getBool("isMaster", false);
  cfg.wifiChannel = prefs.getUChar("chan", 1);
  cfg.scaleFactor = prefs.getFloat("calFac", 420.0f);
  cfg.scaleOffset = prefs.getLong("calOff", 0);
  cfg.bayNum      = prefs.getUChar("bay", 1);
  strlcpy(cfg.nodeName,        prefs.getString("pod", defaultNode).c_str(), sizeof(cfg.nodeName));
  strlcpy(cfg.displayName,     prefs.getString("disp", cfg.nodeName).c_str(), sizeof(cfg.displayName));
  strlcpy(cfg.printerName,     prefs.getString("prn", "").c_str(), sizeof(cfg.printerName));
  strlcpy(cfg.wifiSsid,        prefs.getString("ssid", "").c_str(), sizeof(cfg.wifiSsid));
  strlcpy(cfg.wifiPass,        prefs.getString("pass", "").c_str(), sizeof(cfg.wifiPass));
  strlcpy(cfg.spoolCentralUrl, prefs.getString("sync", "http://192.168.1.100:3000/api/nodes/telemetry").c_str(), sizeof(cfg.spoolCentralUrl));
  cfg.useFahrenheit = prefs.getBool("useF", true);
  cfg.rfidEnabled   = prefs.getBool("rfid", true);
  prefs.end();

  if (strlen(cfg.nodeName) == 0) strlcpy(cfg.nodeName, defaultNode, sizeof(cfg.nodeName));
  if (strlen(cfg.displayName) == 0) strlcpy(cfg.displayName, cfg.nodeName, sizeof(cfg.displayName));

  // Smoothly migrate legacy /api/pods/telemetry URLs in memory while preserving NVS compatibility
  String loadedUrl(cfg.spoolCentralUrl);
  if (loadedUrl.endsWith("/api/pods/telemetry")) {
    loadedUrl.replace("/api/pods/telemetry", "/api/nodes/telemetry");
    strlcpy(cfg.spoolCentralUrl, loadedUrl.c_str(), sizeof(cfg.spoolCentralUrl));
  }
}

void saveConfig() {
  prefs.begin("drybox", false);
  prefs.putBool("isMaster", cfg.isHub);
  prefs.putUChar("chan", cfg.wifiChannel);
  prefs.putFloat("calFac", cfg.scaleFactor);
  prefs.putLong("calOff", cfg.scaleOffset);
  prefs.putUChar("bay", cfg.bayNum);
  prefs.putString("pod", cfg.nodeName);
  prefs.putString("disp", cfg.displayName);
  prefs.putString("prn", cfg.printerName);
  prefs.putString("ssid", cfg.wifiSsid);
  prefs.putString("pass", cfg.wifiPass);
  prefs.putString("sync", cfg.spoolCentralUrl);
  prefs.putBool("useF", cfg.useFahrenheit);
  prefs.putBool("rfid", cfg.rfidEnabled);
  prefs.end();
}

// ============================================================================
// MINIMAL SELF-CONTAINED PN5180 SPI DRIVER (ISO15693 OpenPrintTag + ISO14443A)
// Zero external library overhead (~3-5 KB flash) with strict BUSY timeouts.
// ============================================================================
static const SPISettings PN5180_SPI_CFG(2000000, MSBFIRST, SPI_MODE0);

bool pn5180WaitBusy(int expectedLevel, uint16_t timeoutMs) {
  unsigned long t0 = millis();
  while (digitalRead(PIN_PN5180_BUSY) != expectedLevel) {
    if ((millis() - t0) >= timeoutMs) return false;
    delayMicroseconds(20);
  }
  return true;
}

bool pn5180Transact(const uint8_t *tx, uint16_t txLen, uint8_t *rx, uint16_t rxLen) {
  if (!pn5180WaitBusy(LOW, 20)) return false;

  SPI.beginTransaction(PN5180_SPI_CFG);
  digitalWrite(PIN_PN5180_NSS, LOW);
  delayMicroseconds(5);
  for (uint16_t i = 0; i < txLen; i++) {
    SPI.transfer(tx[i]);
  }
  bool ok = pn5180WaitBusy(HIGH, 20);
  digitalWrite(PIN_PN5180_NSS, HIGH);
  if (!ok || !pn5180WaitBusy(LOW, 20)) {
    SPI.endTransaction();
    return false;
  }

  if (rx && rxLen > 0) {
    digitalWrite(PIN_PN5180_NSS, LOW);
    delayMicroseconds(5);
    for (uint16_t i = 0; i < rxLen; i++) {
      rx[i] = SPI.transfer(0xFF);
    }
    ok = pn5180WaitBusy(HIGH, 20);
    digitalWrite(PIN_PN5180_NSS, HIGH);
    if (!ok || !pn5180WaitBusy(LOW, 20)) {
      SPI.endTransaction();
      return false;
    }
  }

  SPI.endTransaction();
  return true;
}

bool pn5180ReadEeprom(uint8_t addr, uint8_t *out, uint8_t len) {
  uint8_t cmd[3] = { 0x07, addr, len };
  return pn5180Transact(cmd, 3, out, len);
}

bool pn5180WriteRegOp(uint8_t opcode, uint8_t reg, uint32_t val) {
  uint8_t cmd[6] = {
    opcode,
    reg,
    (uint8_t)(val & 0xFFUL),
    (uint8_t)((val >> 8) & 0xFFUL),
    (uint8_t)((val >> 16) & 0xFFUL),
    (uint8_t)((val >> 24) & 0xFFUL)
  };
  return pn5180Transact(cmd, 6, nullptr, 0);
}

bool pn5180ReadReg(uint8_t reg, uint32_t &outVal) {
  uint8_t cmd[2] = { 0x04, reg };
  uint8_t buf[4] = { 0, 0, 0, 0 };
  if (!pn5180Transact(cmd, 2, buf, 4)) return false;
  outVal = (uint32_t)buf[0] |
           ((uint32_t)buf[1] << 8) |
           ((uint32_t)buf[2] << 16) |
           ((uint32_t)buf[3] << 24);
  return true;
}

bool pn5180LoadRfConfig(uint8_t txCfg, uint8_t rxCfg) {
  uint8_t cmd[3] = { 0x11, txCfg, rxCfg };
  return pn5180Transact(cmd, 3, nullptr, 0);
}

bool pn5180RfOn() {
  uint8_t cmd[2] = { 0x16, 0x00 };
  return pn5180Transact(cmd, 2, nullptr, 0);
}

bool pn5180RfOff() {
  uint8_t cmd[2] = { 0x17, 0x00 };
  return pn5180Transact(cmd, 2, nullptr, 0);
}

bool pn5180SendAndRead(const uint8_t *txData, uint8_t txLen, uint8_t validBitsLastByte,
                       uint8_t *rxBuf, uint16_t maxRx, uint16_t &rxLen, uint16_t waitMs) {
  rxLen = 0;
  if (txLen > 24) return false;
  // Transition transceiver IDLE -> TRANSCEIVE and clear all IRQs
  if (!pn5180WriteRegOp(0x02, 0x00, 0xFFFFFFF8UL)) return false;
  if (!pn5180WriteRegOp(0x01, 0x00, 0x00000003UL)) return false;
  if (!pn5180WriteRegOp(0x00, 0x03, 0xFFFFFFFFUL)) return false;

  uint8_t cmd[26];
  cmd[0] = 0x09; // SEND_DATA
  cmd[1] = validBitsLastByte;
  if (txLen > 0) memcpy(cmd + 2, txData, txLen);
  if (!pn5180Transact(cmd, (uint16_t)(txLen + 2), nullptr, 0)) return false;

  // Wait for RX_IRQ (bit 2) or GENERAL_ERROR_IRQ (bit 4)
  unsigned long t0 = millis();
  while ((millis() - t0) < waitMs) {
    uint32_t irq = 0;
    if (!pn5180ReadReg(0x02, irq)) return false;
    if (irq & 0x00000014UL) break;
    delay(1);
  }

  uint32_t rxStatus = 0;
  if (!pn5180ReadReg(0x13, rxStatus)) return false;
  rxLen = (uint16_t)(rxStatus & 0x1FFUL);
  if (rxLen == 0) return true;
  if (rxLen > maxRx) rxLen = maxRx;
  uint8_t rdCmd[2] = { 0x0A, 0x00 }; // READ_DATA
  return pn5180Transact(rdCmd, 2, rxBuf, rxLen);
}

bool initPn5180() {
  pinMode(PIN_PN5180_BUSY, INPUT);
  pinMode(PIN_PN5180_RST, OUTPUT);
  pinMode(PIN_PN5180_NSS, OUTPUT);
  digitalWrite(PIN_PN5180_NSS, HIGH);
  SPI.begin(PIN_PN5180_SCK, PIN_PN5180_MISO, PIN_PN5180_MOSI, PIN_PN5180_NSS);

  // Hardware reset pulse: LOW 10 ms -> HIGH 15 ms
  digitalWrite(PIN_PN5180_RST, LOW);
  delay(10);
  digitalWrite(PIN_PN5180_RST, HIGH);
  delay(15);

  pn5180FwVer[0] = pn5180FwVer[1] = 0;
  pn5180ProdVer[0] = pn5180ProdVer[1] = 0;

  if (!pn5180ReadEeprom(0x12, pn5180FwVer, 2) || !pn5180ReadEeprom(0x10, pn5180ProdVer, 2)) {
    SPI.end();
    return false;
  }

  uint16_t fw16 = ((uint16_t)pn5180FwVer[1] << 8) | pn5180FwVer[0];
  if (fw16 == 0x0000 || fw16 == 0xFFFF) {
    SPI.end();
    return false;
  }

  pn5180RfOff();
  return true;
}

bool pollPn5180Tag(char *outUid, size_t outUidSize, char *outProto, size_t outProtoSize,
                   char *outOptHex, size_t outOptHexSize) {
  outUid[0] = '\0';
  outProto[0] = '\0';
  if (outOptHex && outOptHexSize > 0) outOptHex[0] = '\0';

  // --- Pass A: ISO15693 (NFC-V / Prusa OpenPrintTag) ---
  if (pn5180LoadRfConfig(0x0D, 0x8D) && pn5180RfOn()) {
    delay(5);
    pn5180WriteRegOp(0x00, 0x03, 0xFFFFFFFFUL); // IRQ_CLEAR
    pn5180WriteRegOp(0x01, 0x19, 0x00000001UL); // Enable TX CRC
    pn5180WriteRegOp(0x01, 0x12, 0x00000001UL); // Enable RX CRC

    uint8_t invCmd[3] = { 0x26, 0x01, 0x00 };
    uint8_t rx[16] = {0};
    uint16_t rxLen = 0;
    if (pn5180SendAndRead(invCmd, sizeof(invCmd), 0x00, rx, sizeof(rx), rxLen, 15) &&
        rxLen >= 10 && (rx[0] & 0x01) == 0) {
      // Response: [flags, dsfid, uid0..uid7] -> format MSB-first (uid[7]..uid[0]) as 16 uppercase hex chars
      size_t pos = 0;
      for (int i = 9; i >= 2 && (pos + 2) < outUidSize; i--) {
        snprintf(outUid + pos, 3, "%02X", rx[i]);
        pos += 2;
      }
      outUid[pos] = '\0';
      strlcpy(outProto, "ISO15693", outProtoSize);

      // Lightweight ISO15693 block read (blocks 0..15, 4 bytes/block) on new UID or empty cache
      if (strcmp(outUid, currentUid) != 0 || currentOpenPrintTagHex[0] == '\0') {
        uint8_t blockBuf[64] = {0};
        uint8_t blocksRead = 0;
        for (uint8_t blk = 0; blk < 16; blk++) {
          uint8_t rdBlk[11] = {
            0x22, 0x20,
            rx[2], rx[3], rx[4], rx[5], rx[6], rx[7], rx[8], rx[9],
            blk
          };
          uint8_t blkRx[8] = {0};
          uint16_t blkRxLen = 0;
          if (!pn5180SendAndRead(rdBlk, sizeof(rdBlk), 0x00, blkRx, sizeof(blkRx), blkRxLen, 12) ||
              blkRxLen < 5 || (blkRx[0] & 0x01) != 0) {
            break;
          }
          if (blk == 0 && blkRx[1] != 0xE1) {
            break;
          }
          memcpy(blockBuf + (blk * 4), blkRx + 1, 4);
          blocksRead++;
        }
        if (blocksRead > 0 && outOptHex && outOptHexSize >= 3) {
          uint8_t totalBytes = (uint8_t)(blocksRead * 4);
          size_t hPos = 0;
          for (uint8_t i = 0; i < totalBytes && (hPos + 2) < outOptHexSize; i++) {
            snprintf(outOptHex + hPos, 3, "%02X", blockBuf[i]);
            hPos += 2;
          }
          outOptHex[hPos] = '\0';
        }
      } else if (outOptHex && outOptHexSize > 0) {
        strlcpy(outOptHex, currentOpenPrintTagHex, outOptHexSize);
      }

      pn5180RfOff();
      return true;
    }
  }

  // --- Pass B: ISO14443A (NTAG213/215/216, OpenSpool, Bambu MIFARE) ---
  if (pn5180LoadRfConfig(0x00, 0x80) && pn5180RfOn()) {
    delay(5);
    pn5180WriteRegOp(0x02, 0x19, ~0x00000001UL); // Disable TX CRC
    pn5180WriteRegOp(0x02, 0x12, ~0x00000001UL); // Disable RX CRC

    uint8_t reqa[1] = { 0x26 };
    uint8_t atqa[4] = {0};
    uint16_t rxLen = 0;
    if (pn5180SendAndRead(reqa, 1, 0x07, atqa, sizeof(atqa), rxLen, 10) && rxLen == 2) {
      uint8_t cl1Cmd[2] = { 0x93, 0x20 };
      uint8_t cl1[8] = {0};
      uint16_t cl1Len = 0;
      if (pn5180SendAndRead(cl1Cmd, 2, 0x00, cl1, sizeof(cl1), cl1Len, 10) &&
          cl1Len == 5 && (uint8_t)(cl1[0] ^ cl1[1] ^ cl1[2] ^ cl1[3]) == cl1[4]) {
        if (cl1[0] == 0x88) {
          // 7-byte UID (Cascade Tag 0x88): SELECT CL1 with CRC, then anti-collision CL2
          pn5180WriteRegOp(0x01, 0x19, 0x00000001UL);
          pn5180WriteRegOp(0x01, 0x12, 0x00000001UL);
          uint8_t sel1Cmd[7] = { 0x93, 0x70, cl1[0], cl1[1], cl1[2], cl1[3], cl1[4] };
          uint8_t sak1[4] = {0};
          uint16_t sak1Len = 0;
          bool selOk = pn5180SendAndRead(sel1Cmd, 7, 0x00, sak1, sizeof(sak1), sak1Len, 10) && sak1Len >= 1;
          pn5180WriteRegOp(0x02, 0x19, ~0x00000001UL);
          pn5180WriteRegOp(0x02, 0x12, ~0x00000001UL);

          if (selOk) {
            uint8_t cl2Cmd[2] = { 0x95, 0x20 };
            uint8_t cl2[8] = {0};
            uint16_t cl2Len = 0;
            if (pn5180SendAndRead(cl2Cmd, 2, 0x00, cl2, sizeof(cl2), cl2Len, 10) &&
                cl2Len == 5 && (uint8_t)(cl2[0] ^ cl2[1] ^ cl2[2] ^ cl2[3]) == cl2[4]) {
              uint8_t uid7[7] = { cl1[1], cl1[2], cl1[3], cl2[0], cl2[1], cl2[2], cl2[3] };
              size_t pos = 0;
              for (uint8_t i = 0; i < 7 && (pos + 2) < outUidSize; i++) {
                snprintf(outUid + pos, 3, "%02X", uid7[i]);
                pos += 2;
              }
              outUid[pos] = '\0';
              strlcpy(outProto, "ISO14443A", outProtoSize);
              pn5180RfOff();
              return true;
            }
          }
        } else {
          // 4-byte UID
          size_t pos = 0;
          for (uint8_t i = 0; i < 4 && (pos + 2) < outUidSize; i++) {
            snprintf(outUid + pos, 3, "%02X", cl1[i]);
            pos += 2;
          }
          outUid[pos] = '\0';
          strlcpy(outProto, "ISO14443A", outProtoSize);
          pn5180RfOff();
          return true;
        }
      }
    }
  }

  pn5180RfOff();
  return false;
}

// ============================================================================
// WEIGHT-ANCHORED NFC READER (Latches UID Across Spool Rotation; Clears on Lift/Swap)
// ============================================================================
void scanNfcTag() {
  unsigned long now = millis();

  // Track physical spool removal (< SPOOL_REMOVED_G held for >= 2s) regardless of RFID mode
  if (rawGrams < SPOOL_REMOVED_G) {
    untaggedSpoolSinceMs = 0;
    if (scaleEmptySinceMs == 0) scaleEmptySinceMs = now;
    if ((now - scaleEmptySinceMs) >= SPOOL_REMOVED_HOLD_MS) {
      bool changed = false;
      if (strcmp(currentUid, "NONE") != 0) {
        NET_LOG("Spool lifted off scale (<%.0fg for >=2s) -> cleared latched UID %s", SPOOL_REMOVED_G, currentUid);
        strlcpy(currentUid, "NONE", sizeof(currentUid));
        currentMeta[0] = '\0';
        currentTagProtocol[0] = '\0';
        currentOpenPrintTagHex[0] = '\0';
        changed = true;
      }
      if (serverSpoolIdentified) {
        serverSpoolIdentified = false;
        changed = true;
      }
      hasServerNet = false;
      serverSpoolLabel[0] = '\0';
      latchedWeightG = 0.0f;
      if (changed) {
        lastActivityMs = now;
        if (cfg.isHub) lastSyncMs = 0;
      }
    }
  } else {
    scaleEmptySinceMs = 0;
  }

  // If RFID scanning is disabled in Settings, skip reader polls and never nag
  if (!cfg.rfidEnabled) {
    untaggedSpoolSinceMs = 0;
    if (strcmp(currentUid, "NONE") != 0) {
      strlcpy(currentUid, "NONE", sizeof(currentUid));
      currentMeta[0] = '\0';
      currentTagProtocol[0] = '\0';
      currentOpenPrintTagHex[0] = '\0';
      latchedWeightG = 0.0f;
      if (cfg.isHub) lastSyncMs = 0;
    }
    return;
  }

  if (activeRfid == RFID_NONE) {
    if (rawGrams >= SPOOL_PRESENT_G && strcmp(currentUid, "NONE") == 0 && !serverSpoolIdentified) {
      if (untaggedSpoolSinceMs == 0) untaggedSpoolSinceMs = now;
    }
    return;
  }

  bool tagFound = false;
  char hexUid[20] = {0};
  char detectedProto[12] = "";
  char detectedOptHex[129] = "";

  if (activeRfid == RFID_PN532) {
    uint8_t uid[7] = {0};
    uint8_t uidLen = 0;
    if (nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &uidLen, 45)) {
      for (uint8_t i = 0; i < uidLen && i < 7; i++) {
        snprintf(hexUid + (i * 2), 3, "%02X", uid[i]);
      }
      strlcpy(detectedProto, "ISO14443A", sizeof(detectedProto));
      tagFound = (hexUid[0] != '\0');
    }
  } else if (activeRfid == RFID_PN5180) {
    tagFound = pollPn5180Tag(hexUid, sizeof(hexUid), detectedProto, sizeof(detectedProto),
                             detectedOptHex, sizeof(detectedOptHex));
  }

  if (tagFound) {
    lastTagSeenMs = now;
    tagMissCount = 0;
    untaggedSpoolSinceMs = 0;
    float anchorNow = (settledGrams >= SPOOL_PRESENT_G) ? settledGrams : rawGrams;
    if (anchorNow >= SPOOL_PRESENT_G) latchedWeightG = anchorNow;

    if (strcmp(hexUid, currentUid) != 0) {
      strlcpy(currentUid, hexUid, sizeof(currentUid));
      strlcpy(currentTagProtocol, detectedProto, sizeof(currentTagProtocol));
      strlcpy(currentOpenPrintTagHex, detectedOptHex, sizeof(currentOpenPrintTagHex));
      currentMeta[0] = '\0';
      serverSpoolIdentified = false;
      lastActivityMs = now;
      NET_LOG("NFC tag detected (%s/%s): %s (anchor=%.1fg)", rfidReaderName(), currentTagProtocol, currentUid, latchedWeightG);

      if (activeRfid == RFID_PN532) {
        uint8_t pageBuf[32] = {0};
        bool ok = true;
        for (uint8_t p = 0; p < 8; p++) {
          if (!nfc.ntag2xx_ReadPage(4 + p, pageBuf + (p * 4))) {
            ok = false;
            break;
          }
        }
        if (ok) {
          int outIdx = 0;
          for (int i = 7; i < 32 && outIdx < 47; i++) {
            if (pageBuf[i] == 0xFE || pageBuf[i] == 0x00) break;
            if (pageBuf[i] >= 32 && pageBuf[i] <= 126) {
              currentMeta[outIdx++] = (char)pageBuf[i];
            }
          }
          currentMeta[outIdx] = '\0';
        }
      }
      if (cfg.isHub) lastSyncMs = 0;
    } else if (activeRfid == RFID_PN5180 && currentOpenPrintTagHex[0] == '\0' && detectedOptHex[0] != '\0') {
      strlcpy(currentOpenPrintTagHex, detectedOptHex, sizeof(currentOpenPrintTagHex));
    }
  } else if (strcmp(currentUid, "NONE") != 0) {
    // Tag is currently out of antenna range (e.g. rotated to opposite side of spool).
    // KEEP the spool latched as long as the scale weight hasn't changed drastically!
    if (tagMissCount < 255) tagMissCount++;
    bool unseenLongEnough = (tagMissCount >= TAG_MISS_THRESHOLD) && ((now - lastTagSeenMs) >= TAG_ABSENT_TIMEOUT_MS);
    if (unseenLongEnough && latchedWeightG >= SPOOL_PRESENT_G) {
      float deltaUp = settledGrams - latchedWeightG;
      float deltaDown = latchedWeightG - settledGrams;
      bool swappedHeavier = (deltaUp >= SWAP_JUMP_UP_G && rawGrams >= latchedWeightG + (SWAP_JUMP_UP_G * 0.7f));
      bool swappedLighter = (deltaDown >= SWAP_DROP_SUDDEN_G && rawGrams <= latchedWeightG - (SWAP_DROP_SUDDEN_G * 0.7f));
      if (swappedHeavier || swappedLighter) {
        NET_LOG("Weight shifted drastically (%.1fg -> %.1fg) with tag unseen -> unlatched %s",
                latchedWeightG, settledGrams, currentUid);
        strlcpy(currentUid, "NONE", sizeof(currentUid));
        currentMeta[0] = '\0';
        currentTagProtocol[0] = '\0';
        currentOpenPrintTagHex[0] = '\0';
        latchedWeightG = 0.0f;
        serverSpoolIdentified = false;
        untaggedSpoolSinceMs = (rawGrams >= SPOOL_PRESENT_G) ? now : 0;
        lastActivityMs = now;
        if (cfg.isHub) lastSyncMs = 0;
      } else if (settledGrams >= SPOOL_PRESENT_G && settledGrams < latchedWeightG && deltaDown <= 25.0f) {
        // Gradually follow normal filament print depletion downward so long prints never false-unlatch
        latchedWeightG = settledGrams;
      }
    } else if (unseenLongEnough && latchedWeightG < SPOOL_PRESENT_G && rawGrams < SPOOL_PRESENT_G) {
      // Tag was waved near an empty scale (no spool ever placed) -> clear after 5s
      NET_LOG("NFC tag %s cleared (no spool weight on scale)", currentUid);
      strlcpy(currentUid, "NONE", sizeof(currentUid));
      currentMeta[0] = '\0';
      currentTagProtocol[0] = '\0';
      currentOpenPrintTagHex[0] = '\0';
      lastActivityMs = now;
      if (cfg.isHub) lastSyncMs = 0;
    }
  } else {
    // No latched UID: if a spool is sitting on the scale without a tag, start the missing-tag grace timer
    if (rawGrams >= SPOOL_PRESENT_G && !serverSpoolIdentified) {
      if (untaggedSpoolSinceMs == 0) untaggedSpoolSinceMs = now;
    } else {
      untaggedSpoolSinceMs = 0;
    }
  }
}

// ============================================================================
// SENSOR POLLING & SETTLED-WEIGHT FILTER (MMU / Rewinder Safe)
// ============================================================================
void updateSensors() {
  if (scale.is_ready()) {
    float g = scale.get_units(3);
    if (g < 0.0f && g > -3.0f) g = 0.0f;
    if (fabs(g - rawGrams) > 5.0f) {
      lastActivityMs = millis();
    }
    rawGrams = g;

    if (fabs(rawGrams - stableAnchorGrams) <= 0.5f) {
      if (millis() - stableSinceMs >= 10000UL) {
        settledGrams = rawGrams;
      }
    } else {
      stableAnchorGrams = rawGrams;
      stableSinceMs = millis();
    }
  }

  if (hasAht) {
    sensors_event_t humEvt, tempEvt;
    if (aht.getEvent(&humEvt, &tempEvt)) {
      tempC = tempEvt.temperature;
      humidity = humEvt.relative_humidity;
    }
  }

  scanNfcTag();
}

// ============================================================================
// OLED DISPLAY RENDERER (Blue/Yellow 128x64: Yellow Top 0..15, Blue Below)
// ============================================================================
void renderOled() {
  if (!hasOled) return;

  // Active IDENTIFY mode: wake OLED, flash inverted/normal every 350ms, blink onboard LED
  if (identifyUntilMs > 0) {
    if (millis() < identifyUntilMs) {
      if (oledSleeping) {
        display.ssd1306_command(SSD1306_DISPLAYON);
        oledSleeping = false;
      }
      if (millis() - lastIdentifyBlinkMs >= 350UL) {
        lastIdentifyBlinkMs = millis();
        identifyInverted = !identifyInverted;
        display.invertDisplay(identifyInverted);
        digitalWrite(PIN_LED, identifyInverted ? LOW : HIGH);
      }
      display.clearDisplay();
      display.setTextColor(SSD1306_WHITE);
      display.setTextSize(1);
      display.setCursor(18, 2);
      display.println("*** IDENTIFY ***");
      display.setTextSize(2);
      display.setCursor(0, 22);
      display.println(cfg.displayName);
      display.setTextSize(1);
      display.setCursor(0, 48);
      if (strlen(cfg.printerName) > 0) {
        display.printf("%s S%d (%lus)", cfg.printerName, cfg.bayNum, (identifyUntilMs - millis() + 999UL) / 1000UL);
      } else {
        display.printf("ID:%s (%lus)", cfg.nodeName, (identifyUntilMs - millis() + 999UL) / 1000UL);
      }
      display.display();
      return;
    } else {
      identifyUntilMs = 0;
      identifyInverted = false;
      display.invertDisplay(false);
      digitalWrite(PIN_LED, HIGH); // LED off
      lastActivityMs = millis();
    }
  }

  bool linkLost = isProlongedOutage();
  if (linkLost && !wasProlongedOffline) {
    lastActivityMs = millis(); // Wake OLED when transitioning into a prolonged outage
  }
  wasProlongedOffline = linkLost;

  bool missingTag = isMissingTagAlert();
  if (missingTag && !wasMissingTagAlert) {
    lastActivityMs = millis(); // Wake OLED when a tagless spool is placed on the scale
  }
  wasMissingTagAlert = missingTag;

  // Keep OLED awake while setup portal is active OR during a prolonged server/Wi-Fi outage OR missing RFID tag alert
  if (millis() - lastActivityMs > 60000UL && !setupPortalActive && !linkLost && !missingTag) {
    if (!oledSleeping) {
      display.ssd1306_command(SSD1306_DISPLAYOFF);
      oledSleeping = true;
    }
    return;
  }
  if (oledSleeping) {
    display.ssd1306_command(SSD1306_DISPLAYON);
    oledSleeping = false;
  }

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  if (setupPortalActive) {
    display.setTextSize(1);
    display.setCursor(0, 2);
    display.println("SPOOLCENTRAL SETUP");
    display.setCursor(0, 18);
    display.println("AP: " SETUP_AP_SSID);
    display.println("PW: " SETUP_AP_PASS);
    display.println("IP: 192.168.4.1");
    if (cfg.isHub && strlen(cfg.wifiSsid) > 0) {
      uint8_t clients = WiFi.softAPgetStationNum();
      if (clients > 0) {
        display.printf("Clients: %u (paused)", clients);
      } else {
        unsigned long elapsed = millis() - setupPortalIdleSinceMs;
        unsigned long remSec = (elapsed < SETUP_AP_RETRY_MS) ? ((SETUP_AP_RETRY_MS - elapsed + 999UL) / 1000UL) : 0UL;
        display.printf("Retry WiFi in %lus", remSec);
      }
    }
    display.display();
    return;
  }

  // Header inside top yellow zone (y=0..15)
  display.setTextSize(1);
  char hdrBuf[24];
  if (strlen(cfg.printerName) > 0) {
    snprintf(hdrBuf, sizeof(hdrBuf), "%.10s S%d", cfg.printerName, cfg.bayNum);
  } else {
    snprintf(hdrBuf, sizeof(hdrBuf), "%.14s", cfg.displayName);
  }
  if (linkLost) {
    // High-contrast inverted warning pill in the yellow zone when SpoolCentral/Wi-Fi is unreachable
    display.setCursor(0, 2);
    display.printf("%.11s", hdrBuf);
    const char *badge = (WiFi.status() != WL_CONNECTED) ? "!NO WIFI" : "!OFFLINE";
    display.fillRect(74, 0, 54, 12, SSD1306_WHITE);
    display.setTextColor(SSD1306_BLACK);
    display.setCursor(77, 2);
    display.print(badge);
    display.setTextColor(SSD1306_WHITE);
  } else if (missingTag) {
    // High-contrast inverted pill when a spool is loaded without a readable RFID tag
    display.setCursor(0, 2);
    display.printf("%.11s", hdrBuf);
    display.fillRect(76, 0, 52, 12, SSD1306_WHITE);
    display.setTextColor(SSD1306_BLACK);
    display.setCursor(80, 2);
    display.print("!NO TAG");
    display.setTextColor(SSD1306_WHITE);
  } else {
    display.setCursor(0, 2);
    display.printf("%s %s", hdrBuf, cfg.isHub ? "[H]" : "[N]");
  }

  // Weight & RH%/Temp strictly below yellow split (y >= 18)
  // Shows net filament remaining + % bar when server identifies the spool; falls back to gross weight otherwise
  display.setTextSize(2);
  display.setCursor(0, 18);
  if (hasServerNet && !linkLost) {
    display.printf("%.0fg", serverNetG);
  } else {
    display.printf("%.0fg", settledGrams);
  }

  display.setTextSize(1);
  display.setCursor(74, 18);
  if (serverDesiccantAlert) {
    display.printf("!RH:%2.0f%%", humidity);
  } else {
    display.printf("RH:%2.0f%%", humidity);
  }
  display.setCursor(74, 29);
  if (cfg.useFahrenheit) {
    display.printf("T :%2.1fF", (tempC * 9.0f / 5.0f) + 32.0f);
  } else {
    display.printf("T :%2.1fC", tempC);
  }

  // Progress bar when net filament % is known, or clean divider line otherwise
  if (hasServerNet && !linkLost) {
    display.drawRect(0, 39, 128, 5, SSD1306_WHITE);
    int fillW = constrain((int)round((serverPct / 100.0f) * 124.0f), 0, 124);
    if (fillW > 0) display.fillRect(2, 41, fillW, 1, SSD1306_WHITE);
  } else {
    display.drawLine(0, 42, 128, 42, SSD1306_WHITE);
  }

  // Footer alternates Spool/Live, IP + FW version, and (if outdated) Update Available every 4s
  display.setCursor(0, 48);
  uint8_t footerPages = (fwUpdateAvailable && !linkLost && !missingTag) ? 3 : 2;
  uint8_t footerPage = (uint8_t)((millis() / 4000UL) % footerPages);
  bool showNetPage = (footerPage == 1);
  if (linkLost && showNetPage) {
    if (WiFi.status() != WL_CONNECTED) {
      display.print("! WIFI DISCONNECTED");
    } else if (lastHttpCode >= 400) {
      display.printf("! SERVER HTTP %d", lastHttpCode);
    } else {
      display.print("! SERVER UNREACHABLE");
    }
  } else if (missingTag && showNetPage) {
    display.print("! NO TAG - IDENTIFY");
  } else if (footerPage == 2 && fwUpdateAvailable) {
    // Highlighted inverted pill so outdated nodes visibly flag available firmware
    display.fillRect(0, 46, 128, 12, SSD1306_WHITE);
    display.setTextColor(SSD1306_BLACK);
    display.setCursor(4, 48);
    if (strlen(latestFwVersion) > 0) {
      display.printf("UPDATE AVAIL: v%.8s", latestFwVersion);
    } else {
      display.print("! UPDATE AVAILABLE");
    }
    display.setTextColor(SSD1306_WHITE);
  } else if (showNetPage) {
    display.setTextWrap(false);
    if (cfg.isHub && WiFi.status() == WL_CONNECTED) {
      display.print(WiFi.localIP().toString());
    } else {
      display.printf("CH:%d %s", cfg.wifiChannel, cfg.isHub ? "NO-WIFI" : "ESPNOW");
    }
    // Right-aligned firmware version in bottom-right corner (e.g. "v8.5")
    char fwTag[12];
    snprintf(fwTag, sizeof(fwTag), "v%s", FW_VERSION);
    int fwX = 128 - ((int)strlen(fwTag) * 6);
    if (fwX < 92) fwX = 92;
    display.setCursor(fwX, 48);
    display.print(fwTag);
    display.setTextWrap(true);
  } else if (hasServerNet && strlen(serverSpoolLabel) > 0 && !linkLost) {
    display.printf("%.14s %3.0f%%", serverSpoolLabel, serverPct);
  } else {
    display.printf("Live:%.0fg ID:%s", rawGrams, currentUid);
  }
  display.display();
}

// ============================================================================
// WEB UI, CAPTIVE SETUP PORTAL & CALIBRATION ENDPOINTS
// ============================================================================
String htmlEscape(const char *s) {
  String out;
  if (!s) return out;
  for (size_t i = 0; s[i]; i++) {
    switch (s[i]) {
      case '&':  out += "&amp;"; break;
      case '<':  out += "&lt;"; break;
      case '>':  out += "&gt;"; break;
      case '"':  out += "&quot;"; break;
      case '\'': out += "&#39;"; break;
      default:   out += s[i]; break;
    }
  }
  return out;
}

void scanWifiNetworks() {
  scannedNets.clear();
  int n = WiFi.scanNetworks(false, false);
  if (n <= 0) {
    WiFi.scanDelete();
    return;
  }
  for (int i = 0; i < n; i++) {
    String s = WiFi.SSID(i);
    s.trim();
    if (s.length() == 0) continue; // Skip hidden/blank SSIDs (supported via Manual option)
    int32_t rssi = WiFi.RSSI(i);
    bool enc = (WiFi.encryptionType(i) != WIFI_AUTH_OPEN);
    bool dup = false;
    for (auto &existing : scannedNets) {
      if (strcmp(existing.ssid, s.c_str()) == 0) {
        if (rssi > existing.rssi) existing.rssi = rssi;
        dup = true;
        break;
      }
    }
    if (!dup && scannedNets.size() < 20) {
      ScannedNet net = {};
      strlcpy(net.ssid, s.c_str(), sizeof(net.ssid));
      net.rssi = rssi;
      net.encrypted = enc;
      scannedNets.push_back(net);
    }
  }
  WiFi.scanDelete();
  // Sort strongest signal first
  for (size_t i = 0; i < scannedNets.size(); i++) {
    for (size_t j = i + 1; j < scannedNets.size(); j++) {
      if (scannedNets[j].rssi > scannedNets[i].rssi) {
        ScannedNet tmp = scannedNets[i];
        scannedNets[i] = scannedNets[j];
        scannedNets[j] = tmp;
      }
    }
  }
  Serial.printf("[WIFI] Scan found %u unique 2.4GHz network(s)\n", (unsigned int)scannedNets.size());
}

void handleScan() {
  if (setupPortalActive) {
    // Enable AP+STA briefly to scan without dropping connected setup client
    WiFi.mode(WIFI_AP_STA);
    delay(100);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
  }
  scanWifiNetworks();
  JsonDocument doc;
  JsonArray arr = doc.to<JsonArray>();
  for (const auto &net : scannedNets) {
    JsonObject o = arr.add<JsonObject>();
    o["ssid"] = net.ssid;
    o["rssi"] = net.rssi;
    o["enc"]  = net.encrypted;
  }
  String json;
  serializeJson(doc, json);
  server.send(200, "application/json", json);
}

void handleRoot() {
  bool curSsidInList = false;
  for (const auto &net : scannedNets) {
    if (strlen(cfg.wifiSsid) > 0 && strcmp(net.ssid, cfg.wifiSsid) == 0) {
      curSsidInList = true;
      break;
    }
  }
  bool startManual = (scannedNets.empty() || (strlen(cfg.wifiSsid) > 0 && !curSsidInList));

  String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                "<style>body{font-family:sans-serif;max-width:520px;margin:20px auto;padding:0 12px;background:#111;color:#eee}"
                "input,select,button{width:100%;padding:8px;margin:6px 0;box-sizing:border-box}"
                ".card{background:#1e1e1e;padding:12px;border-radius:8px;margin-bottom:14px}"
                ".row{display:flex;gap:8px;align-items:center}.row select{flex:1}.row button{width:auto;white-space:nowrap}</style></head><body>";
  html += "<h2>SpoolCentral Node (" + htmlEscape(cfg.displayName) + ")</h2>";
  float dispTemp = cfg.useFahrenheit ? ((tempC * 9.0f / 5.0f) + 32.0f) : tempC;
  const char *unitLbl = cfg.useFahrenheit ? " F" : " C";
  html += "<div class='card'><b>Live:</b> " + String(rawGrams, 1) + " g | <b>Settled:</b> " + String(settledGrams, 1) +
          " g<br><b>RH:</b> " + String(humidity, 1) + "% | <b>Temp:</b> " + String(dispTemp, 1) +
          String(unitLbl) + "<br><b>RFID Reader:</b> " + String(rfidReaderName()) +
          (currentTagProtocol[0] ? (" (" + String(currentTagProtocol) + ")") : String("")) +
          "<br><b>NFC UID:</b> " + String(currentUid) + " (" + htmlEscape(currentMeta) + ")";
  if (cfg.isHub && !setupPortalActive) {
    String syncAge = lastSyncAttemptMs > 0 ? (" (" + String((millis() - lastSyncAttemptMs) / 1000UL) + "s ago)") : "";
    html += "<br><b>Wi-Fi IP:</b> " + WiFi.localIP().toString() + " (Ch " + String(WiFi.channel()) + ", " + String(WiFi.RSSI()) + " dBm)" +
            "<br><b>Last SpoolCentral POST:</b> " + htmlEscape(lastSyncStatus) + syncAge +
            "<br><a href='/sync'><button>Push Telemetry Now</button></a>";
  }
  html += "<br><a href='/tare'><button>Tare Scale (0g)</button></a></div>";

  html += "<form class='card' method='POST' action='/save'>"
          "<label>Role</label><select name='role'><option value='0'" + String(!cfg.isHub ? " selected" : "") + ">Node (ESP-NOW)</option>"
          "<option value='1'" + String(cfg.isHub ? " selected" : "") + ">Hub Bridge (Wi-Fi + SpoolCentral)</option></select>"
          "<label>Node Name (editable here or in SpoolCentral web UI)</label><input name='node' value='" + htmlEscape(cfg.displayName) + "'>"
          "<label>Printer Name (optional &mdash; or link in SpoolCentral web UI)</label><input name='prn' placeholder='Leave blank to assign in SpoolCentral' value='" + htmlEscape(cfg.printerName) + "'>"
          "<label>Slot / Bay # (optional)</label><input type='number' name='bay' value='" + String(cfg.bayNum) + "'>"
          "<label>ESP-NOW Wi-Fi Channel (1-11)</label><input type='number' name='chan' value='" + String(cfg.wifiChannel) + "'>"
          "<label>Scale Calibration Factor</label><input name='cal' value='" + String(cfg.scaleFactor, 2) + "'>"
          "<label>Wi-Fi Network (Hub Only, 2.4 GHz)</label>"
          "<div class='row'><select id='ssidSel' name='ssid_sel'>";
  for (const auto &net : scannedNets) {
    bool sel = (strlen(cfg.wifiSsid) > 0 && strcmp(net.ssid, cfg.wifiSsid) == 0);
    html += "<option value='" + htmlEscape(net.ssid) + "'" + String(sel ? " selected" : "") + ">" +
            htmlEscape(net.ssid) + " (" + String(net.rssi) + " dBm" + String(net.encrypted ? ", locked" : ", open") + ")</option>";
  }
  html += "<option value='__manual__'" + String(startManual ? " selected" : "") + ">-- Enter SSID manually --</option>"
          "</select><button type='button' id='scanBtn'>&#x21BB; Scan</button></div>"
          "<input id='ssidManual' name='ssid' placeholder='Enter hidden or custom Wi-Fi SSID' value='" + htmlEscape(cfg.wifiSsid) + "'" +
          String(startManual ? "" : " style='display:none'") + ">"
          "<label>Wi-Fi Password</label><input type='password' name='pass' value='" + htmlEscape(cfg.wifiPass) + "'>"
          "<label>Temperature Unit</label><select name='unit'><option value='F'" + String(cfg.useFahrenheit ? " selected" : "") + ">Fahrenheit (&deg;F)</option>"
          "<option value='C'" + String(!cfg.useFahrenheit ? " selected" : "") + ">Celsius (&deg;C)</option></select>"
          "<label>SpoolCentral Telemetry URL</label><input name='sync' value='" + htmlEscape(cfg.spoolCentralUrl) + "'>"
          "<button type='submit'>Save &amp; Reboot</button></form>";

  html += "<script>"
          "const sel=document.getElementById('ssidSel'),man=document.getElementById('ssidManual'),btn=document.getElementById('scanBtn');"
          "function syncSsid(){if(sel.value==='__manual__'){man.style.display='';man.focus();}else{man.style.display='none';man.value=sel.value;}}"
          "sel.addEventListener('change',syncSsid);"
          "btn.addEventListener('click',async()=>{"
          "btn.disabled=true;btn.textContent='Scanning...';"
          "try{const cur=(sel.value==='__manual__'?man.value:sel.value);"
          "const r=await fetch('/scan');const list=await r.json();"
          "sel.innerHTML='';let found=false;"
          "for(const n of list){const o=document.createElement('option');o.value=n.ssid;"
          "o.textContent=n.ssid+' ('+n.rssi+' dBm'+(n.enc?', locked':', open')+')';"
          "if(cur&&n.ssid===cur){o.selected=true;found=true;}sel.appendChild(o);}"
          "const m=document.createElement('option');m.value='__manual__';m.textContent='-- Enter SSID manually --';"
          "if(!found&&(cur||!list.length))m.selected=true;sel.appendChild(m);syncSsid();}"
          "catch(e){alert('Scan failed: '+e.message);}"
          "finally{btn.disabled=false;btn.innerHTML='&#x21BB; Scan';}"
          "});</script>";

  if (cfg.isHub) {
    html += "<div class='card'><h3>Connected Node Fleet (" + String(fleetNodes.size()) + ")</h3>";
    for (auto &n : fleetNodes) {
      html += "<div><b>" + htmlEscape(n.pkt.printerName) + " Bay " + String(n.pkt.bayNum) + " (" + htmlEscape(n.pkt.nodeName) + "):</b> " +
              String(n.pkt.settledGrams, 1) + "g | " + String(n.pkt.humidity, 0) + "% RH | UID:" + String(n.pkt.nfcUid) + "</div>";
    }
    html += "</div>";
  }
  html += "</body></html>";
  server.send(200, "text/html", html);
}

void handleSave() {
  if (server.hasArg("role")) cfg.isHub = (server.arg("role") == "1");
  if (server.hasArg("node") || server.hasArg("node_id")) {
    String v = server.hasArg("node") ? server.arg("node") : server.arg("node_id");
    v.trim();
    if (v.length() > 0) {
      strlcpy(cfg.nodeName, v.c_str(), sizeof(cfg.nodeName));
      strlcpy(cfg.displayName, v.c_str(), sizeof(cfg.displayName));
    }
  }
  if (server.hasArg("prn"))  { String v = server.arg("prn"); v.trim(); strlcpy(cfg.printerName, v.c_str(), sizeof(cfg.printerName)); }
  if (server.hasArg("bay"))  cfg.bayNum = server.arg("bay").toInt();
  if (server.hasArg("chan")) cfg.wifiChannel = constrain(server.arg("chan").toInt(), 1, 11);
  if (server.hasArg("cal"))  cfg.scaleFactor = server.arg("cal").toFloat();
  String chosenSsid = "";
  if (server.hasArg("ssid_sel") && server.arg("ssid_sel") != "__manual__") {
    chosenSsid = server.arg("ssid_sel");
  } else if (server.hasArg("ssid")) {
    chosenSsid = server.arg("ssid");
  }
  chosenSsid.trim();
  if (server.hasArg("ssid_sel") || server.hasArg("ssid")) {
    strlcpy(cfg.wifiSsid, chosenSsid.c_str(), sizeof(cfg.wifiSsid));
  }
  if (server.hasArg("pass")) strlcpy(cfg.wifiPass, server.arg("pass").c_str(), sizeof(cfg.wifiPass));
  if (server.hasArg("unit")) cfg.useFahrenheit = (server.arg("unit") != "C");
  if (server.hasArg("sync")) { String v = server.arg("sync"); v.trim(); strlcpy(cfg.spoolCentralUrl, v.c_str(), sizeof(cfg.spoolCentralUrl)); }
  saveConfig();
  NET_LOG("Config saved -> role=%s ssid='%s' url='%s'", cfg.isHub ? "HUB" : "NODE", cfg.wifiSsid, cfg.spoolCentralUrl);
  server.send(200, "text/plain", "Saved. Rebooting...");
  delay(600);
  ESP.restart();
}

void handleTare() {
  performTare();
  server.sendHeader("Location", "/");
  server.send(302, "text/plain", "");
}

void handleIdentifyHttp() {
  uint8_t sec = server.hasArg("sec") ? constrain(server.arg("sec").toInt(), 1, 60) : 10;
  String targetNode = server.hasArg("node") ? server.arg("node") : (server.hasArg("node_id") ? server.arg("node_id") : "");
  targetNode.trim();
  if (targetNode.length() == 0 || targetNode.equalsIgnoreCase(cfg.nodeName)) {
    triggerIdentify(sec);
    server.send(200, "application/json", "{\"ok\":true,\"target\":\"self\"}");
    return;
  }
  for (auto &n : fleetNodes) {
    if (targetNode.equalsIgnoreCase(n.pkt.nodeName)) {
      sendNodeCommand(n.pkt.mac, 1, sec);
      server.send(200, "application/json", "{\"ok\":true,\"target\":\"node\"}");
      return;
    }
  }
  triggerIdentify(sec);
  server.send(200, "application/json", "{\"ok\":true,\"target\":\"fallback_self\"}");
}

void handleRemoteTareHttp() {
  String targetNode = server.hasArg("node") ? server.arg("node") : (server.hasArg("node_id") ? server.arg("node_id") : "");
  targetNode.trim();
  if (targetNode.length() == 0 || targetNode.equalsIgnoreCase(cfg.nodeName)) {
    performTare();
    server.send(200, "application/json", "{\"ok\":true,\"target\":\"self\"}");
    return;
  }
  for (auto &n : fleetNodes) {
    if (targetNode.equalsIgnoreCase(n.pkt.nodeName)) {
      sendNodeCommand(n.pkt.mac, 2, 0);
      server.send(200, "application/json", "{\"ok\":true,\"target\":\"node\"}");
      return;
    }
  }
  server.send(404, "application/json", "{\"error\":\"node not in fleet\"}");
}

// 2-Point Guided Scale Calibration: after taring empty scale, place known_g weight and call /calibrate?known_g=500
void handleCalibrateHttp() {
  float knownG = server.hasArg("known_g") ? server.arg("known_g").toFloat() : 0.0f;
  if (knownG < 20.0f || knownG > 5000.0f) {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"known_g must be between 20 and 5000\"}");
    return;
  }
  double rawVal = scale.get_value(10);
  float newFactor = (float)(rawVal / (double)knownG);
  if (!isfinite(newFactor) || fabs(newFactor) < 10.0f) {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"No weight detected on load cell. Place known weight on scale first.\"}");
    return;
  }
  cfg.scaleFactor = newFactor;
  scale.set_scale(cfg.scaleFactor);
  saveConfig();
  float measured = scale.get_units(5);
  rawGrams = settledGrams = stableAnchorGrams = measured;
  lastActivityMs = millis();
  if (cfg.isHub) lastSyncMs = 0;
  char resp[128];
  snprintf(resp, sizeof(resp), "{\"ok\":true,\"scale_factor\":%.4f,\"measured_g\":%.1f}", cfg.scaleFactor, measured);
  NET_LOG("Scale calibrated with %.1fg -> factor=%.4f (measured=%.1fg)", knownG, cfg.scaleFactor, measured);
  server.send(200, "application/json", resp);
}

void renderBootWifiOled(uint8_t attempt, uint8_t maxAttempts, unsigned long secElapsed) {
  if (!hasOled) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 2);
  display.println("CONNECTING WIFI...");
  display.setCursor(0, 20);
  display.printf("SSID: %.15s\n", cfg.wifiSsid);
  display.printf("Try %u/%u (%lus / %lus)\n", attempt, maxAttempts, secElapsed, WIFI_BOOT_ATTEMPT_MS / 1000UL);
  display.printf("Node: %.16s", cfg.displayName);
  display.display();
}

void startSetupPortal(const char *reason, bool isFallback) {
  setupPortalActive = true;
  setupPortalStartedMs = millis();
  setupPortalIdleSinceMs = setupPortalStartedMs;
  setupPortalWasFallback = isFallback;
  // Scan nearby 2.4GHz Wi-Fi networks in STA mode BEFORE starting AP so the dropdown is pre-populated
  WiFi.disconnect(false, false);
  WiFi.mode(WIFI_STA);
  delay(100);
  scanWifiNetworks();
  WiFi.mode(WIFI_AP);
  WiFi.softAP(SETUP_AP_SSID, SETUP_AP_PASS);
  delay(100);
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  dnsServer.start(53, "*", WiFi.softAPIP());
  server.onNotFound(handleRoot);
  server.begin();
  Serial.printf("[BOOT] Setup portal active (reason=%s, auto_retry=%s, nets=%u) -> AP:%s IP:%s\n",
                reason,
                (cfg.isHub && strlen(cfg.wifiSsid) > 0) ? "2m_idle" : "off",
                (unsigned int)scannedNets.size(),
                SETUP_AP_SSID,
                WiFi.softAPIP().toString().c_str());
}

// ============================================================================
// HUB -> SPOOLCENTRAL LOCAL HTTP POST (Single-Packet + Explicit Socket Cleanup)
// ============================================================================
const char *httpErrLabel(int code) {
  switch (code) {
    case -1:   return "connect failed/timeout";
    case -2:   return "socket write failed";
    case -11:  return "read timeout";
    case -100: return "invalid http:// URL";
    default:   return "transport error";
  }
}

bool parseHttpUrl(const char *url, String &host, uint16_t &port, String &path) {
  String u(url);
  u.trim();
  if (!u.startsWith("http://")) return false;
  u.remove(0, 7);
  int slashIdx = u.indexOf('/');
  String hostPort = (slashIdx >= 0) ? u.substring(0, slashIdx) : u;
  path = (slashIdx >= 0) ? u.substring(slashIdx) : "/";
  int colonIdx = hostPort.indexOf(':');
  if (colonIdx >= 0) {
    host = hostPort.substring(0, colonIdx);
    port = (uint16_t)hostPort.substring(colonIdx + 1).toInt();
    if (port == 0) port = 80;
  } else {
    host = hostPort;
    port = 80;
  }
  return host.length() > 0;
}

// Sends HTTP headers + JSON body in ONE atomic TCP write with TCP_NODELAY and
// Connection: close, and always calls telemetryClient.stop() on every exit path
// so no LwIP sockets or half-open connections ever leak.
int postJsonSinglePacket(const char *url, const String &payload, String &respBody, uint32_t connectMs, uint32_t readMs) {
  respBody = "";
  String host, path;
  uint16_t port = 80;
  if (!parseHttpUrl(url, host, port, path)) return -100;

  // Always release any lingering socket before opening a new connection
  telemetryClient.stop();

  if (!telemetryClient.connect(host.c_str(), port, (int32_t)connectMs)) {
    telemetryClient.stop();
    return -1;
  }
  telemetryClient.setNoDelay(true);
  telemetryClient.setTimeout(3); // seconds per socket read

  // Combine headers + body into a single buffer -> eliminates 2-packet Nagle / Delayed-ACK stalls
  String req;
  req.reserve(payload.length() + 192);
  req += "POST ";
  req += path;
  req += " HTTP/1.1\r\nHost: ";
  req += host;
  if (port != 80) { req += ":"; req += String(port); }
  req += "\r\nUser-Agent: SpoolCentralNode/" FW_VERSION;
  req += "\r\nContent-Type: application/json\r\nContent-Length: ";
  req += String(payload.length());
  req += "\r\nConnection: close\r\n\r\n";
  req += payload;

  const uint8_t *buf = (const uint8_t *)req.c_str();
  size_t total = req.length();
  size_t sent = 0;
  unsigned long writeStart = millis();
  while (sent < total) {
    size_t n = telemetryClient.write(buf + sent, total - sent);
    if (n == 0) {
      if (!telemetryClient.connected() || (millis() - writeStart) > connectMs) {
        telemetryClient.stop();
        return -2;
      }
      delay(2);
    } else {
      sent += n;
    }
  }

  unsigned long readStart = millis();
  while (!telemetryClient.available()) {
    if (!telemetryClient.connected() || (millis() - readStart) > readMs) {
      telemetryClient.stop();
      return -11;
    }
    delay(2);
  }

  String statusLine = telemetryClient.readStringUntil('\n');
  statusLine.trim();
  int sp1 = statusLine.indexOf(' ');
  if (sp1 < 0) {
    telemetryClient.stop();
    return -11;
  }
  int httpCode = statusLine.substring(sp1 + 1).toInt();
  if (httpCode <= 0) {
    telemetryClient.stop();
    return -11;
  }

  int contentLength = -1;
  bool isChunked = false;
  while ((millis() - readStart) <= readMs) {
    if (!telemetryClient.available()) {
      if (!telemetryClient.connected()) break;
      delay(2);
      continue;
    }
    String hdr = telemetryClient.readStringUntil('\n');
    hdr.trim();
    if (hdr.length() == 0) break;
    String lower = hdr;
    lower.toLowerCase();
    if (lower.startsWith("content-length:")) {
      contentLength = hdr.substring(15).toInt();
    } else if (lower.startsWith("transfer-encoding:") && lower.indexOf("chunked") >= 0) {
      isChunked = true;
    }
  }

  const size_t MAX_RESP = 4096;
  if (contentLength > 0) {
    size_t cap = ((size_t)contentLength < MAX_RESP) ? (size_t)contentLength : MAX_RESP;
    respBody.reserve(cap);
  }
  char chunkBuf[257];
  while ((millis() - readStart) <= readMs) {
    int avail = telemetryClient.available();
    if (avail > 0) {
      size_t toRead = ((size_t)avail < 256) ? (size_t)avail : 256;
      if (contentLength >= 0) {
        size_t rem = (respBody.length() < (size_t)contentLength) ? ((size_t)contentLength - respBody.length()) : 0;
        if (rem == 0) break;
        if (toRead > rem) toRead = rem;
      }
      int n = telemetryClient.read((uint8_t *)chunkBuf, toRead);
      if (n > 0) {
        size_t space = (respBody.length() < MAX_RESP) ? (MAX_RESP - respBody.length()) : 0;
        size_t take = ((size_t)n < space) ? (size_t)n : space;
        if (take > 0) {
          chunkBuf[take] = '\0';
          respBody += chunkBuf;
        }
        if (contentLength >= 0 && respBody.length() >= (size_t)contentLength) break;
      }
    } else if (!telemetryClient.connected()) {
      break;
    } else {
      delay(2);
    }
  }

  // Explicitly release TCP socket and LwIP PCB on every request
  telemetryClient.stop();

  if (isChunked && respBody.length() > 0) {
    int jsonStart = respBody.indexOf('{');
    int jsonEnd = respBody.lastIndexOf('}');
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      respBody = respBody.substring(jsonStart, jsonEnd + 1);
    }
  }
  return httpCode;
}

void pushFleetToSpoolCentral() {
  if (!cfg.isHub) {
    NET_LOG("Skip HTTP POST: role is NODE");
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    wifiPsApplied = false;
    unsigned long now = millis();
    if (wifiDownSinceMs == 0) wifiDownSinceMs = now;
    strlcpy(lastSyncStatus, "ERR: Wi-Fi disconnected", sizeof(lastSyncStatus));
    NET_LOG("Skip HTTP POST: Wi-Fi not connected (status=%d, down=%lus)", WiFi.status(), (now - wifiDownSinceMs) / 1000UL);
    // Let ESP-IDF's built-in autoReconnect handle brief drops (<30s) without clashing
    // ("sta is connecting, return error"). Only force a clean reset if stuck >=30s.
    if ((now - wifiDownSinceMs) >= 30000UL && (now - lastWifiReconnectMs) >= 30000UL) {
      lastWifiReconnectMs = now;
      NET_LOG("Wi-Fi stuck disconnected >=30s -> clean disconnect & re-begin");
      WiFi.disconnect(false, false);
      delay(200);
      WiFi.begin(cfg.wifiSsid, cfg.wifiPass);
      delay(100);
      WiFi.setTxPower(WIFI_POWER_8_5dBm);
    }
    return;
  }
  wifiDownSinceMs = 0;
  if (!wifiPsApplied) {
    WiFi.setSleep(false);
    esp_wifi_set_ps(WIFI_PS_NONE);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    wifiPsApplied = true;
  }
  if (strlen(cfg.spoolCentralUrl) < 10) {
    badTelemetryUrl = true;
    serverUnreachable = true;
    strlcpy(lastSyncStatus, "ERR: Telemetry URL not set", sizeof(lastSyncStatus));
    NET_LOG("Skip HTTP POST: spoolCentralUrl too short ('%s')", cfg.spoolCentralUrl);
    return;
  }

  JsonDocument doc;
  JsonArray arr = doc["nodes"].to<JsonArray>();

  JsonObject selfObj = arr.add<JsonObject>();
  selfObj["node_id"]      = cfg.nodeName;
  selfObj["role"]         = cfg.isHub ? "hub" : "node";
  selfObj["printer"]      = cfg.printerName;
  selfObj["bay"]          = cfg.bayNum;
  selfObj["mac"]          = WiFi.macAddress();
  selfObj["ip"]           = WiFi.localIP().toString();
  selfObj["rssi"]         = WiFi.RSSI();
  selfObj["fw"]           = FW_VERSION;
  selfObj["raw_g"]        = round(rawGrams * 10.0) / 10.0;
  selfObj["settled_g"]    = round(settledGrams * 10.0) / 10.0;
  selfObj["humidity"]     = round(humidity * 10.0) / 10.0;
  selfObj["temp_c"]       = round(tempC * 10.0) / 10.0;
  selfObj["nfc_uid"]      = currentUid;
  selfObj["spool_meta"]   = currentMeta;
  selfObj["rfid_reader"]  = rfidReaderName();
  selfObj["tag_protocol"] = currentTagProtocol;
  if (currentOpenPrintTagHex[0] != '\0') {
    selfObj["openprinttag_hex"] = currentOpenPrintTagHex;
  }

  for (auto &n : fleetNodes) {
    if (millis() - n.lastSeenMs > 60000UL) continue;
    char nodeMacStr[18];
    formatMacStr(n.pkt.mac, nodeMacStr, sizeof(nodeMacStr));
    JsonObject obj = arr.add<JsonObject>();
    obj["node_id"]    = n.pkt.nodeName;
    obj["role"]       = "node";
    obj["printer"]    = n.pkt.printerName;
    obj["bay"]        = n.pkt.bayNum;
    obj["mac"]        = nodeMacStr;
    obj["fw"]         = FW_VERSION;
    obj["raw_g"]      = round(n.pkt.rawGrams * 10.0) / 10.0;
    obj["settled_g"]  = round(n.pkt.settledGrams * 10.0) / 10.0;
    obj["humidity"]   = round(n.pkt.humidity * 10.0) / 10.0;
    obj["temp_c"]     = round(n.pkt.tempC * 10.0) / 10.0;
    obj["nfc_uid"]    = n.pkt.nfcUid;
    obj["spool_meta"] = n.pkt.spoolMeta;
  }

  String payload;
  serializeJson(doc, payload);

  lastSyncAttemptMs = millis();
  NET_LOG("POST %s (bytes=%u)", cfg.spoolCentralUrl, (unsigned int)payload.length());

  String respBody = "";
  lastHttpCode = -1;
  unsigned long tPostStart = millis();
  for (int attempt = 0; attempt < 2; attempt++) {
    lastHttpCode = postJsonSinglePacket(cfg.spoolCentralUrl, payload, respBody, 5000, 6000);
    if (lastHttpCode == -100) {
      badTelemetryUrl = true;
      serverUnreachable = true;
      strlcpy(lastSyncStatus, "Bad URL (must start with http://)", sizeof(lastSyncStatus));
      NET_LOG("%s", lastSyncStatus);
      return;
    }
    badTelemetryUrl = false;
    if (lastHttpCode > 0) break;
    NET_LOG("Attempt %d failed: ERR %d (%s)", attempt + 1, lastHttpCode, httpErrLabel(lastHttpCode));
    if (attempt == 0) delay(300);
  }

  if (lastHttpCode >= 200 && lastHttpCode < 300) {
    consecutiveSyncFailures = 0;
    serverUnreachable = false;
    lastSyncOkMs = millis();
    snprintf(lastSyncStatus, sizeof(lastSyncStatus), "HTTP %d (%lums)", lastHttpCode, millis() - tPostStart);
    NET_LOG("Response: %s (%u bytes)", lastSyncStatus, (unsigned int)respBody.length());

    // Parse server -> node commands (identify, tare_now, temp_unit, desiccant_alert, low_filament_alert)
    if (respBody.length() > 2) {
      JsonDocument respDoc;
      if (deserializeJson(respDoc, respBody) == DeserializationError::Ok) {
        const char *srvUnit = respDoc["temp_unit"] | (const char *)nullptr;
        bool globalCfgChanged = false;
        if (srvUnit && (srvUnit[0] == 'F' || srvUnit[0] == 'C')) {
          bool wantF = (srvUnit[0] == 'F');
          if (wantF != cfg.useFahrenheit) {
            cfg.useFahrenheit = wantF;
            globalCfgChanged = true;
          }
        }
        if (respDoc["rfid_enabled"].is<bool>()) {
          bool wantRfid = respDoc["rfid_enabled"].as<bool>();
          if (wantRfid != cfg.rfidEnabled) {
            cfg.rfidEnabled = wantRfid;
            globalCfgChanged = true;
            NET_LOG("RFID scanning %s via SpoolCentral Settings", cfg.rfidEnabled ? "ENABLED" : "DISABLED");
          }
        }
        if (globalCfgChanged) saveConfig();
        auto applyNodeResp = [&](JsonObject item, const char *nid) {
          bool isSelf = (!nid || strcasecmp(nid, cfg.nodeName) == 0);
          bool doId = item["identify"] | false;
          uint8_t idSec = item["identify_seconds"] | 10;
          bool doTare = item["tare_now"] | false;
          if (isSelf) {
            serverDesiccantAlert = item["desiccant_alert"] | false;
            serverLowFilamentAlert = item["low_filament_alert"] | false;
            serverSpoolIdentified = item["spool_identified"] | false;
            if (serverSpoolIdentified && !item["net_filament_grams"].isNull()) {
              hasServerNet = true;
              serverNetG = item["net_filament_grams"].as<float>();
              serverPct = item["remaining_percentage"] | 0.0f;
              const char *lbl = item["spool_label"] | "";
              strlcpy(serverSpoolLabel, lbl, sizeof(serverSpoolLabel));
            } else {
              hasServerNet = false;
              serverSpoolLabel[0] = '\0';
            }
            // Sync friendly name & linked printer/slot from SpoolCentral web UI back to OLED
            bool cfgChanged = false;
            const char *srvBayName = item["bay_name"] | (const char *)nullptr;
            if (srvBayName && strlen(srvBayName) > 0 && strcmp(srvBayName, cfg.displayName) != 0) {
              strlcpy(cfg.displayName, srvBayName, sizeof(cfg.displayName));
              cfgChanged = true;
            }
            if (item["linked_printer_name"].is<const char *>()) {
              const char *srvPrn = item["linked_printer_name"] | "";
              uint8_t srvSlot = item["linked_slot_number"] | cfg.bayNum;
              if (strcmp(srvPrn, cfg.printerName) != 0 || srvSlot != cfg.bayNum) {
                strlcpy(cfg.printerName, srvPrn, sizeof(cfg.printerName));
                cfg.bayNum = srvSlot;
                cfgChanged = true;
              }
            }
            if (cfgChanged) saveConfig();
            if (doId) triggerIdentify(idSec);
            if (doTare) pendingRemoteTare = true;
            bool doOta = item["ota_update"] | false;
            const char *otaVer = item["ota_version"] | "";
            const char *otaUrl = item["ota_url"] | "/ota/firmware.bin";
            bool srvFwAvail = item["fw_update_available"] | false;
            const char *srvLatestFw = item["latest_fw"] | "";
            if (strlen(srvLatestFw) > 0 && strcmp(srvLatestFw, FW_VERSION) == 0) {
              srvFwAvail = false;
            }
            fwUpdateAvailable = srvFwAvail;
            strlcpy(latestFwVersion, srvLatestFw, sizeof(latestFwVersion));
            if (doOta && strlen(otaVer) > 0 && strcmp(otaVer, FW_VERSION) != 0) {
              strlcpy(pendingOtaVersion, otaVer, sizeof(pendingOtaVersion));
              strlcpy(pendingOtaPath, (strlen(otaUrl) > 0) ? otaUrl : "/ota/firmware.bin", sizeof(pendingOtaPath));
              pendingOtaUpdate = true;
              NET_LOG("OTA update queued: v%s -> v%s (%s)", FW_VERSION, pendingOtaVersion, pendingOtaPath);
            }
          } else {
            bool childFwAvail = item["fw_update_available"] | false;
            for (auto &n : fleetNodes) {
              if (strcasecmp(nid, n.pkt.nodeName) == 0) {
                if (doId) sendNodeCommand(n.pkt.mac, 1, idSec);
                if (doTare) sendNodeCommand(n.pkt.mac, 2, 0);
                if (childFwAvail) sendNodeCommand(n.pkt.mac, 3, 1);
                break;
              }
            }
          }
        };
        if (respDoc["nodes"].is<JsonArray>()) {
          for (JsonObject item : respDoc["nodes"].as<JsonArray>()) {
            applyNodeResp(item, item["node_id"] | (const char *)nullptr);
          }
        } else {
          applyNodeResp(respDoc.as<JsonObject>(), cfg.nodeName);
        }
      }
    }
  } else {
    if (consecutiveSyncFailures < 255) consecutiveSyncFailures++;
    serverUnreachable = true;
    if (lastHttpCode > 0) {
      snprintf(lastSyncStatus, sizeof(lastSyncStatus), "HTTP %d (fail %u/%u)", lastHttpCode, consecutiveSyncFailures, OFFLINE_FAIL_THRESHOLD);
    } else {
      snprintf(lastSyncStatus, sizeof(lastSyncStatus), "ERR %d: %s (%u/%u)", lastHttpCode, httpErrLabel(lastHttpCode), consecutiveSyncFailures, OFFLINE_FAIL_THRESHOLD);
    }
    NET_LOG("%s", lastSyncStatus);
  }
}

void renderOtaProgressOled(const char *ver, int pct, const char *statusMsg) {
  if (!hasOled) return;
  if (oledSleeping) {
    display.ssd1306_command(SSD1306_DISPLAYON);
    oledSleeping = false;
  }
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 2);
  display.printf("OTA UPDATE v%.10s", ver);
  display.setCursor(0, 22);
  display.print(statusMsg);
  if (pct >= 0) {
    display.drawRect(0, 38, 128, 10, SSD1306_WHITE);
    int w = constrain((pct * 124) / 100, 0, 124);
    if (w > 0) display.fillRect(2, 40, w, 6, SSD1306_WHITE);
    display.setCursor(52, 52);
    display.printf("%d%%", pct);
  }
  display.display();
}

// Pulls compiled firmware.bin over local LAN HTTP from SpoolCentral /ota and flashes OTA partition
void performHttpOtaUpdate() {
  pendingOtaUpdate = false;
  if (!cfg.isHub || WiFi.status() != WL_CONNECTED) return;
  if (lastOtaAttemptMs > 0 && (millis() - lastOtaAttemptMs) < 120000UL) return;
  lastOtaAttemptMs = millis();

  String host, dummyPath;
  uint16_t port = 80;
  if (!parseHttpUrl(cfg.spoolCentralUrl, host, port, dummyPath)) {
    Serial.println("[OTA] Invalid SpoolCentral URL; cannot derive OTA host");
    return;
  }

  Serial.printf("[OTA] Pulling http://%s:%u%s (target v%s)...\n", host.c_str(), port, pendingOtaPath, pendingOtaVersion);
  renderOtaProgressOled(pendingOtaVersion, 0, "Connecting...");

  telemetryClient.stop();
  if (!telemetryClient.connect(host.c_str(), port, 8000)) {
    Serial.println("[OTA] Failed to connect to SpoolCentral server");
    renderOtaProgressOled(pendingOtaVersion, -1, "Connect failed");
    delay(1500);
    return;
  }
  telemetryClient.setNoDelay(true);
  telemetryClient.setTimeout(10);

  String req = "GET ";
  req += pendingOtaPath;
  req += " HTTP/1.1\r\nHost: ";
  req += host;
  if (port != 80) { req += ":"; req += String(port); }
  req += "\r\nUser-Agent: SpoolCentralNode/" FW_VERSION;
  req += "\r\nConnection: close\r\n\r\n";
  telemetryClient.print(req);

  unsigned long t0 = millis();
  while (!telemetryClient.available()) {
    if (!telemetryClient.connected() || (millis() - t0) > 10000UL) {
      Serial.println("[OTA] Timed out waiting for HTTP headers");
      telemetryClient.stop();
      return;
    }
    delay(5);
  }

  String statusLine = telemetryClient.readStringUntil('\n');
  statusLine.trim();
  int sp1 = statusLine.indexOf(' ');
  int code = (sp1 > 0) ? statusLine.substring(sp1 + 1).toInt() : 0;
  if (code != 200) {
    Serial.printf("[OTA] Server returned HTTP %d (expected 200)\n", code);
    telemetryClient.stop();
    return;
  }

  size_t contentLen = 0;
  char expectedMd5[33] = "";
  while (telemetryClient.connected() && (millis() - t0) < 15000UL) {
    String hdr = telemetryClient.readStringUntil('\n');
    hdr.trim();
    if (hdr.length() == 0) break;
    String low = hdr;
    low.toLowerCase();
    if (low.startsWith("content-length:")) {
      contentLen = (size_t)hdr.substring(15).toInt();
    } else if (low.startsWith("x-md5:")) {
      String m = hdr.substring(6);
      m.trim();
      if (m.length() == 32) strlcpy(expectedMd5, m.c_str(), sizeof(expectedMd5));
    }
  }

  if (contentLen < 10000) {
    Serial.printf("[OTA] Aborted: firmware binary too small (%u bytes)\n", (unsigned int)contentLen);
    telemetryClient.stop();
    return;
  }

  if (!Update.begin(contentLen, U_FLASH)) {
    Serial.printf("[OTA] Update.begin(%u) failed: %s\n", (unsigned int)contentLen, Update.errorString());
    telemetryClient.stop();
    return;
  }
  if (strlen(expectedMd5) == 32) {
    Update.setMD5(expectedMd5);
  }

  uint8_t buf[1024];
  size_t written = 0;
  int lastPct = -1;
  unsigned long lastByteMs = millis();
  while (written < contentLen) {
    int avail = telemetryClient.available();
    if (avail > 0) {
      size_t toRead = ((size_t)avail < sizeof(buf)) ? (size_t)avail : sizeof(buf);
      size_t rem = contentLen - written;
      if (toRead > rem) toRead = rem;
      int n = telemetryClient.read(buf, toRead);
      if (n > 0) {
        size_t w = Update.write(buf, (size_t)n);
        if (w != (size_t)n) {
          Serial.printf("[OTA] Flash write error: %s\n", Update.errorString());
          Update.abort();
          telemetryClient.stop();
          return;
        }
        written += w;
        lastByteMs = millis();
        int pct = (int)((written * 100UL) / contentLen);
        if (pct >= lastPct + 5 || pct == 100) {
          lastPct = pct;
          renderOtaProgressOled(pendingOtaVersion, pct, "Flashing...");
        }
      }
    } else if (!telemetryClient.connected() || (millis() - lastByteMs) > 15000UL) {
      Serial.printf("[OTA] Download stalled at %u/%u bytes\n", (unsigned int)written, (unsigned int)contentLen);
      Update.abort();
      telemetryClient.stop();
      return;
    } else {
      delay(2);
    }
  }
  telemetryClient.stop();

  if (Update.end(true)) {
    Serial.printf("[OTA] Success! Flashed %u bytes -> rebooting into v%s...\n", (unsigned int)written, pendingOtaVersion);
    renderOtaProgressOled(pendingOtaVersion, 100, "Done! Rebooting...");
    delay(600);
    ESP.restart();
  } else {
    Serial.printf("[OTA] Finalize/MD5 verify failed: %s\n", Update.errorString());
    renderOtaProgressOled(pendingOtaVersion, -1, "Verify failed!");
    delay(2000);
  }
}

void handleManualSync() {
  pushFleetToSpoolCentral();
  lastSyncMs = millis();
  server.sendHeader("Location", "/");
  server.send(302, "text/plain", "");
}

void handleStatus() {
  float dispTemp = cfg.useFahrenheit ? ((tempC * 9.0f / 5.0f) + 32.0f) : tempC;
  const char *unitLbl = cfg.useFahrenheit ? " F" : " C";
  String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                "<style>body{font-family:sans-serif;max-width:520px;margin:20px auto;padding:0 12px;background:#111;color:#eee}"
                ".card{background:#1e1e1e;padding:12px;border-radius:8px;margin-bottom:14px;line-height:1.6}a{color:#6cf}</style></head><body>"
                "<h2>SpoolCentral Node Status</h2><div class='card'>"
                "<b>Node:</b> " + htmlEscape(cfg.displayName) + " (" + htmlEscape(cfg.nodeName) + ")<br>"
                "<b>Firmware:</b> v" FW_VERSION " | <b>Role:</b> " + String(cfg.isHub ? "HUB" : "NODE") + "<br>"
                "<b>RFID Reader:</b> " + String(rfidReaderName());
  if (activeRfid == RFID_PN5180) {
    html += " (FW " + String(pn5180FwVer[1]) + "." + String(pn5180FwVer[0]) +
            ", Prod " + String(pn5180ProdVer[1]) + "." + String(pn5180ProdVer[0]) + ")";
  }
  html += "<br><b>Tag Protocol:</b> " + String(currentTagProtocol[0] ? currentTagProtocol : "NONE") +
          "<br><b>NFC UID:</b> " + String(currentUid) +
          "<br><b>Live / Settled:</b> " + String(rawGrams, 1) + " g / " + String(settledGrams, 1) + " g"
          "<br><b>RH / Temp:</b> " + String(humidity, 1) + "% / " + String(dispTemp, 1) + String(unitLbl) +
          "<br><b>Wi-Fi IP:</b> " + WiFi.localIP().toString() + " | <b>Last Sync:</b> " + htmlEscape(lastSyncStatus) +
          "</div><a href='/'>&larr; Back to Setup</a></body></html>";
  server.send(200, "text/html", html);
}

// ============================================================================
// SETUP & MAIN LOOP
// ============================================================================
void setup() {
  Serial.begin(115200);
  delay(400);

  pinMode(PIN_BTN_RST, INPUT_PULLUP);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, HIGH);

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);

  hasOled = display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  hasAht  = aht.begin();
  nfc.begin();
  hasPn532 = (nfc.getFirmwareVersion() != 0);
  if (hasPn532) {
    nfc.SAMConfig();
    activeRfid = RFID_PN532;
  } else if (initPn5180()) {
    activeRfid = RFID_PN5180;
  } else {
    activeRfid = RFID_NONE;
  }

  prefs.begin("drybox", true);
  bool isConfigured = prefs.isKey("pod");
  prefs.end();

  loadConfig();
  Serial.printf("SpoolCentral Node v" FW_VERSION " ready | RFID=%s (send 'd' to toggle net debug, 'status' for diagnostics)\n",
                rfidReaderName());
  if (netDebugEnabled) printNetDiagnostics();

  scale.begin(PIN_HX_DOUT, PIN_HX_SCK);
  scale.set_scale(cfg.scaleFactor);
  scale.set_offset(cfg.scaleOffset);

  lastActivityMs = millis();

  // Debounce boot RST pin (300ms low hold required) so a transient GPIO10 glitch never forces setup portal
  bool bootBtnHeld = false;
  if (digitalRead(PIN_BTN_RST) == LOW) {
    delay(300);
    bootBtnHeld = (digitalRead(PIN_BTN_RST) == LOW);
  }

  if (!isConfigured || bootBtnHeld || (cfg.isHub && strlen(cfg.wifiSsid) == 0)) {
    const char *reason = !isConfigured ? "unconfigured" : bootBtnHeld ? "rst_button_held" : "missing_wifi_ssid";
    startSetupPortal(reason, false);
    server.on("/", handleRoot);
    server.on("/status", handleStatus);
    server.on("/save", HTTP_POST, handleSave);
    server.on("/tare", handleTare);
    server.on("/scan", handleScan);
    return;
  }

  if (cfg.isHub) {
    // Pure WIFI_STA avoids 192.168.4.1/24 SoftAP route collisions on 192.168.4.x LANs.
    // Set WIFI_STA -> wait 50ms -> cap TX power to 8.5dBm BEFORE WiFi.begin() so even
    // the very first probe/auth frame transmits cleanly on ESP32-C3 SuperMini hardware.
    // Use ALL_CHANNEL_SCAN + SORT_BY_SIGNAL so mesh networks (e.g. Eero) always pick the
    // strongest nearby AP on Attempt 1 instead of latching onto a distant node.
    WiFi.mode(WIFI_STA);
    delay(50);
    WiFi.setAutoReconnect(true);
    WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
    WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    esp_wifi_set_max_tx_power(34); // 34 * 0.25 dBm = 8.5 dBm (ESP-IDF direct)

    bool wifiOk = false;
    unsigned long bootWifiStart = millis();
    for (uint8_t attempt = 1; attempt <= WIFI_BOOT_MAX_ATTEMPTS; attempt++) {
      wifi_power_t txPwr = (attempt == 3) ? WIFI_POWER_7dBm : WIFI_POWER_8_5dBm;
      int8_t txQdbm = (attempt == 3) ? 28 : 34;
      WiFi.setTxPower(txPwr);
      esp_wifi_set_max_tx_power(txQdbm);
      Serial.printf("[BOOT] Wi-Fi attempt %u/%u (SSID='%s', tx=%.1fdBm)...\n",
                    attempt, WIFI_BOOT_MAX_ATTEMPTS, cfg.wifiSsid, txQdbm * 0.25f);
      WiFi.begin(cfg.wifiSsid, cfg.wifiPass);

      unsigned long t0 = millis();
      unsigned long lastDraw = 0;
      while (WiFi.status() != WL_CONNECTED && (millis() - t0) < WIFI_BOOT_ATTEMPT_MS) {
        if (lastDraw == 0 || (millis() - lastDraw) >= 1000UL) {
          lastDraw = millis();
          renderBootWifiOled(attempt, WIFI_BOOT_MAX_ATTEMPTS, (millis() - t0) / 1000UL);
        }
        handleSerialCommands();
        delay(100);
      }
      if (WiFi.status() == WL_CONNECTED) {
        wifiOk = true;
        break;
      }
      Serial.printf("[BOOT] Attempt %u/%u failed (status=%d)\n", attempt, WIFI_BOOT_MAX_ATTEMPTS, WiFi.status());
      WiFi.disconnect(false, false);
      delay(400);
    }

    if (!wifiOk) {
      Serial.printf("[BOOT] Wi-Fi failed after %u attempts (%lus) -> entering Setup Portal (will retry Wi-Fi after 2m idle)\n",
                    WIFI_BOOT_MAX_ATTEMPTS, (WIFI_BOOT_MAX_ATTEMPTS * WIFI_BOOT_ATTEMPT_MS) / 1000UL);
      startSetupPortal("wifi_timeout", true);
      server.on("/", handleRoot);
      server.on("/status", handleStatus);
      server.on("/save", HTTP_POST, handleSave);
      server.on("/tare", handleTare);
      server.on("/scan", handleScan);
      return;
    }
    // Apply WIFI_PS_NONE AFTER WL_CONNECTED (ESP32 Core 3.x resets modem sleep during WiFi.begin())
    WiFi.setSleep(false);
    esp_wifi_set_ps(WIFI_PS_NONE);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    esp_wifi_set_max_tx_power(34);
    wifiPsApplied = true;
    lastSyncOkMs = millis();
    Serial.printf("[BOOT] Wi-Fi connected in %lu ms! IP=%s BSSID=%s Ch=%d RSSI=%d dBm (PS=NONE)\n",
                  millis() - bootWifiStart,
                  WiFi.localIP().toString().c_str(),
                  WiFi.BSSIDstr().c_str(),
                  WiFi.channel(),
                  WiFi.RSSI());
    ArduinoOTA.setHostname(cfg.nodeName);
    ArduinoOTA.begin();
  } else {
    WiFi.mode(WIFI_STA);
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(cfg.wifiChannel, WIFI_SECOND_CHAN_NONE);
    esp_wifi_set_promiscuous(false);
    NET_LOG("Node mode on Wi-Fi channel %d", cfg.wifiChannel);
  }

  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(onEspNowRecv);
    esp_now_peer_info_t peer = {};
    memset(peer.peer_addr, 0xFF, 6);
    peer.channel = cfg.isHub ? WiFi.channel() : cfg.wifiChannel;
    peer.encrypt = false;
    esp_now_add_peer(&peer);
  }
  if (cfg.isHub) {
    // Re-assert PS_NONE after esp_now_init() so Hub Wi-Fi never enters DTIM modem sleep
    WiFi.setSleep(false);
    esp_wifi_set_ps(WIFI_PS_NONE);
  }

  server.on("/", handleRoot);
  server.on("/status", handleStatus);
  server.on("/save", HTTP_POST, handleSave);
  server.on("/tare", handleTare);
  server.on("/scan", handleScan);
  server.on("/sync", handleManualSync);
  server.on("/identify", HTTP_ANY, handleIdentifyHttp);
  server.on("/remote-tare", HTTP_ANY, handleRemoteTareHttp);
  server.on("/calibrate", HTTP_ANY, handleCalibrateHttp);
  server.begin();

  if (cfg.isHub) {
    updateSensors();
    pushFleetToSpoolCentral();
    lastSyncMs = millis();
  }
}

void loop() {
  handleSerialCommands();

  if (improvRebootAtMs > 0 && (long)(millis() - improvRebootAtMs) >= 0) {
    improvRebootAtMs = 0;
    dnsServer.stop();
    WiFi.softAPdisconnect(true);
    delay(150);
    ESP.restart();
  }

  if (setupPortalActive) {
    static unsigned long lastPortalOledMs = 0;
    dnsServer.processNextRequest();
    server.handleClient();
    if (millis() - lastPortalOledMs >= 500UL) {
      lastPortalOledMs = millis();
      renderOled();
    }
    // If Wi-Fi credentials are saved and no client is connected to the Setup AP for 2 minutes,
    // reboot cleanly to retry Wi-Fi (repeating the cycle automatically until Wi-Fi is back).
    if (cfg.isHub && strlen(cfg.wifiSsid) > 0) {
      if (WiFi.softAPgetStationNum() > 0) {
        setupPortalIdleSinceMs = millis(); // Pause auto-retry while user is connected to AP
      } else if ((millis() - setupPortalIdleSinceMs) >= SETUP_AP_RETRY_MS) {
        Serial.println("[BOOT] Setup portal idle 2m with 0 AP clients -> rebooting to retry Wi-Fi...");
        dnsServer.stop();
        WiFi.softAPdisconnect(true);
        delay(200);
        ESP.restart();
      }
    }
    delay(20);
    return;
  }

  server.handleClient();
  if (cfg.isHub) ArduinoOTA.handle();

  if (pendingRemoteTare) {
    pendingRemoteTare = false;
    performTare();
  }

  // Pull local LAN HTTP OTA update when server queues a newer firmware (and scale is steady)
  if (cfg.isHub && pendingOtaUpdate && WiFi.status() == WL_CONNECTED && fabs(rawGrams - stableAnchorGrams) <= 2.0f) {
    performHttpOtaUpdate();
  }

  // Keep OLED flash cadence responsive during active IDENTIFY
  if (identifyUntilMs > 0) {
    renderOled();
  }

  if (digitalRead(PIN_BTN_RST) == LOW) {
    unsigned long pressStart = millis();
    lastActivityMs = pressStart;
    while (digitalRead(PIN_BTN_RST) == LOW) {
      if (millis() - pressStart > 5000UL) {
        startSetupPortal("rst_5s_hold", false);
        return;
      }
      delay(20);
    }
    scale.tare(10);
    cfg.scaleOffset = scale.get_offset();
    saveConfig();
  }

  if (millis() - lastSensorMs >= 1000UL) {
    lastSensorMs = millis();
    updateSensors();
    renderOled();
  }

  if (!cfg.isHub && millis() - lastTxMs >= 5000UL) {
    lastTxMs = millis();
    DryboxPacket pkt = {};
    pkt.msgType = 1;
    WiFi.macAddress(pkt.mac);
    strlcpy(pkt.nodeName, cfg.nodeName, sizeof(pkt.nodeName));
    strlcpy(pkt.printerName, cfg.printerName, sizeof(pkt.printerName));
    pkt.bayNum       = cfg.bayNum;
    pkt.rawGrams     = rawGrams;
    pkt.settledGrams = settledGrams;
    pkt.tempC        = tempC;
    pkt.humidity     = humidity;
    strlcpy(pkt.nfcUid, currentUid, sizeof(pkt.nfcUid));
    strlcpy(pkt.spoolMeta, currentMeta, sizeof(pkt.spoolMeta));

    uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    esp_now_send(bcast, (uint8_t *)&pkt, sizeof(pkt));
    NET_LOG("ESP-NOW tx node='%s' bay=%u weight=%.1fg", cfg.nodeName, cfg.bayNum, settledGrams);
    digitalWrite(PIN_LED, LOW); delay(15); digitalWrite(PIN_LED, HIGH);
  }

  if (cfg.isHub && millis() - lastSyncMs >= 15000UL) {
    lastSyncMs = millis();
    pushFleetToSpoolCentral();
  }
}