// A real listener, with real certificates made by openssl: HTTPS is served by the app itself (the
// gateway proxies to it over TLS), and development HTTP is still available.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { loadConfig } from '../../src/server/config.ts';
import { startServer, type RunningServer } from '../../src/server/server.ts';
import { createTestDatabase, type TestDatabase } from './helpers.ts';

const haveOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let dir: string;
let td: TestDatabase;
let certFile: string;
let keyFile: string;

beforeAll(() => {
  td = createTestDatabase();
  dir = mkdtempSync(join(tmpdir(), 'foodtracker-tls-'));
  certFile = join(dir, 'app.crt');
  keyFile = join(dir, 'app.key');
  if (haveOpenssl) {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', keyFile, '-out', certFile],
      { stdio: 'ignore' },
    );
  }
});
afterAll(() => {
  td.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const get = (port: number, path: string, secure: boolean, extra: Record<string, unknown> = {}) =>
  new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const make = secure ? httpsRequest : httpRequest;
    const req = make({ host: '127.0.0.1', port, path, method: 'GET', servername: 'localhost', ...extra }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });

const devConfig = (extra: Record<string, string> = {}) => loadConfig({ PORT: '1', HOST: '127.0.0.1', ...extra });

describe('plain HTTP (development)', () => {
  it('serves the API on the configured address', async () => {
    const config = { ...devConfig(), port: 0 };
    const app = createApp({ config, data: td.data });
    const server = await startServer(app, config);
    try {
      const response = await get(server.port, '/api/health', false);
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true });
      expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    } finally {
      await server.close();
    }
  });
});

describe('connection limit (a client that opens connections and never reads must not be able to pile up without end)', () => {
  it('refuses connections beyond 256 and serves normally again once they close', async () => {
    const config = { ...devConfig(), port: 0 };
    const server = await startServer(createApp({ config, data: td.data }), config);
    const idle: Socket[] = [];
    try {
      for (let i = 0; i < 256; i++) {
        const socket = connect(server.port, '127.0.0.1');
        socket.on('error', () => {});
        idle.push(socket);
      }
      await Promise.all(idle.map((s) => new Promise<void>((resolve) => s.once('connect', () => resolve()))));
      await expect(get(server.port, '/api/health', false)).rejects.toThrow(); // the 257th is dropped
      idle.forEach((s) => s.destroy());
      await new Promise((r) => setTimeout(r, 200));
      expect((await get(server.port, '/api/health', false)).status).toBe(200);
    } finally {
      idle.forEach((s) => s.destroy());
      await server.close();
    }
  });
});

describe.skipIf(!haveOpenssl)('HTTPS (production shape)', () => {
  let server: RunningServer;
  let cert: Buffer;

  beforeAll(async () => {
    cert = readFileSync(certFile);
    const config = { ...devConfig({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile }), port: 0 };
    server = await startServer(createApp({ config, data: td.data }), config);
  });
  afterAll(async () => server.close());

  it('serves HTTPS that a client trusting the certificate can use', async () => {
    const response = await get(server.port, '/api/health', true, { ca: cert });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  });

  it('is not reachable over plain HTTP on the same port', async () => {
    await expect(get(server.port, '/api/health', false)).rejects.toThrow();
  });

  it('is not usable by a client that does not trust the certificate', async () => {
    await expect(get(server.port, '/api/health', true)).rejects.toThrow(/self[- ]signed|unable to verify|certificate/i);
  });

  it('refuses TLS versions below 1.2', async () => {
    await expect(get(server.port, '/api/health', true, { ca: cert, maxVersion: 'TLSv1.1', minVersion: 'TLSv1' })).rejects.toThrow();
  });

  it('negotiates TLS 1.2 or 1.3', async () => {
    const protocol = await new Promise<string | null>((resolve, reject) => {
      const req = httpsRequest({ host: '127.0.0.1', port: server.port, path: '/api/health', ca: cert, servername: 'localhost' }, (res) => {
        resolve((res.socket as unknown as { getProtocol(): string | null }).getProtocol());
        res.resume();
      });
      req.on('error', reject);
      req.end();
    });
    expect(['TLSv1.2', 'TLSv1.3']).toContain(protocol);
  });
});

describe('startServer', () => {
  it('fails clearly when the certificate file is missing', async () => {
    const config = { ...devConfig({ TLS_CERT_FILE: join(dir, 'missing.crt'), TLS_KEY_FILE: join(dir, 'missing.key') }), port: 0 };
    expect(existsSync(config.tls!.certFile)).toBe(false);
    await expect(async () => startServer(createApp({ config, data: td.data }), config)).rejects.toThrow(/ENOENT|no such file/i);
  });

  it('rejects when the port is already taken', async () => {
    const config = { ...devConfig(), port: 0 };
    const first = await startServer(createApp({ config, data: td.data }), config);
    try {
      const clash = { ...config, port: first.port };
      await expect(startServer(createApp({ config: clash, data: td.data }), clash)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await first.close();
    }
  });
});
