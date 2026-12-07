import express from 'express';
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import { pool } from './db.js';
import { encryptSecret, decryptSecret } from './secrets.js';

export const router = express.Router();

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[mqtt]', e);
  res.status(e.status || 500).json({ error: e.message });
});

const httpError = (status, message) => Object.assign(new Error(message), { status });

const DEFAULT_PREFIX = 'spoolcentral';
const DEFAULT_DISCOVERY_PREFIX = 'homeassistant';
const RECONNECT_BASE_MS = 5000;
const RECONNECT_MAX_MS = 60000;
const TEST_CONNECT_TIMEOUT_MS = 4000;

const CONNACK_REASONS = {
  0: 'Connection Accepted',
  1: 'Unacceptable protocol version',
  2: 'Identifier rejected',
  3: 'Server unavailable',
  4: 'Bad user name or password',
  5: 'Not authorized'
};

// ============================================================================
// MQTT 3.1.1 Binary Packet Encoders & Decoders (Zero External Dependencies)
// ============================================================================

/**
 * Encodes an MQTT 3.1.1 variable-byte Remaining Length integer (1 to 4 bytes).
 */
export function encodeRemainingLength(length) {
  if (!Number.isInteger(length) || length < 0 || length > 268_435_455) {
    throw new RangeError(`Invalid MQTT remaining length: ${length}`);
  }
  const bytes = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    bytes.push(encodedByte);
  } while (x > 0);
  return Buffer.from(bytes);
}

/**
 * Decodes an MQTT 3.1.1 variable-byte Remaining Length integer starting at offset.
 * Returns `{ value, bytesUsed }` or `null` if more bytes are needed.
 */
export function decodeRemainingLength(buf, offset = 1) {
  let multiplier = 1;
  let value = 0;
  let idx = offset;
  let bytesUsed = 0;
  while (idx < buf.length) {
    const encodedByte = buf[idx++];
    bytesUsed++;
    value += (encodedByte & 0x7f) * multiplier;
    if ((encodedByte & 0x80) === 0) {
      return { value, bytesUsed };
    }
    multiplier *= 128;
    if (bytesUsed >= 4) {
      throw new Error('Malformed MQTT remaining length (exceeds 4 bytes)');
    }
  }
  return null;
}

function encodeUtf8String(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8');
  if (bytes.length > 0xffff) {
    throw new RangeError(`MQTT UTF-8 string exceeds 65535 bytes (${bytes.length})`);
  }
  const header = Buffer.allocUnsafe(2);
  header.writeUInt16BE(bytes.length, 0);
  return Buffer.concat([header, bytes]);
}

/**
 * Encodes an MQTT 3.1.1 CONNECT packet (0x10).
 */
export function encodeConnect({
  clientId = 'spoolcentral',
  username = '',
  password = '',
  keepalive = 30,
  cleanSession = true,
  willTopic = '',
  willPayload = '',
  willRetain = true,
  willQos = 0
} = {}) {
  const hasWill = typeof willTopic === 'string' && willTopic.length > 0;
  const hasPassword = password != null && String(password).length > 0;
  // Per MQTT 3.1.1 §3.1.2.9 (MQTT-3.1.2-22), if Password Flag is 1, User Name Flag MUST be 1.
  const hasUsername = (username != null && String(username).length > 0) || hasPassword;

  let connectFlags = 0;
  if (cleanSession) connectFlags |= 0x02;
  if (hasWill) {
    connectFlags |= 0x04;
    connectFlags |= ((willQos & 0x03) << 3);
    if (willRetain) connectFlags |= 0x20;
  }
  if (hasUsername) connectFlags |= 0x80;
  if (hasPassword) connectFlags |= 0x40;

  const ka = Math.max(0, Math.min(0xffff, Math.floor(Number(keepalive) || 0)));

  const variableHeader = Buffer.allocUnsafe(10);
  // Protocol Name: "MQTT"
  variableHeader.writeUInt16BE(4, 0);
  variableHeader.write('MQTT', 2, 'ascii');
  // Protocol Level: 4 (MQTT 3.1.1)
  variableHeader[6] = 0x04;
  // Connect Flags
  variableHeader[7] = connectFlags;
  // Keep Alive (seconds)
  variableHeader.writeUInt16BE(ka, 8);

  const payloadParts = [encodeUtf8String(clientId || 'spoolcentral')];
  if (hasWill) {
    payloadParts.push(encodeUtf8String(willTopic));
    payloadParts.push(encodeUtf8String(willPayload ?? ''));
  }
  if (hasUsername) {
    payloadParts.push(encodeUtf8String(username ?? ''));
  }
  if (hasPassword) {
    payloadParts.push(encodeUtf8String(password));
  }

  const payload = Buffer.concat(payloadParts);
  const remaining = encodeRemainingLength(variableHeader.length + payload.length);
  return Buffer.concat([Buffer.from([0x10]), remaining, variableHeader, payload]);
}

