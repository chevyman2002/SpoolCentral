#pragma once

#include <Arduino.h>
#include <stdint.h>
#include <stddef.h>
#include <Adafruit_PN532.h>

/**
 * Hardware Tag Support Note (PN532):
 *  - Supported: ISO14443A tags including NTAG213/215/216 (7-byte UID, rewritable NDEF)
 *    and MIFARE Classic 1K (4-byte UID, including factory Bambu Lab filament spools).
 *  - Unsupported: ISO15693 / NFC-V tags (e.g., OpenPrintTag) are NOT supported by the
 *    PN532 RF front-end hardware.
 */
enum class RfidTagType : uint8_t {
  NONE = 0,
  NTAG21X,            // 7-byte UID ISO14443A (NTAG213/215/216)
  BAMBU_MIFARE_1K,    // 4-byte UID MIFARE Classic 1K authenticated via Bambu HKDF-SHA256
  MIFARE_CLASSIC_1K,  // 4-byte UID non-Bambu MIFARE Classic (auth failed -> UID-only fallback)
  ISO14443A_OTHER
};

struct BambuFilamentMetadata {
  bool     valid             = false;
  char     material_id[17]   = {0}; // Sector 0 Block 1 [8..15]
  char     filament_type[17] = {0}; // Sector 0 Block 2 [0..15], e.g. "PLA", "PETG"
  char     detailed_type[17] = {0}; // Sector 1 Block 4 [0..15], e.g. "PLA Basic", "PETG HF"
  uint8_t  color_rgba[4]     = {0}; // Sector 1 Block 5 [0..3], R, G, B, A
  char     color_hex[10]     = {0}; // "#RRGGBBAA"
  uint16_t nominal_weight_g  = 0;   // Sector 1 Block 5 [4..5] LE (e.g. 1000, 250)
  float    diameter_mm       = 1.75f;
  uint16_t nozzle_temp_min_c = 0;   // Sector 1 Block 6 [10..11] LE
  uint16_t nozzle_temp_max_c = 0;   // Sector 1 Block 6 [8..9] LE
  uint16_t bed_temp_c        = 0;   // Sector 1 Block 6 [6..7] LE
};

constexpr size_t BAMBU_NUM_SECTORS = 16;
constexpr size_t MIFARE_KEY_LEN    = 6;

/**
 * Derives all 16 MIFARE Classic 1K Sector Key A values (96 bytes total) using RFC 5869
 * HKDF-SHA256 via ESP32's built-in mbedtls:
 *   - IKM  : 4-byte tag UID
 *   - Salt : 9A759CF2C4F7CAFF222CB9769B41BC96 (16 bytes)
 *   - Info : "RFID-A\0" (7 bytes, including NUL terminator)
 */
bool deriveBambuSectorKeys(const uint8_t uid[4], uint8_t outKeys[BAMBU_NUM_SECTORS][MIFARE_KEY_LEN]);

/**
 * Attempts to authenticate sectors 0..2 with derived Bambu Key A values, read the
 * filament metadata blocks, and parse material, RGBA color, nominal weight, and nozzle temps.
 * Returns false gracefully without blocking if authentication fails (e.g., non-Bambu MIFARE tag).
 */
bool readBambuMifareTag(Adafruit_PN532& nfc, const uint8_t uid[4], BambuFilamentMetadata& outMeta);

const char* rfidTagTypeString(RfidTagType type);
