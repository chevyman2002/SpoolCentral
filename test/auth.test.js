import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { pool } from '../src/db.js';
import { securityHeadersMiddleware } from '../src/security.js';
import {
  migrateAuth,
  hashSecret,
  verifySecret,
  validatePasswordStrength,
  encryptAtRest,
  decryptAtRest,
  generateBase32Secret,
  computeTotpCode,
  verifyTotpCode,
  generateBackupCodes,
  authSessionMiddleware,
  invalidateAuthUserCache,
  router as authRouter
} from '../src/auth.js';

test('Crypto, PCI-DSS password policy, AES-256-GCM at-rest encryption, and RFC 6238 TOTP replay protection', () => {
  assert.equal(validatePasswordStrength('short1!A').ok, false);
  assert.equal(validatePasswordStrength('nouppercase123!').ok, false);
  assert.equal(validatePasswordStrength('NOLOWERCASE123!').ok, false);
  assert.equal(validatePasswordStrength('NoDigitsHere!!').ok, false);
  assert.equal(validatePasswordStrength('NoSymbols12345').ok, false);
  assert.equal(validatePasswordStrength('SpoolCentral#2026').ok, true);

  const h = hashSecret('SpoolCentral#2026');
  assert.ok(h.startsWith('scrypt$16384$8$1$'));
  assert.equal(verifySecret('SpoolCentral#2026', h), true);
  assert.equal(verifySecret('WrongPassword#2026', h), false);

  const secret = generateBase32Secret(20);
  assert.ok(/^[A-Z2-7]{32}$/.test(secret));
  const enc = encryptAtRest(secret);
  assert.ok(enc.startsWith('gcm1:'));
  assert.equal(decryptAtRest(enc), secret);

  const nowMs = 1_765_000_000_000;
  const step = Math.floor(nowMs / 30_000);
  const code = computeTotpCode(secret, step);
  assert.match(code, /^\d{6}$/);
  assert.deepEqual(verifyTotpCode(secret, code, { nowMs }), { ok: true, step });
  // Replay protection: same step must be rejected once recorded as lastStep
  assert.equal(verifyTotpCode(secret, code, { nowMs, lastStep: step }).ok, false);

  const backups = generateBackupCodes(10);
  assert.equal(backups.length, 10);
  for (const c of backups) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
});

