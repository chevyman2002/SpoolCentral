import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { router as defaultOtaRouter, createOtaRouter, OTA_DIR } from '../src/ota.js';
import { pool } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function withRouterServer(otaRouter, run) {
  const app = express();
  app.use(express.json());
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

test('Web Flasher: GET /api/ota/web-manifest.json serves valid ESP32-C3 manifest for staged firmware.bin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-webflash-app-'));
  try {
    const stagedBin = Buffer.concat([Buffer.from([0xE9, 0x00, 0x02, 0x20]), Buffer.alloc(1020, 0x5A)]);
    fs.writeFileSync(path.join(tmpDir, 'firmware.bin'), stagedBin);
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({
        version: '2.4.1',
        target_hardware: 'esp32-c3',
        firmware_file: 'firmware.bin',
        release_notes: 'Phase C2 test firmware'
      }, null, 2),
      'utf-8'
    );

    const otaRouter = createOtaRouter(tmpDir);
    await withRouterServer(otaRouter, async baseUrl => {
      const res = await fetch(`${baseUrl}/api/ota/web-manifest.json`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/json/i);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);

      const body = await res.json();
      assert.equal(body.name, 'SpoolCentral Smart Drybox Node');
      assert.equal(body.version, '2.4.1');
      assert.equal(body.home_assistant_domain, 'spoolcentral');
      assert.equal(body.improv, true);
      assert.equal(body.new_install_improv_wait_time, 15);
      assert.equal(body.new_install_prompt_erase, true);
      assert.equal(body.binary_type, 'app');
      assert.ok(Array.isArray(body.builds) && body.builds.length === 1);
      assert.equal(body.builds[0].chipFamily, 'ESP32-C3');
      assert.equal(body.builds[0].parts[0].path, '/ota/firmware.bin');
      assert.equal(body.builds[0].parts[0].offset, 65536);

      // Verify /api/ota/info accurately reflects app-only staging
      const infoRes = await fetch(`${baseUrl}/api/ota/info`);
      assert.equal(infoRes.status, 200);
      const info = await infoRes.json();
      assert.equal(info.firmware_exists, true);
      assert.equal(info.firmware_size_bytes, stagedBin.length);
      assert.equal(info.factory_exists, false);
      assert.equal(info.web_flash_ready, true);
      assert.equal(info.web_flash_mode, 'app');
      assert.equal(info.web_flash_binary, 'firmware.bin');
      assert.equal(info.web_flash_offset, 65536);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web Flasher: GET /api/ota/web-manifest.json matches default staged OTA_DIR manifest', async () => {
  const localManifest = JSON.parse(fs.readFileSync(path.join(OTA_DIR, 'manifest.json'), 'utf-8'));
  const hasFactory = fs.existsSync(path.join(OTA_DIR, 'factory.bin')) && fs.statSync(path.join(OTA_DIR, 'factory.bin')).size > 0;

  await withRouterServer(defaultOtaRouter, async baseUrl => {
    const res = await fetch(`${baseUrl}/api/ota/web-manifest.json`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);

    const body = await res.json();
    assert.equal(body.version, localManifest.version);
    assert.equal(body.builds[0].chipFamily, 'ESP32-C3');
    assert.equal(body.builds[0].parts[0].path, hasFactory ? '/ota/factory.bin' : '/ota/firmware.bin');
    assert.equal(body.builds[0].parts[0].offset, hasFactory ? 0 : 65536);
  });
});

