import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { pool } from './db.js';
import { createRateLimiter, safeTokenEquals } from './security.js';

// ============================================================================
// Constants & PCI-DSS v4.0 / OWASP ASVS Policy Defaults
// ============================================================================
const SESSION_COOKIE_NAME = 'sc_session';
const MAX_FAILED_ATTEMPTS = 6;              // PCI-DSS v4.0 Req 8.3.4 (<= 10; we enforce strict 6)
const LOCKOUT_MINUTES = 15;                 // PCI-DSS v4.0 Req 8.3.4 (15-30 min lockout)
const ABSOLUTE_SESSION_HOURS = 12;
const MAX_REMEMBER_HOURS = 168; // Up to 7 days for trusted personal phone/PC
const BACKUP_CODE_COUNT = 10;

function parseRememberHours(body) {
  if (!body || typeof body !== 'object') return 0;
  if (body.remember_hours != null && body.remember_hours !== '') {
    const h = Number(body.remember_hours);
    if (Number.isFinite(h) && h > 0) return Math.min(MAX_REMEMBER_HOURS, Math.round(h));
    return 0;
  }
  if (body.remember_browser === true || body.remember_me === true) return 24;
  return 0;
}
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Unambiguous (no 0/O/1/I/L)

function getIdleTimeoutMinutes() {
  const n = Number(process.env.AUTH_IDLE_TIMEOUT_MIN);
  if (Number.isFinite(n) && n >= 5 && n <= 1440) return Math.round(n);
  return 15; // PCI-DSS v4.0 Req 8.2.8 default: 15-minute idle session timeout
}

