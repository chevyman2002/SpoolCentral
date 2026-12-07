#pragma once

#include <stdint.h>
#include <stddef.h>
#include "config.h"
#include "nvs_calibration.h"

enum class NodeMotionState : uint8_t {
  WARMING_UP = 0,          // Filling initial median burst window
  IDLE_SETTLED,            // Static load; +/- 0.5g deadband active; OLED rounded to 1g
  ACTIVE_CONSUMPTION       // Sustained >=2g/15s drop, >=25g step, or NFC tag event
};

enum class TelemetryTrigger : uint8_t {
  NONE = 0,
  ACTIVE_CONSUMPTION_ENTERED, // Sustained >= 2.0g drop over 15s
  STEP_CHANGE_DETECTED,       // Sudden >= 25.0g spool insertion/removal
  TAG_EVENT_DETECTED,         // PN532 tag inserted/removed/changed
  ACTIVE_PERIODIC_UPDATE,     // Periodic update while actively printing
  SETTLED_COMMIT,             // Returned to steady state (>= 5s stable) -> send "settled"
  IDLE_HEARTBEAT              // Low-rate env heartbeat (sends anchored weight, no DB noise)
};

/**
 * Smart weight stabilizer for continuous static drybox loads:
 *  1. Odd-window rolling median filter rejects single-sample HX711 spikes.
 *  2. Thermal drift compensation applies (live_temp_c - tare_temp_c) * grams_per_deg_c
 *     relative to the NVS-stored (tare_raw_adc, tare_temp_c) tare baseline.
 *  3. Adaptive EMA smooths residual load-cell & creep noise.
 *  4. Print-state debouncing suppresses +/-0.5g idle noise and immediately enters
 *     Active Consumption on >=2g sustained 15s drop, >=25g step, or PN532 tag event.
 *  5. Hysteresis integer rounding prevents OLED flicker while idle.
 */
class WeightStabilizer {
 public:
  void begin(const NodeCalibrationData& cal);

  /**
   * Feed one non-blocking HX711 raw ADC reading and current AHT20 temperature.
   * Returns a TelemetryTrigger if the node should transmit telemetry now.
   */
  TelemetryTrigger pushRawSample(int32_t rawAdc, float liveTempC, uint32_t nowMs);

  /** Notify immediately when PN532 detects a tag insertion, removal, or UID change. */
  TelemetryTrigger notifyTagEvent(uint32_t nowMs);

  /** Periodic check for heartbeat or active cadence even between HX711 samples. */
  TelemetryTrigger tick(uint32_t nowMs);

  /** Capture current median raw ADC + live AHT20 temp as the new zero tare baseline. */
  bool captureTare(float liveTempC, uint32_t nowMs, int32_t* outRawAdc = nullptr);

  /** Calibrate scale counts-per-gram using a known reference weight placed on the scale. */
  bool calibrateKnownWeight(float knownGrams, float liveTempC, float* outScaleFactor = nullptr);

  /** Live-update thermal drift coefficient from API/config without requiring re-tare. */
  void setDriftCoeff(float gramsPerDegC);

  // ---- Accessors ----
  NodeMotionState state() const { return state_; }
  bool isInitialized() const { return initialized_; }
  int32_t medianRawAdc() const { return medianRaw_; }
  float rawCompensatedGrams() const { return compensatedG_; }
  float filteredGrams() const { return emaG_; }

  /**
   * Weight value to report in telemetry JSON:
   * - While IDLE_SETTLED within +/-0.5g deadband, returns the anchored weight so
   *   ambient heartbeats never inject +/-0.4g creep noise into MariaDB.
   */
  float telemetryWeightGrams() const;

  /**
   * Status string matching SpoolCentral POST /api/nodes/telemetry contract:
   * "settled", "printing", "reading", or "idle".
   */
  const char* telemetryStatusString(TelemetryTrigger trigger) const;

  /** Flicker-free display weight: nearest 1g with hysteresis when idle, 0.1g when active. */
  int32_t idleDisplayGrams() const { return displayedIntG_; }

  /** True when the node has been continuously settled for >= SETTLED_HOLD_MS (safe for NDEF write). */
  bool isSafeForNdefWrite(uint32_t nowMs) const;

  const NodeCalibrationData& calibration() const { return cal_; }

 private:
  int32_t computeMedian() const;
  void updateIdleDisplayHysteresis();

  NodeCalibrationData cal_;
  NodeMotionState state_ = NodeMotionState::WARMING_UP;

  int32_t ring_[HX711_BURST_SAMPLES] = {0};
  size_t  ringIdx_   = 0;
  size_t  ringCount_ = 0;

  bool     initialized_         = false;
  int32_t  medianRaw_           = 0;
  float    compensatedG_        = 0.0f;
  float    emaG_                = 0.0f;
  float    lastReportedWeightG_ = 0.0f;
  int32_t  displayedIntG_       = 0;

  // Step-change confirmation (2 consecutive median readings past >= 25g threshold)
  uint8_t  stepConfirmCount_    = 0;

  // Sustained consumption tracking (>= 2.0g drop for 15s)
  uint32_t dropStartMs_         = 0;

  // Stability window tracking (within +/-0.5g for 5s -> settled)
  float    stableAnchorG_       = 0.0f;
  uint32_t stableSinceMs_       = 0;
  uint32_t settledSinceMs_      = 0;

  // Telemetry cadence timers
  uint32_t lastReportMs_        = 0;
};
