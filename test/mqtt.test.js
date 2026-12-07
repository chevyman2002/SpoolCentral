import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import express from 'express';
import { createServer } from 'node:http';
import {
  SimpleMqttClient,
  encodeRemainingLength,
  decodeRemainingLength,
  encodeConnect,
  encodePublish,
  encodePingReq,
  encodeDisconnect,
  buildHaDiscoveryMessages,
  buildNodeStateMessage,
  initMqttFromConfig,
  publishNodeTelemetryToMqtt,
  stopMqtt,
  getMqttStatus,
  router as mqttRouter
} from '../src/mqtt.js';
import { pool } from '../src/db.js';

/**
 * Minimal in-process MQTT 3.1.1 mock broker over node:net.
 * Parses CONNECT, PUBLISH, PINGREQ, and DISCONNECT packets accurately (including multi-byte varints).
 */
async function startMockMqttBroker({ connackCode = 0x00, silent = false } = {}) {
  const connects = [];
  const publishes = [];
  let pingCount = 0;
  let disconnectCount = 0;
  const activeSockets = new Set();

  function parseConnectBody(body) {
    let offset = 0;
    const readStr = () => {
      const len = body.readUInt16BE(offset);
      offset += 2;
      const val = body.subarray(offset, offset + len).toString('utf8');
      offset += len;
      return val;
    };
    const protocolName = readStr();
    const protocolLevel = body[offset++];
    const flags = body[offset++];
    const keepalive = body.readUInt16BE(offset);
    offset += 2;

    const clientId = readStr();
    const hasWill = Boolean(flags & 0x04);
    const willRetain = Boolean(flags & 0x20);
    const hasUser = Boolean(flags & 0x80);
    const hasPass = Boolean(flags & 0x40);

    const willTopic = hasWill ? readStr() : null;
    const willPayload = hasWill ? readStr() : null;
    const username = hasUser ? readStr() : null;
    const password = hasPass ? readStr() : null;

    return {
      protocolName,
      protocolLevel,
      flags,
      keepalive,
      clientId,
      willTopic,
      willPayload,
      willRetain,
      username,
      password
    };
  }

  const server = net.createServer(socket => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
    let rx = Buffer.alloc(0);

    socket.on('data', chunk => {
      rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;

      while (rx.length >= 2) {
        const rem = decodeRemainingLength(rx, 1);
        if (!rem) break;
        const headerLen = 1 + rem.bytesUsed;
        const totalLen = headerLen + rem.value;
        if (rx.length < totalLen) break;

        const firstByte = rx[0];
        const type = firstByte & 0xf0;
        const body = rx.subarray(headerLen, totalLen);
        rx = rx.subarray(totalLen);

        if (type === 0x10) {
          // CONNECT
          connects.push(parseConnectBody(body));
          if (!silent) {
            socket.write(Buffer.from([0x20, 0x02, 0x00, connackCode]));
            if (connackCode !== 0x00) {
              socket.end();
            }
          }
        } else if (type === 0x30) {
          // PUBLISH
          const retain = Boolean(firstByte & 0x01);
          const qos = (firstByte >> 1) & 0x03;
          const topicLen = body.readUInt16BE(0);
          const topic = body.subarray(2, 2 + topicLen).toString('utf8');
          const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
          const payload = body.subarray(payloadOffset).toString('utf8');
          publishes.push({ topic, payload, retain, qos });
        } else if (type === 0xc0) {
          // PINGREQ
          pingCount++;
          socket.write(Buffer.from([0xd0, 0x00]));
        } else if (type === 0xe0) {
          // DISCONNECT
          disconnectCount++;
          socket.end();
        }
      }
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    port,
    url: `mqtt://127.0.0.1:${port}`,
    connects,
    publishes,
    get pingCount() { return pingCount; },
    get disconnectCount() { return disconnectCount; },
    async close() {
      for (const s of activeSockets) s.destroy();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

async function waitFor(predicate, timeoutMs = 6000, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(r => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

// ============================================================================
// 1. Binary Framing Tests (CONNECT, PUBLISH, Remaining-Length Varint >127B)
// ============================================================================

test('encodeRemainingLength / decodeRemainingLength handle 1-byte and multi-byte varints', () => {
  assert.deepEqual([...encodeRemainingLength(0)], [0x00]);
  assert.deepEqual([...encodeRemainingLength(127)], [0x7f]);
  assert.deepEqual([...encodeRemainingLength(128)], [0x80, 0x01]);
  assert.deepEqual([...encodeRemainingLength(321)], [0xc1, 0x02]);
  assert.deepEqual([...encodeRemainingLength(16383)], [0xff, 0x7f]);
  assert.deepEqual([...encodeRemainingLength(16384)], [0x80, 0x80, 0x01]);

  for (const val of [0, 1, 127, 128, 512, 16383, 16384, 2_097_151, 2_097_152]) {
    const enc = encodeRemainingLength(val);
    const frame = Buffer.concat([Buffer.from([0x30]), enc]);
    const dec = decodeRemainingLength(frame, 1);
    assert.equal(dec.value, val);
    assert.equal(dec.bytesUsed, enc.length);
  }
});

test('encodeConnect encodes MQTT 3.1.1 header, flags, LWT, username, and password', () => {
  const pkt = encodeConnect({
    clientId: 'spoolcentral-01',
    username: 'ha_user',
    password: 'ha_secret_password',
    keepalive: 45,
    willTopic: 'spoolcentral/status',
    willPayload: 'offline',
    willRetain: true
  });

  // Fixed header: CONNECT (0x10)
  assert.equal(pkt[0], 0x10);
  const rem = decodeRemainingLength(pkt, 1);
  assert.equal(1 + rem.bytesUsed + rem.value, pkt.length);

  const body = pkt.subarray(1 + rem.bytesUsed);
  // Protocol Name: 0x00 0x04 "MQTT", Protocol Level: 0x04
  assert.equal(body.readUInt16BE(0), 4);
  assert.equal(body.subarray(2, 6).toString('ascii'), 'MQTT');
  assert.equal(body[6], 0x04);
  // Flags: username(0x80) | password(0x40) | willRetain(0x20) | willFlag(0x04) | cleanSession(0x02) = 0xE6
  assert.equal(body[7], 0xe6);
  // Keepalive: 45s
  assert.equal(body.readUInt16BE(8), 45);

  // Verify ping & disconnect fixed packets
  assert.deepEqual([...encodePingReq()], [0xc0, 0x00]);
  assert.deepEqual([...encodeDisconnect()], [0xe0, 0x00]);
});

test('encodePublish handles multi-byte remaining length for >127-byte HA discovery JSON', () => {
  const discoveryMsgs = buildHaDiscoveryMessages({
    node_id: 'Node-Bay-01',
    bay_name: 'Drybox Bay 1',
    firmware_version: '8.4.0'
  });
  const first = discoveryMsgs[0];
  const jsonStr = JSON.stringify(first.payload);
  assert.ok(Buffer.byteLength(jsonStr, 'utf8') > 127, 'HA discovery JSON payload should exceed 127 bytes');

  const pkt = encodePublish(first.topic, first.payload, { retain: true });
  // Fixed header: PUBLISH (0x30) + RETAIN (0x01) = 0x31
  assert.equal(pkt[0], 0x31);

  const rem = decodeRemainingLength(pkt, 1);
  assert.ok(rem.bytesUsed >= 2, 'Remaining length >127 bytes must use >=2 varint bytes');
  assert.equal(1 + rem.bytesUsed + rem.value, pkt.length);

  const body = pkt.subarray(1 + rem.bytesUsed);
  const topicLen = body.readUInt16BE(0);
  const decodedTopic = body.subarray(2, 2 + topicLen).toString('utf8');
  const decodedPayload = JSON.parse(body.subarray(2 + topicLen).toString('utf8'));

  assert.equal(decodedTopic, first.topic);
  assert.deepEqual(decodedPayload, first.payload);
});

// ============================================================================
// 2. Home Assistant Auto-Discovery Builder Tests
// ============================================================================

test('buildHaDiscoveryMessages generates all 7 HA entities with shared device & availability topic', () => {
  const msgs = buildHaDiscoveryMessages(
    {
      node_id: 'Bay-01 (CoreOne)',
      bay_name: 'CORE One Bay 1',
      firmware_version: '8.4'
    },
    { prefix: 'spoolcentral', discoveryPrefix: 'homeassistant' }
  );

  assert.equal(msgs.length, 7);

  const expectedSafeId = 'bay_01_coreone';
  const expectedStateTopic = `spoolcentral/nodes/${expectedSafeId}/state`;
  const expectedAvailTopic = 'spoolcentral/status';

  for (const m of msgs) {
    assert.equal(m.retain, true);
    assert.equal(m.payload.state_topic, expectedStateTopic);
    assert.equal(m.payload.availability_topic, expectedAvailTopic);
    assert.equal(m.payload.payload_available, 'online');
    assert.equal(m.payload.payload_not_available, 'offline');
    assert.deepEqual(m.payload.device, {
      identifiers: [`spoolcentral_${expectedSafeId}`],
      name: 'SpoolCentral CORE One Bay 1',
      manufacturer: 'SpoolCentral',
      model: 'ESP32-C3 Smart Drybox Node',
      sw_version: '8.4'
    });
  }

  const byName = Object.fromEntries(msgs.map(m => [m.payload.name, m]));

  // 1. Net Filament
  assert.ok(byName['Net Filament'].topic.startsWith('homeassistant/sensor/'));
  assert.equal(byName['Net Filament'].payload.device_class, 'weight');
  assert.equal(byName['Net Filament'].payload.unit_of_measurement, 'g');
  assert.equal(byName['Net Filament'].payload.state_class, 'measurement');
  assert.equal(byName['Net Filament'].payload.value_template, '{{ value_json.net_filament_g }}');

  // 2. Filament Remaining
  assert.ok(byName['Filament Remaining'].topic.startsWith('homeassistant/sensor/'));
  assert.equal(byName['Filament Remaining'].payload.unit_of_measurement, '%');
  assert.equal(byName['Filament Remaining'].payload.state_class, 'measurement');
  assert.equal(byName['Filament Remaining'].payload.icon, 'mdi:printer-3d-nozzle');
  assert.equal(byName['Filament Remaining'].payload.value_template, '{{ value_json.remaining_pct }}');

  // 3. Humidity
  assert.ok(byName['Humidity'].topic.startsWith('homeassistant/sensor/'));
  assert.equal(byName['Humidity'].payload.device_class, 'humidity');
  assert.equal(byName['Humidity'].payload.unit_of_measurement, '%');
  assert.equal(byName['Humidity'].payload.state_class, 'measurement');
  assert.equal(byName['Humidity'].payload.value_template, '{{ value_json.humidity_pct }}');

  // 4. Temperature
  assert.ok(byName['Temperature'].topic.startsWith('homeassistant/sensor/'));
  assert.equal(byName['Temperature'].payload.device_class, 'temperature');
  assert.equal(byName['Temperature'].payload.unit_of_measurement, '°C');
  assert.equal(byName['Temperature'].payload.state_class, 'measurement');
  assert.equal(byName['Temperature'].payload.value_template, '{{ value_json.temp_c }}');

  // 5. Active Filament
  assert.ok(byName['Active Filament'].topic.startsWith('homeassistant/sensor/'));
  assert.equal(byName['Active Filament'].payload.icon, 'mdi:spool');
  assert.equal(byName['Active Filament'].payload.value_template, '{{ value_json.spool_label }}');

  // 6. Desiccant Alert
  assert.ok(byName['Desiccant Alert'].topic.startsWith('homeassistant/binary_sensor/'));
  assert.equal(byName['Desiccant Alert'].payload.device_class, 'moisture');
  assert.equal(byName['Desiccant Alert'].payload.payload_on, 'ON');
  assert.equal(byName['Desiccant Alert'].payload.payload_off, 'OFF');
  assert.equal(byName['Desiccant Alert'].payload.value_template, "{{ 'ON' if value_json.desiccant_alert else 'OFF' }}");

  // 7. Low Filament Alert
  assert.ok(byName['Low Filament Alert'].topic.startsWith('homeassistant/binary_sensor/'));
  assert.equal(byName['Low Filament Alert'].payload.device_class, 'problem');
  assert.equal(byName['Low Filament Alert'].payload.payload_on, 'ON');
  assert.equal(byName['Low Filament Alert'].payload.payload_off, 'OFF');
  assert.equal(byName['Low Filament Alert'].payload.value_template, "{{ 'ON' if value_json.low_filament_alert else 'OFF' }}");

  // State payload verification
  const stateMsg = buildNodeStateMessage({
    node_id: 'Bay-01 (CoreOne)',
    bay_name: 'CORE One Bay 1',
    net_filament_g: 642.5,
    remaining_percentage: 64.3,
    humidity_pct: 17.4,
    temp_c: 23.1,
    brand: 'Prusament',
    material: 'PLA',
    color_name: 'Galaxy Black',
    color_hex: '#1B1D21',
    remaining_meters: 215.4,
    rfid_reader: 'pn532',
    desiccant_alert: false,
    low_filament_alert: false
  });
  assert.equal(stateMsg.topic, expectedStateTopic);
  assert.equal(stateMsg.payload.spool_label, 'Prusament Galaxy Black PLA');
  assert.equal(stateMsg.payload.net_filament_g, 642.5);
  assert.equal(stateMsg.payload.remaining_pct, 64.3);
  assert.equal(stateMsg.payload.humidity_pct, 17.4);
  assert.equal(stateMsg.payload.temp_c, 23.1);
  assert.equal(stateMsg.payload.brand, 'Prusament');
  assert.equal(stateMsg.payload.material, 'PLA');
  assert.equal(stateMsg.payload.color_name, 'Galaxy Black');
  assert.equal(stateMsg.payload.color_hex, '#1B1D21');
  assert.equal(stateMsg.payload.remaining_meters, 215.4);
  assert.equal(stateMsg.payload.rfid_reader, 'pn532');
  assert.ok(stateMsg.payload.updated_at);
});

// ============================================================================
// 3. End-to-End Mock MQTT 3.1.1 Broker Integration Tests
// ============================================================================

test('End-to-end CONNECT + LWT + HA Discovery + State Publish + Clean Disconnect against mock broker', async () => {
  const broker = await startMockMqttBroker();
  try {
    const status = await initMqttFromConfig({
      enabled: true,
      broker_url: broker.url,
      username: 'mqtt_tester',
      password: 'secret_mqtt_password',
      prefix: 'spoolcentral_test',
      discovery_prefix: 'homeassistant'
    });

    assert.equal(status.enabled, true);
    assert.equal(status.connected, true);
    assert.equal(status.username, 'mqtt_tester');
    assert.equal(status.has_password, true);
    assert.equal('password' in status, false, 'Status must never expose plaintext password');

    // Verify CONNECT packet with LWT availability & auth
    await waitFor(() => broker.connects.length >= 1);
    const conn = broker.connects[0];
    assert.equal(conn.protocolName, 'MQTT');
    assert.equal(conn.protocolLevel, 4);
    assert.equal(conn.username, 'mqtt_tester');
    assert.equal(conn.password, 'secret_mqtt_password');
    assert.equal(conn.willTopic, 'spoolcentral_test/status');
    assert.equal(conn.willPayload, 'offline');
    assert.equal(conn.willRetain, true);

    // Verify retained "online" availability publish on connect
    await waitFor(() => broker.publishes.some(p => p.topic === 'spoolcentral_test/status' && p.payload === 'online'));
    const onlineMsg = broker.publishes.find(p => p.topic === 'spoolcentral_test/status' && p.payload === 'online');
    assert.equal(onlineMsg.retain, true);

    // Publish telemetry for a new node -> should emit 7 retained HA discovery configs + 1 state message
    const pubRes = publishNodeTelemetryToMqtt({
      node_id: 'Drybox-E2E-01',
      bay_name: 'E2E Bay 1',
      firmware_version: '8.4.0',
      net_filament_g: 512.4,
      remaining_percentage: 51.2,
      humidity_pct: 19.8,
      temp_c: 24.5,
      brand: 'Overture',
      material: 'PETG',
      color_name: 'Space Gray',
      color_hex: '#5A606A',
      remaining_meters: 168.0,
      rfid_reader: 'pn532',
      desiccant_alert: true,
      low_filament_alert: false
    });

    assert.equal(pubRes.published, true);
    assert.equal(pubRes.discovery_published, true);
    assert.equal(pubRes.topic, 'spoolcentral_test/nodes/drybox_e2e_01/state');

    await waitFor(() =>
      broker.publishes.filter(p => p.topic.includes('spoolcentral_drybox_e2e_01') && p.topic.endsWith('/config')).length === 7
      && broker.publishes.some(p => p.topic === 'spoolcentral_test/nodes/drybox_e2e_01/state')
    );

    const discoveryPkts = broker.publishes.filter(
      p => p.topic.includes('spoolcentral_drybox_e2e_01') && p.topic.endsWith('/config')
    );
    assert.equal(discoveryPkts.length, 7);
    for (const pkt of discoveryPkts) {
      assert.equal(pkt.retain, true);
      const parsed = JSON.parse(pkt.payload);
      assert.equal(parsed.availability_topic, 'spoolcentral_test/status');
      assert.equal(parsed.device.name, 'SpoolCentral E2E Bay 1');
    }

    const statePkt = broker.publishes.find(p => p.topic === 'spoolcentral_test/nodes/drybox_e2e_01/state');
    assert.equal(statePkt.retain, true);
    const stateJson = JSON.parse(statePkt.payload);
    assert.equal(stateJson.net_filament_g, 512.4);
    assert.equal(stateJson.remaining_pct, 51.2);
    assert.equal(stateJson.humidity_pct, 19.8);
    assert.equal(stateJson.temp_c, 24.5);
    assert.equal(stateJson.spool_label, 'Overture Space Gray PETG');
    assert.equal(stateJson.desiccant_alert, true);
    assert.equal(stateJson.low_filament_alert, false);
    assert.equal(stateJson.bay_name, 'E2E Bay 1');
    assert.equal(stateJson.rfid_reader, 'pn532');

    // Second telemetry update for same node should NOT republish discovery (already cached)
    const secondRes = publishNodeTelemetryToMqtt({
      node_id: 'Drybox-E2E-01',
      bay_name: 'E2E Bay 1',
      firmware_version: '8.4.0',
      net_filament_g: 505.0,
      remaining_percentage: 50.5,
      humidity_pct: 19.5,
      temp_c: 24.4,
      brand: 'Overture',
      material: 'PETG',
      color_name: 'Space Gray',
      desiccant_alert: false,
      low_filament_alert: false
    });
    assert.equal(secondRes.published, true);
    assert.equal(secondRes.discovery_published, false);

    // Clean disconnect -> should send retained "offline" status + DISCONNECT packet
    await stopMqtt();
    await waitFor(() =>
      broker.publishes.some(p => p.topic === 'spoolcentral_test/status' && p.payload === 'offline')
      && broker.disconnectCount >= 1
    );

    const postStatus = getMqttStatus();
    assert.equal(postStatus.connected, false);
  } finally {
    await stopMqtt();
    await broker.close();
  }
});

test('SimpleMqttClient rejects non-zero CONNACK and Express /api/mqtt/status & /api/mqtt/test work without clobbering config', async () => {
  const okBroker = await startMockMqttBroker({ connackCode: 0x00 });
  const badAuthBroker = await startMockMqttBroker({ connackCode: 0x04 });

  const app = express();
  app.use(express.json());
  app.use(mqttRouter);
  const httpServer = createServer(app);
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    // Verify CONNACK 0x04 (Bad user name or password) rejects cleanly
    const badClient = new SimpleMqttClient({
      url: badAuthBroker.url,
      username: 'wrong',
      password: 'wrong',
      autoReconnect: false,
      connectTimeoutMs: 2000
    });
    await assert.rejects(() => badClient.connect(), /Bad user name or password/i);
    await badClient.disconnect();

    // GET /api/mqtt/status never leaks plaintext password
    const stRes = await fetch(`${baseUrl}/api/mqtt/status`);
    assert.equal(stRes.status, 200);
    const stBody = await stRes.json();
    assert.equal('password' in stBody, false);
    assert.equal(typeof stBody.has_password, 'boolean');
    assert.equal(typeof stBody.discovered_nodes_count, 'number');

    // POST /api/mqtt/test succeeds against okBroker without changing activeConfig
    const beforeBrokerUrl = stBody.broker_url;
    const testOkRes = await fetch(`${baseUrl}/api/mqtt/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker_url: okBroker.url, username: 'probe', password: 'pw' })
    });
    assert.equal(testOkRes.status, 200);
    const testOkBody = await testOkRes.json();
    assert.equal(testOkBody.ok, true);
    assert.equal(typeof testOkBody.latency_ms, 'number');

    // POST /api/mqtt/test returns ok:false for bad credentials
    const testBadRes = await fetch(`${baseUrl}/api/mqtt/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker_url: badAuthBroker.url, username: 'bad', password: 'bad' })
    });
    assert.equal(testBadRes.status, 200);
    const testBadBody = await testBadRes.json();
    assert.equal(testBadBody.ok, false);
    assert.match(testBadBody.error, /Bad user name or password/i);

    // Active config was not clobbered by /api/mqtt/test
    const afterStatus = getMqttStatus();
    assert.equal(afterStatus.broker_url, beforeBrokerUrl);
  } finally {
    await stopMqtt();
    await new Promise(resolve => httpServer.close(resolve));
    await okBroker.close();
    await badAuthBroker.close();
  }
});

test('SimpleMqttClient sends PINGREQ/handles PINGRESP and auto-reconnects with bounded backoff', async () => {
  const broker = await startMockMqttBroker();
  const client = new SimpleMqttClient({
    url: broker.url,
    clientId: 'spoolcentral_keepalive_test',
    keepalive: 1, // 1s keepalive -> fires PINGREQ at 1000ms
    autoReconnect: true,
    reconnectBaseMs: 100,
    reconnectMaxMs: 250
  });

  try {
    let pingRespCount = 0;
    client.on('pingresp', () => { pingRespCount++; });

    const scheduledDelays = [];
    client.on('reconnect_scheduled', info => scheduledDelays.push(info.delay_ms));

    await client.connect();
    assert.equal(client.connected, true);

    // Wait for at least 1 PINGREQ/PINGRESP cycle
    await waitFor(() => broker.pingCount >= 1 && pingRespCount >= 1, 2500);
    assert.ok(broker.pingCount >= 1);
    assert.ok(pingRespCount >= 1);

    // Simulate unexpected drop from broker side -> client should schedule reconnect and reconnect automatically
    client.socket.destroy();
    await waitFor(() => broker.connects.length >= 2 && client.connected, 2500);
    assert.ok(scheduledDelays.length >= 1);
    assert.ok(scheduledDelays[0] >= 100 && scheduledDelays[0] <= 250);
  } finally {
    await client.disconnect();
    await broker.close();
  }
});

test.after(async () => {
  await stopMqtt();
  await pool.end();
});
