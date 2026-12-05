// A security review's point: if the real gateway reaches the app from an address that is not
// TRUSTED_PROXY_IP, its X-Forwarded-For is (rightly) ignored and every client shares one rate limit.
// That must not be silent: the operator gets one warning in the log.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetForwardedHeaderWarning } from '../../src/server/auth/request.ts';
import { createTestApp, PROXY_IP, type TestApp } from './appHelpers.ts';

let t: TestApp;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetForwardedHeaderWarning();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  t = createTestApp();
});
afterEach(() => {
  warn.mockRestore();
  t.cleanup();
});

const login = (ip: string, headers: Record<string, string> = {}) => t.send('POST', '/api/login', { json: { username: 'nobody', password: 'x' }, ip, headers });

describe('X-Forwarded-For from a peer that is not the trusted proxy', () => {
  it('is ignored and warned about once, naming the peer but never echoing the header', async () => {
    await login('10.0.0.77', { 'x-forwarded-for': '203.0.113.99' });
    await login('10.0.0.78', { 'x-forwarded-for': '203.0.113.98' });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]![0]);
    expect(message).toContain('10.0.0.77');
    expect(message).toContain('TRUSTED_PROXY_IP');
    expect(message).not.toContain('203.0.113');
  });

  it('is not warned about when the peer IS the trusted proxy, or when there is no such header', async () => {
    await login(PROXY_IP, { 'x-forwarded-for': '203.0.113.99' });
    await login('10.0.0.77');
    expect(warn).not.toHaveBeenCalled();
  });
});