/**
 * Encodes an MQTT 3.1.1 PUBLISH packet (0x30, QoS 0 by default).
 */
export function encodePublish(topic, payload, { retain = false, qos = 0, dup = false, packetId = 1 } = {}) {
  if (!topic || typeof topic !== 'string') {
    throw new Error('MQTT publish topic must be a non-empty string');
  }
  const q = qos & 0x03;
  const fixedHeaderByte = 0x30 | (dup ? 0x08 : 0) | (q << 1) | (retain ? 0x01 : 0);

  const topicBuf = encodeUtf8String(topic);
  let varHeader = topicBuf;
  if (q > 0) {
    const idBuf = Buffer.allocUnsafe(2);
    idBuf.writeUInt16BE(packetId & 0xffff, 0);
    varHeader = Buffer.concat([topicBuf, idBuf]);
  }

  let payloadBuf;
  if (Buffer.isBuffer(payload)) {
    payloadBuf = payload;
  } else if (payload == null) {
    payloadBuf = Buffer.alloc(0);
  } else if (typeof payload === 'string') {
    payloadBuf = Buffer.from(payload, 'utf8');
  } else {
    payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  }

  const remaining = encodeRemainingLength(varHeader.length + payloadBuf.length);
  return Buffer.concat([Buffer.from([fixedHeaderByte]), remaining, varHeader, payloadBuf]);
}

/**
 * Encodes an MQTT 3.1.1 PINGREQ packet (0xC0 0x00).
 */
export function encodePingReq() {
  return Buffer.from([0xc0, 0x00]);
}

/**
 * Encodes an MQTT 3.1.1 DISCONNECT packet (0xE0 0x00).
 */
export function encodeDisconnect() {
  return Buffer.from([0xe0, 0x00]);
}

/**
 * Parses and validates an `mqtt://` or `mqtts://` broker URL.
 */
