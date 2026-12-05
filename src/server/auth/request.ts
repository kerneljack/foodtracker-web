// Per-request facts we must not get wrong: who is really connecting, and whether the request came
// from our own pages. Everything here is about NOT trusting headers an attacker can set.
import type { Context } from 'hono';
import type { HttpBindings } from '@hono/node-server';
import { normalizeIp, type Config } from '../config.ts';

/** The socket's remote address — the only address that cannot be forged by the client. */
export function peerAddress(c: Context): string | null {
  const env = c.env as Partial<HttpBindings> | undefined;
  return normalizeIp(env?.incoming?.socket?.remoteAddress);
}

function fromTrustedProxy(c: Context, config: Config): boolean {
  return config.trustedProxyIp !== null && peerAddress(c) === config.trustedProxyIp;
}

/**
 * The real client address, for rate limiting. `X-Forwarded-For` is honoured ONLY when the TCP peer
 * is the configured gateway; from anyone else it is attacker-controlled and ignored. When the
 * gateway sets it (overwriting) there is one value; if it appends instead, the LAST entry is the one
 * the gateway itself added, and earlier entries are whatever the client sent.
 */
export function clientIp(c: Context, config: Config): string {
  const peer = peerAddress(c) ?? 'unknown';
  if (!fromTrustedProxy(c, config)) {
    warnOnceIfForwarded(c, peer);
    return peer;
  }
  const last = c.req.header('x-forwarded-for')?.split(',').at(-1);
  return normalizeIp(last) ?? peer;
}

let warnedAboutForwardedHeader = false;
/**
 * A request with X-Forwarded-For from a peer that is NOT the trusted proxy is ignored (anyone can
 * send that header). But if the real gateway is the one sending it, TRUSTED_PROXY_IP is wrong - or
 * the gateway reaches us from another address (Docker's userland proxy, IPv6) - and every client
 * is then rate-limited as ONE address, so a few failed logins by anyone lock everyone out
 * (found in a security review). Say so once in the log; never log the header's contents.
 */
function warnOnceIfForwarded(c: Context, peer: string): void {
  if (warnedAboutForwardedHeader || c.req.header('x-forwarded-for') === undefined) return;
  warnedAboutForwardedHeader = true;
  console.warn(`Ignoring X-Forwarded-For from ${peer}, which is not TRUSTED_PROXY_IP. If ${peer} is the gateway, set TRUSTED_PROXY_IP to it; until then all clients share one rate limit.`);
}

/** For tests: forget that the warning was given. */
export function resetForwardedHeaderWarning(): void {
  warnedAboutForwardedHeader = false;
}

/** The scheme the browser used: trusted from the gateway's header, otherwise what we ourselves serve. */
function scheme(c: Context, config: Config): 'http' | 'https' {
  if (fromTrustedProxy(c, config)) return c.req.header('x-forwarded-proto')?.toLowerCase() === 'https' ? 'https' : 'http';
  return config.tls ? 'https' : 'http';
}

/** The origin a legitimate request from our own page carries in its `Origin` header. */
export function expectedOrigin(c: Context, config: Config): string | null {
  if (config.publicOrigin) return config.publicOrigin;
  const host = c.req.header('host');
  return host ? `${scheme(c, config)}://${host}` : null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isSafeMethod = (method: string) => SAFE_METHODS.has(method.toUpperCase());

/**
 * CSRF defence for state-changing requests, on top of the SameSite=Strict cookie: the browser must
 * say the request came from our own origin. A missing Origin is rejected (every browser sends one on
 * a cross-origin or same-origin POST/PUT/DELETE fetch), as is `Sec-Fetch-Site: cross-site`.
 */
export function isSameOriginRequest(c: Context, config: Config): boolean {
  if (c.req.header('sec-fetch-site') === 'cross-site') return false;
  const origin = c.req.header('origin');
  const expected = expectedOrigin(c, config);
  return origin !== undefined && expected !== null && origin === expected;
}

export function isJsonRequest(c: Context): boolean {
  return /^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '');
}
