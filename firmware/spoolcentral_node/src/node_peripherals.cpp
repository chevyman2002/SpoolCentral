#include "node_peripherals.h"
#include "config.h"
#include <math.h>
#include <stdio.h>

bool NodePeripherals::begin() {
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);

  hasOled_ = oled_.begin(SSD1306_SWITCHCAPVCC, OLED_I2C_ADDR);
  if (hasOled_) {
    oled_.clearDisplay();
    oled_.setTextColor(SSD1306_WHITE);
    oled_.setTextSize(1);
    oled_.setCursor(0, 0);
    oled_.println(F("SpoolCentral Node"));
    oled_.println(F("Initializing..."));
    oled_.display();
  }

  hasAht_ = aht_.begin(&Wire);
  if (hasAht_) {
    pollAht20(millis() + AHT20_POLL_INTERVAL_MS);
  }

  nfcReader_.begin();
  uint32_t versionData = nfcReader_.getFirmwareVersion();
  if (versionData) {
    nfcReader_.SAMConfig();
    hasNfc_ = true;
  }

  return hasAht_ || hasNfc_ || hasOled_;
}

bool NodePeripherals::pollAht20(uint32_t nowMs) {
  if (!hasAht_) return false;
  if (lastAhtPollMs_ != 0 && (nowMs - lastAhtPollMs_) < AHT20_POLL_INTERVAL_MS) {
    return false;
  }
  lastAhtPollMs_ = nowMs;

  sensors_event_t humidity, temp;
  if (aht_.getEvent(&humidity, &temp)) {
    if (isfinite(temp.temperature)) {
      env_.temp_c = temp.temperature;
      env_.humidity_pct = isfinite(humidity.relative_humidity) ? humidity.relative_humidity : env_.humidity_pct;
      env_.valid = true;
      return true;
    }
  }
  return false;
}

bool NodePeripherals::pollNfc(uint32_t nowMs) {
  if (!hasNfc_) return false;
  if (lastNfcPollMs_ != 0 && (nowMs - lastNfcPollMs_) < PN532_POLL_INTERVAL_MS) {
    return false;
  }
  lastNfcPollMs_ = nowMs;

  // PN532 supports ISO14443A (NTAG213/215/216 and MIFARE Classic 1K).
  // ISO15693 (OpenPrintTag) is unsupported by the PN532 RF hardware.
  uint8_t uid[7] = {0};
  uint8_t uidLen = 0;
  const bool found = nfcReader_.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &uidLen, PN532_READ_TIMEOUT_MS);

  if (found && uidLen > 0) {
    nfcMissStreak_ = 0;
    char hexBuf[15] = {0};
    for (uint8_t i = 0; i < uidLen && i < 7; ++i) {
      snprintf(hexBuf + (i * 2), 3, "%02X", uid[i]);
    }
    String newUid(hexBuf);
    if (!nfc_.present || nfc_.uid_hex != newUid) {
      nfc_.present     = true;
      nfc_.uid_hex     = newUid;
      nfc_.bambu       = BambuFilamentMetadata{};

      if (uidLen == 4) {
        // 4-byte UID: attempt Bambu Lab MIFARE Classic 1K HKDF-SHA256 authentication.
        // If auth fails (non-Bambu MIFARE tag), fall back cleanly to raw UID + tag type.
        if (readBambuMifareTag(nfcReader_, uid, nfc_.bambu)) {
          nfc_.tag_type    = RfidTagType::BAMBU_MIFARE_1K;
          nfc_.ndef_synced = true; // Factory MIFARE Classic spools are read-only
          Serial.printf("[nfc] Bambu spool detected: uid=%s mat=%s color=%s %ug (%u-%uC)\n",
                        newUid.c_str(), nfc_.bambu.detailed_type, nfc_.bambu.color_hex,
                        nfc_.bambu.nominal_weight_g, nfc_.bambu.nozzle_temp_min_c, nfc_.bambu.nozzle_temp_max_c);
        } else {
          nfc_.tag_type    = RfidTagType::MIFARE_CLASSIC_1K;
          nfc_.ndef_synced = true;
          Serial.printf("[nfc] Non-Bambu MIFARE Classic tag (auth fallback): uid=%s\n", newUid.c_str());
        }
      } else if (uidLen == 7) {
        nfc_.tag_type    = RfidTagType::NTAG21X;
        nfc_.ndef_synced = false; // Eligible for storefront NDEF URI write once settled >= 5s
      } else {
        nfc_.tag_type    = RfidTagType::ISO14443A_OTHER;
        nfc_.ndef_synced = true;
      }
      return true;
    }
    return false;
  }

  // Require 3 consecutive misses (~1.5s) before declaring tag removed to avoid RF dropouts
  if (nfc_.present) {
    ++nfcMissStreak_;
    if (nfcMissStreak_ >= 3) {
      nfc_.present     = false;
      nfc_.uid_hex     = "";
      nfc_.tag_type    = RfidTagType::NONE;
      nfc_.bambu       = BambuFilamentMetadata{};
      nfc_.ndef_synced = false;
      nfcMissStreak_   = 0;
      return true;
    }
  }
  return false;
}

