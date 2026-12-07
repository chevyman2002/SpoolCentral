import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import {
  DPAPI_PREFIX,
  encryptSecret,
  decryptSecret,
  hydrateEncryptedEnv
} from '../src/secrets.js';
import {
  securityHeadersMiddleware,
  redactSensitivePayload,
  validateWebhookUrl,
  validatePingTarget,
  safeTokenEquals,
  optionalApiKeyMiddleware,
  createRateLimiter
} from '../src/security.js';
import { hasNonOtaDirtyFiles } from '../src/updater.js';

test('Windows DPAPI encryptSecret / decryptSecret / hydrateEncryptedEnv round-trip', { skip: process.platform !== 'win32' }, () => {
  const sample = 'Sup3r!Secret$MariaDB#Pass_2026';
  const encrypted = encryptSecret(sample);
  assert.ok(encrypted.startsWith(DPAPI_PREFIX));
  assert.ok(!encrypted.includes(sample));
  assert.equal(encryptSecret(encrypted), encrypted, 're-encrypting dpapi: value is idempotent');
  assert.equal(decryptSecret(encrypted), sample);
  assert.equal(decryptSecret('plaintext-pass'), 'plaintext-pass');

  const fakeEnv = { DB_PASSWORD: encrypted, OTHER_VAR: 'keep-me' };
  hydrateEncryptedEnv(fakeEnv);
  assert.equal(fakeEnv.DB_PASSWORD, sample);
  assert.equal(fakeEnv.OTHER_VAR, 'keep-me');
});

test('redactSensitivePayload masks passwords, tokens, and bearer headers', () => {
  const jsonPayload = JSON.stringify({
    pod_id: 'pod-1',
    wifi_password: 'MyWifiPassword123',
    nested: { api_key: 'sk_live_999', ok: true },
    token: 'ghp_secret123'
  });
  const scrubbed = JSON.parse(redactSensitivePayload(jsonPayload));
  assert.equal(scrubbed.pod_id, 'pod-1');
  assert.equal(scrubbed.wifi_password, '[REDACTED]');
  assert.equal(scrubbed.nested.api_key, '[REDACTED]');
  assert.equal(scrubbed.nested.ok, true);
  assert.equal(scrubbed.token, '[REDACTED]');

  const truncated = '{"user":"admin","password":"secretValue123","partial":';
  assert.match(redactSensitivePayload(truncated), /"password":"\[REDACTED\]"/);
  assert.doesNotMatch(redactSensitivePayload(truncated), /secretValue123/);

  const form = 'ssid=HomeNet&wifi_password=TopSecret!&host=192.168.1.5';
  assert.equal(redactSensitivePayload(form), 'ssid=HomeNet&wifi_password=[REDACTED]&host=192.168.1.5');

  assert.equal(redactSensitivePayload('Authorization: Bearer abc.def.ghi'), 'Authorization: Bearer [REDACTED]');
});

test('validateWebhookUrl allows legitimate URLs and blocks SSRF metadata & bad schemes', () => {
  assert.equal(validateWebhookUrl('https://discord.com/api/webhooks/123/abc').ok, true);
  assert.equal(validateWebhookUrl('http://192.168.4.50:8123/api/webhook/spoolcentral').ok, true);
  assert.equal(validateWebhookUrl('http://127.0.0.1:4567/hook').ok, true);

  assert.equal(validateWebhookUrl('file:///etc/passwd').ok, false);
  assert.equal(validateWebhookUrl('javascript:alert(1)').ok, false);
  assert.equal(validateWebhookUrl('http://user:pass@example.com/hook').ok, false);
  assert.equal(validateWebhookUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateWebhookUrl('http://metadata.google.internal/computeMetadata/v1/').ok, false);
  assert.equal(validateWebhookUrl('http://0.0.0.0:3000/api/backup/export').ok, false);
});

test('validatePingTarget accepts valid IPs/hostnames and rejects injection or metadata targets', () => {
  assert.equal(validatePingTarget('192.168.4.120').ok, true);
  assert.equal(validatePingTarget('prusa-core-one.local').ok, true);
  assert.equal(validatePingTarget('::1').ok, true);

  assert.equal(validatePingTarget('-n 1 127.0.0.1').ok, false);
  assert.equal(validatePingTarget('192.168.1.1; calc.exe').ok, false);
  assert.equal(validatePingTarget('169.254.169.254').ok, false);
  assert.equal(validatePingTarget('http://192.168.1.1').ok, false);
  assert.equal(validatePingTarget('').ok, false);
});

