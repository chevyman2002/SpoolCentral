#include "bambu_rfid.h"
#include <mbedtls/md.h>
#include <string.h>
#include <stdio.h>

namespace {

// Bambu Lab HKDF-SHA256 fixed 16-byte salt: 9A759CF2C4F7CAFF222CB9769B41BC96
constexpr uint8_t BAMBU_HKDF_SALT[16] = {
  0x9A, 0x75, 0x9C, 0xF2, 0xC4, 0xF7, 0xCA, 0xFF,
  0x22, 0x2C, 0xB9, 0x76, 0x9B, 0x41, 0xBC, 0x96
};

// Bambu Lab HKDF info string: "RFID-A\0" (7 bytes including trailing NUL)
constexpr uint8_t BAMBU_HKDF_INFO[7] = {'R', 'F', 'I', 'D', '-', 'A', '\0'};

uint16_t readU16LE(const uint8_t* p) {
  return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

float readFloatLE(const uint8_t* p) {
  float val = 0.0f;
  memcpy(&val, p, sizeof(float));
  return val;
}

void copyTrimmedAscii(char* dst, size_t dstCap, const uint8_t* src, size_t srcLen) {
  size_t n = 0;
  for (size_t i = 0; i < srcLen && n + 1 < dstCap; ++i) {
    if (src[i] == 0x00) break;
    if (src[i] >= 0x20 && src[i] <= 0x7E) {
      dst[n++] = static_cast<char>(src[i]);
    }
  }
  while (n > 0 && dst[n - 1] == ' ') --n;
  dst[n] = '\0';
}

/**
 * RFC 5869 HKDF-SHA256 (Extract + Expand) using mbedtls_md_hmac directly so it works
 * across all ESP-IDF / Arduino-ESP32 builds regardless of CONFIG_MBEDTLS_HKDF_C.
 */
bool hkdfSha256(const uint8_t* salt, size_t saltLen,
                const uint8_t* ikm,  size_t ikmLen,
                const uint8_t* info, size_t infoLen,
                uint8_t* okm,        size_t okmLen) {
  const mbedtls_md_info_t* md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!md) return false;

  constexpr size_t HASH_LEN = 32;
  uint8_t prk[HASH_LEN] = {0};

  // Step 1: HKDF-Extract(salt, IKM) -> PRK = HMAC-SHA256(salt, IKM)
  if (mbedtls_md_hmac(md, salt, saltLen, ikm, ikmLen, prk) != 0) {
    return false;
  }

  // Step 2: HKDF-Expand(PRK, info, L)
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  if (mbedtls_md_setup(&ctx, md, 1) != 0) {
    mbedtls_md_free(&ctx);
    return false;
  }

  uint8_t prevT[HASH_LEN] = {0};
  size_t  prevLen = 0;
  size_t  written = 0;
  uint8_t counter = 1;

  bool ok = true;
  while (written < okmLen) {
    if (mbedtls_md_hmac_starts(&ctx, prk, HASH_LEN) != 0) { ok = false; break; }
    if (prevLen > 0 && mbedtls_md_hmac_update(&ctx, prevT, prevLen) != 0) { ok = false; break; }
    if (infoLen > 0 && mbedtls_md_hmac_update(&ctx, info, infoLen) != 0) { ok = false; break; }
    if (mbedtls_md_hmac_update(&ctx, &counter, 1) != 0) { ok = false; break; }
    if (mbedtls_md_hmac_finish(&ctx, prevT) != 0) { ok = false; break; }

    prevLen = HASH_LEN;
    const size_t chunk = (okmLen - written) < HASH_LEN ? (okmLen - written) : HASH_LEN;
    memcpy(okm + written, prevT, chunk);
    written += chunk;
    ++counter;
  }

  mbedtls_md_free(&ctx);
  memset(prk, 0, sizeof(prk));
  memset(prevT, 0, sizeof(prevT));
  return ok;
}

} // namespace

bool deriveBambuSectorKeys(const uint8_t uid[4], uint8_t outKeys[BAMBU_NUM_SECTORS][MIFARE_KEY_LEN]) {
  if (!uid || !outKeys) return false;
  uint8_t okm[BAMBU_NUM_SECTORS * MIFARE_KEY_LEN] = {0};
  if (!hkdfSha256(BAMBU_HKDF_SALT, sizeof(BAMBU_HKDF_SALT),
                  uid, 4,
                  BAMBU_HKDF_INFO, sizeof(BAMBU_HKDF_INFO),
                  okm, sizeof(okm))) {
    return false;
  }
  for (size_t s = 0; s < BAMBU_NUM_SECTORS; ++s) {
    memcpy(outKeys[s], okm + (s * MIFARE_KEY_LEN), MIFARE_KEY_LEN);
  }
  return true;
}

