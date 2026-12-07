import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import { migrateFleetAndDiscovery } from '../src/migrate.js';
import { router as fleetRouter, encryptPromoteHubPayload } from '../src/fleet.js';
import { router as nodesRouter } from '../src/nodes.js';
import { router as otaRouter, OTA_DIR } from '../src/ota.js';
import { pool } from '../src/db.js';

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

async function withServer(run) {
  const app = express();
  app.use(express.json({ limit: '16mb' }));
  app.use(fleetRouter);
  app.use(nodesRouter);
  app.use(otaRouter);

  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
}

test('encryptPromoteHubPayload round-trips cleanly with Curve25519/X25519 + HKDF-SHA256 + AES-128-GCM', () => {
  const nodeKp = crypto.generateKeyPairSync('x25519');
  const nodePubRaw = nodeKp.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const enc = encryptPromoteHubPayload(nodePubRaw.toString('hex'), {
    ssid: 'WorkshopWiFi',
    password: 'SuperSecretPassword!',
    server_url: 'http://192.168.1.50:3000',
    node_id: 'node-BEEF',
    bay_name: 'Rack B Hub'
  });

  // Simulate ESP32-C3 decryptPromotePayload() using node private key
  const srvPubRaw = Buffer.from(enc.sender_ecdh_pub_hex, 'hex');
  const srvPubKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, srvPubRaw]),
    format: 'der',
    type: 'spki'
  });
  const shared = crypto.diffieHellman({ privateKey: nodeKp.privateKey, publicKey: srvPubKey });
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', shared, nodePubRaw, Buffer.from('SpoolCentral-Promote-v1'), 16));
  const dec = crypto.createDecipheriv('aes-128-gcm', aesKey, Buffer.from(enc.nonce_hex, 'hex'));
  dec.setAAD(srvPubRaw);
  dec.setAuthTag(Buffer.from(enc.tag_hex, 'hex'));
  const plain = Buffer.concat([dec.update(Buffer.from(enc.ciphertext_hex, 'hex')), dec.final()]).toString('utf8');
  const fields = plain.split('\0');
  assert.equal(fields[0], 'WorkshopWiFi');
  assert.equal(fields[1], 'SuperSecretPassword!');
  assert.equal(fields[2], 'http://192.168.1.50:3000');
  assert.equal(fields[3], 'node-BEEF');
  assert.equal(fields[4], 'Rack B Hub');
});

