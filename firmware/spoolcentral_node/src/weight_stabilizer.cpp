#include "weight_stabilizer.h"
#include <math.h>

void WeightStabilizer::begin(const NodeCalibrationData& cal) {
  cal_                 = cal;
  state_               = NodeMotionState::WARMING_UP;
  ringIdx_             = 0;
  ringCount_           = 0;
  initialized_         = false;
  medianRaw_           = cal.tare_raw_adc;
  compensatedG_        = 0.0f;
  emaG_                = 0.0f;
  lastReportedWeightG_ = 0.0f;
  displayedIntG_       = 0;
  stepConfirmCount_    = 0;
  dropStartMs_         = 0;
  stableAnchorG_       = 0.0f;
  stableSinceMs_       = 0;
  settledSinceMs_      = 0;
  lastReportMs_        = 0;
}

int32_t WeightStabilizer::computeMedian() const {
  int32_t sorted[HX711_BURST_SAMPLES];
  const size_t n = ringCount_;
  for (size_t i = 0; i < n; ++i) {
    sorted[i] = ring_[i];
  }
  // Zero-allocation insertion sort (n <= 9 -> < 5 microseconds on ESP32-C3)
  for (size_t i = 1; i < n; ++i) {
    int32_t key = sorted[i];
    size_t j = i;
    while (j > 0 && sorted[j - 1] > key) {
      sorted[j] = sorted[j - 1];
      --j;
    }
    sorted[j] = key;
  }
  return sorted[n / 2];
}

void WeightStabilizer::updateIdleDisplayHysteresis() {
  const float nonNeg = emaG_ < 0.0f ? 0.0f : emaG_;
  const float diff = fabsf(nonNeg - static_cast<float>(displayedIntG_));
  // Snap immediately on changes >= 2g; require > (0.5 + 0.35)g to step by 1g when static
  if (diff >= 2.0f || diff >= (0.5f + OLED_IDLE_HYSTERESIS_G)) {
    displayedIntG_ = static_cast<int32_t>(lroundf(nonNeg));
  }
}