test('hasNonOtaDirtyFiles ignores runtime ota/ files (raw and trimmed) but flags code changes', () => {
  assert.equal(hasNonOtaDirtyFiles(' M ota/firmware.bin\n M ota/manifest.json\n'), false);
  assert.equal(hasNonOtaDirtyFiles('M ota/firmware.bin\n M ota/manifest.json'), false);
  assert.equal(hasNonOtaDirtyFiles(''), false);
  assert.equal(hasNonOtaDirtyFiles(' M ota/firmware.bin\n M src/server.js\n'), true);
  assert.equal(hasNonOtaDirtyFiles('M src/server.js'), true);
});

test('securityHeadersMiddleware, optionalApiKeyMiddleware, and createRateLimiter work over HTTP', async () => {
  assert.equal(safeTokenEquals('abc123', 'abc123'), true);
  assert.equal(safeTokenEquals('abc123', 'abc124'), false);
  assert.equal(safeTokenEquals('', ''), false);

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(optionalApiKeyMiddleware);
  app.use('/api/limited', createRateLimiter({ windowMs: 60_000, max: 2 }));
  app.get('/api/ping', (req, res) => res.json({ ok: true }));
  app.post('/api/nodes/telemetry', (req, res) => res.json({ telemetry: true }));
  app.post('/api/pods/telemetry', (req, res) => res.json({ telemetry: true }));
  app.post('/api/spools', (req, res) => res.json({ created: true }));
  app.get('/api/backup/export', (req, res) => res.json({ backup: true }));
  app.get('/api/limited', (req, res) => res.json({ hit: true }));

  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const prevNodeKey = process.env.NODE_API_KEY;
  const prevPodKey = process.env.POD_API_KEY;
  const prevCentralKey = process.env.SPOOLCENTRAL_API_KEY;
  const prevAppKey = process.env.SPOOLSYNC_API_KEY;
  try {
    // 1. Security headers check (with keys unset -> open home LAN mode)
    delete process.env.NODE_API_KEY;
    delete process.env.POD_API_KEY;
    delete process.env.SPOOLCENTRAL_API_KEY;
    delete process.env.SPOOLSYNC_API_KEY;
    const r1 = await fetch(`${baseUrl}/api/ping`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('x-powered-by'), null);
    assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r1.headers.get('x-frame-options'), 'DENY');
    assert.match(r1.headers.get('permissions-policy'), /camera=\(self\)/);

    const openPost = await fetch(`${baseUrl}/api/spools`, { method: 'POST' });
    assert.equal(openPost.status, 200);

    // 2. Enable optional API keys (canonical NODE_API_KEY & SPOOLCENTRAL_API_KEY + legacy header compat)
    process.env.NODE_API_KEY = 'node-secret-99';
    process.env.SPOOLCENTRAL_API_KEY = 'admin-secret-42';

    // Public GET still allowed
    assert.equal((await fetch(`${baseUrl}/api/ping`)).status, 200);

    // Both canonical /api/nodes/telemetry and legacy /api/pods/telemetry protected
    assert.equal((await fetch(`${baseUrl}/api/nodes/telemetry`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/pods/telemetry`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/nodes/telemetry`, {
      method: 'POST',
      headers: { 'X-SpoolCentral-Key': 'node-secret-99' }
    })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/pods/telemetry`, {
      method: 'POST',
      headers: { 'X-SpoolSync-Key': 'node-secret-99' }
    })).status, 200);

    // Mutating route & backup export blocked without SPOOLCENTRAL_API_KEY, allowed with Bearer token
    assert.equal((await fetch(`${baseUrl}/api/spools`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/backup/export`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/backup/export`, {
      headers: { Authorization: 'Bearer admin-secret-42' }
    })).status, 200);

    // 3. Rate limiter triggers 429 on 3rd hit
    assert.equal((await fetch(`${baseUrl}/api/limited`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/limited`)).status, 200);
    const rLimit = await fetch(`${baseUrl}/api/limited`);
    assert.equal(rLimit.status, 429);
    assert.ok(Number(rLimit.headers.get('retry-after')) >= 1);
  } finally {
    if (prevNodeKey === undefined) delete process.env.NODE_API_KEY; else process.env.NODE_API_KEY = prevNodeKey;
    if (prevPodKey === undefined) delete process.env.POD_API_KEY; else process.env.POD_API_KEY = prevPodKey;
    if (prevCentralKey === undefined) delete process.env.SPOOLCENTRAL_API_KEY; else process.env.SPOOLCENTRAL_API_KEY = prevCentralKey;
    if (prevAppKey === undefined) delete process.env.SPOOLSYNC_API_KEY; else process.env.SPOOLSYNC_API_KEY = prevAppKey;
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
});