test('End-to-end Auth, TOTP MFA enrollment, single-use backup codes, 6-strike lockout & security headers', async () => {
  await migrateAuth();
  const testUser = `auth_test_${Date.now()}`;
  const strongPw = 'SpoolCentral#2026!';

  const app = express();
  app.use(securityHeadersMiddleware);
  app.use(express.json());
  app.use(authSessionMiddleware);
  app.use(authRouter);
  app.get('/api/protected-check', (req, res) => res.json({ ok: true, user: req.authUser?.username || null }));
  app.post('/api/nodes/telemetry', (req, res) => res.json({ ok: true, bypass: true }));

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const reqJson = async (p, { method = 'GET', body, cookie, headers = {} } = {}) => {
    const r = await fetch(`${baseUrl}${p}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers
      },
      body: body != null ? JSON.stringify(body) : undefined
    });
    const setCookie = r.headers.get('set-cookie');
    const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
    const json = await r.json().catch(() => ({}));
    return { status: r.status, json, cookie: nextCookie, setCookie, headers: r.headers };
  };

  try {
    // Clean any stale test users before starting
    await pool.query('DELETE FROM auth_users WHERE username = ?', [testUser]);
    invalidateAuthUserCache();

    // 1. Setup initial admin account
    const setupRes = await reqJson('/api/auth/setup', {
      method: 'POST',
      body: { username: testUser, password: strongPw },
      headers: { 'X-Forwarded-Proto': 'https' }
    });
    assert.equal(setupRes.status, 201);
    assert.ok(setupRes.setCookie?.includes('HttpOnly'));
    assert.ok(setupRes.setCookie?.includes('Secure'));
    assert.ok(setupRes.headers.get('strict-transport-security')?.includes('max-age=31536000'));
    assert.ok(setupRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    assert.ok(setupRes.headers.get('cache-control')?.includes('no-store'));

    // Duplicate setup blocked
    const dupSetup = await reqJson('/api/auth/setup', { method: 'POST', body: { username: 'other', password: strongPw } });
    assert.equal(dupSetup.status, 403);

    // Unauthenticated call to protected route returns 401, while hardware telemetry stays reachable
    const unauth = await reqJson('/api/protected-check');
    assert.equal(unauth.status, 401);
    const telem = await reqJson('/api/nodes/telemetry', { method: 'POST', body: {} });
    assert.equal(telem.status, 200);

    // Authenticated call succeeds
    const authed = await reqJson('/api/protected-check', { cookie: setupRes.cookie });
    assert.equal(authed.status, 200);
    assert.equal(authed.json.user, testUser);

    // 2. Enroll TOTP MFA & confirm with live RFC 6238 code -> returns 10 single-use backup codes
    const enroll = await reqJson('/api/auth/totp/enroll', { method: 'POST', body: {}, cookie: setupRes.cookie });
    assert.equal(enroll.status, 200);
    assert.ok(enroll.json.qr_data_url.startsWith('data:image/png;base64,'));
    const secret = enroll.json.secret_base32;

    const currentStep = Math.floor(Date.now() / 30_000);
    const confirmCode = computeTotpCode(secret, currentStep);
    const confirm = await reqJson('/api/auth/totp/confirm', {
      method: 'POST',
      body: { code: confirmCode },
      cookie: setupRes.cookie
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.json.totp_enabled, true);
    assert.equal(confirm.json.backup_codes.length, 10);
    const backupCodes = confirm.json.backup_codes;

    // 3. Logout & login -> requires MFA step, half-authenticated cookie cannot access protected routes
    await reqJson('/api/auth/logout', { method: 'POST', body: {}, cookie: setupRes.cookie });
    const loginRes = await reqJson('/api/auth/login', { method: 'POST', body: { username: testUser, password: strongPw } });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.mfa_required, true);

    const halfBlocked = await reqJson('/api/protected-check', { cookie: loginRes.cookie });
    assert.equal(halfBlocked.status, 401);
    assert.equal(halfBlocked.json.mfa_required, true);

    // Replaying the same TOTP code used during confirm must fail!
    const replayFail = await reqJson('/api/auth/mfa/verify', {
      method: 'POST',
      body: { code: confirmCode },
      cookie: loginRes.cookie
    });
    assert.equal(replayFail.status, 401);

    // Verify using single-use backup code #0 -> rotates session cookie & succeeds
    const backupOk = await reqJson('/api/auth/mfa/verify', {
      method: 'POST',
      body: { code: backupCodes[0] },
      cookie: loginRes.cookie
    });
    assert.equal(backupOk.status, 200);
    assert.equal(backupOk.json.used_backup_code, true);
    assert.equal(backupOk.json.backup_codes_remaining, 9);
    assert.notEqual(backupOk.cookie, loginRes.cookie);

    const afterMfa = await reqJson('/api/protected-check', { cookie: backupOk.cookie });
    assert.equal(afterMfa.status, 200);

    // Reusing consumed backup code #0 must fail!
    const login2 = await reqJson('/api/auth/login', { method: 'POST', body: { username: testUser, password: strongPw } });
    const reuseFail = await reqJson('/api/auth/mfa/verify', {
      method: 'POST',
      body: { code: backupCodes[0] },
      cookie: login2.cookie
    });
    assert.equal(reuseFail.status, 401);

    // 4. PCI-DSS 6-strike brute-force lockout -> HTTP 423
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const bad = await reqJson('/api/auth/login', { method: 'POST', body: { username: testUser, password: 'WrongPassword#999!' } });
      lastStatus = bad.status;
    }
    assert.equal(lastStatus, 423);

    // Audit log recorded events
    const logs = await reqJson('/api/auth/audit-logs', { cookie: backupOk.cookie });
    assert.equal(logs.status, 200);
    assert.ok(logs.json.some(e => e.event_type === 'totp_enabled'));
    assert.ok(logs.json.some(e => e.event_type === 'mfa_backup_code_used'));
    assert.ok(logs.json.some(e => e.event_type === 'account_locked'));
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.query('DELETE FROM auth_audit_logs WHERE username = ? OR username = ?', [testUser, 'other']);
    await pool.query('DELETE FROM auth_users WHERE username = ?', [testUser]);
    invalidateAuthUserCache();
  }
});

after(async () => {
  await pool.end();
});