// ============================================================================
// Additive, Idempotent Schema (MariaDB + SQLite compatible)
// ============================================================================
export async function migrateAuth() {
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(24) NOT NULL DEFAULT 'admin',
    totp_enabled TINYINT(1) NOT NULL DEFAULT 0,
    totp_secret_enc TEXT NULL,
    totp_pending_enc TEXT NULL,
    totp_last_step BIGINT NULL,
    failed_attempts INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMP NULL,
    password_changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS auth_sessions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    user_id INT NOT NULL,
    mfa_verified TINYINT(1) NOT NULL DEFAULT 0,
    remember_hours INT NOT NULL DEFAULT 0,
    ip_address VARCHAR(64) NULL,
    user_agent VARCHAR(255) NULL,
    last_activity_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_as_user (user_id),
    INDEX idx_as_expires (expires_at),
    CONSTRAINT fk_as_user FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS auth_backup_codes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    code_hash VARCHAR(255) NOT NULL,
    used_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_abc_user (user_id, used_at),
    CONSTRAINT fk_abc_user FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS auth_audit_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    username VARCHAR(64) NULL,
    event_type VARCHAR(48) NOT NULL,
    ip_address VARCHAR(64) NULL,
    details VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_aal_created (created_at),
    INDEX idx_aal_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

  // Additive migration for existing installs that already have auth_sessions
  const [remCol] = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'auth_sessions' AND column_name = 'remember_hours'`
  );
  if (!remCol.length) {
    await pool.query('ALTER TABLE auth_sessions ADD COLUMN remember_hours INT NOT NULL DEFAULT 0');
  }
}

// ============================================================================
// Cryptographic Primitives (Node built-in node:crypto — zero npm deps)
// ============================================================================
export function hashSecret(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

export function verifySecret(plain, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const salt = parts[4], expectedHex = parts[5];
  if (!Number.isFinite(N) || !salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(plain), salt, expectedHex.length / 2, { N, r, p });
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * PCI-DSS v4.0 Req 8.3.6 password policy:
 * >= 12 characters, must contain uppercase, lowercase, digit, and special symbol.
 */
export function validatePasswordStrength(pw) {
  const s = String(pw || '');
  if (s.length < 12) return { ok: false, error: 'Password must be at least 12 characters long (PCI-DSS v4.0 Req 8.3.6).' };
  if (s.length > 128) return { ok: false, error: 'Password must be 128 characters or fewer.' };
  if (!/[A-Z]/.test(s)) return { ok: false, error: 'Password must contain at least one uppercase letter.' };
  if (!/[a-z]/.test(s)) return { ok: false, error: 'Password must contain at least one lowercase letter.' };
  if (!/[0-9]/.test(s)) return { ok: false, error: 'Password must contain at least one number.' };
  if (!/[^A-Za-z0-9]/.test(s)) return { ok: false, error: 'Password must contain at least one special character (e.g. !@#$%^&*).' };
  return { ok: true };
}

export function validateUsername(raw) {
  const u = String(raw || '').trim();
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(u)) {
    return { ok: false, error: 'Username must be 3-32 characters (letters, numbers, ., _, or -).' };
  }
  return { ok: true, username: u };
}

let cachedEncKey = null;
function getEncryptionKey() {
  const envKey = String(process.env.AUTH_ENCRYPTION_KEY || process.env.SESSION_SECRET || '').trim();
  if (envKey) {
    return crypto.createHash('sha256').update(`spoolcentral-auth-v1:${envKey}`).digest();
  }
  if (cachedEncKey) return cachedEncKey;

  const keyFile = path.resolve(process.cwd(), 'data', '.auth-key');
  try {
    if (fs.existsSync(keyFile)) {
      const hex = fs.readFileSync(keyFile, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedEncKey = Buffer.from(hex, 'hex');
        return cachedEncKey;
      }
    }
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const fresh = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, fresh.toString('hex'), { mode: 0o600 });
    cachedEncKey = fresh;
    return cachedEncKey;
  } catch {
    // Ephemeral fallback if filesystem is read-only
    cachedEncKey = crypto.randomBytes(32);
    return cachedEncKey;
  }
}

export function encryptAtRest(plaintext) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptAtRest(payload) {
  if (!payload || !String(payload).startsWith('gcm1:')) return null;
  const [, ivHex, tagHex, dataHex] = String(payload).split(':');
  if (!ivHex || !tagHex || !dataHex) return null;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

// ============================================================================
// RFC 6238 TOTP Authenticator Engine (SHA-1, 6 digits, 30s period, Base32)
// ============================================================================
export function generateBase32Secret(numBytes = 20) {
  const bytes = crypto.randomBytes(numBytes);
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function computeTotpCode(secretBase32, step) {
  const key = base32Decode(secretBase32);
  const counter = Buffer.alloc(8);
  const high = Math.floor(step / 0x100000000);
  const low = step >>> 0;
  counter.writeUInt32BE(high, 0);
  counter.writeUInt32BE(low, 4);
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) |
              ((hmac[offset + 1] & 0xff) << 16) |
              ((hmac[offset + 2] & 0xff) << 8) |
              (hmac[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32, rawCode, { nowMs = Date.now(), window = 1, lastStep = null } = {}) {
  const code = String(rawCode || '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) return { ok: false };
  const currentStep = Math.floor(nowMs / 30_000);
  for (let delta = -window; delta <= window; delta++) {
    const step = currentStep + delta;
    if (lastStep != null && step <= Number(lastStep)) continue; // Replay protection!
    const expected = computeTotpCode(secretBase32, step);
    if (safeTokenEquals(code, expected)) {
      return { ok: true, step };
    }
  }
  return { ok: false };
}

export function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) {
      raw += BACKUP_ALPHABET[bytes[j] % BACKUP_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

function normalizeBackupCode(raw) {
  const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return '';
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

// ============================================================================
// Cookie, Session & Audit Helpers
// ============================================================================
function parseCookies(req) {
  const hdr = req.headers?.cookie;
  const out = {};
  if (!hdr) return out;
  for (const part of hdr.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isRequestHttps(req) {
  if (req.secure) return true;
  const fwd = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return fwd === 'https';
}

function setSessionCookie(req, res, rawToken, maxAgeSec) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.round(maxAgeSec))}`
  ];
  if (isRequestHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isRequestHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = fwd || req.ip || req.socket?.remoteAddress || 'unknown';
  return String(raw).replace(/^::ffff:/, '').slice(0, 64);
}

