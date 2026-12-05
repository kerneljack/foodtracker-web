// Harness for tests that drive the Hono app directly (no network): a production-shaped config, a
// fast fake password hasher with call counters (the real Argon2 is exercised separately), and a tiny
// client that carries cookies and a chosen peer address.
import { createApp, type AppDeps } from '../../src/server/app.ts';
import type { PasswordHasher } from '../../src/server/auth/password.ts';
import type { Config } from '../../src/server/config.ts';
import { createTestDatabase, type TestDatabase } from './helpers.ts';

export const ORIGIN = 'https://food.test';
export const PROXY_IP = '10.0.0.2';
export const DEFAULT_PEER = '10.0.0.9';

export const testConfig = (overrides: Partial<Config> = {}): Config => ({
  production: true,
  host: '0.0.0.0',
  port: 8443,
  dataDir: '/unused',
  dbPath: '/unused/foodtracker.db',
  tls: { certFile: 'unused', keyFile: 'unused' },
  trustedProxyIp: PROXY_IP,
  publicOrigin: ORIGIN,
  cookieSecure: true,
  ...overrides,
});

export interface FakeHasher extends PasswordHasher {
  verifyCalls: number;
  hashCalls: number;
}

/** `fake$<password>` — instant, and lets tests see exactly how many verifications happened. */
export function makeFakeHasher(): FakeHasher {
  const hasher: FakeHasher = {
    verifyCalls: 0,
    hashCalls: 0,
    async hash(password) {
      hasher.hashCalls++;
      return `fake$${password}`;
    },
    async verify(password, phc) {
      hasher.verifyCalls++;
      return phc === `fake$${password}`;
    },
    needsRehash: (phc) => phc.startsWith('fake-weak$'),
    dummy: async () => 'fake$a-password-nobody-knows-9f3b1c',
  };
  return hasher;
}

export interface SendOptions {
  json?: unknown;
  rawBody?: string;
  cookie?: string;
  /** TCP peer address (what the socket reports). */
  ip?: string;
  headers?: Record<string, string>;
  /** Pass `null` to send no Origin header at all. */
  origin?: string | null;
  contentType?: string | null;
}

export function createTestApp(options: { config?: Partial<Config>; deps?: Partial<AppDeps>; hasher?: FakeHasher } = {}) {
  const td: TestDatabase = createTestDatabase();
  const hasher = options.hasher ?? makeFakeHasher();
  const config = testConfig(options.config);
  const app = createApp({ config, data: td.data, clock: td.clock, hasher, ...options.deps });

  async function send(method: string, path: string, opts: SendOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.origin !== null) headers['origin'] ??= opts.origin ?? ORIGIN;
    if (opts.cookie) headers['cookie'] = opts.cookie;
    let body: string | undefined;
    if (opts.rawBody !== undefined) body = opts.rawBody;
    else if (opts.json !== undefined) body = JSON.stringify(opts.json);
    if (body !== undefined && opts.contentType !== null) headers['content-type'] = opts.contentType ?? 'application/json';
    const env = { incoming: { socket: { remoteAddress: opts.ip ?? DEFAULT_PEER } } };
    return app.request(new URL(path, ORIGIN).toString(), { method, headers, ...(body !== undefined ? { body } : {}) }, env as never);
  }

  const user = (name = 'alice', password = 'correct horse battery') => {
    const record = td.data.users.create({ username: name, passwordHash: `fake$${password}` });
    return { ...record, password };
  };

  /** Logs in and returns the cookie header value to send back (`name=value`). */
  async function login(name = 'alice', password = 'correct horse battery', ip?: string): Promise<{ cookie: string; response: Response }> {
    const response = await send('POST', '/api/login', { json: { username: name, password }, ...(ip ? { ip } : {}) });
    return { cookie: cookieOf(response) ?? '', response };
  }

  return { td, app, config, hasher, send, user, login, cleanup: () => td.cleanup() };
}

export type TestApp = ReturnType<typeof createTestApp>;

/** `name=value` of the first Set-Cookie on a response, or null. */
export function cookieOf(response: Response): string | null {
  const first = response.headers.getSetCookie()[0];
  return first ? (first.split(';')[0] ?? null) : null;
}

/** All attributes of the first Set-Cookie, lower-cased keys (`httponly` etc. are present with value ''). */
export function cookieAttributes(response: Response): Record<string, string> {
  const first = response.headers.getSetCookie()[0] ?? '';
  const [pair, ...attrs] = first.split(';').map((s) => s.trim());
  const out: Record<string, string> = { __pair: pair ?? '' };
  for (const attr of attrs) {
    const [k, ...v] = attr.split('=');
    out[(k ?? '').toLowerCase()] = v.join('=');
  }
  return out;
}
