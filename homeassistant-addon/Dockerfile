# SpoolCentral — Home Assistant Supervisor Add-on
# Uses Node.js 24 LTS (`node:sqlite` unflagged + built-in `fetch`) with `jq` and `curl`
# to read `/data/options.json` and auto-discover the Home Assistant Mosquitto MQTT broker
# via `SUPERVISOR_TOKEN` without requiring bashio.
#
# Note: Home Assistant Supervisor builds this add-on using `homeassistant-addon/` as the
# Docker build context, so the application source is fetched from GitHub at build time.
# Pin `SPOOLCENTRAL_REF` to a release tag (e.g. `v0.1.0`) or branch (`main`).

ARG BUILD_FROM=node:24-slim
FROM node:24-slim

ARG SPOOLCENTRAL_REPO=chevyman2002/SpoolCentral
ARG SPOOLCENTRAL_REF=main

LABEL \
  io.hass.name="SpoolCentral" \
  io.hass.description="Real-time 3D printer filament inventory & ESP32-C3 Smart Drybox Node hub with native Home Assistant MQTT Auto-Discovery." \
  io.hass.type="addon" \
  io.hass.version="0.1.0" \
  org.opencontainers.image.source="https://github.com/chevyman2002/SpoolCentral"

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       curl \
       git \
       jq \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Download SpoolCentral source archive and install production dependencies
RUN curl -fsSL "https://github.com/${SPOOLCENTRAL_REPO}/archive/${SPOOLCENTRAL_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /app \
  && npm ci --omit=dev \
  && npm cache clean --force

# Copy add-on entrypoint script and ensure Unix LF line endings + executable bit
COPY run.sh /run.sh
RUN sed -i 's/\r$//' /run.sh \
  && chmod a+x /run.sh

EXPOSE 3000

ENV NODE_ENV=production \
    PORT=3000 \
    DB_CLIENT=sqlite \
    SQLITE_PATH=/data/spoolcentral.db \
    OTA_DIR=/data/ota \
    LOG_DIR=/data/logs

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["/run.sh"]