function sha256Hex(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

async function recordAudit(req, { userId = null, username = null, eventType, details = null }) {
  try {
    await pool.query(
      'INSERT INTO auth_audit_logs (user_id, username, event_type, ip_address, details) VALUES (?, ?, ?, ?, ?)',
      [userId, username, String(eventType).slice(0, 48), clientIp(req), details ? String(details).slice(0, 255) : null]
    );
  } catch { /* never break auth flow on audit write error */ }
}

let cachedUserCount = null;
let cachedUserCountAt = 0;
export function invalidateAuthUserCache() {
  cachedUserCount = null;
  cachedUserCountAt = 0;
}

async function hasConfiguredUsers() {
  if (String(process.env.AUTH_ENABLED || '').trim().toLowerCase() === 'false') return false;
  const now = Date.now();
  if (cachedUserCount !== null && (now - cachedUserCountAt) < 5000) {
    return cachedUserCount > 0;
  }
  try {
    const [[row]] = await pool.query('SELECT COUNT(*) AS cnt FROM auth_users');
    cachedUserCount = Number(row?.cnt || 0);
    cachedUserCountAt = now;
    return cachedUserCount > 0;
  } catch {
    return false;
  }
}

async function createSession(req, res, userId, mfaVerified, rememberHours = 0) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const safeRem = Number.isFinite(Number(rememberHours)) && Number(rememberHours) > 0
    ? Math.min(MAX_REMEMBER_HOURS, Math.round(Number(rememberHours)))
    : 0;
  const absSec = (safeRem > 0 ? safeRem : ABSOLUTE_SESSION_HOURS) * 3600;
  const expiresAt = new Date(Date.now() + absSec * 1000);
  const ua = String(req.headers?.['user-agent'] || '').slice(0, 255);
  await pool.query(
    `INSERT INTO auth_sessions (token_hash, user_id, mfa_verified, remember_hours, ip_address, user_agent, last_activity_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
    [tokenHash, userId, mfaVerified ? 1 : 0, safeRem, clientIp(req), ua, expiresAt]
  );
  setSessionCookie(req, res, rawToken, absSec);
  return { rawToken, tokenHash, rememberHours: safeRem, expiresAt };
}

async function resolveSession(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const [[row]] = await pool.query(
    `SELECT s.id AS session_id, s.user_id, s.mfa_verified, s.remember_hours, s.last_activity_at, s.expires_at,
            u.username, u.role, u.totp_enabled
     FROM auth_sessions s
     JOIN auth_users u ON u.id = s.user_id
     WHERE s.token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  if (!row) return null;

  const now = Date.now();
  const expMs = new Date(row.expires_at).getTime();
  const lastActMs = new Date(row.last_activity_at).getTime();
  const remHours = Number(row.remember_hours || 0);
  const idleMs = remHours > 0 ? (remHours * 3600_000) : (getIdleTimeoutMinutes() * 60_000);
  if (!Number.isFinite(expMs) || now >= expMs || (Number.isFinite(lastActMs) && (now - lastActMs) >= idleMs)) {
    await pool.query('DELETE FROM auth_sessions WHERE id = ?', [row.session_id]).catch(() => {});
    return null;
  }

  // Sliding idle refresh (throttled to avoid needless writes on rapid polls)
  if (!Number.isFinite(lastActMs) || (now - lastActMs) >= 30_000) {
    await pool.query('UPDATE auth_sessions SET last_activity_at = NOW() WHERE id = ?', [row.session_id]).catch(() => {});
  }

  return {
    sessionId: row.session_id,
    tokenHash,
    userId: row.user_id,
    username: row.username,
    role: row.role,
    totpEnabled: Boolean(row.totp_enabled),
    mfaVerified: Boolean(row.mfa_verified),
    rememberHours: remHours,
    expiresAt: row.expires_at
  };
}

async function countUnusedBackupCodes(userId) {
  const [[row]] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM auth_backup_codes WHERE user_id = ? AND used_at IS NULL',
    [userId]
  );
  return Number(row?.cnt || 0);
}

async function consumeBackupCode(userId, rawCode) {
  const norm = normalizeBackupCode(rawCode);
  if (!norm) return false;
  const [rows] = await pool.query(
    'SELECT id, code_hash FROM auth_backup_codes WHERE user_id = ? AND used_at IS NULL',
    [userId]
  );
  for (const r of rows) {
    if (verifySecret(norm, r.code_hash)) {
      const [upd] = await pool.query(
        'UPDATE auth_backup_codes SET used_at = NOW() WHERE id = ? AND used_at IS NULL',
        [r.id]
      );
      return upd.affectedRows > 0;
    }
  }
  return false;
}

