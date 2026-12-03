// Serving the built client from the app: caching rules, the SPA fallback, and that nothing outside
// the client directory (or under /api) can ever be answered from there.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './appHelpers.ts';

let dir: string;
let t: TestApp;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ft-static-'));
  const client = join(dir, 'client');
  mkdirSync(join(client, 'assets'), { recursive: true });
  writeFileSync(join(client, 'index.html'), '<!doctype html><title>shell</title>');
  writeFileSync(join(client, 'sw.js'), '// sw');
  writeFileSync(join(client, 'manifest.webmanifest'), '{}');
  writeFileSync(join(client, 'icon-192.png'), 'png');
  writeFileSync(join(client, '.secret'), 'hidden');
  writeFileSync(join(client, 'assets', 'index-Ab3dE9xZ.js'), 'console.log(1)');
  mkdirSync(join(client, 'ocr', '1.30.0-1a2b3c4d'), { recursive: true });
  writeFileSync(join(client, 'ocr', '1.30.0-1a2b3c4d', 'ort-wasm-simd-threaded.wasm'), 'wasm');
  writeFileSync(join(client, 'ocr', '1.30.0-1a2b3c4d', 'ort-wasm-simd-threaded.mjs'), 'export default 1');
  writeFileSync(join(client, 'ocr', '1.30.0-1a2b3c4d', 'det.onnx'), 'onnx');
  writeFileSync(join(client, 'ocr', '1.30.0-1a2b3c4d', 'rec_dict.txt'), 'a\nb');
  mkdirSync(join(client, 'ocr', 'latest'), { recursive: true });
  writeFileSync(join(client, 'ocr', 'latest', 'det.onnx'), 'unversioned');
  writeFileSync(join(dir, 'outside.txt'), 'outside the client directory');
  symlinkSync(join(dir, 'outside.txt'), join(client, 'leak.txt')); // a link in the build output pointing outside it
  symlinkSync(join(dir), join(client, 'assets', 'up')); // a linked folder pointing outside it
  symlinkSync(join(client, 'icon-192.png'), join(client, 'icon-link.png')); // a link that stays inside: allowed
  t = createTestApp({ deps: { staticDir: client } });
});
afterAll(() => {
  t.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, method = 'GET') => t.send(method, path);

describe('the built client', () => {
  it('answers / and /index.html with the shell, revalidated every time, under the strict CSP', async () => {
    for (const path of ['/', '/index.html']) {
      const r = await get(path);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain('shell');
      expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(r.headers.get('cache-control')).toBe('no-cache');
      expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('hashed bundles are cached for a year; the service worker and manifest are always revalidated', async () => {
    const asset = await get('/assets/index-Ab3dE9xZ.js');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    const sw = await get('/sw.js');
    expect(sw.headers.get('cache-control')).toBe('no-cache');
    expect(sw.headers.get('service-worker-allowed')).toBe('/');
    expect((await get('/manifest.webmanifest')).headers.get('content-type')).toBe('application/manifest+json; charset=utf-8');
    expect((await get('/icon-192.png')).headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('the label-scan OCR files: right types, cached forever only under a versioned path', async () => {
    const wasm = await get('/ocr/1.30.0-1a2b3c4d/ort-wasm-simd-threaded.wasm');
    expect(wasm.status).toBe(200);
    expect(wasm.headers.get('content-type')).toBe('application/wasm');
    expect(wasm.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const loader = await get('/ocr/1.30.0-1a2b3c4d/ort-wasm-simd-threaded.mjs');
    expect(loader.headers.get('content-type')).toBe('text/javascript; charset=utf-8'); // a module script with another type is refused by the browser
    expect(loader.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const model = await get('/ocr/1.30.0-1a2b3c4d/det.onnx');
    expect(model.headers.get('content-type')).toBe('application/octet-stream');
    expect(model.headers.get('content-encoding')).toBeNull();
    expect(model.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await get('/ocr/1.30.0-1a2b3c4d/rec_dict.txt')).headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect((await get('/ocr/latest/det.onnx')).headers.get('cache-control')).toBe('public, max-age=3600'); // not versioned: never "immutable"
    expect((await get('/ocr/1.30.0-1a2b3c4d/../../outside.txt')).status).not.toBe(200);
    expect((await get('/ocr/1.30.0-1a2b3c4d/missing.onnx')).status).toBe(404);
  });

  it('a client-side route gets the shell (200); a missing file with an extension is a 404', async () => {
    for (const path of ['/settings', '/diary', '/recipes/anything']) {
      const r = await get(path);
      expect(r.status, path).toBe(200);
      expect(await r.text()).toContain('shell');
    }
    expect((await get('/assets/missing-12345678.js')).status).toBe(404);
    expect((await get('/nope.png')).status).toBe(404);
  });

  it('HEAD works and has no body; other methods are not served from here', async () => {
    const head = await get('/', 'HEAD');
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await t.send('POST', '/', { json: {} })).status).toBe(404);
    expect((await t.send('DELETE', '/index.html')).status).toBe(404);
  });

  it('cannot be tricked into reading outside its directory or hidden files', async () => {
    for (const path of [
      '/../outside.txt', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/assets/../../outside.txt', '/%2e%2e%2foutside.txt',
      '/assets/%2e%2e/%2e%2e/outside.txt', '/..\\outside.txt', '/.secret', '/%2esecret', '/assets/..%5c..%5coutside.txt', '/%00', '/index.html%00.png', '/%E0%A4%A',
    ]) {
      const r = await get(path);
      const text = await r.text();
      expect(text, path).not.toContain('outside the client directory');
      expect(text, path).not.toContain('hidden');
    }
  });

  it('follows no symlink out of the client directory (independent audit 2026-12-01), but serves one that stays inside', async () => {
    for (const path of ['/leak.txt', '/assets/up/outside.txt']) {
      const r = await get(path);
      expect(r.status, path).toBe(404);
      expect(await r.text(), path).not.toContain('outside the client directory');
    }
    const inside = await get('/icon-link.png');
    expect(inside.status).toBe(200);
    expect(await inside.text()).toBe('png');
  });

  it('never answers /api from the client: unknown API paths stay JSON 404 (signed in) or 401 (signed out)', async () => {
    expect((await get('/api/nope')).status).toBe(401);
    expect((await get('/api')).status).toBe(401);
    t.user();
    const { cookie } = await t.login();
    const r = await t.send('GET', '/api/nope', { cookie });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Not found.' });
    expect((await t.send('GET', '/api', { cookie })).status).toBe(404);
  });

  it('adds no GET route that the read-only allow-list does not know (the handler is a wildcard)', () => {
    const concrete = t.app.routes.filter((r) => r.method === 'GET' && !r.path.includes('*')).map((r) => r.path);
    expect(concrete.every((p) => p.startsWith('/api/'))).toBe(true);
  });

  it('never answers an /ocr/ path with the app shell: a made-up engine or model path is a 404, not an immutable-cached page', async () => {
    for (const path of ['/ocr/9.9.9-deadbeef/anything', '/ocr/1.30.0-1a2b3c4d/nothing-here', '/ocr/latest/nothing-here']) {
      const response = await t.send('GET', path);
      expect(response.status, path).not.toBe(200);
      expect(response.headers.get('cache-control') ?? '', path).not.toContain('immutable');
    }
    expect((await t.send('GET', '/settings')).status).toBe(200); // client-side routes still get the shell
  });

  describe('small files are streamed too (stalled readers of a 480 KB bundle must not exhaust memory either)', () => {
    const SMALL = 480 * 1024; // just under the 512 KB that the first fix still read whole into memory
    let smallDir: string;
    let smallApp: TestApp;
    beforeAll(() => {
      smallDir = mkdtempSync(join(tmpdir(), 'ft-static-small-'));
      mkdirSync(join(smallDir, 'assets'), { recursive: true });
      writeFileSync(join(smallDir, 'index.html'), '<!doctype html><title>shell</title>');
      writeFileSync(join(smallDir, 'assets', 'index-Ab3dE9xZ.js'), Buffer.alloc(SMALL, 9));
      smallApp = createTestApp({ deps: { staticDir: smallDir } });
    });
    afterAll(() => {
      smallApp.cleanup();
      rmSync(smallDir, { recursive: true, force: true });
    });

    it('sends the right bytes and length', async () => {
      const response = await smallApp.send('GET', '/assets/index-Ab3dE9xZ.js');
      expect(response.headers.get('content-length')).toBe(String(SMALL));
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.length).toBe(SMALL);
      expect(bytes[SMALL - 1]).toBe(9);
    });

    it('600 requests that read one chunk and stop do not make the server hold 600 copies', async () => {
      global.gc?.();
      const before = process.memoryUsage().rss;
      const responses = await Promise.all(Array.from({ length: 600 }, () => smallApp.send('GET', '/assets/index-Ab3dE9xZ.js')));
      const readers = responses.map((r) => (r.body as ReadableStream<Uint8Array>).getReader());
      await Promise.all(readers.map((reader) => reader.read()));
      const grown = process.memoryUsage().rss - before;
      await Promise.all(readers.map((reader) => reader.cancel()));
      // whole-file reads would hold 600 x 480 KB = 288 MB, and the old code copied each one again (about 580 MB); streaming holds two 64 KB
      // buffers per open response (about 80-130 MB measured, depending on garbage collection), so the limit sits well above that
      expect(grown, `memory grew by ${(grown / 1e6).toFixed(0)} MB`).toBeLessThan(200 * 1024 * 1024);
    });
  });

  describe('large files are streamed, not buffered (a 14 MB OCR engine requested by many people at once must not exhaust memory)', () => {
    const BIG = 32 * 1024 * 1024;
    let bigDir: string;
    let bigApp: TestApp;
    beforeAll(() => {
      bigDir = mkdtempSync(join(tmpdir(), 'ft-static-big-'));
      mkdirSync(join(bigDir, 'ocr', '1.30.0-1a2b3c4d'), { recursive: true });
      writeFileSync(join(bigDir, 'index.html'), '<!doctype html><title>shell</title>');
      writeFileSync(join(bigDir, 'ocr', '1.30.0-1a2b3c4d', 'big.wasm'), Buffer.alloc(BIG, 7));
      bigApp = createTestApp({ deps: { staticDir: bigDir } });
    });
    afterAll(() => {
      bigApp.cleanup();
      rmSync(bigDir, { recursive: true, force: true });
    });

    it('sends a correct Content-Length and the right bytes, and HEAD reports the same length', async () => {
      const response = await bigApp.send('GET', '/ocr/1.30.0-1a2b3c4d/big.wasm');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-length')).toBe(String(BIG));
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.length).toBe(BIG);
      expect(bytes[0]).toBe(7);
      expect(bytes[BIG - 1]).toBe(7);
      const head = await bigApp.send('HEAD', '/ocr/1.30.0-1a2b3c4d/big.wasm');
      expect(head.headers.get('content-length')).toBe(String(BIG));
      expect(await head.text()).toBe('');
    });

    it('forty simultaneous requests for a 32 MB file do not make the server hold 40 copies', async () => {
      global.gc?.();
      const before = process.memoryUsage().rss;
      const responses = await Promise.all(Array.from({ length: 40 }, () => bigApp.send('GET', '/ocr/1.30.0-1a2b3c4d/big.wasm')));
      // read only the first chunk of each, as a client that is slow or has gone away would
      const readers = responses.map((r) => (r.body as ReadableStream<Uint8Array>).getReader());
      await Promise.all(readers.map((reader) => reader.read()));
      const grown = process.memoryUsage().rss - before;
      await Promise.all(readers.map((reader) => reader.cancel()));
      // buffering would hold 40 x 32 MB = 1.28 GB; streaming holds a few chunks each
      expect(grown, `memory grew by ${(grown / 1e6).toFixed(0)} MB`).toBeLessThan(400 * 1024 * 1024);
    });
  });
});
