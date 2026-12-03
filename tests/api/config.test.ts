// Configuration is validated up front; in production a missing or inconsistent setting stops the
// server from starting at all (PLAN Step 5: "refuse to start in production without TLS").
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, normalizeIp, resolveDataDir } from '../../src/server/config.ts';

const PROD = {
  NODE_ENV: 'production',
  DATA_DIR: '/data',
  TLS_CERT_FILE: '/certs/app.crt',
  TLS_KEY_FILE: '/certs/app.key',
  TRUSTED_PROXY_IP: '192.168.1.10',
  PUBLIC_ORIGIN: 'https://food.example.ts.net',
};
const without = (key: string) => Object.fromEntries(Object.entries(PROD).filter(([k]) => k !== key));
const messageOf = (env: Record<string, string | undefined>) => {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).message;
  }
  throw new Error('expected loadConfig to throw a ConfigError');
};

describe('production', () => {
  it('accepts a complete, valid configuration', () => {
    expect(loadConfig(PROD)).toEqual({
      production: true,
      host: '0.0.0.0',
      port: 8443,
      dataDir: '/data',
      dbPath: '/data/foodtracker.db',
      tls: { certFile: '/certs/app.crt', keyFile: '/certs/app.key' },
      trustedProxyIp: '192.168.1.10',
      publicOrigin: 'https://food.example.ts.net',
      cookieSecure: true,
    });
  });

  it.each([
    ['DATA_DIR', /DATA_DIR/],
    ['TLS_CERT_FILE', /TLS_CERT_FILE and TLS_KEY_FILE must be set together/],
    ['TLS_KEY_FILE', /TLS_CERT_FILE and TLS_KEY_FILE must be set together/],
    ['TRUSTED_PROXY_IP', /TRUSTED_PROXY_IP/],
    ['PUBLIC_ORIGIN', /PUBLIC_ORIGIN/],
  ])('refuses to start without %s', (key, message) => {
    expect(messageOf(without(key))).toMatch(message);
  });

  it('refuses to start without TLS at all', () => {
    expect(messageOf({ ...without('TLS_CERT_FILE'), TLS_KEY_FILE: undefined })).toMatch(/requires TLS_CERT_FILE and TLS_KEY_FILE/);
  });

  it('treats blank values as unset', () => {
    expect(messageOf({ ...PROD, TLS_CERT_FILE: '   ', TLS_KEY_FILE: '' })).toMatch(/requires TLS/);
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: '  ' })).toMatch(/PUBLIC_ORIGIN/);
  });

  it('requires an https public origin, with no path, query or credentials', () => {
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: 'http://food.example.ts.net' })).toMatch(/https/);
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: 'https://food.example.ts.net/app' })).toMatch(/origin only/);
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: 'https://user:pw@food.example.ts.net' })).toMatch(/origin only/);
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: 'https://food.example.ts.net/?x=1' })).toMatch(/origin only/);
    expect(messageOf({ ...PROD, PUBLIC_ORIGIN: 'not a url' })).toMatch(/URL/);
  });

  it('normalises the public origin (a trailing slash is fine, case-insensitive host)', () => {
    expect(loadConfig({ ...PROD, PUBLIC_ORIGIN: 'https://Food.Example.ts.net/' }).publicOrigin).toBe('https://food.example.ts.net');
    expect(loadConfig({ ...PROD, PUBLIC_ORIGIN: 'https://food.example.ts.net:8443' }).publicOrigin).toBe('https://food.example.ts.net:8443');
  });

  it('never allows an insecure cookie', () => {
    expect(messageOf({ ...PROD, COOKIE_SECURE: 'false' })).toMatch(/not allowed in production/);
    expect(messageOf({ ...PROD, COOKIE_SECURE: 'FALSE' })).toMatch(/not allowed in production/);
    expect(loadConfig({ ...PROD, COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
  });

  it('accepts "none" for a deployment without a gateway, and rejects a non-address', () => {
    expect(loadConfig({ ...PROD, TRUSTED_PROXY_IP: 'none' }).trustedProxyIp).toBeNull();
    expect(loadConfig({ ...PROD, TRUSTED_PROXY_IP: 'NONE' }).trustedProxyIp).toBeNull();
    expect(messageOf({ ...PROD, TRUSTED_PROXY_IP: 'my-gateway' })).toMatch(/IP address/);
    expect(messageOf({ ...PROD, TRUSTED_PROXY_IP: '192.168.1.999' })).toMatch(/IP address/);
  });

  it('normalises an IPv4-mapped gateway address', () => {
    expect(loadConfig({ ...PROD, TRUSTED_PROXY_IP: '::ffff:192.168.1.10' }).trustedProxyIp).toBe('192.168.1.10');
  });

  it('lets the port and bind address be set, and validates the port', () => {
    expect(loadConfig({ ...PROD, PORT: '9443', HOST: '192.168.1.20' })).toMatchObject({ port: 9443, host: '192.168.1.20' });
    for (const bad of ['0', '65536', '-1', '80.5', 'abc', '8443x']) expect(messageOf({ ...PROD, PORT: bad })).toMatch(/PORT/);
  });
});

describe('development', () => {
  it('runs with nothing set: HTTP on localhost, a local data directory, insecure cookie', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      production: false,
      host: '127.0.0.1',
      port: 3000,
      tls: null,
      trustedProxyIp: null,
      publicOrigin: null,
      cookieSecure: false,
    });
    expect(config.dataDir).toBe(resolve('./data'));
    expect(config.dbPath).toBe(resolve('./data/foodtracker.db'));
  });

  it('still insists that the TLS pair is complete when either is given', () => {
    expect(messageOf({ TLS_CERT_FILE: '/c.crt' })).toMatch(/together/);
    expect(messageOf({ TLS_KEY_FILE: '/c.key' })).toMatch(/together/);
  });

  it('turns the cookie Secure automatically when serving TLS, and honours an explicit override', () => {
    const tls = { TLS_CERT_FILE: '/c.crt', TLS_KEY_FILE: '/c.key' };
    expect(loadConfig(tls).cookieSecure).toBe(true);
    expect(loadConfig({ ...tls, COOKIE_SECURE: 'false' }).cookieSecure).toBe(false);
    expect(loadConfig({ COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
  });

  it('validates a gateway address and an origin if they are given', () => {
    expect(messageOf({ TRUSTED_PROXY_IP: 'bogus' })).toMatch(/IP address/);
    expect(messageOf({ PUBLIC_ORIGIN: 'ftp://x' })).toMatch(/must start with https/); // never a non-web scheme
    expect(messageOf({ PUBLIC_ORIGIN: 'javascript:alert(1)' })).toMatch(/must start with https/);
    expect(loadConfig({ PUBLIC_ORIGIN: 'http://localhost:5173' }).publicOrigin).toBe('http://localhost:5173'); // dev allows http
  });
});

describe('resolveDataDir (shared with the admin CLI)', () => {
  it('requires DATA_DIR in production and defaults to ./data otherwise', () => {
    expect(() => resolveDataDir({ NODE_ENV: 'production' })).toThrow(ConfigError);
    expect(resolveDataDir({ NODE_ENV: 'production', DATA_DIR: '/srv/ft' })).toBe('/srv/ft');
    expect(resolveDataDir({})).toBe(resolve('./data'));
  });
});

describe('normalizeIp', () => {
  it.each([
    ['10.0.0.5', '10.0.0.5'],
    ['::ffff:10.0.0.5', '10.0.0.5'],
    ['::FFFF:10.0.0.5', '10.0.0.5'],
    ['  10.0.0.5  ', '10.0.0.5'],
    ['2001:DB8::1', '2001:db8::1'],
    ['::1', '::1'],
    // One address, many spellings: a TRUSTED_PROXY_IP written differently from what the socket
    // reports must still match, or every client is keyed under the gateway's address.
    ['fd00:0::2', 'fd00::2'],
    ['FD00:0000:0000:0000:0000:0000:0000:0002', 'fd00::2'],
    ['::ffff:a00:5', '10.0.0.5'],
    ['::ffff:0a00:0005', '10.0.0.5'],
    ['::ffff:not-an-ip', null],
    ['10.0.0.256', null],
    ['hostname', null],
    ['', null],
    [undefined, null],
    [null, null],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeIp(input as string | undefined)).toBe(expected);
  });
});
