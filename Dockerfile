# SpoolCentral — Production Multi-Arch Container (linux/amd64, linux/arm64)
# Uses Node.js 24 LTS with built-in unflagged `node:sqlite` and native `fetch`.
FROM node:24-slim

# Install minimal runtime utilities and clean apt metadata to keep image small
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       curl \
       git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install production dependencies first for optimal Docker layer caching
COPY package*.json ./
RUN npm ci --omit=dev \
  && npm cache clean --force

# Copy application source and runtime assets
COPY src/ ./src/
COPY public/ ./public/
COPY ota/ ./ota/
COPY setup/ ./setup/

# Create persistent writable directories owned by the non-root `node` user
RUN mkdir -p /app/data /app/logs /app/ota \
  && chown -R node:node /app/data /app/logs /app/ota

USER node

EXPOSE 3000

ENV NODE_ENV=production \
    PORT=3000 \
    OTA_DIR=/app/ota \
    LOG_DIR=/app/logs \
    SQLITE_PATH=/app/data/spoolcentral.db

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
