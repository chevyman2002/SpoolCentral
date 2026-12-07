import express from 'express';
import crypto from 'node:crypto';
import { pool } from './db.js';
import { NODE_SPOOL_JOIN_SQL, decorateNode, normalizeNodeRole } from './nodes.js';

export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[fleet]', e);
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

// RFC 8410 ASN.1 SPKI prefix for a raw 32-byte X25519 public key
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PROMOTE_HKDF_INFO = Buffer.from('SpoolCentral-Promote-v1', 'ascii');
export const ESPNOW_PROMOTE_MAX_CIPHER = 176;

/**
 * Normalizes a MAC address string to uppercase colon-separated format 'AA:BB:CC:DD:EE:FF'.
 */
export function normalizeMacAddress(mac) {
  if (typeof mac !== 'string') return null;
  const hex = mac.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(':');
}

export function shortMacId(mac) {
  const norm = normalizeMacAddress(mac);
  return norm ? norm.replace(/:/g, '').slice(-4) : null;
}

/**
 * Encrypts Wi-Fi & server credentials for a PROMOTE_HUB ESP-NOW packet using
 * Curve25519/X25519 ECDH + HKDF-SHA256 + AES-128-GCM matching firmware espnow_mesh.cpp.
 */
export function encryptPromoteHubPayload(nodeEcdhPubHex, {
  ssid,
  password = '',
  server_url = '',
  node_id = '',
  pod_id = '',
  bay_name = ''
}) {
  if (typeof nodeEcdhPubHex !== 'string') {
    throw httpError(400, 'Node ephemeral Curve25519 public key is required for PROMOTE_HUB encryption');
  }
  const cleanPubHex = nodeEcdhPubHex.trim().replace(/[^a-fA-F0-9]/g, '');
  if (cleanPubHex.length !== 64) {
    throw httpError(400, 'Node ephemeral public key must be a 32-byte (64-hex-char) Curve25519 key');
  }
  if (!ssid || !String(ssid).trim()) {
    throw httpError(400, 'wifi_ssid is required');
  }

  const nodePubRaw = Buffer.from(cleanPubHex, 'hex');
  const nodePubKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, nodePubRaw]),
    format: 'der',
    type: 'spki'
  });

  const serverKp = crypto.generateKeyPairSync('x25519');
  const serverPubRaw = serverKp.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const sharedSecret = crypto.diffieHellman({ privateKey: serverKp.privateKey, publicKey: nodePubKey });

  // HKDF-SHA256(ikm=sharedSecret, salt=nodePubRaw, info="SpoolCentral-Promote-v1", len=16)
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, nodePubRaw, PROMOTE_HKDF_INFO, 16));
  const nonce = crypto.randomBytes(12);

  // Null-delimited compact payload: ssid\0password\0server_url\0node_id\0bay_name\0
  const targetId = String(node_id || pod_id || '').trim();
  const plain = Buffer.from(
    `${String(ssid).trim()}\0${String(password ?? '')}\0${String(server_url || '').trim()}\0${targetId}\0${String(bay_name || '').trim()}\0`,
    'utf8'
  );
  if (plain.length > ESPNOW_PROMOTE_MAX_CIPHER) {
    throw httpError(400, `Encrypted credential bundle (${plain.length} B) exceeds ${ESPNOW_PROMOTE_MAX_CIPHER}-byte ESP-NOW MTU limit`);
  }

  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, nonce);
  cipher.setAAD(serverPubRaw);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    sender_ecdh_pub_hex: serverPubRaw.toString('hex').toUpperCase(),
    nonce_hex: nonce.toString('hex').toUpperCase(),
    tag_hex: tag.toString('hex').toUpperCase(),
    ciphertext_hex: ciphertext.toString('hex').toUpperCase()
  };
}
export const encryptPromoteMasterPayload = encryptPromoteHubPayload;

