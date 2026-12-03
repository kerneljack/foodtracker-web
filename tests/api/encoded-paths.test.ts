// Hono's RegExpRouter used to skip wildcard middleware for a path holding an encoded line terminator (GHSA-h7mg-cq63-vhpq, fixed in
// hono 4.13.16): on hono 4.13.13 such a request got a 404 WITHOUT the security headers. These paths must always pass through the
// header, size-limit and sign-in middleware, and never reach a handler.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './appHelpers.ts';

let t: TestApp;
beforeEach(() => {
  t = createTestApp();
});
afterEach(() => t.cleanup());

const TERMINATORS = ['%0A', '%0a', '%0D', '%0d', '%E2%80%A8', '%E2%80%A9'];
const BASES = ['/api/foods', '/api/entries', '/api/export', '/api/import', '/api/recipes', '/api/categories', '/api/me', '/'];

describe('paths with an encoded line terminator', () => {
  it('still get the security headers and are never answered with data', async () => {
    for (const base of BASES) {
      for (const end of TERMINATORS) {
        for (const path of [`${base}${end}`, `${base}${end}/x`, `${base}/${end}`]) {
          for (const method of ['GET', 'POST']) {
            const reply = await t.app.request(path, { method, headers: { Origin: 'http://localhost', 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
            const label = `${method} ${path}`;
            expect([401, 403, 404], label).toContain(reply.status);
            expect(reply.headers.get('content-security-policy'), `${label}: security headers`).toBeTruthy();
            expect(reply.headers.get('x-content-type-options'), label).toBe('nosniff');
          }
        }
      }
    }
  });
});