async function replaceBackupCodes(userId) {
  const codes = generateBackupCodes(BACKUP_CODE_COUNT);
  await pool.query('DELETE FROM auth_backup_codes WHERE user_id = ?', [userId]);
  for (const code of codes) {
    await pool.query(
      'INSERT INTO auth_backup_codes (user_id, code_hash) VALUES (?, ?)',
      [userId, hashSecret(code)]
    );
  }
  return codes;
}

// ============================================================================
// Global Session Auth Middleware (Opt-In: Active Only Once an Admin Exists)
// ============================================================================
const PUBLIC_API_PATHS = new Set([
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/mfa/verify',
  '/api/v1/health',
  '/api/ota/info',
  '/api/ota/web-manifest.json',
  '/api/nodes/telemetry',
  '/api/nodes/heartbeat'
]);

function hasValidAppApiKey(req) {
  const appKey = String(process.env.SPOOLCENTRAL_API_KEY || '').trim();
  if (!appKey) return false;
  const hdrKey = req.headers?.['x-spoolcentral-key'];
  if (typeof hdrKey === 'string' && safeTokenEquals(hdrKey.trim(), appKey)) return true;
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    return safeTokenEquals(auth.replace(/^Bearer\s+/i, '').trim(), appKey);
  }
  return false;
}

export async function authSessionMiddleware(req, res, next) {
  try {
    const reqPath = (req.originalUrl || req.url || '').split('?')[0];
    if (!reqPath.startsWith('/api/')) return next();

    const enabled = await hasConfiguredUsers();
    if (!enabled) return next();

    if (PUBLIC_API_PATHS.has(reqPath)) return next();
    if (hasValidAppApiKey(req)) return next();

    const sess = await resolveSession(req);
    if (!sess) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.', auth_required: true });
    }
    if (sess.totpEnabled && !sess.mfaVerified) {
      return res.status(401).json({ error: 'Multi-factor authentication (TOTP) verification required.', mfa_required: true });
    }
    req.authUser = sess;
    next();
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// Express Router (`/api/auth/*`)
// ============================================================================
export const router = express.Router();
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[auth]', e);
  res.status(e.status || 500).json({ error: e.message });
});

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 25,
  message: 'Too many authentication attempts. Please wait a minute and try again.'
});

router.get('/api/auth/status', wrap(async (req, res) => {
  const enabled = await hasConfiguredUsers();
  if (!enabled) {
    return res.json({
      auth_enabled: false,
      authenticated: true,
      mfa_pending: false,
      idle_timeout_min: getIdleTimeoutMinutes(),
      user: null
    });
  }
  const sess = await resolveSession(req);
  if (!sess) {
    return res.json({
      auth_enabled: true,
      authenticated: false,
      mfa_pending: false,
      idle_timeout_min: getIdleTimeoutMinutes(),
      user: null
    });
  }
  const mfaPending = sess.totpEnabled && !sess.mfaVerified;
  const backupRemaining = mfaPending ? null : await countUnusedBackupCodes(sess.userId);
  res.json({
    auth_enabled: true,
    authenticated: !mfaPending,
    mfa_pending: mfaPending,
    idle_timeout_min: getIdleTimeoutMinutes(),
    remember_hours: sess.rememberHours || 0,
    expires_at: sess.expiresAt || null,
    user: {
      id: sess.userId,
      username: sess.username,
      role: sess.role,
      totp_enabled: sess.totpEnabled,
      backup_codes_remaining: backupRemaining
    }
  });
}));