// ---- Discovery Ingestion (Hub -> Backend) ----
router.post(['/api/nodes/discovered', '/api/pods/discovered'], wrap(async (req, res) => {
  const b = req.body || {};
  const mac = normalizeMacAddress(b.mac_address || b.mac);
  if (!mac) throw httpError(400, 'Valid 6-byte mac_address is required');

  const hubId = String(
    b.detected_by_hub_id || b.detected_by_master_id || b.hub_node_id || b.hub_id || b.discovered_by || ''
  ).trim().slice(0, 32);
  if (!hubId) throw httpError(400, 'detected_by_hub_id (or detected_by_master_id / discovered_by) is required');

  const rawChan = b.hub_channel ?? b.master_channel;
  const channel = Number.isInteger(Number(rawChan)) && Number(rawChan) >= 1 && Number(rawChan) <= 13
    ? Number(rawChan)
    : 1;
  const rssi = b.rssi != null && Number.isFinite(Number(b.rssi)) ? Math.round(Number(b.rssi)) : null;
  const rawPub = String(b.public_key || b.ecdh_public_key_hex || '').trim().replace(/[^a-fA-F0-9]/g, '').toUpperCase() || null;
  const fwVersion = b.firmware_version ? String(b.firmware_version).trim().slice(0, 24) : null;

  await pool.query(
    `INSERT INTO discovered_pods (mac_address, detected_by_master_id, master_channel, rssi, public_key, firmware_version, discovered_at)
     VALUES (?, ?, ?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE
       detected_by_master_id = IF(VALUES(rssi) IS NOT NULL AND (rssi IS NULL OR VALUES(rssi) >= rssi), VALUES(detected_by_master_id), VALUES(detected_by_master_id)),
       master_channel = VALUES(master_channel),
       rssi = VALUES(rssi),
       public_key = COALESCE(VALUES(public_key), public_key),
       firmware_version = COALESCE(VALUES(firmware_version), firmware_version),
       discovered_at = NOW()`,
    [mac, hubId, channel, rssi, rawPub, fwVersion]
  );

  // Check if there is a queued JOIN_CLUSTER or PROMOTE_HUB/PROMOTE_MASTER command for this MAC
  let command = null;
  const [cmds] = await pool.query(
    `SELECT * FROM pod_commands
     WHERE target_mac = ? AND status = 'pending' AND command_type IN ('JOIN_CLUSTER', 'PROMOTE_HUB', 'PROMOTE_MASTER')
     ORDER BY id ASC LIMIT 1`,
    [mac]
  );
  if (cmds.length) {
    const cmd = cmds[0];
    await pool.query("UPDATE pod_commands SET status = 'dispatched', dispatched_at = NOW() WHERE id = ?", [cmd.id]);
    try { command = JSON.parse(cmd.payload_json || '{}'); } catch { command = null; }
  }

  res.status(201).json({
    ok: true,
    mac_address: mac,
    short_id: shortMacId(mac),
    detected_by_hub_id: hubId,
    detected_by_master_id: hubId,
    command
  });
}));

// ---- Discovered Nodes Feed (UI Polling) ----
router.get(['/api/nodes/discovered', '/api/pods/discovered'], wrap(async (req, res) => {
  const includeStale = String(req.query.all || 'false').toLowerCase() === 'true';
  const ttlMinutes = Math.min(1440, Math.max(1, Number(req.query.ttl_minutes) || 15));
  const whereTime = includeStale ? '' : 'AND d.discovered_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)';
  const params = includeStale ? [] : [ttlMinutes];

  const [rows] = await pool.query(
    `SELECT d.*, m.bay_name AS master_bay_name, m.zone_name AS master_zone_name
     FROM discovered_pods d
     LEFT JOIN pods existing ON existing.mac_address = d.mac_address
     LEFT JOIN pods m ON m.pod_id = d.detected_by_master_id
     WHERE existing.pod_id IS NULL ${whereTime}
     ORDER BY d.discovered_at DESC`,
    params
  );

  res.json(rows.map(r => ({
    ...r,
    detected_by_hub_id: r.detected_by_master_id,
    hub_channel: r.master_channel,
    hub_bay_name: r.master_bay_name,
    hub_zone_name: r.master_zone_name,
    short_id: shortMacId(r.mac_address),
    has_public_key: Boolean(r.public_key && r.public_key.length === 64)
  })));
}));

