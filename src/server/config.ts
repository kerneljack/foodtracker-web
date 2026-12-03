// Configuration from environment variables, validated up front. In production a missing or
// inconsistent setting is a startup error, never a silent fallback: a server that quietly starts
// without TLS, or without knowing its public origin, is worse than one that refuses to run.
import { isIP } from 'node:net';
import { resolve } from 'node:path';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Config {
  production: boolean;
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  /** Present when the app serves HTTPS itself (always, in production). */
  tls: { certFile: string; keyFile: string } | null;
  /** The one peer allowed to tell us the real client address (the Nginx gateway); null = trust nobody. */
  trustedProxyIp: string | null;
  /** The browser-visible origin, e.g. https://food.example.ts.net — what the CSRF check compares to. */
  publicOrigin: string | null;
  /** Whether the session cookie is `Secure` (and `__Host-` prefixed). Always true in production. */
  cookieSecure: boolean;
}

type Env = Record<string, string | undefined>;

const clean = (env: Env, key: string): string | undefined => {
  const value = env[key]?.trim();
  return value ? value : undefined;
};

/**
 * One canonical spelling per address, so equal peers compare equal: IPv6 is compressed and
 * lowercased (`FD00:0::0002` -> `fd00::2`, via the WHATWG URL parser), and an IPv4-mapped IPv6
 * address in either form (`::ffff:10.0.0.5`, `::ffff:a00:5`) becomes plain IPv4.
 */
export function normalizeIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  const family = isIP(trimmed);
  if (family === 4) return trimmed;
  if (family !== 6) return null;
  let canonical: string;
  try {
    canonical = new URL(`http://[${trimmed}]/`).hostname.slice(1, -1);
  } catch {
    return trimmed.toLowerCase(); // e.g. a link-local address with a zone id, which URL rejects
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1]!, 16);
  const low = parseInt(mapped[2]!, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError(`PORT must be an integer from 1 to 65535 (got "${raw}").`);
  return port;
}

function parseOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`PUBLIC_ORIGIN must be a URL such as https://food.example.ts.net (got "${raw}").`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError(`PUBLIC_ORIGIN must start with https:// (or http:// in development) (got "${raw}").`);
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new ConfigError(`PUBLIC_ORIGIN must be an origin only — no path, query or credentials (got "${raw}").`);
  }
  return url.origin;
}

/** Where the SQLite file lives. Shared by the server and the admin CLI. */
export function resolveDataDir(env: Env): string {
  const production = env['NODE_ENV'] === 'production';
  const dir = clean(env, 'DATA_DIR');
  if (production && !dir) throw new ConfigError('DATA_DIR must be set in production (the directory that holds foodtracker.db).');
  return resolve(dir ?? './data');
}

export function loadConfig(env: Env): Config {
  const production = env['NODE_ENV'] === 'production';

  const certFile = clean(env, 'TLS_CERT_FILE');
  const keyFile = clean(env, 'TLS_KEY_FILE');
  if (Boolean(certFile) !== Boolean(keyFile)) throw new ConfigError('TLS_CERT_FILE and TLS_KEY_FILE must be set together.');
  const tls = certFile && keyFile ? { certFile, keyFile } : null;
  if (production && !tls) throw new ConfigError('Production requires TLS_CERT_FILE and TLS_KEY_FILE: the gateway talks to this server over HTTPS.');

  const proxyRaw = clean(env, 'TRUSTED_PROXY_IP');
  let trustedProxyIp: string | null = null;
  if (proxyRaw && proxyRaw.toLowerCase() !== 'none') {
    trustedProxyIp = normalizeIp(proxyRaw);
    if (!trustedProxyIp) throw new ConfigError(`TRUSTED_PROXY_IP must be an IP address, or "none" (got "${proxyRaw}").`);
  } else if (production && !proxyRaw) {
    throw new ConfigError('Production requires TRUSTED_PROXY_IP (the gateway\'s LAN address), or "none" if clients connect directly.');
  }

  const originRaw = clean(env, 'PUBLIC_ORIGIN');
  const publicOrigin = originRaw ? parseOrigin(originRaw) : null;
  if (production && !publicOrigin) throw new ConfigError('Production requires PUBLIC_ORIGIN, e.g. https://food.example.ts.net.');
  if (production && publicOrigin && !publicOrigin.startsWith('https://')) throw new ConfigError('PUBLIC_ORIGIN must be an https:// origin in production.');

  const cookieSecureRaw = clean(env, 'COOKIE_SECURE');
  if (production && cookieSecureRaw?.toLowerCase() === 'false') throw new ConfigError('COOKIE_SECURE=false is not allowed in production.');
  const cookieSecure = production || (cookieSecureRaw ? cookieSecureRaw.toLowerCase() === 'true' : tls !== null);

  const dataDir = resolveDataDir(env);
  return {
    production,
    host: clean(env, 'HOST') ?? (production ? '0.0.0.0' : '127.0.0.1'),
    port: parsePort(clean(env, 'PORT'), production ? 8443 : 3000),
    dataDir,
    dbPath: resolve(dataDir, 'foodtracker.db'),
    tls,
    trustedProxyIp,
    publicOrigin,
    cookieSecure,
  };
}
