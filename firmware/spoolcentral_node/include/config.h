#pragma once

#include <Arduino.h>

// ============================================================================
// Node Identity & Network Configuration (override via build_flags or secrets.h)
// ============================================================================
#ifndef SPOOLCENTRAL_NODE_ID
#define SPOOLCENTRAL_NODE_ID "node-01"
#endif

#ifndef SPOOLCENTRAL_BAY_NAME
#define SPOOLCENTRAL_BAY_NAME "Drybox Bay 1"
#endif

#ifndef SPOOLCENTRAL_FW_VERSION
#define SPOOLCENTRAL_FW_VERSION "1.2.0"
#endif

#ifndef SPOOLCENTRAL_WIFI_SSID
#define SPOOLCENTRAL_WIFI_SSID ""
#endif

#ifndef SPOOLCENTRAL_WIFI_PASS
#define SPOOLCENTRAL_WIFI_PASS ""
#endif

#ifndef SPOOLCENTRAL_SERVER_URL
#define SPOOLCENTRAL_SERVER_URL "http://192.168.1.100:3000"
#endif

// Captive portal SoftAP SSID for commissioning the first Hub node
#ifndef SPOOLCENTRAL_SETUP_AP_SSID
#define SPOOLCENTRAL_SETUP_AP_SSID "SpoolCentral-Setup"
#endif

// Prefix guard for safe NTAG215 storefront NDEF URI rewrites
#ifndef SPOOLCENTRAL_STORE_DOMAIN_PREFIX
#define SPOOLCENTRAL_STORE_DOMAIN_PREFIX "https://"
#endif

// ============================================================================
// ESP32-C3 Pin Mapping
// ============================================================================
constexpr int PIN_I2C_SDA    = 8;   // Shared I2C: AHT20 (0x38), SSD1306 (0x3C), PN532 (0x24)
constexpr int PIN_I2C_SCL    = 9;
constexpr int PIN_HX711_DOUT = 4;   // HX711 data out
constexpr int PIN_HX711_SCK  = 5;   // HX711 clock
constexpr int PIN_TARE_BTN   = 10;  // Active-LOW momentary tare button (hold >= 1.5s)

// I2C addresses
constexpr uint8_t OLED_I2C_ADDR  = 0x3C;
constexpr uint8_t OLED_WIDTH     = 128;
constexpr uint8_t OLED_HEIGHT    = 64;

// ============================================================================
// Weight Stabilization, Thermal Drift & Debouncing Tunables
// ============================================================================
constexpr size_t   HX711_BURST_SAMPLES        = 9;       // Odd window size for exact median spike rejection
constexpr uint32_t HX711_POLL_INTERVAL_MS     = 80;      // Non-blocking readiness poll (~10Hz HX711 native)
constexpr float    DEFAULT_SCALE_COUNTS_PER_G = 420.0f;  // Typical 5kg load cell baseline; calibrate per node
constexpr float    DEFAULT_GRAMS_PER_DEG_C    = 0.0f;    // Thermal drift coeff (adjustable via API/config)

constexpr float    EMA_ALPHA_IDLE             = 0.15f;   // Heavy smoothing for static drybox loads
constexpr float    EMA_ALPHA_ACTIVE           = 0.40f;   // Faster tracking during prints / swaps

constexpr float    IDLE_DEADBAND_G            = 0.5f;    // Suppress idle weight telemetry within +/- 0.5 g
constexpr float    CONSUMPTION_DROP_G         = 2.0f;    // Sustained drop threshold to enter Active Consumption
constexpr uint32_t CONSUMPTION_SUSTAIN_MS     = 15000UL; // Must stay >= 2.0 g below anchor for 15 seconds
constexpr float    STEP_CHANGE_G              = 25.0f;   // Immediate trigger for spool insertion/removal
constexpr uint32_t SETTLED_HOLD_MS            = 5000UL;  // 5s stability window before reporting "settled" / NDEF write
constexpr float    OLED_IDLE_HYSTERESIS_G     = 0.35f;   // Prevents 1g digit flicker on idle OLED display

// ============================================================================
// Non-Blocking Periodic Task Intervals
// ============================================================================
constexpr uint32_t AHT20_POLL_INTERVAL_MS     = 2000UL;    // Temp/humidity sample interval
constexpr uint32_t PN532_POLL_INTERVAL_MS     = 500UL;     // NFC tag presence poll interval
constexpr uint16_t PN532_READ_TIMEOUT_MS      = 35;        // Short non-blocking I2C poll timeout
constexpr uint32_t OLED_REFRESH_INTERVAL_MS   = 250UL;     // Smooth 4Hz local display refresh
constexpr uint32_t ACTIVE_REPORT_INTERVAL_MS  = 5000UL;    // Telemetry cadence during Active Consumption
constexpr uint32_t IDLE_HEARTBEAT_MS          = 60000UL;   // Periodic env heartbeat while idle (no weight churn)
constexpr uint32_t TARE_BUTTON_HOLD_MS        = 1500UL;    // Hold 1.5s-4.9s: zero scale & save thermal baseline
constexpr uint32_t PORTAL_BUTTON_HOLD_MS      = 5000UL;    // Hold >= 5.0s: launch SpoolCentral-Setup AP captive portal
constexpr uint32_t OTA_CHECK_INTERVAL_MS      = 3600000UL; // Hourly local LAN OTA check when idle

// ============================================================================
// ESP-NOW Zero-Config Onboarding, Cluster Relay & Identify Tunables
// ============================================================================
constexpr uint32_t BEACON_SWEEP_INTERVAL_MS     = 250UL;    // Sweep Wi-Fi channels 1..11 every 250 ms
constexpr uint8_t  BEACON_MIN_CHANNEL           = 1;
constexpr uint8_t  BEACON_MAX_CHANNEL           = 11;
constexpr uint32_t UNPROVISIONED_PORTAL_TIMEOUT = 45000UL;  // Launch captive portal after 45s with no Hub found
constexpr uint32_t HUB_CMD_POLL_INTERVAL_MS     = 3000UL;   // Hub node HTTP command/identify poll cadence
constexpr uint32_t IDENTIFY_DEFAULT_DURATION_MS = 10000UL;  // 10-second OLED flash/invert locate duration
constexpr uint32_t IDENTIFY_BLINK_INTERVAL_MS   = 300UL;    // OLED invert toggle cadence during IDENTIFY
constexpr uint32_t BEACON_DEDUP_INTERVAL_MS     = 3000UL;   // Min interval between forwarding same beacon MAC to backend
