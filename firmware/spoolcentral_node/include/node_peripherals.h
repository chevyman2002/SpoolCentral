#pragma once

#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_AHTX0.h>
#include <Adafruit_PN532.h>
#include <Adafruit_SSD1306.h>
#include "weight_stabilizer.h"
#include "bambu_rfid.h"
#include "nvs_calibration.h"

struct EnvReading {
  float temp_c       = 22.0f;
  float humidity_pct = 0.0f;
  bool  valid        = false;
};

struct NfcState {
  String                uid_hex;            // Uppercase factory UID (4-byte MIFARE or 7-byte NTAG21x)
  RfidTagType           tag_type    = RfidTagType::NONE;
  bool                  present     = false;
  bool                  ndef_synced = false;
  BambuFilamentMetadata bambu;              // Populated only on authenticated Bambu Lab MIFARE 1K spools
};

struct OledViewModel {
  NodeRole        role                  = NodeRole::UNPROVISIONED;
  const char*     bay_name              = "";
  const char*     short_mac_id          = "0000";
  uint8_t         sweep_channel         = 1;
  bool            portal_active         = false;
  bool            identify_active       = false;
  bool            identify_invert_phase = false;
  NodeMotionState motion_state          = NodeMotionState::WARMING_UP;
  int32_t         idle_grams            = 0;
  float           active_grams          = 0.0f;
  EnvReading      env;
  NfcState        nfc;
  bool            wifi_connected        = false;
  bool            swap_pending          = false;
  bool            unknown_uid           = false;
  bool            desiccant_alert       = false;
  float           max_rh_threshold      = 20.0f;
  const char*     toast_message         = nullptr;
};

class NodePeripherals {
 public:
  bool begin();

  /** Non-blocking AHT20 temperature/humidity poll (respects AHT20_POLL_INTERVAL_MS). */
  bool pollAht20(uint32_t nowMs);
  const EnvReading& env() const { return env_; }

  /**
   * Non-blocking PN532 tag poll (short timeout, respects PN532_POLL_INTERVAL_MS).
   * Returns true if tag presence or UID changed since last poll.
   */
  bool pollNfc(uint32_t nowMs);
  const NfcState& nfc() const { return nfc_; }

  /**
   * Dual-layer NTAG215 storefront redirect writer (per SpoolCentral spec):
   * Verifies the tag is blank or already matches SPOOLCENTRAL_STORE_DOMAIN_PREFIX,
   * and writes the NDEF URI record only when settled >= 5s.
   */
  bool verifyAndWriteNdefUrl(const String& targetUrl);

  /** Smooth flicker-free SSD1306 OLED update (dirty-checked at OLED_REFRESH_INTERVAL_MS). */
  void renderOled(const OledViewModel& vm, uint32_t nowMs, bool force = false);

 private:
  bool readNtagPages(uint8_t startPage, uint8_t* outBuf, size_t pages);
  bool isTagBlankOrMatchingPrefix(const uint8_t* userMem, size_t len, const char* prefix);

  Adafruit_AHTX0   aht_;
  Adafruit_PN532   nfcReader_{-1, -1}; // I2C mode without IRQ/reset blocking
  Adafruit_SSD1306 oled_{OLED_WIDTH, OLED_HEIGHT, &Wire, -1};

  bool hasAht_  = false;
  bool hasNfc_  = false;
  bool hasOled_ = false;

  EnvReading env_;
  NfcState   nfc_;

  uint32_t lastAhtPollMs_  = 0;
  uint32_t lastNfcPollMs_  = 0;
  uint32_t lastOledMs_     = 0;
  uint8_t  nfcMissStreak_  = 0; // Debounce brief RF misses before declaring tag removed

  // Last-rendered snapshot to avoid redundant I2C transfers / display flicker
  int32_t         lastDispIntG_  = -99999;
  int32_t         lastDispDeciG_ = -99999;
  int32_t         lastDispTemp_  = -99999;
  int32_t         lastDispRh_    = -99999;
  NodeMotionState lastDispState_ = NodeMotionState::WARMING_UP;
  String          lastDispUid_;
  uint16_t        lastDispFlags_ = 0;
  uint8_t         lastDispChan_  = 0;
  bool            lastInverted_  = false;
};