bool NodePeripherals::readNtagPages(uint8_t startPage, uint8_t* outBuf, size_t pages) {
  for (size_t i = 0; i < pages; ++i) {
    if (!nfcReader_.ntag2xx_ReadPage(static_cast<uint8_t>(startPage + i), outBuf + (i * 4))) {
      return false;
    }
  }
  return true;
}

bool NodePeripherals::isTagBlankOrMatchingPrefix(const uint8_t* userMem, size_t len, const char* prefix) {
  // Blank / factory NTAG215: page 4 starts with 0x00 or empty NDEF TLV (0x03 0x00)
  if (len < 8) return false;
  if (userMem[0] == 0x00 || (userMem[0] == 0x03 && userMem[1] == 0x00)) {
    return true;
  }
  // Check if existing NDEF URI payload contains our store domain prefix
  String existing;
  existing.reserve(len);
  for (size_t i = 0; i < len; ++i) {
    if (userMem[i] >= 0x20 && userMem[i] <= 0x7E) {
      existing += static_cast<char>(userMem[i]);
    }
  }
  String cleanPrefix(prefix);
  cleanPrefix.replace("https://", "");
  cleanPrefix.replace("http://", "");
  return cleanPrefix.length() > 0 && existing.indexOf(cleanPrefix) >= 0;
}

bool NodePeripherals::verifyAndWriteNdefUrl(const String& targetUrl) {
  if (!hasNfc_ || !nfc_.present || nfc_.tag_type != RfidTagType::NTAG21X || nfc_.ndef_synced || targetUrl.length() == 0) {
    return false;
  }
  if (!targetUrl.startsWith(SPOOLCENTRAL_STORE_DOMAIN_PREFIX)) {
    return false;
  }

  // Read first 12 user pages (48 bytes starting at page 4) to verify blank or matching prefix
  uint8_t existingMem[48] = {0};
  if (!readNtagPages(4, existingMem, 12)) {
    return false;
  }
  if (!isTagBlankOrMatchingPrefix(existingMem, sizeof(existingMem), SPOOLCENTRAL_STORE_DOMAIN_PREFIX)) {
    // Never overwrite third-party tags
    nfc_.ndef_synced = true;
    return false;
  }

  // Determine NDEF URI prefix code (0x04 = "https://", 0x03 = "http://", 0x00 = none)
  uint8_t uriPrefixCode = 0x00;
  String stripped = targetUrl;
  if (stripped.startsWith("https://")) {
    uriPrefixCode = 0x04;
    stripped = stripped.substring(8);
  } else if (stripped.startsWith("http://")) {
    uriPrefixCode = 0x03;
    stripped = stripped.substring(7);
  }

  // Build NDEF TLV: [0x03, ndefLen, 0xD1, 0x01, payloadLen, 'U', uriPrefixCode, ...url..., 0xFE]
  const size_t payloadLen = 1 + stripped.length();
  const size_t ndefLen = 4 + payloadLen;
  if (ndefLen > 240) return false;

  uint8_t buf[256] = {0};
  size_t idx = 0;
  buf[idx++] = 0x03;
  buf[idx++] = static_cast<uint8_t>(ndefLen);
  buf[idx++] = 0xD1; // MB=1, ME=1, SR=1, TNF=0x01 (Well-Known)
  buf[idx++] = 0x01; // Type length = 1 ('U')
  buf[idx++] = static_cast<uint8_t>(payloadLen);
  buf[idx++] = 'U';
  buf[idx++] = uriPrefixCode;
  memcpy(buf + idx, stripped.c_str(), stripped.length());
  idx += stripped.length();
  buf[idx++] = 0xFE; // NDEF Terminator TLV

  const size_t totalPages = (idx + 3) / 4;
  for (size_t p = 0; p < totalPages; ++p) {
    if (!nfcReader_.ntag2xx_WritePage(static_cast<uint8_t>(4 + p), buf + (p * 4))) {
      return false;
    }
  }
  nfc_.ndef_synced = true;
  return true;
}

