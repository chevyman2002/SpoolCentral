import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DPAPI_PREFIX, SECRET_ENV_KEYS, encryptSecret, decryptSecret } from './secrets.js';

const envPath = path.resolve(process.cwd(), '.env');

if (!fs.existsSync(envPath)) {
  console.error('[SpoolCentral] No .env file found at', envPath);
  process.exit(1);
}

const raw = fs.readFileSync(envPath, 'utf8');
const lines = raw.split(/\r?\n/);
const encryptedKeys = [];

const updatedLines = lines.map(line => {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (!m) return line;
  const key = m[1];
  let val = m[2].trim();
  if (!SECRET_ENV_KEYS.includes(key) || !val || val.startsWith(DPAPI_PREFIX)) return line;
  // Strip optional surrounding quotes before encrypting
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  if (!val) return line;
  const enc = encryptSecret(val);
  // Round-trip verify before touching disk
  if (decryptSecret(enc) !== val) {
    throw new Error(`DPAPI round-trip verification failed for ${key}`);
  }
  encryptedKeys.push(key);
  return `${key}=${enc}`;
});

if (encryptedKeys.length) {
  fs.writeFileSync(envPath, updatedLines.join('\n'), 'utf8');
  console.log(`[SpoolCentral] Encrypted ${encryptedKeys.length} secret(s) in .env using Windows DPAPI: ${encryptedKeys.join(', ')}`);
} else {
  console.log('[SpoolCentral] All non-empty secrets in .env are already DPAPI-encrypted.');
}

// Tighten NTFS permissions on .env (SYSTEM, Administrators, and current user only)
if (process.platform === 'win32') {
  try {
    const curUser = process.env.USERNAME ? `${process.env.USERDOMAIN || ''}\\${process.env.USERNAME}`.replace(/^\\/, '') : null;
    const args = [envPath, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)'];
    if (curUser) args.push(`${curUser}:(F)`);
    execFileSync('icacls.exe', args, { stdio: 'pipe' });
    console.log('Tightened NTFS permissions on .env (SYSTEM, Administrators, current user only).');
  } catch (e) {
    console.warn('Note: Could not tighten .env NTFS ACLs automatically (run from elevated PowerShell if desired):', e.message);
  }
}