// ---- Node Adoption (JOIN_CLUSTER or PROMOTE_HUB / legacy PROMOTE_MASTER) ----
async function handleAdoptNode(req, res, forcedMode = null) {
  const b = req.body || {};
  const mac = normalizeMacAddress(req.params.mac || b.mac_address || b.mac);
  if (!mac) throw httpError(400, 'Valid mac_address is required');

  const rawMode = String(forcedMode || b.mode || b.action || '').trim().toUpperCase();
  if (!['JOIN_CLUSTER', 'PROMOTE_HUB', 'PROMOTE_MASTER'].includes(rawMode)) {
    throw httpError(400, 'mode must be "JOIN_CLUSTER" or "PROMOTE_HUB"');
  }
  const mode = rawMode === 'PROMOTE_MASTER' ? 'PROMOTE_HUB' : rawMode;

  const [[disc]] = await pool.query('SELECT * FROM discovered_pods WHERE mac_address = ?', [mac]);
  const shortId = shortMacId(mac);
  const rawId = b.node_id || b.pod_id;
  const nodeId = (typeof rawId === 'string' && rawId.trim())
    ? rawId.trim().slice(0, 32)
    : `node-${shortId}`;
  const rawBay = b.bay_name || b.node_name || b.pod_name;
  const bayName = (typeof rawBay === 'string' && String(rawBay).trim())
    ? String(rawBay).trim().slice(0, 64)
    : `Node ${shortId}`;
  const zoneName = (typeof b.zone_name === 'string' && b.zone_name.trim())
    ? b.zone_name.trim().slice(0, 64)
    : null;

  if (mode === 'JOIN_CLUSTER') {
    const hubNodeId = String(b.hub_node_id || b.hub_id || b.master_pod_id || disc?.detected_by_master_id || '').trim().slice(0, 32);
    if (!hubNodeId) throw httpError(400, 'hub_node_id (or master_pod_id) is required to join a cluster');

    const [[hubRow]] = await pool.query('SELECT pod_id, role FROM pods WHERE pod_id = ?', [hubNodeId]);
    if (!hubRow) throw httpError(404, `Hub node ${hubNodeId} not found`);

    await pool.query(
      `INSERT INTO pods (pod_id, bay_name, mac_address, role, master_pod_id, zone_name, firmware_version, rssi, status, last_seen, last_seen_at)
       VALUES (?, ?, ?, 'node', ?, ?, ?, ?, 'idle', NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         bay_name = VALUES(bay_name),
         mac_address = VALUES(mac_address),
         role = 'node',
         master_pod_id = VALUES(master_pod_id),
         zone_name = VALUES(zone_name),
         firmware_version = COALESCE(VALUES(firmware_version), firmware_version),
         rssi = COALESCE(VALUES(rssi), rssi)`,
      [nodeId, bayName, mac, hubNodeId, zoneName, disc?.firmware_version || null, disc?.rssi ?? null]
    );

    const payload = {
      action: 'JOIN_CLUSTER',
      target_mac: mac,
      assigned_node_id: nodeId,
      assigned_pod_id: nodeId,
      assigned_bay_name: bayName
    };
    const [cmdRes] = await pool.query(
      `INSERT INTO pod_commands (master_pod_id, target_pod_id, target_mac, command_type, payload_json, status)
       VALUES (?, ?, ?, 'JOIN_CLUSTER', ?, 'pending')`,
      [hubNodeId, nodeId, mac, JSON.stringify(payload)]
    );

    await pool.query('DELETE FROM discovered_pods WHERE mac_address = ?', [mac]);
    const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [nodeId]);
    const decorated = decorateNode(pod);

    return res.status(201).json({
      ok: true,
      mode: 'JOIN_CLUSTER',
      command_id: cmdRes.insertId,
      routed_via_hub_id: hubNodeId,
      routed_via_master_id: hubNodeId,
      node: decorated,
      pod: decorated
    });
  }

  // PROMOTE_HUB: encrypt Wi-Fi credentials with node's ephemeral Curve25519 public key
  const detectingHubId = String(
    b.detected_by_hub_id || b.detected_by_master_id || b.hub_node_id || b.hub_id || b.master_pod_id || disc?.detected_by_master_id || ''
  ).trim().slice(0, 32);
  if (!detectingHubId) {
    throw httpError(400, 'detected_by_hub_id (or detected_by_master_id) is required to relay PROMOTE_HUB over ESP-NOW');
  }
  const pubKeyHex = String(b.public_key || disc?.public_key || '').trim();
  const serverUrl = String(b.server_url || `${req.protocol}://${req.get('host')}`).trim();

  const encrypted = encryptPromoteHubPayload(pubKeyHex, {
    ssid: b.wifi_ssid || b.ssid,
    password: b.wifi_password ?? b.password ?? '',
    server_url: serverUrl,
    node_id: nodeId,
    bay_name: bayName
  });

  await pool.query(
    `INSERT INTO pods (pod_id, bay_name, mac_address, role, master_pod_id, zone_name, firmware_version, rssi, status, last_seen, last_seen_at)
     VALUES (?, ?, ?, 'hub', NULL, ?, ?, ?, 'idle', NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       bay_name = VALUES(bay_name),
       mac_address = VALUES(mac_address),
       role = 'hub',
       master_pod_id = NULL,
       zone_name = VALUES(zone_name),
       firmware_version = COALESCE(VALUES(firmware_version), firmware_version),
       rssi = COALESCE(VALUES(rssi), rssi)`,
    [nodeId, bayName, mac, zoneName, disc?.firmware_version || null, disc?.rssi ?? null]
  );

  const payload = {
    action: 'PROMOTE_HUB',
    target_mac: mac,
    assigned_node_id: nodeId,
    assigned_pod_id: nodeId,
    assigned_bay_name: bayName,
    ...encrypted
  };
  const [cmdRes] = await pool.query(
    `INSERT INTO pod_commands (master_pod_id, target_pod_id, target_mac, command_type, payload_json, status)
     VALUES (?, ?, ?, 'PROMOTE_HUB', ?, 'pending')`,
    [detectingHubId, nodeId, mac, JSON.stringify(payload)]
  );

  await pool.query('DELETE FROM discovered_pods WHERE mac_address = ?', [mac]);
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [nodeId]);
  const decorated = decorateNode(pod);

  res.status(201).json({
    ok: true,
    mode: 'PROMOTE_HUB',
    command_id: cmdRes.insertId,
    routed_via_hub_id: detectingHubId,
    routed_via_master_id: detectingHubId,
    encrypted_bytes: encrypted.ciphertext_hex.length / 2,
    node: decorated,
    pod: decorated
  });
}