bool readBambuMifareTag(Adafruit_PN532& nfc, const uint8_t uid[4], BambuFilamentMetadata& outMeta) {
  outMeta = BambuFilamentMetadata{};

  uint8_t keys[BAMBU_NUM_SECTORS][MIFARE_KEY_LEN];
  if (!deriveBambuSectorKeys(uid, keys)) {
    return false;
  }

  uint8_t blk1[16] = {0}, blk2[16] = {0};
  uint8_t blk4[16] = {0}, blk5[16] = {0}, blk6[16] = {0};
  uint8_t blk8[16] = {0};

  // --- Sector 0 (blocks 1..2): Material ID & Filament Type ---
  // Note: keyNumber 0 = Key A in Adafruit_PN532::mifareclassic_AuthenticateBlock
  if (!nfc.mifareclassic_AuthenticateBlock(const_cast<uint8_t*>(uid), 4, 1, 0, keys[0])) {
    return false; // Non-Bambu MIFARE tag -> graceful UID-only fallback
  }
  if (!nfc.mifareclassic_ReadDataBlock(1, blk1) || !nfc.mifareclassic_ReadDataBlock(2, blk2)) {
    return false;
  }

  // --- Sector 1 (blocks 4..6): Detailed Material, RGBA Color, Weight & Nozzle Temps ---
  if (!nfc.mifareclassic_AuthenticateBlock(const_cast<uint8_t*>(uid), 4, 4, 0, keys[1])) {
    return false;
  }
  if (!nfc.mifareclassic_ReadDataBlock(4, blk4) ||
      !nfc.mifareclassic_ReadDataBlock(5, blk5) ||
      !nfc.mifareclassic_ReadDataBlock(6, blk6)) {
    return false;
  }

  // --- Sector 2 (block 8): Optional extended spool metadata (non-fatal if omitted) ---
  if (nfc.mifareclassic_AuthenticateBlock(const_cast<uint8_t*>(uid), 4, 8, 0, keys[2])) {
    nfc.mifareclassic_ReadDataBlock(8, blk8);
  }

  copyTrimmedAscii(outMeta.material_id, sizeof(outMeta.material_id), blk1 + 8, 8);
  copyTrimmedAscii(outMeta.filament_type, sizeof(outMeta.filament_type), blk2, 16);
  copyTrimmedAscii(outMeta.detailed_type, sizeof(outMeta.detailed_type), blk4, 16);

  // Fallback if detailed_type is blank
  if (outMeta.detailed_type[0] == '\0' && outMeta.filament_type[0] != '\0') {
    strncpy(outMeta.detailed_type, outMeta.filament_type, sizeof(outMeta.detailed_type) - 1);
  }

  // Primary RGBA color code (Block 5 bytes 0..3)
  memcpy(outMeta.color_rgba, blk5, 4);
  snprintf(outMeta.color_hex, sizeof(outMeta.color_hex), "#%02X%02X%02X%02X",
           outMeta.color_rgba[0], outMeta.color_rgba[1],
           outMeta.color_rgba[2], outMeta.color_rgba[3]);

  // Spool nominal weight (Block 5 bytes 4..5 LE) & filament diameter (bytes 8..11 LE float)
  const uint16_t rawWeight = readU16LE(blk5 + 4);
  outMeta.nominal_weight_g = (rawWeight >= 100 && rawWeight <= 5000) ? rawWeight : 1000;
  const float diam = readFloatLE(blk5 + 8);
  if (diam >= 1.5f && diam <= 3.0f) {
    outMeta.diameter_mm = diam;
  }

  // Bed & Nozzle temperatures (Block 6: [6..7] bed, [8..9] max nozzle, [10..11] min nozzle)
  outMeta.bed_temp_c        = readU16LE(blk6 + 6);
  outMeta.nozzle_temp_max_c = readU16LE(blk6 + 8);
  outMeta.nozzle_temp_min_c = readU16LE(blk6 + 10);

  outMeta.valid = (outMeta.detailed_type[0] != '\0' || outMeta.filament_type[0] != '\0');
  return outMeta.valid;
}

const char* rfidTagTypeString(RfidTagType type) {
  switch (type) {
    case RfidTagType::NTAG21X:           return "ntag21x";
    case RfidTagType::BAMBU_MIFARE_1K:   return "bambu_mifare_1k";
    case RfidTagType::MIFARE_CLASSIC_1K: return "mifare_classic_1k";
    case RfidTagType::ISO14443A_OTHER:   return "iso14443a";
    default:                             return "none";
  }
}