test('ESP-NOW discovery, Identify, JOIN_CLUSTER & PROMOTE_HUB adoption, Zone bulk refresh, and Fleet OTA rollout', async () => {
  await migrateFleetAndDiscovery();

  const hubId = 'node-fleet-hub';
  const nodeMac = 'AA:BB:CC:DD:11:22';
  const nodeId = 'node-1122';
  const promoteMac = 'AA:BB:CC:DD:33:44';
  const promoteNodeId = 'node-3344';
  const zoneName = 'Bay 1 - CORE One';

  const manifestPath = path.join(OTA_DIR, 'manifest.json');
  const firmwarePath = path.join(OTA_DIR, 'firmware.bin');
  const origManifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath) : null;
  const origFirmware = fs.existsSync(firmwarePath) ? fs.readFileSync(firmwarePath) : null;

  const cleanup = async () => {
    await pool.query(
      'DELETE FROM pod_commands WHERE master_pod_id IN (?, ?, ?) OR target_pod_id IN (?, ?, ?) OR target_mac IN (?, ?)',
      [nodeId, promoteNodeId, hubId, nodeId, promoteNodeId, hubId, nodeMac, promoteMac]
    );
    await pool.query('DELETE FROM pod_env_readings WHERE pod_id IN (?, ?, ?)', [nodeId, promoteNodeId, hubId]);
    await pool.query('DELETE FROM spool_usage_events WHERE pod_id IN (?, ?, ?)', [nodeId, promoteNodeId, hubId]);
    await pool.query('DELETE FROM weight_usage_events WHERE pod_id IN (?, ?, ?)', [nodeId, promoteNodeId, hubId]);
    await pool.query('DELETE FROM consumption_logs WHERE pod_id IN (?, ?, ?)', [nodeId, promoteNodeId, hubId]);
    await pool.query('DELETE FROM discovered_pods WHERE mac_address IN (?, ?) OR detected_by_master_id = ?', [nodeMac, promoteMac, hubId]);
    await pool.query('DELETE FROM pods WHERE pod_id IN (?, ?, ?)', [nodeId, promoteNodeId, hubId]);
    if (origManifest) fs.writeFileSync(manifestPath, origManifest);
    if (origFirmware) fs.writeFileSync(firmwarePath, origFirmware);
  };

  await cleanup();
  try {
    await withServer(async baseUrl => {
      // 1. Seed a Hub node
      await pool.query(
        `INSERT INTO pods (pod_id, bay_name, mac_address, role, zone_name, firmware_version, status, desiccant_alert, last_seen, last_seen_at)
         VALUES (?, 'Hub Bay 1', 'AA:BB:CC:DD:00:01', 'hub', ?, '1.1.0', 'RECHARGE_DESICCANT', 1, NOW(), NOW())`,
        [hubId, zoneName]
      );

      // 2. Hub forwards 2 discovered ESP-NOW beacons to canonical /api/nodes/discovered
      const kp1 = crypto.generateKeyPairSync('x25519');
      const pub1 = kp1.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
      const kp2 = crypto.generateKeyPairSync('x25519');
      const pub2 = kp2.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');

      const d1 = await fetch(`${baseUrl}/api/nodes/discovered`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mac: nodeMac,
          detected_by_hub_id: hubId,
          hub_channel: 6,
          rssi: -48,
          ecdh_public_key_hex: pub1,
          firmware_version: '1.2.0'
        })
      });
      assert.equal(d1.status, 201);
      const d1Body = await d1.json();
      assert.equal(d1Body.detected_by_hub_id, hubId);
      assert.equal('detected_by_master_id' in d1Body, false);

      const d2 = await fetch(`${baseUrl}/api/nodes/discovered`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mac: promoteMac,
          detected_by_hub_id: hubId,
          hub_channel: 6,
          rssi: -55,
          ecdh_public_key_hex: pub2,
          firmware_version: '1.2.0'
        })
      });
      assert.equal(d2.status, 201);

      // GET /api/nodes/discovered returns both newly discovered nodes with pure hub fields
      const listRes = await fetch(`${baseUrl}/api/nodes/discovered`);
      assert.equal(listRes.status, 200);
      const list = await listRes.json();
      const disc1 = list.find(p => p.mac_address === nodeMac);
      assert.ok(disc1 && disc1.short_id === '1122' && disc1.rssi === -48);
      assert.equal(disc1.detected_by_hub_id, hubId);
      assert.equal(disc1.hub_channel, 6);
      assert.equal('detected_by_master_id' in disc1, false);
      assert.equal('master_channel' in disc1, false);
      assert.equal('master_bay_name' in disc1, false);
      assert.ok(list.some(p => p.mac_address === promoteMac && p.has_public_key === true));

      // 3. Flash OLED (Identify) on discovered MAC before adoption
      const idRes = await fetch(`${baseUrl}/api/nodes/${encodeURIComponent(nodeMac)}/identify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration_sec: 10 })
      });
      assert.equal(idRes.status, 200);
      const idBody = await idRes.json();
      assert.equal(idBody.routed_via_hub_id, hubId);
      assert.equal('routed_via_master_id' in idBody, false);
      assert.equal('target_pod_id' in idBody, false);

      // 4. Adopt nodeMac via JOIN_CLUSTER (using /api/fleet/join-cluster)
      const joinRes = await fetch(`${baseUrl}/api/fleet/join-cluster`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mac_address: nodeMac,
          hub_node_id: hubId,
          bay_name: 'Drybox Bay 2',
          zone_name: zoneName
        })
      });
      assert.equal(joinRes.status, 201);
      const joinBody = await joinRes.json();
      assert.equal(joinBody.node.role, 'node');
      assert.equal(joinBody.node.hub_node_id, hubId);
      assert.equal('pod' in joinBody, false);
      assert.equal('master_pod_id' in joinBody.node, false);
      assert.equal('routed_via_master_id' in joinBody, false);
      assert.equal(joinBody.node.zone_name, zoneName);

      // 5. Adopt promoteMac via /api/fleet/promote-hub (ECDH encrypted)
      const promRes = await fetch(`${baseUrl}/api/fleet/promote-hub`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mac_address: promoteMac,
          detected_by_hub_id: hubId,
          wifi_ssid: 'PrintFarm24G',
          wifi_password: 'farm-secret-password',
          server_url: 'http://192.168.1.99:3000',
          bay_name: 'Rack B Hub',
          zone_name: 'Rack B'
        })
      });
      assert.equal(promRes.status, 201);
      const promBody = await promRes.json();
      assert.equal(promBody.node.role, 'hub');
      assert.equal(promBody.node.zone_name, 'Rack B');
      assert.equal('pod' in promBody, false);
      assert.ok(promBody.encrypted_bytes > 20);

      // 6. Hub polls GET /api/nodes/commands -> receives IDENTIFY + JOIN_CLUSTER + encrypted PROMOTE_HUB
      const cmdRes = await fetch(`${baseUrl}/api/nodes/commands?hub_node_id=${hubId}&channel=6`);
      assert.equal(cmdRes.status, 200);
      const cmds = await cmdRes.json();
      assert.equal('master_pod_id' in cmds, false);
      assert.equal(cmds.identify_nodes.length, 1);
      assert.equal(cmds.identify_nodes[0].mac, nodeMac);
      assert.equal(cmds.provision.length, 2);
      assert.equal(cmds.provision[0].action, 'JOIN_CLUSTER');
      assert.equal(cmds.provision[1].action, 'PROMOTE_HUB');
      assert.ok(cmds.provision[1].sender_ecdh_pub_hex.length === 64);
      assert.ok(cmds.provision[1].ciphertext_hex.length > 0);

      // 7. Zone grouping & bulk "Mark Zone Desiccant Refreshed"
      await pool.query("UPDATE pods SET desiccant_alert = 1, status = 'RECHARGE_DESICCANT' WHERE pod_id = ?", [nodeId]);
      const zRefresh = await fetch(`${baseUrl}/api/zones/desiccant-refreshed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zone_name: zoneName })
      });
      assert.equal(zRefresh.status, 200);
      const zBody = await zRefresh.json();
      assert.equal(zBody.updated_count, 2); // Hub Bay 1 + Drybox Bay 2 in "Bay 1 - CORE One"
      assert.equal('pods' in zBody, false);
      assert.ok(zBody.nodes.every(p => p.desiccant_alert === false && p.status === 'settled'));

      // 8. Upload ESP32-C3 .bin via POST /api/firmware/upload & trigger OTA rollout
      const fakeBin = Buffer.concat([Buffer.from([0xE9, 0x04, 0x02, 0x20]), Buffer.alloc(124, 0x55)]);
      const upRes = await fetch(`${baseUrl}/api/firmware/upload?version=1.2.5&notes=TestRollout&filename=spoolcentral-1.2.5.bin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: fakeBin
      });
      assert.equal(upRes.status, 201);
      const upBody = await upRes.json();
      assert.equal(upBody.manifest.version, '1.2.5');
      assert.equal(upBody.manifest.esp32_magic_valid, true);
      assert.equal(upBody.firmware_size_bytes, 128);
      assert.equal('pods' in upBody, false);

      // Single-node OTA rollout
      const rollOne = await fetch(`${baseUrl}/api/firmware/rollout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: hubId })
      });
      assert.equal(rollOne.status, 200);
      const rollOneBody = await rollOne.json();
      assert.equal(rollOneBody.version, '1.2.5');
      assert.equal(rollOneBody.updated_nodes, 1);
      assert.equal('updated_pods' in rollOneBody, false);

      const [[hubAfter]] = await pool.query('SELECT pending_ota_version, cfg_seq FROM pods WHERE pod_id = ?', [hubId]);
      assert.equal(hubAfter.pending_ota_version, '1.2.5');
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