router.post(
  ['/api/nodes/adopt', '/api/pods/adopt', '/api/nodes/discovered/:mac/adopt', '/api/pods/discovered/:mac/adopt'],
  wrap((req, res) => handleAdoptNode(req, res))
);
router.post(['/api/fleet/promote-hub', '/api/fleet/promote-master'], wrap((req, res) => handleAdoptNode(req, res, 'PROMOTE_HUB')));
router.post('/api/fleet/join-cluster', wrap((req, res) => handleAdoptNode(req, res, 'JOIN_CLUSTER')));

/**
 * Attempts a fast direct LAN push to a Hub's local HTTP server (e.g. /identify or /remote-tare).
 * Skips loopback addresses (used in tests) and times out cleanly in 1500ms so the queued
 * pod_commands fallback remains seamless.
 */
async function tryDirectNodePush(ipAddress, pathAndQuery) {
  const ip = typeof ipAddress === 'string' ? ipAddress.trim().replace(/^::ffff:/, '') : '';
  if (!ip || ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const resp = await fetch(`http://${ip}${pathAndQuery}`, { method: 'POST', signal: controller.signal });
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

// ---- Node Identify Command (10s OLED flash/invert for Hub, Cluster Node, or Discovered Node) ----
router.post(['/api/nodes/:target/identify', '/api/pods/:target/identify', '/api/fleet/nodes/:target/identify'], wrap(async (req, res) => {
  const rawTarget = String(req.params.target || '').trim();
  const durationSec = Math.min(60, Math.max(1, Number(req.body?.duration_sec) || 10));
  const maybeMac = normalizeMacAddress(rawTarget);

  let pod = null;
  if (maybeMac) {
    const [[byMac]] = await pool.query('SELECT pod_id, mac_address, ip_address, role, master_pod_id FROM pods WHERE mac_address = ?', [maybeMac]);
    pod = byMac || null;
  }
  if (!pod) {
    const [[byId]] = await pool.query('SELECT pod_id, mac_address, ip_address, role, master_pod_id FROM pods WHERE pod_id = ?', [rawTarget]);
    pod = byId || null;
  }

  let hubNodeId = null;
  let targetNodeId = null;
  let targetMac = maybeMac;
  let hubIp = null;

  if (pod) {
    targetNodeId = pod.pod_id;
    targetMac = pod.mac_address || maybeMac;
    const isChild = normalizeNodeRole(pod.role, pod.master_pod_id ? 'node' : 'hub') === 'node';
    hubNodeId = isChild ? (pod.master_pod_id || null) : pod.pod_id;
    hubIp = isChild ? null : (pod.ip_address || null);
    if (!hubIp && hubNodeId) {
      const [[mRow]] = await pool.query('SELECT ip_address FROM pods WHERE pod_id = ?', [hubNodeId]);
      hubIp = mRow?.ip_address || null;
    }
  } else if (maybeMac) {
    const [[disc]] = await pool.query('SELECT * FROM discovered_pods WHERE mac_address = ?', [maybeMac]);
    if (!disc) throw httpError(404, `Node or discovered MAC ${rawTarget} not found`);
    hubNodeId = disc.detected_by_master_id;
    targetMac = disc.mac_address;
  } else {
    throw httpError(404, `Node ${rawTarget} not found`);
  }

  const [cmdRes] = await pool.query(
    `INSERT INTO pod_commands (master_pod_id, target_pod_id, target_mac, command_type, payload_json, status)
     VALUES (?, ?, ?, 'IDENTIFY', ?, 'pending')`,
    [hubNodeId, targetNodeId, targetMac, JSON.stringify({ duration_sec: durationSec, target_mac: targetMac })]
  );

  // Instant LAN push if the Hub's IP is known; falls back to telemetry-response queue otherwise
  let pushedDirectly = false;
  if (hubIp) {
    const qs = `?sec=${durationSec}&node=${encodeURIComponent(targetNodeId || '')}&pod=${encodeURIComponent(targetNodeId || '')}&mac=${encodeURIComponent(targetMac || '')}`;
    pushedDirectly = await tryDirectNodePush(hubIp, `/identify${qs}`);
    if (pushedDirectly) {
      await pool.query("UPDATE pod_commands SET status = 'dispatched', dispatched_at = NOW() WHERE id = ?", [cmdRes.insertId]);
    }
  }

  res.json({
    ok: true,
    command_id: cmdRes.insertId,
    target_node_id: targetNodeId,
    target_pod_id: targetNodeId,
    target_mac: targetMac,
    routed_via_hub_id: hubNodeId,
    routed_via_master_id: hubNodeId,
    duration_sec: durationSec,
    pushed_directly: pushedDirectly
  });
}));

// ---- Node Remote Tare Command (zeros scale immediately via LAN push or on next telemetry sync) ----
router.post(['/api/nodes/:target/remote-tare', '/api/pods/:target/remote-tare', '/api/fleet/nodes/:target/remote-tare'], wrap(async (req, res) => {
  const rawTarget = String(req.params.target || '').trim();
  const [[pod]] = await pool.query('SELECT pod_id, mac_address, ip_address, role, master_pod_id FROM pods WHERE pod_id = ?', [rawTarget]);
  if (!pod) throw httpError(404, `Node ${rawTarget} not found`);
  const isChild = normalizeNodeRole(pod.role, pod.master_pod_id ? 'node' : 'hub') === 'node';
  const hubNodeId = isChild ? (pod.master_pod_id || null) : pod.pod_id;
  let hubIp = isChild ? null : (pod.ip_address || null);
  if (!hubIp && hubNodeId) {
    const [[mRow]] = await pool.query('SELECT ip_address FROM pods WHERE pod_id = ?', [hubNodeId]);
    hubIp = mRow?.ip_address || null;
  }

  const [cmdRes] = await pool.query(
    `INSERT INTO pod_commands (master_pod_id, target_pod_id, target_mac, command_type, payload_json, status)
     VALUES (?, ?, ?, 'TARE', ?, 'pending')`,
    [hubNodeId, pod.pod_id, pod.mac_address || null, JSON.stringify({ target_node_id: pod.pod_id, target_pod_id: pod.pod_id })]
  );

  let pushedDirectly = false;
  if (hubIp) {
    const qs = `?node=${encodeURIComponent(pod.pod_id)}&pod=${encodeURIComponent(pod.pod_id)}&mac=${encodeURIComponent(pod.mac_address || '')}`;
    pushedDirectly = await tryDirectNodePush(hubIp, `/remote-tare${qs}`);
    if (pushedDirectly) {
      await pool.query("UPDATE pod_commands SET status = 'dispatched', dispatched_at = NOW() WHERE id = ?", [cmdRes.insertId]);
    }
  }

  res.json({ ok: true, command_id: cmdRes.insertId, target_node_id: pod.pod_id, target_pod_id: pod.pod_id, pushed_directly: pushedDirectly });
}));

// ---- Guided 2-Point Scale Calibration Push (Hub Direct LAN /calibrate?known_g=...) ----
router.post(['/api/nodes/:target/calibrate-scale', '/api/pods/:target/calibrate-scale', '/api/fleet/nodes/:target/calibrate-scale'], wrap(async (req, res) => {
  const rawTarget = String(req.params.target || '').trim();
  const knownG = Number(req.body?.known_grams ?? req.body?.known_g);
  if (!Number.isFinite(knownG) || knownG < 20 || knownG > 5000) {
    throw httpError(400, 'known_grams must be a number between 20 and 5000');
  }
  const [[pod]] = await pool.query('SELECT pod_id, bay_name, ip_address, role FROM pods WHERE pod_id = ?', [rawTarget]);
  if (!pod) throw httpError(404, `Node ${rawTarget} not found`);
  const ip = typeof pod.ip_address === 'string' ? pod.ip_address.trim().replace(/^::ffff:/, '') : '';
  if (!ip || ip === '127.0.0.1' || ip === '::1') {
    throw httpError(400, `Node ${pod.bay_name} has no reachable LAN IP address yet. Wait for it to check in first.`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const resp = await fetch(`http://${ip}/calibrate?known_g=${encodeURIComponent(knownG.toFixed(1))}`, {
      method: 'POST',
      signal: controller.signal
    });
    clearTimeout(timer);
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok || !body.ok) {
      throw httpError(502, body.error || `Node returned HTTP ${resp.status} during calibration (ensure firmware v8.0+)`);
    }
    res.json({
      ok: true,
      node_id: pod.pod_id,
      pod_id: pod.pod_id,
      known_grams: knownG,
      scale_factor: body.scale_factor,
      measured_g: body.measured_g
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.status) throw e;
    throw httpError(502, `Could not reach node at http://${ip}/calibrate: ${e.message}`);
  }
}));

// ---- Hub Command Poll Endpoint ----
router.get(['/api/nodes/commands', '/api/pods/commands', '/api/fleet/commands'], wrap(async (req, res) => {
  const hubNodeId = String(req.query.hub_node_id || req.query.hub_id || req.query.master_pod_id || '').trim();
  if (!hubNodeId) throw httpError(400, 'hub_node_id (or master_pod_id) query parameter is required');

  const [rows] = await pool.query(
    `SELECT * FROM pod_commands
     WHERE master_pod_id = ? AND status = 'pending'
     ORDER BY id ASC LIMIT 20`,
    [hubNodeId]
  );

  let identifySelfSec = 0;
  const identifyNodes = [];
  const provision = [];

  if (rows.length) {
    const ids = rows.map(r => r.id);
    await pool.query(
      `UPDATE pod_commands SET status = 'dispatched', dispatched_at = NOW() WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    );

    for (const row of rows) {
      let parsed = {};
      try { parsed = JSON.parse(row.payload_json || '{}'); } catch { /* ignore */ }
      if (row.command_type === 'IDENTIFY') {
        const dur = Number(parsed.duration_sec) || 10;
        if (row.target_pod_id === hubNodeId) {
          identifySelfSec = Math.max(identifySelfSec, dur);
        } else if (row.target_mac) {
          identifyNodes.push({ mac: row.target_mac, duration_sec: dur });
        }
      } else if (['JOIN_CLUSTER', 'PROMOTE_HUB', 'PROMOTE_MASTER'].includes(row.command_type)) {
        provision.push(parsed);
      }
    }
  }

  res.json({
    ok: true,
    hub_node_id: hubNodeId,
    master_pod_id: hubNodeId,
    identify_self: identifySelfSec > 0,
    identify_self_seconds: identifySelfSec,
    identify_nodes: identifyNodes,
    provision
  });
}));

// ---- Logical Zone Assignment & Bulk Zone Desiccant Refresh ----
router.patch(['/api/nodes/:podId/zone', '/api/pods/:podId/zone', '/api/fleet/nodes/:podId/zone'], wrap(async (req, res) => {
  const b = req.body || {};
  const updates = [];
  const params = [];

  if (b.zone_name !== undefined) {
    const z = String(b.zone_name || '').trim().slice(0, 64) || null;
    updates.push('zone_name = ?');
    params.push(z);
  }
  if (b.bay_name !== undefined && String(b.bay_name).trim()) {
    updates.push('bay_name = ?');
    params.push(String(b.bay_name).trim().slice(0, 64));
  }
  if (!updates.length) throw httpError(400, 'zone_name or bay_name is required');

  params.push(req.params.podId);
  const [r] = await pool.query(`UPDATE pods SET ${updates.join(', ')} WHERE pod_id = ?`, params);
  if (!r.affectedRows) throw httpError(404, 'node not found');
  const [[pod]] = await pool.query(`${NODE_SPOOL_JOIN_SQL} WHERE p.pod_id = ?`, [req.params.podId]);
  res.json(decorateNode(pod));
}));

router.get('/api/zones', wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(zone_name), ''), 'Unassigned') AS zone_name,
            COUNT(*) AS pod_count,
            SUM(CASE WHEN desiccant_alert = 1 OR status = 'RECHARGE_DESICCANT' THEN 1 ELSE 0 END) AS desiccant_alert_count
     FROM pods
     GROUP BY COALESCE(NULLIF(TRIM(zone_name), ''), 'Unassigned')
     ORDER BY zone_name ASC`
  );
  res.json(rows.map(r => ({
    zone_name: r.zone_name,
    node_count: Number(r.pod_count),
    pod_count: Number(r.pod_count),
    desiccant_alert_count: Number(r.desiccant_alert_count || 0)
  })));
}));

async function handleZoneDesiccantRefresh(req, res) {
  const rawZone = String(req.params.zoneName || req.body?.zone_name || '').trim();
  if (!rawZone) throw httpError(400, 'zone_name is required');

  const isUnassigned = rawZone.toLowerCase() === 'unassigned';
  const whereClause = isUnassigned
    ? "(zone_name IS NULL OR TRIM(zone_name) = '')"
    : 'zone_name = ?';
  const params = isUnassigned ? [] : [rawZone];

  const [r] = await pool.query(
    `UPDATE pods
     SET desiccant_last_recharged_at = NOW(),
         rh_exceeded_since = NULL,
         desiccant_alert = 0,
         status = IF(status = 'RECHARGE_DESICCANT', 'settled', status)
     WHERE ${whereClause}`,
    params
  );

  const [updatedPods] = await pool.query(
    `${NODE_SPOOL_JOIN_SQL} WHERE ${isUnassigned ? "(p.zone_name IS NULL OR TRIM(p.zone_name) = '')" : 'p.zone_name = ?'} ORDER BY p.pod_id`,
    params
  );
  const decorated = updatedPods.map(decorateNode);

  res.json({
    ok: true,
    zone_name: rawZone,
    updated_count: r.affectedRows,
    nodes: decorated,
    pods: decorated
  });
}

router.post('/api/zones/desiccant-refreshed', wrap(handleZoneDesiccantRefresh));
router.post('/api/zones/:zoneName/desiccant-refreshed', wrap(handleZoneDesiccantRefresh));