router.post('/api/auth/setup', authRateLimiter, wrap(async (req, res) => {
  if (await hasConfiguredUsers()) {
    return res.status(403).json({ error: 'Authentication is already configured. Sign in to manage security settings.' });
  }
  const uCheck = validateUsername(req.body?.username);
  if (!uCheck.ok) return res.status(400).json({ error: uCheck.error });
  const pCheck = validatePasswordStrength(req.body?.password);
  if (!pCheck.ok) return res.status(400).json({ error: pCheck.error });

  const pwHash = hashSecret(req.body.password);
  const [ins] = await pool.query(
    "INSERT INTO auth_users (username, password_hash, role) VALUES (?, ?, 'admin')",
    [uCheck.username, pwHash]
  );
  invalidateAuthUserCache();
  await createSession(req, res, ins.insertId, true);
  await recordAudit(req, { userId: ins.insertId, username: uCheck.username, eventType: 'admin_setup', details: 'Initial admin account created' });
  res.status(201).json({
    ok: true,
    user: { id: ins.insertId, username: uCheck.username, role: 'admin', totp_enabled: false, backup_codes_remaining: 0 }
  });
}));

router.post('/api/auth/login', authRateLimiter, wrap(async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE username = ? LIMIT 1', [username]);
  if (!user) {
    // Perform dummy scrypt to reduce username-enumeration timing delta
    verifySecret(password, 'scrypt$16384$8$1$00000000000000000000000000000000$' + '0'.repeat(128));
    await recordAudit(req, { username, eventType: 'login_failed', details: 'Invalid credentials' });
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    const mins = Math.max(1, Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60_000));
    await recordAudit(req, { userId: user.id, username: user.username, eventType: 'login_locked', details: `Locked for ${mins}m` });
    return res.status(423).json({ error: `Account temporarily locked after repeated failed attempts. Try again in ${mins} minute(s).` });
  }

  if (!verifySecret(password, user.password_hash)) {
    const nextFails = Number(user.failed_attempts || 0) + 1;
    const lockUntil = nextFails >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000) : null;
    await pool.query('UPDATE auth_users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [nextFails, lockUntil, user.id]);
    await recordAudit(req, {
      userId: user.id,
      username: user.username,
      eventType: lockUntil ? 'account_locked' : 'login_failed',
      details: lockUntil ? `Locked ${LOCKOUT_MINUTES}m after ${nextFails} failures` : `Failed attempt ${nextFails}/${MAX_FAILED_ATTEMPTS}`
    });
    return res.status(lockUntil ? 423 : 401).json({
      error: lockUntil
        ? `Account locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} failed attempts.`
        : 'Invalid username or password.'
    });
  }

  // Password valid — reset failed counter
  await pool.query('UPDATE auth_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  const mfaRequired = Boolean(user.totp_enabled);
  const rememberHours = parseRememberHours(req.body);
  await createSession(req, res, user.id, !mfaRequired, rememberHours);
  await recordAudit(req, {
    userId: user.id,
    username: user.username,
    eventType: mfaRequired ? 'login_mfa_challenge' : 'login_success',
    details: mfaRequired ? 'Password verified; awaiting TOTP/backup code' : 'Signed in'
  });

  res.json({
    ok: true,
    mfa_required: mfaRequired,
    user: { id: user.id, username: user.username, role: user.role, totp_enabled: mfaRequired }
  });
}));