export function parseBrokerUrl(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) throw new Error('MQTT broker URL is required');
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    throw new Error(`Invalid MQTT broker URL: "${str}"`);
  }
  if (parsed.protocol !== 'mqtt:' && parsed.protocol !== 'mqtts:') {
    throw new Error(`Unsupported MQTT protocol "${parsed.protocol}" (use mqtt:// or mqtts://)`);
  }
  if (!parsed.hostname) {
    throw new Error('MQTT broker URL must include a hostname');
  }
  const isTls = parsed.protocol === 'mqtts:';
  const port = parsed.port ? Number(parsed.port) : (isTls ? 8883 : 1883);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid MQTT broker port: ${parsed.port}`);
  }
  return {
    url: str,
    protocol: parsed.protocol,
    tls: isTls,
    host: parsed.hostname,
    port,
    username: parsed.username ? decodeURIComponent(parsed.username) : '',
    password: parsed.password ? decodeURIComponent(parsed.password) : ''
  };
}

// ============================================================================
// Minimal MQTT 3.1.1 Client (node:net / node:tls)
// ============================================================================

export class SimpleMqttClient extends EventEmitter {
  constructor(options = {}) {
    super();
    const parsed = parseBrokerUrl(options.url || options.broker_url);
    this.url = parsed.url;
    this.host = parsed.host;
    this.port = parsed.port;
    this.tls = parsed.tls;
    this.clientId = options.clientId || `spoolcentral_${process.pid}_${Math.random().toString(16).slice(2, 6)}`;
    this.username = options.username !== undefined && options.username !== '' ? String(options.username) : parsed.username;
    this.password = options.password !== undefined && options.password !== '' ? String(options.password) : parsed.password;
    this.keepalive = options.keepalive != null ? Math.max(0, Number(options.keepalive)) : 30;
    this.willTopic = options.willTopic || '';
    this.willPayload = options.willPayload ?? 'offline';
    this.willRetain = options.willRetain !== undefined ? Boolean(options.willRetain) : true;
    this.autoReconnect = options.autoReconnect !== undefined ? Boolean(options.autoReconnect) : true;
    this.reconnectBaseMs = Math.max(100, Number(options.reconnectBaseMs || RECONNECT_BASE_MS));
    this.reconnectMaxMs = Math.max(this.reconnectBaseMs, Number(options.reconnectMaxMs || RECONNECT_MAX_MS));
    this.connectTimeoutMs = Math.max(500, Number(options.connectTimeoutMs || 10000));
    this.rejectUnauthorized = options.rejectUnauthorized !== undefined ? Boolean(options.rejectUnauthorized) : true;

    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.lastError = null;
    this._stopped = false;
    this._rxBuffer = Buffer.alloc(0);
    this._keepaliveTimer = null;
    this._reconnectTimer = null;
    this._connectTimer = null;
    this._awaitingPingResp = false;
    this._reconnectAttempt = 0;
    this._pendingConnect = null;
  }

  _emitError(err) {
    this.lastError = err?.message || String(err);
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
  }

  _clearTimers() {
    if (this._keepaliveTimer) {
      clearInterval(this._keepaliveTimer);
      this._keepaliveTimer = null;
    }
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _startKeepalive() {
    if (this._keepaliveTimer) {
      clearInterval(this._keepaliveTimer);
      this._keepaliveTimer = null;
    }
    if (!this.keepalive || this.keepalive <= 0) return;
    const intervalMs = Math.max(1000, Math.floor(this.keepalive * 750));
    this._awaitingPingResp = false;
    this._keepaliveTimer = setInterval(() => {
      if (!this.connected || !this.socket || this.socket.destroyed) return;
      if (this._awaitingPingResp) {
        const err = new Error('MQTT keepalive PINGRESP timeout');
        this._emitError(err);
        this.socket.destroy(err);
        return;
      }
      this._awaitingPingResp = true;
      try {
        this.socket.write(encodePingReq());
      } catch (err) {
        this._emitError(err);
        this.socket?.destroy();
      }
    }, intervalMs);
    this._keepaliveTimer.unref();
  }

  _scheduleReconnect() {
    if (!this.autoReconnect || this._stopped || this._reconnectTimer) return;
    const delayMs = Math.min(
      this.reconnectMaxMs,
      Math.round(this.reconnectBaseMs * Math.pow(2, this._reconnectAttempt))
    );
    this._reconnectAttempt = Math.min(this._reconnectAttempt + 1, 10);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._stopped) return;
      this.connect().catch(() => {
        // Error already recorded & emitted; next close triggers another backoff step
      });
    }, delayMs);
    this._reconnectTimer.unref();
    this.emit('reconnect_scheduled', { delay_ms: delayMs, attempt: this._reconnectAttempt });
  }

  _settlePendingConnect(err) {
    if (!this._pendingConnect) return;
    const pending = this._pendingConnect;
    this._pendingConnect = null;
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (err) pending.reject(err);
    else pending.resolve();
  }

  _handleData(chunk) {
    this._rxBuffer = this._rxBuffer.length ? Buffer.concat([this._rxBuffer, chunk]) : chunk;

    while (this._rxBuffer.length >= 2) {
      let decoded;
      try {
        decoded = decodeRemainingLength(this._rxBuffer, 1);
      } catch (err) {
        this._emitError(err);
        this._settlePendingConnect(err);
        this.socket?.destroy(err);
        this._rxBuffer = Buffer.alloc(0);
        return;
      }
      if (!decoded) return; // Incomplete remaining length bytes

      const headerLen = 1 + decoded.bytesUsed;
      const packetLen = headerLen + decoded.value;
      if (this._rxBuffer.length < packetLen) return; // Wait for full packet

      const firstByte = this._rxBuffer[0];
      const packetType = firstByte & 0xf0;
      const body = this._rxBuffer.subarray(headerLen, packetLen);
      this._rxBuffer = this._rxBuffer.subarray(packetLen);

      if (packetType === 0x20) {
        // CONNACK
        if (body.length < 2) {
          const err = new Error('Malformed MQTT CONNACK packet');
          this._emitError(err);
          this._settlePendingConnect(err);
          this.socket?.destroy(err);
          return;
        }
        const returnCode = body[1];
        if (returnCode === 0x00) {
          this.connected = true;
          this.connecting = false;
          this.lastError = null;
          this._reconnectAttempt = 0;
          this._startKeepalive();
          this._settlePendingConnect(null);
          this.emit('connect', { sessionPresent: Boolean(body[0] & 0x01) });
        } else {
          const reason = CONNACK_REASONS[returnCode] || `Return code ${returnCode}`;
          const err = new Error(`MQTT broker rejected connection: ${reason}`);
          this.connected = false;
          this.connecting = false;
          this._emitError(err);
          this._settlePendingConnect(err);
          this.socket?.destroy();
          return;
        }
      } else if (packetType === 0xd0) {
        // PINGRESP
        this._awaitingPingResp = false;
        this.emit('pingresp');
      } else if (packetType === 0x30) {
        // PUBLISH (inbound, optional)
        if (body.length >= 2) {
          const topicLen = body.readUInt16BE(0);
          const qos = (firstByte >> 1) & 0x03;
          const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
          if (payloadOffset <= body.length) {
            const topic = body.subarray(2, 2 + topicLen).toString('utf8');
            const payload = body.subarray(payloadOffset);
            this.emit('message', topic, payload);
          }
        }
      }
    }
  }

  /**
   * Opens the TCP/TLS connection and completes the MQTT 3.1.1 CONNECT/CONNACK handshake.
   */
  connect() {
    this._stopped = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    if (this.connected) return Promise.resolve();
    if (this._pendingConnect) return this._pendingConnect.promise;

    this.connecting = true;
    this._rxBuffer = Buffer.alloc(0);

    let resolveConnect;
    let rejectConnect;
    const promise = new Promise((resolve, reject) => {
      resolveConnect = resolve;
      rejectConnect = reject;
    });
    this._pendingConnect = { promise, resolve: resolveConnect, reject: rejectConnect };

    const socket = this.tls
      ? tls.connect({
          host: this.host,
          port: this.port,
          servername: this.host,
          rejectUnauthorized: this.rejectUnauthorized
        })
      : net.createConnection({ host: this.host, port: this.port });

    this.socket = socket;

    this._connectTimer = setTimeout(() => {
      const err = new Error(`MQTT connection timed out after ${this.connectTimeoutMs}ms (${this.host}:${this.port})`);
      this._emitError(err);
      this._settlePendingConnect(err);
      socket.destroy();
    }, this.connectTimeoutMs);
    this._connectTimer.unref();

    const onTransportReady = () => {
      if (this.socket !== socket || this._stopped) return;
      try {
        const packet = encodeConnect({
          clientId: this.clientId,
          username: this.username,
          password: this.password,
          keepalive: this.keepalive,
          cleanSession: true,
          willTopic: this.willTopic,
          willPayload: this.willPayload,
          willRetain: this.willRetain
        });
        socket.write(packet);
      } catch (err) {
        this._emitError(err);
        this._settlePendingConnect(err);
        socket.destroy();
      }
    };

    socket.once(this.tls ? 'secureConnect' : 'connect', onTransportReady);

    socket.on('data', chunk => {
      if (this.socket !== socket) return;
      this._handleData(chunk);
    });

    socket.on('error', err => {
      if (this.socket !== socket) return;
      this._emitError(err);
      this._settlePendingConnect(err);
    });

    socket.on('close', () => {
      if (this.socket !== socket) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.connecting = false;
      this.socket = null;
      if (this._keepaliveTimer) {
        clearInterval(this._keepaliveTimer);
        this._keepaliveTimer = null;
      }
      if (this._connectTimer) {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
      }
      if (this._pendingConnect) {
        this._settlePendingConnect(new Error(this.lastError || 'MQTT connection closed before CONNACK'));
      }
      if (wasConnected) {
        this.emit('disconnect');
      }
      this.emit('close');
      if (!this._stopped) {
        this._scheduleReconnect();
      }
    });

    return promise;
  }

  /**
   * Publishes a QoS 0 message to the broker. Returns true if written, false if disconnected.
   */
  publish(topic, payload, { retain = false } = {}) {
    if (!this.connected || !this.socket || this.socket.destroyed || !this.socket.writable) {
      return false;
    }
    const packet = encodePublish(topic, payload, { retain, qos: 0 });
    this.socket.write(packet);
    return true;
  }

  /**
   * Gracefully sends DISCONNECT, stops reconnect/keepalive timers, and closes the socket.
   */
  disconnect() {
    this._stopped = true;
    this._clearTimers();
    this._settlePendingConnect(new Error('MQTT client disconnected'));

    const sock = this.socket;
    const wasConnected = this.connected;
    this.connected = false;
    this.connecting = false;

    if (!sock || sock.destroyed) {
      this.socket = null;
      return Promise.resolve();
    }

    return new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(forceCloseTimer);
        if (this.socket === sock) this.socket = null;
        resolve();
      };

      const forceCloseTimer = setTimeout(() => {
        if (!sock.destroyed) sock.destroy();
        finish();
      }, 250);
      forceCloseTimer.unref();

      sock.once('close', finish);

      try {
        if (wasConnected && sock.writable) {
          sock.write(encodeDisconnect());
        }
        sock.end();
      } catch {
        sock.destroy();
        finish();
      }
    });
  }
}

// ============================================================================
// Home Assistant MQTT Auto-Discovery & Node Telemetry Payloads
// ============================================================================

function cleanTopicSegment(prefix, fallback) {
  const s = String(prefix || fallback || '').trim().replace(/^\/+|\/+$/g, '');
  return s || fallback;
}

export function sanitizeNodeId(nodeId) {
  const raw = String(nodeId ?? 'unknown').trim();
  const sanitized = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return sanitized || 'unknown';
}

function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Builds the 7 Home Assistant MQTT Auto-Discovery configuration messages
 * grouped under a single ESP32-C3 Smart Drybox Node device.
 */
export function buildHaDiscoveryMessages(node, {
  prefix = DEFAULT_PREFIX,
  discoveryPrefix = DEFAULT_DISCOVERY_PREFIX
} = {}) {
  const cleanPrefix = cleanTopicSegment(prefix, DEFAULT_PREFIX);
  const cleanDiscovery = cleanTopicSegment(discoveryPrefix, DEFAULT_DISCOVERY_PREFIX);
  const rawNodeId = String(node?.node_id || node?.pod_id || 'unknown');
  const safeId = sanitizeNodeId(rawNodeId);

  const stateTopic = `${cleanPrefix}/nodes/${safeId}/state`;
  const availabilityTopic = `${cleanPrefix}/status`;

  const device = {
    identifiers: [`spoolcentral_${safeId}`],
    name: `SpoolCentral ${node?.bay_name || rawNodeId}`,
    manufacturer: 'SpoolCentral',
    model: 'ESP32-C3 Smart Drybox Node'
  };
  if (node?.firmware_version) {
    device.sw_version = String(node.firmware_version);
  }

  const common = {
    state_topic: stateTopic,
    availability_topic: availabilityTopic,
    payload_available: 'online',
    payload_not_available: 'offline',
    device
  };

  const entities = [
    {
      component: 'sensor',
      key: 'net_filament',
      config: {
        ...common,
        name: 'Net Filament',
        unique_id: `spoolcentral_${safeId}_net_filament`,
        object_id: `spoolcentral_${safeId}_net_filament`,
        device_class: 'weight',
        unit_of_measurement: 'g',
        state_class: 'measurement',
        value_template: '{{ value_json.net_filament_g }}'
      }
    },
    {
      component: 'sensor',
      key: 'filament_remaining',
      config: {
        ...common,
        name: 'Filament Remaining',
        unique_id: `spoolcentral_${safeId}_filament_remaining`,
        object_id: `spoolcentral_${safeId}_filament_remaining`,
        unit_of_measurement: '%',
        state_class: 'measurement',
        icon: 'mdi:printer-3d-nozzle',
        value_template: '{{ value_json.remaining_pct }}'
      }
    },
    {
      component: 'sensor',
      key: 'humidity',
      config: {
        ...common,
        name: 'Humidity',
        unique_id: `spoolcentral_${safeId}_humidity`,
        object_id: `spoolcentral_${safeId}_humidity`,
        device_class: 'humidity',
        unit_of_measurement: '%',
        state_class: 'measurement',
        value_template: '{{ value_json.humidity_pct }}'
      }
    },
    {
      component: 'sensor',
      key: 'temperature',
      config: {
        ...common,
        name: 'Temperature',
        unique_id: `spoolcentral_${safeId}_temperature`,
        object_id: `spoolcentral_${safeId}_temperature`,
        device_class: 'temperature',
        unit_of_measurement: '°C',
        state_class: 'measurement',
        value_template: '{{ value_json.temp_c }}'
      }
    },
    {
      component: 'sensor',
      key: 'active_filament',
      config: {
        ...common,
        name: 'Active Filament',
        unique_id: `spoolcentral_${safeId}_active_filament`,
        object_id: `spoolcentral_${safeId}_active_filament`,
        icon: 'mdi:spool',
        json_attributes_topic: stateTopic,
        value_template: '{{ value_json.spool_label }}'
      }
    },
    {
      component: 'binary_sensor',
      key: 'desiccant_alert',
      config: {
        ...common,
        name: 'Desiccant Alert',
        unique_id: `spoolcentral_${safeId}_desiccant_alert`,
        object_id: `spoolcentral_${safeId}_desiccant_alert`,
        device_class: 'moisture',
        payload_on: 'ON',
        payload_off: 'OFF',
        value_template: "{{ 'ON' if value_json.desiccant_alert else 'OFF' }}"
      }
    },
    {
      component: 'binary_sensor',
      key: 'low_filament_alert',
      config: {
        ...common,
        name: 'Low Filament Alert',
        unique_id: `spoolcentral_${safeId}_low_filament_alert`,
        object_id: `spoolcentral_${safeId}_low_filament_alert`,
        device_class: 'problem',
        payload_on: 'ON',
        payload_off: 'OFF',
        value_template: "{{ 'ON' if value_json.low_filament_alert else 'OFF' }}"
      }
    }
  ];

  return entities.map(({ component, key, config }) => ({
    topic: `${cleanDiscovery}/${component}/spoolcentral_${safeId}/${key}/config`,
    payload: config,
    retain: true
  }));
}

/**
 * Builds the retained JSON state message for a single node.
 */
export function buildNodeStateMessage(node, { prefix = DEFAULT_PREFIX } = {}) {
  const cleanPrefix = cleanTopicSegment(prefix, DEFAULT_PREFIX);
  const rawNodeId = String(node?.node_id || node?.pod_id || 'unknown');
  const safeId = sanitizeNodeId(rawNodeId);

  const brand = node?.brand || null;
  const material = node?.material || null;
  const colorName = node?.color_name || node?.color || null;
  const derivedLabel = [brand, colorName, material].filter(Boolean).join(' ').trim();
  const spoolLabel = (typeof node?.spool_label === 'string' && node.spool_label.trim())
    ? node.spool_label.trim()
    : (derivedLabel || 'Empty');

  const payload = {
    net_filament_g: numOrNull(node?.net_filament_g ?? node?.net_filament_grams),
    remaining_pct: numOrNull(node?.remaining_pct ?? node?.remaining_percentage),
    humidity_pct: numOrNull(node?.humidity_pct),
    temp_c: numOrNull(node?.temp_c),
    spool_label: spoolLabel,
    desiccant_alert: Boolean(node?.desiccant_alert || node?.recharge_desiccant),
    low_filament_alert: Boolean(node?.low_filament_alert),
    bay_name: node?.bay_name || rawNodeId,
    brand,
    material,
    color_name: colorName,
    color_hex: node?.color_hex || null,
    remaining_meters: numOrNull(node?.remaining_meters),
    rfid_reader: node?.rfid_reader || null,
    updated_at: node?.updated_at || node?.last_heartbeat_at || new Date().toISOString()
  };

  return {
    topic: `${cleanPrefix}/nodes/${safeId}/state`,
    payload,
    retain: true
  };
}

// ============================================================================
// Runtime Manager & Configuration Persistence
// ============================================================================

let activeClient = null;
let activeConfig = readEnvConfig();
let lastPublishAt = null;
let lastError = null;
// Maps sanitized nodeId -> metadata signature ("bay_name|firmware_version")
const discoveredNodes = new Map();

function safeEncryptPassword(plain) {
  if (!plain) return '';
  if (process.platform !== 'win32') return String(plain);
  try {
    return encryptSecret(String(plain));
  } catch (err) {
    console.warn('[mqtt] DPAPI encryption unavailable, storing value directly:', err.message);
    return String(plain);
  }
}

function safeDecryptPassword(val) {
  if (!val) return '';
  try {
    return decryptSecret(String(val));
  } catch (err) {
    console.warn('[mqtt] Failed to decrypt stored MQTT password:', err.message);
    return '';
  }
}

function readEnvConfig() {
  const url = String(process.env.MQTT_URL || '').trim();
  const username = String(process.env.MQTT_USER || '').trim();
  const password = safeDecryptPassword(process.env.MQTT_PASSWORD || '');
  const prefix = cleanTopicSegment(process.env.MQTT_PREFIX, DEFAULT_PREFIX);
  const discoveryPrefix = cleanTopicSegment(process.env.HA_DISCOVERY_PREFIX, DEFAULT_DISCOVERY_PREFIX);
  return {
    enabled: Boolean(url),
    broker_url: url,
    username,
    password,
    prefix,
    discovery_prefix: discoveryPrefix
  };
}

function normalizeConfigInput(raw, fallback = readEnvConfig()) {
  const brokerUrl = raw.broker_url !== undefined
    ? String(raw.broker_url || '').trim()
    : (raw.url !== undefined ? String(raw.url || '').trim() : fallback.broker_url);
  const username = raw.username !== undefined ? String(raw.username || '').trim() : fallback.username;

  let password = fallback.password;
  if (raw.clear_password === true || raw.password === '') {
    password = '';
  } else if (typeof raw.password === 'string' && raw.password.length > 0) {
    password = safeDecryptPassword(raw.password);
  }

  const prefix = cleanTopicSegment(
    raw.prefix !== undefined ? raw.prefix : fallback.prefix,
    DEFAULT_PREFIX
  );
  const discoveryPrefix = cleanTopicSegment(
    raw.discovery_prefix !== undefined ? raw.discovery_prefix : fallback.discovery_prefix,
    DEFAULT_DISCOVERY_PREFIX
  );
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(brokerUrl);

  return {
    enabled,
    broker_url: brokerUrl,
    username,
    password,
    prefix,
    discovery_prefix: discoveryPrefix
  };
}

function validateTopicPrefix(prefix, label) {
  if (!prefix || /[+#\0\r\n]/.test(prefix)) {
    throw httpError(400, `${label} must be a valid MQTT topic prefix without '+', '#', or control characters`);
  }
}

async function loadPersistedConfig() {
  const envCfg = readEnvConfig();
  try {
    const [[row]] = await pool.query('SELECT mqtt_config_json FROM pod_config WHERE id = 1');
    if (row && row.mqtt_config_json) {
      const parsed = typeof row.mqtt_config_json === 'string'
        ? JSON.parse(row.mqtt_config_json)
        : row.mqtt_config_json;
      if (parsed && typeof parsed === 'object') {
        return normalizeConfigInput(parsed, envCfg);
      }
    }
  } catch (err) {
    // Gracefully handle missing column/table or unreachable DB in isolated tests
    const code = err?.code || '';
    if (code !== 'ER_BAD_FIELD_ERROR' && code !== 'ER_NO_SUCH_TABLE') {
      // Do not fail startup if DB is offline during unit tests
    }
  }
  return envCfg;
}

async function savePersistedConfig(cfg) {
  const serialized = JSON.stringify({
    enabled: Boolean(cfg.enabled),
    broker_url: cfg.broker_url || '',
    username: cfg.username || '',
    password: cfg.password ? safeEncryptPassword(cfg.password) : '',
    prefix: cfg.prefix || DEFAULT_PREFIX,
    discovery_prefix: cfg.discovery_prefix || DEFAULT_DISCOVERY_PREFIX
  });

  try {
    await pool.query('UPDATE pod_config SET mqtt_config_json = ? WHERE id = 1', [serialized]);
    return true;
  } catch (err) {
    if (err?.code === 'ER_BAD_FIELD_ERROR') {
      // Self-heal additive column if migrate.js has not added mqtt_config_json yet
      await pool.query('ALTER TABLE pod_config ADD COLUMN mqtt_config_json TEXT NULL');
      await pool.query('UPDATE pod_config SET mqtt_config_json = ? WHERE id = 1', [serialized]);
      return true;
    }
    throw err;
  }
}

async function loadAllNodesFromDb() {
  try {
    const { NODE_SPOOL_JOIN_SQL, decorateNode } = await import('./nodes.js');
    const [rows] = await pool.query(`${NODE_SPOOL_JOIN_SQL} ORDER BY p.pod_id`);
    return rows.map(decorateNode);
  } catch {
    return [];
  }
}

export function getMqttStatus() {
  return {
    enabled: Boolean(activeConfig.enabled),
    connected: Boolean(activeClient?.connected),
    broker_url: activeConfig.broker_url || '',
    username: activeConfig.username || '',
    has_password: Boolean(activeConfig.password),
    prefix: activeConfig.prefix || DEFAULT_PREFIX,
    discovery_prefix: activeConfig.discovery_prefix || DEFAULT_DISCOVERY_PREFIX,
    discovered_nodes_count: discoveredNodes.size,
    last_publish_at: lastPublishAt,
    last_error: lastError
  };
}

/**
 * Publishes Home Assistant discovery (if not yet sent or metadata changed) and current node state.
 * Safe to call on every telemetry event; no-ops cleanly when MQTT is disabled or disconnected.
 */
export function publishNodeTelemetryToMqtt(nodeState, { forceDiscovery = false } = {}) {
  if (!activeClient || !activeClient.connected || !nodeState) {
    return { published: false, discovery_published: false, reason: 'not_connected' };
  }

  const rawNodeId = String(nodeState.node_id || nodeState.pod_id || '');
  if (!rawNodeId) {
    return { published: false, discovery_published: false, reason: 'missing_node_id' };
  }

  const safeId = sanitizeNodeId(rawNodeId);
  const metaSig = `${nodeState.bay_name || ''}|${nodeState.firmware_version || ''}`;
  let discoveryPublished = false;

  if (forceDiscovery || discoveredNodes.get(safeId) !== metaSig) {
    const discoveryMsgs = buildHaDiscoveryMessages(nodeState, {
      prefix: activeConfig.prefix,
      discoveryPrefix: activeConfig.discovery_prefix
    });
    for (const msg of discoveryMsgs) {
      activeClient.publish(msg.topic, msg.payload, { retain: msg.retain });
    }
    discoveredNodes.set(safeId, metaSig);
    discoveryPublished = true;
  }

  const stateMsg = buildNodeStateMessage(nodeState, { prefix: activeConfig.prefix });
  const ok = activeClient.publish(stateMsg.topic, stateMsg.payload, { retain: stateMsg.retain });
  if (ok) {
    lastPublishAt = new Date().toISOString();
  }

  return {
    published: ok,
    discovery_published: discoveryPublished,
    topic: stateMsg.topic
  };
}

/**
 * Publishes Home Assistant discovery configs and current state for all nodes in MariaDB.
 */
export async function publishAllNodesDiscovery({ forceDiscovery = true } = {}) {
  if (!activeClient || !activeClient.connected) {
    return { ok: false, nodes_published: 0, entities_published: 0 };
  }
  const nodes = await loadAllNodesFromDb();
  let nodesPublished = 0;
  let entitiesPublished = 0;
  for (const node of nodes) {
    const res = publishNodeTelemetryToMqtt(node, { forceDiscovery });
    if (res.published) {
      nodesPublished++;
      if (res.discovery_published) entitiesPublished += 7;
    }
  }
  return {
    ok: true,
    nodes_published: nodesPublished,
    entities_published: entitiesPublished,
    last_publish_at: lastPublishAt
  };
}

/**
 * Cleanly stops the active MQTT client, publishing retained "offline" availability first.
 */
export async function stopMqtt() {
  const client = activeClient;
  activeClient = null;
  discoveredNodes.clear();
  if (!client) return;
  try {
    if (client.connected) {
      const statusTopic = `${cleanTopicSegment(activeConfig.prefix, DEFAULT_PREFIX)}/status`;
      client.publish(statusTopic, 'offline', { retain: true });
    }
  } catch { /* ignore */ }
  await client.disconnect();
}

/**
 * Initializes (or re-initializes) the active MQTT connection from merged env + MariaDB config,
 * or from an explicit config override (useful in tests and after settings updates).
 */
export async function initMqttFromConfig(overrideConfig = null) {
  await stopMqtt();
  lastError = null;

  activeConfig = overrideConfig
    ? normalizeConfigInput(overrideConfig, readEnvConfig())
    : await loadPersistedConfig();

  if (!activeConfig.enabled || !activeConfig.broker_url) {
    return getMqttStatus();
  }

  let parsed;
  try {
    parsed = parseBrokerUrl(activeConfig.broker_url);
  } catch (err) {
    lastError = err.message;
    return getMqttStatus();
  }

  const statusTopic = `${cleanTopicSegment(activeConfig.prefix, DEFAULT_PREFIX)}/status`;
  const client = new SimpleMqttClient({
    url: parsed.url,
    username: activeConfig.username,
    password: activeConfig.password,
    keepalive: 30,
    willTopic: statusTopic,
    willPayload: 'offline',
    willRetain: true,
    autoReconnect: true,
    reconnectBaseMs: RECONNECT_BASE_MS,
    reconnectMaxMs: RECONNECT_MAX_MS
  });

  client.on('connect', () => {
    if (activeClient !== client) return;
    lastError = null;
    discoveredNodes.clear();
    client.publish(statusTopic, 'online', { retain: true });
    publishAllNodesDiscovery({ forceDiscovery: true }).catch(() => {});
  });

  client.on('error', err => {
    if (activeClient !== client) return;
    lastError = err?.message || String(err);
  });

  activeClient = client;

  try {
    await client.connect();
  } catch (err) {
    lastError = err?.message || String(err);
  }

  return getMqttStatus();
}

// ============================================================================
// Express API Routes
// ============================================================================

router.get('/api/mqtt/status', (req, res) => {
  res.json(getMqttStatus());
});

router.post('/api/mqtt/settings', wrap(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nextCfg = normalizeConfigInput(body, activeConfig);

  validateTopicPrefix(nextCfg.prefix, 'prefix');
  validateTopicPrefix(nextCfg.discovery_prefix, 'discovery_prefix');

  if (nextCfg.enabled) {
    if (!nextCfg.broker_url) {
      throw httpError(400, 'broker_url is required when MQTT is enabled');
    }
    try {
      parseBrokerUrl(nextCfg.broker_url);
    } catch (err) {
      throw httpError(400, err.message);
    }
  } else if (nextCfg.broker_url) {
    try {
      parseBrokerUrl(nextCfg.broker_url);
    } catch (err) {
      throw httpError(400, err.message);
    }
  }

  await savePersistedConfig(nextCfg);
  const status = await initMqttFromConfig(nextCfg);
  res.json(status);
}));

router.post('/api/mqtt/test', wrap(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const candidateUrl = body.broker_url !== undefined
    ? String(body.broker_url || '').trim()
    : (body.url !== undefined ? String(body.url || '').trim() : activeConfig.broker_url);

  if (!candidateUrl) {
    throw httpError(400, 'broker_url is required to test MQTT connection');
  }

  let parsed;
  try {
    parsed = parseBrokerUrl(candidateUrl);
  } catch (err) {
    throw httpError(400, err.message);
  }

  const username = body.username !== undefined ? String(body.username || '').trim() : activeConfig.username;
  const password = body.password !== undefined && body.password !== ''
    ? String(body.password)
    : (body.clear_password ? '' : activeConfig.password);

  const testClient = new SimpleMqttClient({
    url: parsed.url,
    username,
    password,
    clientId: `spoolcentral_test_${Date.now().toString(36)}`,
    keepalive: 15,
    autoReconnect: false,
    connectTimeoutMs: TEST_CONNECT_TIMEOUT_MS
  });

  const startedAt = Date.now();
  try {
    await testClient.connect();
    const latencyMs = Date.now() - startedAt;
    res.json({ ok: true, broker_url: parsed.url, latency_ms: latencyMs });
  } catch (err) {
    res.json({
      ok: false,
      broker_url: parsed.url,
      latency_ms: Date.now() - startedAt,
      error: err?.message || 'MQTT connection failed'
    });
  } finally {
    await testClient.disconnect().catch(() => {});
  }
}));

router.post('/api/mqtt/publish-discovery', wrap(async (req, res) => {
  if (!activeClient || !activeClient.connected) {
    throw httpError(400, 'MQTT broker is not connected');
  }
  const result = await publishAllNodesDiscovery({ forceDiscovery: true });
  res.json({ ...result, status: getMqttStatus() });
}));