void NodePeripherals::renderOled(const OledViewModel& vm, uint32_t nowMs, bool force) {
  if (!hasOled_) return;

  // Handle hardware OLED invert flash immediately during 10-second IDENTIFY command
  const bool wantInvert = vm.identify_active && vm.identify_invert_phase;
  if (wantInvert != lastInverted_) {
    oled_.invertDisplay(wantInvert);
    lastInverted_ = wantInvert;
  }

  if (!force && !vm.identify_active && lastOledMs_ != 0 && (nowMs - lastOledMs_) < OLED_REFRESH_INTERVAL_MS) {
    return;
  }

  const int32_t deciG = static_cast<int32_t>(lroundf((vm.active_grams < 0.0f ? 0.0f : vm.active_grams) * 10.0f));
  const int32_t dispT = static_cast<int32_t>(lroundf(vm.env.temp_c * 10.0f));
  const int32_t dispH = static_cast<int32_t>(lroundf(vm.env.humidity_pct));
  const uint16_t flags = (vm.wifi_connected ? 1u : 0u) |
                         (vm.swap_pending ? 2u : 0u) |
                         (vm.unknown_uid ? 4u : 0u) |
                         (vm.desiccant_alert ? 8u : 0u) |
                         (vm.portal_active ? 16u : 0u) |
                         (vm.identify_active ? 32u : 0u) |
                         (static_cast<uint16_t>(vm.role) << 6);

  const bool dirty = force ||
                     vm.toast_message != nullptr ||
                     vm.motion_state != lastDispState_ ||
                     (vm.motion_state == NodeMotionState::IDLE_SETTLED ? (vm.idle_grams != lastDispIntG_) : (deciG != lastDispDeciG_)) ||
                     dispT != lastDispTemp_ ||
                     dispH != lastDispRh_ ||
                     vm.nfc.uid_hex != lastDispUid_ ||
                     vm.sweep_channel != lastDispChan_ ||
                     flags != lastDispFlags_;

  if (!dirty) return;

  lastOledMs_    = nowMs;
  lastDispIntG_  = vm.idle_grams;
  lastDispDeciG_ = deciG;
  lastDispTemp_  = dispT;
  lastDispRh_    = dispH;
  lastDispState_ = vm.motion_state;
  lastDispUid_   = vm.nfc.uid_hex;
  lastDispChan_  = vm.sweep_channel;
  lastDispFlags_ = flags;

  oled_.clearDisplay();
  oled_.setTextColor(SSD1306_WHITE);

  // 1. IDENTIFY screen (flashes/inverts OLED for 10s so operator can physically locate node)
  if (vm.identify_active) {
    oled_.drawRect(0, 0, OLED_WIDTH, OLED_HEIGHT, SSD1306_WHITE);
    oled_.drawRect(2, 2, OLED_WIDTH - 4, OLED_HEIGHT - 4, SSD1306_WHITE);
    oled_.setTextSize(2);
    oled_.setCursor(10, 10);
    oled_.print(F("IDENTIFY!"));
    oled_.setTextSize(1);
    oled_.setCursor(10, 34);
    oled_.print(vm.bay_name);
    oled_.setCursor(10, 48);
    oled_.printf("MAC ID: %s (%s)", vm.short_mac_id, nodeRoleToString(vm.role));
    oled_.display();
    return;
  }

  // 2. Captive Portal SoftAP commissioning screen ("SpoolCentral-Setup")
  if (vm.portal_active) {
    oled_.setTextSize(1);
    oled_.setCursor(0, 0);
    oled_.print(F("HUB SETUP AP"));
    oled_.setCursor(0, 16);
    oled_.print(F("WiFi:"));
    oled_.setTextSize(1);
    oled_.setCursor(0, 26);
    oled_.print(F(SPOOLCENTRAL_SETUP_AP_SSID));
    oled_.setCursor(0, 40);
    oled_.print(F("Open: 192.168.4.1"));
    oled_.setCursor(0, 54);
    oled_.printf("Node ID: %s", vm.short_mac_id);
    oled_.display();
    return;
  }

  // 3. UNPROVISIONED zero-config pairing screen ("Ready to Pair" + short MAC ID)
  if (vm.role == NodeRole::UNPROVISIONED) {
    oled_.setTextSize(1);
    oled_.setCursor(0, 0);
    oled_.print(F("SpoolCentral Node"));
    oled_.setCursor(90, 0);
    oled_.printf("Ch:%02u", vm.sweep_channel);
    oled_.setTextSize(2);
    oled_.setCursor(0, 14);
    oled_.print(F("Ready to"));
    oled_.setCursor(0, 32);
    oled_.printf("Pair %s", vm.short_mac_id);
    oled_.setTextSize(1);
    oled_.setCursor(0, 54);
    oled_.print(F("Hold 5s = Setup AP"));
    oled_.display();
    return;
  }

  // 4. Active HUB_NODE / CLUSTER_NODE operational screen
  oled_.setTextSize(1);
  oled_.setCursor(0, 0);
  oled_.print(vm.bay_name);

  // Top-right status badge (inverted "!SILICA" badge when RECHARGE_DESICCANT is active)
  if (!vm.swap_pending && vm.desiccant_alert) {
    oled_.fillRect(84, 0, 44, 9, SSD1306_WHITE);
    oled_.setTextColor(SSD1306_BLACK, SSD1306_WHITE);
    oled_.setCursor(85, 1);
    oled_.print(F("!SILICA"));
    oled_.setTextColor(SSD1306_WHITE);
  } else {
    const char* badge = vm.swap_pending ? "SWAP" :
                        (vm.motion_state == NodeMotionState::ACTIVE_CONSUMPTION ? "PRINT" :
                        (vm.motion_state == NodeMotionState::WARMING_UP ? "INIT" : "IDLE"));
    oled_.setCursor(96, 0);
    oled_.print(badge);
  }

  // Center large weight readout: nearest 1g without decimals when idle (zero flicker!)
  oled_.setTextSize(3);
  oled_.setCursor(0, 16);
  if (vm.toast_message != nullptr) {
    oled_.setTextSize(2);
    oled_.print(vm.toast_message);
  } else if (vm.motion_state == NodeMotionState::WARMING_UP) {
    oled_.setTextSize(2);
    oled_.print(F("Settling.."));
  } else if (vm.motion_state == NodeMotionState::IDLE_SETTLED) {
    oled_.printf("%ld g", static_cast<long>(vm.idle_grams));
  } else {
    const float clamped = vm.active_grams < 0.0f ? 0.0f : vm.active_grams;
    oled_.printf("%.1fg", clamped);
  }

  // Bottom bar: AHT20 humidity/temp + compact warning icon & inverted RH% pill when RECHARGE_DESICCANT
  oled_.setTextSize(1);
  if (vm.env.valid && vm.desiccant_alert) {
    // Compact 9x9 warning triangle icon with exclamation mark
    oled_.fillTriangle(0, 53, 4, 45, 8, 53, SSD1306_WHITE);
    oled_.drawLine(4, 48, 4, 50, SSD1306_BLACK);
    oled_.drawPixel(4, 52, SSD1306_BLACK);
    // Inverted RH% pill for unmistakable drybox silica saturation warning
    oled_.fillRect(10, 45, 44, 9, SSD1306_WHITE);
    oled_.setTextColor(SSD1306_BLACK, SSD1306_WHITE);
    oled_.setCursor(12, 46);
    oled_.printf("RH:%2.0f%%", vm.env.humidity_pct);
    oled_.setTextColor(SSD1306_WHITE);
    oled_.setCursor(60, 46);
    oled_.printf("T:%4.1fC", vm.env.temp_c);
  } else {
    oled_.setCursor(0, 46);
    if (vm.env.valid) {
      oled_.printf("RH:%2.0f%%  T:%4.1fC", vm.env.humidity_pct, vm.env.temp_c);
    } else {
      oled_.print(F("AHT20: --"));
    }
  }

  oled_.setCursor(0, 56);
  if (!vm.nfc.present) {
    oled_.print(F("Tag: None"));
  } else if (vm.nfc.bambu.valid) {
    oled_.print(F("Bambu "));
    oled_.print(vm.nfc.bambu.detailed_type);
  } else if (vm.unknown_uid) {
    oled_.print(F("Tag: NEW (Link UI)"));
  } else {
    oled_.print(F("UID: "));
    oled_.print(vm.nfc.uid_hex.substring(0, 10));
  }
  oled_.display();
}