TelemetryTrigger WeightStabilizer::pushRawSample(int32_t rawAdc, float liveTempC, uint32_t nowMs) {
  ring_[ringIdx_] = rawAdc;
  ringIdx_ = (ringIdx_ + 1) % HX711_BURST_SAMPLES;
  if (ringCount_ < HX711_BURST_SAMPLES) {
    ++ringCount_;
  }

  // Wait for the full initial median burst before emitting any weight
  if (ringCount_ < HX711_BURST_SAMPLES) {
    return TelemetryTrigger::NONE;
  }

  // 1. Spike-rejected median ADC
  medianRaw_ = computeMedian();

  // 2. Thermal drift compensation relative to NVS (tare_raw_adc, tare_temp_c)
  const float rawGrams = static_cast<float>(medianRaw_ - cal_.tare_raw_adc) / cal_.scale_counts_per_g;
  const float tempDeltaC = isfinite(liveTempC) ? (liveTempC - cal_.tare_temp_c) : 0.0f;
  compensatedG_ = rawGrams - (tempDeltaC * cal_.grams_per_deg_c);

  // First settled burst after boot: seed EMA & report initial baseline
  if (!initialized_) {
    initialized_         = true;
    emaG_                = compensatedG_;
    lastReportedWeightG_ = compensatedG_;
    stableAnchorG_       = compensatedG_;
    stableSinceMs_       = nowMs;
    settledSinceMs_      = nowMs;
    displayedIntG_       = static_cast<int32_t>(lroundf(emaG_ < 0.0f ? 0.0f : emaG_));
    state_               = NodeMotionState::IDLE_SETTLED;
    lastReportMs_        = nowMs;
    return TelemetryTrigger::SETTLED_COMMIT;
  }

  // 3. Adaptive EMA with rapid snap on confirmed >= 25g step changes (spool swap / removal)
  const float stepDelta = fabsf(compensatedG_ - emaG_);
  bool confirmedStep = false;
  if (stepDelta >= STEP_CHANGE_G) {
    ++stepConfirmCount_;
    if (stepConfirmCount_ >= 2) {
      emaG_ = compensatedG_;
      stepConfirmCount_ = 0;
      confirmedStep = true;
    }
  } else {
    stepConfirmCount_ = 0;
    const float alpha = (state_ == NodeMotionState::ACTIVE_CONSUMPTION) ? EMA_ALPHA_ACTIVE : EMA_ALPHA_IDLE;
    emaG_ = alpha * compensatedG_ + (1.0f - alpha) * emaG_;
  }

  updateIdleDisplayHysteresis();

  // 4. State machine: Idle Deadband & Print-State Debouncing
  const float deltaFromReported = emaG_ - lastReportedWeightG_;

  if (state_ == NodeMotionState::IDLE_SETTLED) {
    // Immediate trigger on large step change (>= 25g: spool inserted/removed)
    if (confirmedStep || fabsf(deltaFromReported) >= STEP_CHANGE_G) {
      state_         = NodeMotionState::ACTIVE_CONSUMPTION;
      dropStartMs_   = 0;
      stableAnchorG_ = emaG_;
      stableSinceMs_ = nowMs;
      lastReportMs_  = nowMs;
      return TelemetryTrigger::STEP_CHANGE_DETECTED;
    }

    // Idle deadband: suppress minor +/-0.5g static creep/thermal jitter completely
    if (fabsf(deltaFromReported) <= IDLE_DEADBAND_G) {
      dropStartMs_ = 0;
      return TelemetryTrigger::NONE;
    }

    // Sustained consumption check: weight drop >= 2.0g sustained continuously for 15 seconds
    if (-deltaFromReported >= CONSUMPTION_DROP_G) {
      if (dropStartMs_ == 0) {
        dropStartMs_ = nowMs;
      } else if ((nowMs - dropStartMs_) >= CONSUMPTION_SUSTAIN_MS) {
        state_         = NodeMotionState::ACTIVE_CONSUMPTION;
        dropStartMs_   = 0;
        stableAnchorG_ = emaG_;
        stableSinceMs_ = nowMs;
        lastReportMs_  = nowMs;
        return TelemetryTrigger::ACTIVE_CONSUMPTION_ENTERED;
      }
    } else {
      dropStartMs_ = 0;
    }

    return TelemetryTrigger::NONE;
  }

  // state_ == NodeMotionState::ACTIVE_CONSUMPTION
  if (confirmedStep) {
    stableAnchorG_ = emaG_;
    stableSinceMs_ = nowMs;
    lastReportMs_  = nowMs;
    return TelemetryTrigger::STEP_CHANGE_DETECTED;
  }

  // Check if weight has settled within +/-0.5g for at least SETTLED_HOLD_MS (5s)
  if (fabsf(emaG_ - stableAnchorG_) <= IDLE_DEADBAND_G) {
    if ((nowMs - stableSinceMs_) >= SETTLED_HOLD_MS) {
      state_               = NodeMotionState::IDLE_SETTLED;
      lastReportedWeightG_ = emaG_;
      settledSinceMs_      = nowMs;
      lastReportMs_        = nowMs;
      displayedIntG_       = static_cast<int32_t>(lroundf(emaG_ < 0.0f ? 0.0f : emaG_));
      return TelemetryTrigger::SETTLED_COMMIT;
    }
  } else {
    stableAnchorG_ = emaG_;
    stableSinceMs_ = nowMs;
  }

  // Periodic active update while printing
  if ((nowMs - lastReportMs_) >= ACTIVE_REPORT_INTERVAL_MS) {
    lastReportMs_ = nowMs;
    return TelemetryTrigger::ACTIVE_PERIODIC_UPDATE;
  }

  return TelemetryTrigger::NONE;
}

