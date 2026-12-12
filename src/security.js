import crypto from 'node:crypto';
import net from 'node:net';

// ============================================================================
// HTTP Security Headers Middleware
// ============================================================================
/**
 * Adds practical defense-in-depth HTTP response headers without breaking
 * local LAN usage, inline dashboard scripts/styles, or the mobile QR camera.
 */
export function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Keep camera=(self) allowed so mobile QR code scanning continues working!
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), payment=(), usb=(), camera=(self)');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  // Enforce HSTS whenever served behind HTTPS (TLS 1.2+/1.3 reverse proxy or Cloudflare Tunnel)
  const fwdProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (req.secure || fwdProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Never cache API responses in browsers or shared proxies (PCI-DSS / OWASP)
  const reqPath = (req.originalUrl || req.url || '').split('?')[0];
  if (reqPath.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
}

// ============================================================================
// Sensitive Log Redaction
// ============================================================================
const SENSITIVE_KEY_RE = /(password|passwd|wifi_password|secret|token|api[_-]?key|authorization|access[_-]?token|bearer|db_pass|totp|otp|backup[_-]?code|recovery[_-]?code|cookie)/i;

/**
 * Masks credential/secret values inside JSON or key=value payload strings
 * before they are written to rotating log files.
 */
export function redactSensitivePayload(raw) {
  if (raw == null) return raw;
  const str = String(raw);
  if (!str) return str;

  // Fast path: try structured JSON redaction first
  const trimmed = str.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed);
      const scrub = val => {
        if (Array.isArray(val)) return val.map(scrub);
        if (val && typeof val === 'object') {
          const out = {};
          for (const [k, v] of Object.entries(val)) {
            out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : scrub(v);
          }
          return out;
        }
        return val;
      };
      return JSON.stringify(scrub(parsed));
    } catch {
      // Fall through to regex redaction for truncated or malformed JSON
    }
  }

  return str
    // JSON-like `"password":"..."` (including truncated JSON)
    .replace(
      /("(?:[^"\\]*(?:password|passwd|secret|token|api[_-]?key|authorization)[^"\\]*)"\s*:\s*)"([^"\\]*(?:\\.[^"\\]*)*)"/gi,
      '$1"[REDACTED]"'
    )
    // Query / form-encoded `password=...&` or `token=...`
    .replace(
      /(\b(?:password|passwd|wifi_password|secret|token|api_key|access_token)=)([^&\s;]+)/gi,
      '$1[REDACTED]'
    )
    // Bearer tokens
    .replace(/\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]');
}

// ============================================================================
// SSRF & Host Target Validation
// ============================================================================
const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  '0.0.0.0',
  '::',
  'fd00:ec2::254'
]);

/**
 * Validates outbound webhook URLs (Discord, Slack, Home Assistant, Generic).
 * Allows HTTPS and local LAN HTTP (e.g. Home Assistant), while blocking
 * non-HTTP schemes, embedded credentials, and cloud metadata IPs.
 */
export function validateWebhookUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 512) {
    return { ok: false, error: 'Webhook URL is required and must be 512 characters or fewer' };
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return { ok: false, error: 'Webhook URL must be a valid http:// or https:// URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Webhook URL must start with http:// or https://' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not contain embedded user credentials' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_METADATA_HOSTS.has(host)) {
    return { ok: false, error: 'Webhook URL targets a disallowed host address' };
  }
  // Block AWS/Azure/GCP link-local metadata subnet 169.254.0.0/16
  if (/^169\.254\./.test(host)) {
    return { ok: false, error: 'Webhook URL cannot target link-local metadata addresses (169.254.x.x)' };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Strictly validates a printer IP address or RFC-1123 hostname before
 * passing it to TCP sockets or `execFile('ping', ...)`.
 */
export function validatePingTarget(rawHost) {
  const host = String(rawHost || '').trim();
  if (!host || host.length > 64) {
    return { ok: false, error: 'Enter a valid IP address or hostname to test reachability' };
  }
  if (host.startsWith('-') || /\s|\/|\\|@|;|`|\$|\||&/.test(host)) {
    return { ok: false, error: 'Enter a valid IP address or hostname to test reachability' };
  }
  const lower = host.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(lower) || /^169\.254\./.test(lower)) {
    return { ok: false, error: 'Target host is not allowed for reachability checks' };
  }

  // Accept valid IPv4 or IPv6
  if (net.isIP(host)) {
    return { ok: true, host };
  }

  // Accept strict RFC-1123 hostname / mDNS `.local` name
  const hostnameRe = /^(?=.{1,64}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
  if (!hostnameRe.test(host)) {
    return { ok: false, error: 'Enter a valid IP address or hostname to test reachability' };
  }
  return { ok: true, host };
}

// ============================================================================
// Constant-Time Token Comparison & Optional API Key Auth
// ============================================================================
export function safeTokenEquals(a, b) {
  const sa = Buffer.from(String(a || ''), 'utf8');
  const sb = Buffer.from(String(b || ''), 'utf8');
  if (!sa.length || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(sa, sb);
}

function extractRequestKey(req) {
  const hdrKey = req.headers?.['x-spoolcentral-key'];
  if (typeof hdrKey === 'string' && hdrKey.trim()) return hdrKey.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

const NODE_TELEMETRY_PATHS = new Set([
  '/api/nodes/telemetry',
  '/api/nodes/heartbeat'
]);

/**
 * Optional zero-friction API key guard:
 * - Disabled by default (when NODE_API_KEY / SPOOLCENTRAL_API_KEY are unset) so home LAN works out of the box.
 * - If NODE_API_KEY is set: protects node telemetry POST endpoints via `X-SpoolCentral-Key` or `Authorization: Bearer`.
 * - If SPOOLCENTRAL_API_KEY is set: protects mutating/admin `/api/*` endpoints (and `/api/backup/export`, `/api/logs*`).
 */
export function optionalApiKeyMiddleware(req, res, next) {
  const reqPath = (req.originalUrl || req.url || '').split('?')[0];
  if (!reqPath.startsWith('/api/')) return next();

  const nodeKey = String(process.env.NODE_API_KEY || '').trim();
  if (NODE_TELEMETRY_PATHS.has(reqPath)) {
    if (!nodeKey) return next();
    const provided = extractRequestKey(req);
    if (!safeTokenEquals(provided, nodeKey)) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing node API key' });
    }
    return next();
  }

  const appKey = String(process.env.SPOOLCENTRAL_API_KEY || '').trim();
  if (!appKey) return next();

  const isSensitiveGet = req.method === 'GET' && (
    reqPath === '/api/backup/export' ||
    reqPath === '/api/logs' ||
    reqPath === '/api/logs/files' ||
    reqPath === '/api/logs/download'
  );
  const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!isMutating && !isSensitiveGet) return next();

  const provided = extractRequestKey(req);
  if (!safeTokenEquals(provided, appKey)) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing SpoolCentral API key' });
  }
  return next();
}

// ============================================================================
// Lightweight In-Memory Rate Limiter (Zero External Dependencies)
// ============================================================================
export function createRateLimiter({ windowMs = 60_000, max = 30, message = 'Too many requests, please wait a moment.' } = {}) {
  const hits = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits.entries()) {
      if (now >= entry.resetAt) hits.delete(k);
    }
  }, Math.max(30_000, windowMs));
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  return (req, res, next) => {
    const now = Date.now();
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    let entry = hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({ error: message, retry_after_sec: retrySec });
    }
    next();
  };
}
