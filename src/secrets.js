import 'dotenv/config';
import { execFileSync } from 'node:child_process';

export const DPAPI_PREFIX = 'dpapi:';
export const SECRET_ENV_KEYS = [
  'DB_PASSWORD',
  'SQUARE_ACCESS_TOKEN',
  'GITHUB_TOKEN',
  'NODE_API_KEY',
  'SPOOLCENTRAL_API_KEY',
  'POD_API_KEY',
  'SPOOLSYNC_API_KEY'
];

const decryptCache = new Map();

function runPowerShellDpapi(mode, inputStr) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI secret encryption is only supported on Windows.');
  }
  const script = mode === 'protect'
    ? [
        'Add-Type -AssemblyName System.Security',
        '$bytes = [System.Text.Encoding]::UTF8.GetBytes($env:SPOOLCENTRAL_SECRET_IN)',
        '$ent = [System.Text.Encoding]::UTF8.GetBytes("SpoolCentral-DPAPI-v1")',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $ent, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
        '[Console]::Out.Write([Convert]::ToBase64String($enc))'
      ].join('; ')
    : [
        'Add-Type -AssemblyName System.Security',
        '$bytes = [Convert]::FromBase64String($env:SPOOLCENTRAL_SECRET_IN)',
        '$entNew = [System.Text.Encoding]::UTF8.GetBytes("SpoolCentral-DPAPI-v1")',
        'try { $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entNew, [System.Security.Cryptography.DataProtectionScope]::LocalMachine) } catch { $entOld = [System.Text.Encoding]::UTF8.GetBytes("SpoolSync-DPAPI-v1"); $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entOld, [System.Security.Cryptography.DataProtectionScope]::LocalMachine) }',
        '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($dec))'
      ].join('; ');

  // Pass secret via environment variable (never CLI args) so process listings cannot observe it
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, SPOOLCENTRAL_SECRET_IN: inputStr }
  });
}

/**
 * Encrypts a plaintext secret using Windows DPAPI (LocalMachine scope so both
 * the interactive user and the NSSM LocalSystem service on this host can decrypt it).
 */
export function encryptSecret(plaintext) {
  if (plaintext == null || plaintext === '') return '';
  const str = String(plaintext);
  if (str.startsWith(DPAPI_PREFIX)) return str;
  const b64 = runPowerShellDpapi('protect', str).trim();
  return `${DPAPI_PREFIX}${b64}`;
}

/**
 * Transparently resolves a secret value: decrypts `dpapi:<base64>` values on Windows
 * and passes plain strings through unchanged.
 */
export function decryptSecret(value) {
  if (value == null || typeof value !== 'string') return value;
  if (!value.startsWith(DPAPI_PREFIX)) return value;
  if (decryptCache.has(value)) return decryptCache.get(value);
  const b64 = value.slice(DPAPI_PREFIX.length).trim();
  const plain = runPowerShellDpapi('unprotect', b64);
  decryptCache.set(value, plain);
  return plain;
}

/**
 * Decrypts any `dpapi:...` secret keys in process.env in place on startup.
 */
export function hydrateEncryptedEnv(envObj = process.env) {
  for (const key of SECRET_ENV_KEYS) {
    const val = envObj[key];
    if (typeof val === 'string' && val.startsWith(DPAPI_PREFIX)) {
      envObj[key] = decryptSecret(val);
    }
  }
}

// Automatically hydrate process.env on import
hydrateEncryptedEnv(process.env);