TelemetryTrigger WeightStabilizer::notifyTagEvent(uint32_t nowMs) {
  if (!initialized_) return TelemetryTrigger::NONE;
  state_         = NodeMotionState::ACTIVE_CONSUMPTION;
  dropStartMs_   = 0;
  stableAnchorG_ = emaG_;
  stableSinceMs_ = nowMs;
  lastReportMs_  = nowMs;
  return TelemetryTrigger::TAG_EVENT_DETECTED;
}

TelemetryTrigger WeightStabilizer::tick(uint32_t nowMs) {
  if (!initialized_) return TelemetryTrigger::NONE;
  if (state_ == NodeMotionState::IDLE_SETTLED && (nowMs - lastReportMs_) >= IDLE_HEARTBEAT_MS) {
    lastReportMs_ = nowMs;
    return TelemetryTrigger::IDLE_HEARTBEAT;
  }
  return TelemetryTrigger::NONE;
}

bool WeightStabilizer::captureTare(float liveTempC, uint32_t nowMs, int32_t* outRawAdc) {
  if (ringCount_ == 0) return false;
  medianRaw_           = computeMedian();
  cal_.tare_raw_adc    = medianRaw_;
  cal_.tare_temp_c     = isfinite(liveTempC) ? liveTempC : cal_.tare_temp_c;
  cal_.has_tare        = true;
  compensatedG_        = 0.0f;
  emaG_                = 0.0f;
  lastReportedWeightG_ = 0.0f;
  displayedIntG_       = 0;
  stableAnchorG_       = 0.0f;
  stableSinceMs_       = nowMs;
  settledSinceMs_      = nowMs;
  dropStartMs_         = 0;
  state_               = NodeMotionState::IDLE_SETTLED;
  if (outRawAdc) *outRawAdc = medianRaw_;
  return true;
}

bool WeightStabilizer::calibrateKnownWeight(float knownGrams, float liveTempC, float* outScaleFactor) {
  if (ringCount_ == 0 || knownGrams <= 1.0f) return false;
  medianRaw_ = computeMedian();
  const int32_t deltaCounts = medianRaw_ - cal_.tare_raw_adc;
  if (abs(deltaCounts) < 100) return false;

  const float tempDeltaC = isfinite(liveTempC) ? (liveTempC - cal_.tare_temp_c) : 0.0f;
  const float effectiveGrams = knownGrams + (tempDeltaC * cal_.grams_per_deg_c);
  if (effectiveGrams <= 1.0f) return false;

  cal_.scale_counts_per_g = static_cast<float>(deltaCounts) / effectiveGrams;
  if (outScaleFactor) *outScaleFactor = cal_.scale_counts_per_g;
  return true;
}

void WeightStabilizer::setDriftCoeff(float gramsPerDegC) {
  if (isfinite(gramsPerDegC)) {
    cal_.grams_per_deg_c = gramsPerDegC;
  }
}

float WeightStabilizer::telemetryWeightGrams() const {
  const float w = (state_ == NodeMotionState::IDLE_SETTLED) ? lastReportedWeightG_ : emaG_;
  return w < 0.0f ? 0.0f : w;
}

const char* WeightStabilizer::telemetryStatusString(TelemetryTrigger trigger) const {
  if (trigger == TelemetryTrigger::SETTLED_COMMIT) return "settled";
  if (trigger == TelemetryTrigger::IDLE_HEARTBEAT) return "idle";
  if (trigger == TelemetryTrigger::STEP_CHANGE_DETECTED || trigger == TelemetryTrigger::TAG_EVENT_DETECTED) {
    return "reading";
  }
  return (state_ == NodeMotionState::ACTIVE_CONSUMPTION) ? "printing" : "idle";
}

bool WeightStabilizer::isSafeForNdefWrite(uint32_t nowMs) const {
  return initialized_ &&
         state_ == NodeMotionState::IDLE_SETTLED &&
         (nowMs - settledSinceMs_) >= SETTLED_HOLD_MS;
}