test('Web Flasher: prefers merged factory.bin at offset 0 and exposes GET /ota/factory.bin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-webflash-factory-'));
  try {
    const factoryBin = Buffer.concat([Buffer.from([0xE9, 0x02, 0x00, 0x00]), Buffer.alloc(2044, 0x3C)]);
    const appBin = Buffer.alloc(512, 0xAA);
    fs.writeFileSync(path.join(tmpDir, 'factory.bin'), factoryBin);
    fs.writeFileSync(path.join(tmpDir, 'firmware.bin'), appBin);
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({ version: '3.0.0', target_hardware: 'esp32-c3' }),
      'utf-8'
    );

    const otaRouter = createOtaRouter(tmpDir);
    await withRouterServer(otaRouter, async baseUrl => {
      const res = await fetch(`${baseUrl}/api/ota/web-manifest.json`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.version, '3.0.0');
      assert.equal(body.binary_type, 'factory');
      assert.equal(body.builds[0].chipFamily, 'ESP32-C3');
      assert.equal(body.builds[0].parts[0].path, '/ota/factory.bin');
      assert.equal(body.builds[0].parts[0].offset, 0);

      const binRes = await fetch(`${baseUrl}/ota/factory.bin`);
      assert.equal(binRes.status, 200);
      assert.equal(binRes.headers.get('content-type'), 'application/octet-stream');
      const downloaded = Buffer.from(await binRes.arrayBuffer());
      assert.equal(downloaded.length, factoryBin.length);
      assert.equal(
        binRes.headers.get('x-md5'),
        crypto.createHash('md5').update(factoryBin).digest('hex')
      );

      const infoRes = await fetch(`${baseUrl}/api/ota/info`);
      const info = await infoRes.json();
      assert.equal(info.factory_exists, true);
      assert.equal(info.factory_size_bytes, factoryBin.length);
      assert.equal(info.web_flash_mode, 'factory');
      assert.equal(info.web_flash_offset, 0);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web Flasher: returns 404 clean error when OTA_DIR has no binary or 0-byte firmware.bin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-webflash-empty-'));
  try {
    const otaRouter = createOtaRouter(tmpDir);
    await withRouterServer(otaRouter, async baseUrl => {
      // 1. Completely empty OTA_DIR
      const resEmpty = await fetch(`${baseUrl}/api/ota/web-manifest.json`);
      assert.equal(resEmpty.status, 404);
      assert.match(resEmpty.headers.get('cache-control') || '', /no-store/i);
      const errEmpty = await resEmpty.json();
      assert.equal(
        errEmpty.error,
        'No ESP32-C3 firmware binary is currently staged in /ota. Sync a release in Settings or upload firmware.bin first.'
      );

      const infoEmpty = await (await fetch(`${baseUrl}/api/ota/info`)).json();
      assert.equal(infoEmpty.firmware_exists, false);
      assert.equal(infoEmpty.firmware_size_bytes, 0);
      assert.equal(infoEmpty.web_flash_ready, false);
      assert.equal(infoEmpty.web_flash_mode, 'none');

      // 2. Zero-byte firmware.bin should also return 404
      fs.writeFileSync(path.join(tmpDir, 'firmware.bin'), Buffer.alloc(0));
      const resZero = await fetch(`${baseUrl}/api/ota/web-manifest.json`);
      assert.equal(resZero.status, 404);
      const errZero = await resZero.json();
      assert.match(errZero.error, /No ESP32-C3 firmware binary is currently staged in \/ota/i);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web Flasher: public/flash.html exists and wires up ESP Web Tools + SpoolCentral APIs', () => {
  const flashHtmlPath = path.join(REPO_ROOT, 'public', 'flash.html');
  assert.equal(fs.existsSync(flashHtmlPath), true, 'public/flash.html must exist');

  const html = fs.readFileSync(flashHtmlPath, 'utf-8');
  assert.match(html, /\/api\/ota\/web-manifest\.json/);
  assert.match(html, /\/api\/ota\/info/);
  assert.match(html, /<esp-web-install-button\b[^>]*manifest="\/api\/ota\/web-manifest\.json"/);
  assert.match(html, /https:\/\/unpkg\.com\/esp-web-tools@10\/dist\/web\/install-button\.js\?module/);
  assert.match(html, /'serial'\s+in\s+navigator|navigator\.serial/);
  assert.match(html, /\/api\/nodes\/telemetry/);
  assert.match(html, /SpoolCentral-Setup/);
  assert.match(html, /href="\/"/);
  assert.match(html, /Improv Wi-Fi/i);
  assert.match(html, /\/api\/updater\/sync-firmware/);
});

test('Updater: hasNonOtaDirtyFiles ignores ota/factory.bin and syncFirmwareFromRelease stages factory.bin', async () => {
  const { hasNonOtaDirtyFiles, syncFirmwareFromRelease } = await import('../src/updater.js');
  assert.equal(hasNonOtaDirtyFiles(' M ota/factory.bin\n M ota/firmware.bin\n M ota/manifest.json\n'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoolcentral-updater-factory-'));
  try {
    const fwBuf = Buffer.concat([Buffer.from([0xE9, 0x00]), Buffer.alloc(12000, 0x11)]);
    const factoryBuf = Buffer.concat([Buffer.from([0xE9, 0x02]), Buffer.alloc(16000, 0x22)]);
    const fwMd5 = crypto.createHash('md5').update(fwBuf).digest('hex');
    const factoryMd5 = crypto.createHash('md5').update(factoryBuf).digest('hex');

    const mockFetch = async url => {
      const s = String(url);
      if (s.includes('/releases?')) {
        return new Response(JSON.stringify([{
          tag_name: 'fw-v8.9',
          name: 'SpoolCentral Node Firmware v8.9',
          draft: false,
          published_at: '2026-12-26T20:00:00Z',
          body: 'Factory + Improv test',
          assets: [
            { name: 'firmware.bin', browser_download_url: 'https://example.test/firmware.bin', size: fwBuf.length },
            { name: 'factory.bin', browser_download_url: 'https://example.test/factory.bin', size: factoryBuf.length },
            { name: 'manifest.json', browser_download_url: 'https://example.test/manifest.json', size: 200 }
          ]
        }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.endsWith('/manifest.json')) {
        return new Response(JSON.stringify({
          version: '8.9',
          md5: fwMd5,
          size_bytes: fwBuf.length,
          factory_md5: factoryMd5,
          factory_size_bytes: factoryBuf.length,
          improv: true
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.endsWith('/firmware.bin')) return new Response(fwBuf, { status: 200 });
      if (s.endsWith('/factory.bin')) return new Response(factoryBuf, { status: 200 });
      return new Response('not found', { status: 404 });
    };

    const res = await syncFirmwareFromRelease({ tag: 'fw-v8.9', rollout: false, otaDir: tmpDir, fetchImpl: mockFetch });
    assert.equal(res.ok, true);
    assert.equal(res.version, '8.9');
    assert.equal(res.factory_staged, true);
    assert.equal(res.factory_size_bytes, factoryBuf.length);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'factory.bin')).length, factoryBuf.length);

    const savedManifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8'));
    assert.equal(savedManifest.factory_filename, 'factory.bin');
    assert.equal(savedManifest.factory_md5, factoryMd5);
    assert.equal(savedManifest.improv, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test.after(async () => {
  await pool.end();
});