router.post('/api/auth/mfa/verify', authRateLimiter, wrap(async (req, res) => {
  const sess = await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  const code = String(req.body?.code || '').trim();
  if (!code) return res.status(400).json({ error: 'Enter your 6-digit authenticator code or an 8-character backup code.' });

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !user.totp_enabled || !user.totp_secret_enc) {
    return res.status(400).json({ error: 'TOTP MFA is not enabled on this account.' });
  }
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    return res.status(423).json({ error: 'Account temporarily locked after repeated failed MFA attempts.' });
  }

  let verified = false;
  let usedBackup = false;
  const secret = decryptAtRest(user.totp_secret_enc);
  if (secret) {
    const totpCheck = verifyTotpCode(secret, code, { lastStep: user.totp_last_step });
    if (totpCheck.ok) {
      verified = true;
      await pool.query('UPDATE auth_users SET totp_last_step = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?', [totpCheck.step, user.id]);
    }
  }
  if (!verified) {
    usedBackup = await consumeBackupCode(user.id, code);
    if (usedBackup) {
      verified = true;
      await pool.query('UPDATE auth_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
    }
  }

  if (!verified) {
    const nextFails = Number(user.failed_attempts || 0) + 1;
    const lockUntil = nextFails >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000) : null;
    await pool.query('UPDATE auth_users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [nextFails, lockUntil, user.id]);
    if (lockUntil) await pool.query('DELETE FROM auth_sessions WHERE id = ?', [sess.sessionId]);
    await recordAudit(req, {
      userId: user.id,
      username: user.username,
      eventType: lockUntil ? 'account_locked' : 'mfa_failed',
      details: lockUntil ? `Locked ${LOCKOUT_MINUTES}m on MFA failures` : `Failed MFA ${nextFails}/${MAX_FAILED_ATTEMPTS}`
    });
    return res.status(lockUntil ? 423 : 401).json({
      error: lockUntil
        ? `Account locked for ${LOCKOUT_MINUTES} minutes after repeated invalid MFA codes.`
        : 'Invalid authenticator or backup code.'
    });
  }

  // Rotate session token on MFA upgrade (session-fixation protection)
  const finalRememberHours = (req.body?.remember_hours !== undefined || req.body?.remember_browser !== undefined)
    ? parseRememberHours(req.body)
    : (sess.rememberHours || 0);
  await pool.query('DELETE FROM auth_sessions WHERE id = ?', [sess.sessionId]);
  await createSession(req, res, user.id, true, finalRememberHours);
  const remaining = await countUnusedBackupCodes(user.id);
  await recordAudit(req, {
    userId: user.id,
    username: user.username,
    eventType: usedBackup ? 'mfa_backup_code_used' : 'mfa_verified',
    details: usedBackup ? `Backup code consumed (${remaining} remaining)` : 'TOTP verified'
  });

  res.json({ ok: true, used_backup_code: usedBackup, backup_codes_remaining: remaining });
}));

router.post('/api/auth/logout', wrap(async (req, res) => {
  const sess = await resolveSession(req);
  if (sess) {
    await pool.query('DELETE FROM auth_sessions WHERE id = ?', [sess.sessionId]);
    await recordAudit(req, { userId: sess.userId, username: sess.username, eventType: 'logout', details: 'Signed out' });
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

router.post('/api/auth/logout-all', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  await pool.query('DELETE FROM auth_sessions WHERE user_id = ?', [sess.userId]);
  await recordAudit(req, { userId: sess.userId, username: sess.username, eventType: 'logout_all', details: 'Revoked all active sessions' });
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

router.post('/api/auth/password', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const currentPw = String(req.body?.current_password || '');
  const newPw = String(req.body?.new_password || '');
  const pCheck = validatePasswordStrength(newPw);
  if (!pCheck.ok) return res.status(400).json({ error: pCheck.error });

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !verifySecret(currentPw, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  await pool.query('UPDATE auth_users SET password_hash = ?, password_changed_at = NOW() WHERE id = ?', [hashSecret(newPw), user.id]);
  await pool.query('DELETE FROM auth_sessions WHERE user_id = ? AND id <> ?', [user.id, sess.sessionId]);
  await recordAudit(req, { userId: user.id, username: user.username, eventType: 'password_changed', details: 'Password updated; other sessions revoked' });
  res.json({ ok: true });
}));

router.post('/api/auth/totp/enroll', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });

  const secret = generateBase32Secret(20);
  const issuer = 'SpoolCentral';
  const label = encodeURIComponent(`${issuer}:${sess.username}`);
  const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });

  await pool.query('UPDATE auth_users SET totp_pending_enc = ? WHERE id = ?', [encryptAtRest(secret), sess.userId]);
  await recordAudit(req, { userId: sess.userId, username: sess.username, eventType: 'totp_enroll_started', details: 'Generated pending TOTP secret' });

  res.json({ ok: true, secret_base32: secret, otpauth_uri: otpauthUri, qr_data_url: qrDataUrl });
}));

