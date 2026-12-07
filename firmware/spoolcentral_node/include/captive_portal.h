#pragma once

#include <Arduino.h>
#include <WebServer.h>
#include <DNSServer.h>
#include "nvs_calibration.h"

/**
 * Local SoftAP Captive Portal ("SpoolCentral-Setup") for commissioning the very first
 * HUB_NODE (or re-provisioning via a 5-second button hold / 45-second timeout).
 * Runs 100% non-blockingly from loop().
 */
class CaptivePortal {
 public:
  void begin(NvsCalibrationStore* nvsStore, const String& shortMacId, const String& defaultServerUrl);
  void stop();
  void loop(uint32_t nowMs);

  bool isActive() const { return active_; }
  bool isRebootPending() const { return rebootAtMs_ != 0; }

 private:
  void handleRoot();
  void handleSave();
  void handleRedirect();

  NvsCalibrationStore* nvsStore_ = nullptr;
  WebServer            server_{80};
  DNSServer            dns_;
  String               shortMacId_;
  String               defaultServerUrl_;
  bool                 active_     = false;
  uint32_t             rebootAtMs_ = 0;
};