router.post('/api/auth/totp/confirm', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const code = String(req.body?.code || '').trim();

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !user.totp_pending_enc) {
    return res.status(400).json({ error: 'No pending TOTP enrollment found. Start enrollment first.' });
  }
  const secret = decryptAtRest(user.totp_pending_enc);
  const check = verifyTotpCode(secret, code);
  if (!check.ok) {
    return res.status(400).json({ error: 'Invalid 6-digit code. Check your authenticator app clock and try again.' });
  }

  await pool.query(
    'UPDATE auth_users SET totp_enabled = 1, totp_secret_enc = ?, totp_pending_enc = NULL, totp_last_step = ? WHERE id = ?',
    [user.totp_pending_enc, check.step, user.id]
  );
  await pool.query('UPDATE auth_sessions SET mfa_verified = 1 WHERE id = ?', [sess.sessionId]);
  const backupCodes = await replaceBackupCodes(user.id);
  await recordAudit(req, { userId: user.id, username: user.username, eventType: 'totp_enabled', details: `TOTP enabled with ${backupCodes.length} backup codes` });

  res.json({ ok: true, totp_enabled: true, backup_codes: backupCodes, backup_codes_remaining: backupCodes.length });
}));

router.post('/api/auth/totp/backup-codes/regenerate', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const password = String(req.body?.password || '');
  const code = String(req.body?.code || '').trim();

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !user.totp_enabled || !verifySecret(password, user.password_hash)) {
    return res.status(401).json({ error: 'Valid password and active TOTP MFA are required.' });
  }
  const secret = decryptAtRest(user.totp_secret_enc);
  const check = verifyTotpCode(secret, code, { lastStep: user.totp_last_step });
  if (!check.ok) return res.status(401).json({ error: 'Valid 6-digit authenticator code required.' });

  await pool.query('UPDATE auth_users SET totp_last_step = ? WHERE id = ?', [check.step, user.id]);
  const backupCodes = await replaceBackupCodes(user.id);
  await recordAudit(req, { userId: user.id, username: user.username, eventType: 'backup_codes_regenerated', details: `Issued ${backupCodes.length} fresh backup codes` });
  res.json({ ok: true, backup_codes: backupCodes, backup_codes_remaining: backupCodes.length });
}));

router.post('/api/auth/totp/disable', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const password = String(req.body?.password || '');
  const code = String(req.body?.code || '').trim();

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !verifySecret(password, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  if (user.totp_enabled && user.totp_secret_enc) {
    const secret = decryptAtRest(user.totp_secret_enc);
    const check = verifyTotpCode(secret, code, { lastStep: user.totp_last_step });
    const usedBackup = check.ok ? false : await consumeBackupCode(user.id, code);
    if (!check.ok && !usedBackup) {
      return res.status(401).json({ error: 'Valid 6-digit authenticator or backup code required to disable MFA.' });
    }
  }
  await pool.query('UPDATE auth_users SET totp_enabled = 0, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL WHERE id = ?', [user.id]);
  await pool.query('DELETE FROM auth_backup_codes WHERE user_id = ?', [user.id]);
  await recordAudit(req, { userId: user.id, username: user.username, eventType: 'totp_disabled', details: 'TOTP MFA disabled' });
  res.json({ ok: true, totp_enabled: false });
}));

router.delete('/api/auth/account', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const password = String(req.body?.password || '');
  const code = String(req.body?.code || '').trim();

  const [[user]] = await pool.query('SELECT * FROM auth_users WHERE id = ? LIMIT 1', [sess.userId]);
  if (!user || !verifySecret(password, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  if (user.totp_enabled && user.totp_secret_enc) {
    const secret = decryptAtRest(user.totp_secret_enc);
    const check = verifyTotpCode(secret, code, { lastStep: user.totp_last_step });
    const usedBackup = check.ok ? false : await consumeBackupCode(user.id, code);
    if (!check.ok && !usedBackup) {
      return res.status(401).json({ error: 'Valid authenticator or backup code required.' });
    }
  }
  await recordAudit(req, { userId: user.id, username: user.username, eventType: 'auth_disabled', details: 'Admin account removed; returned to open LAN mode' });
  await pool.query('DELETE FROM auth_users WHERE id = ?', [user.id]);
  invalidateAuthUserCache();
  clearSessionCookie(req, res);
  res.json({ ok: true, auth_enabled: false });
}));

router.get('/api/auth/audit-logs', wrap(async (req, res) => {
  const sess = req.authUser || await resolveSession(req);
  if (!sess) return res.status(401).json({ error: 'Authentication required.' });
  const [rows] = await pool.query(
    'SELECT id, username, event_type, ip_address, details, created_at FROM auth_audit_logs ORDER BY id DESC LIMIT 50'
  );
  res.json(rows);
}));
