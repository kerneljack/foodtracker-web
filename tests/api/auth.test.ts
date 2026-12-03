// Authentication, sessions, rate limiting, CSRF and the "everything needs a session" gate (PLAN
// Step 5). Driven through the Hono app with a fast fake password hasher; the real Argon2 is tested
// in password.test.ts and in the end-to-end block at the bottom of this file.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_ROUTES, SESSION_TOUCH_INTERVAL_MS, SESSION_TTL_MS, createApp } from '../../src/server/app.ts';
import { argon2Hasher } from '../../src/server/auth/password.ts';
import { generateTemporaryPassword, runCli } from '../../src/server/cli.ts';
import { cookieAttributes, cookieOf, createTestApp, makeFakeHasher, ORIGIN, PROXY_IP, type TestApp } from './appHelpers.ts';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const COOKIE = '__Host-ft_session';

let t: TestApp;
beforeEach(() => {
  t = createTestApp();
});
afterEach(() => t.cleanup());

const sessions = () => t.td.sqlite.prepare('SELECT * FROM sessions').all() as { token_hash: string; user_id: string; last_used_at: number; expires_at: number }[];
const bodyOf = async (r: Response) => (await r.json()) as Record<string, any>;

describe('POST /api/login', () => {
  it('signs in, and sets a hardened session cookie', async () => {
    const alice = t.user();
    const response = await t.send('POST', '/api/login', { json: { username: 'alice', password: alice.password } });

    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ user: { id: alice.id, username: 'alice' } });

    const attrs = cookieAttributes(response);
    const [name, token] = attrs['__pair']!.split('=') as [string, string];
    expect(name).toBe(COOKIE); // __Host- prefix: Secure, Path=/, no Domain
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    expect(attrs).toHaveProperty('httponly');
    expect(attrs).toHaveProperty('secure');
    expect(attrs['samesite']).toBe('Strict');
    expect(attrs['path']).toBe('/');
    expect(attrs['max-age']).toBe(String(SESSION_TTL_MS / 1000)); // 90 days
    expect(attrs).not.toHaveProperty('domain');
  });

  it('stores only a hash of the token, never the token itself', async () => {
    t.user();
    const { cookie } = await t.login();
    const token = cookie.split('=')[1]!;
    const rows = sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(sha256(token));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('every login gets a different token', async () => {
    t.user();
    const a = await t.login();
    const b = await t.login();
    expect(a.cookie).not.toBe(b.cookie);
    expect(sessions()).toHaveLength(2);
  });

  it('treats the username case-insensitively and ignores surrounding spaces', async () => {
    t.user('alice');
    expect((await t.send('POST', '/api/login', { json: { username: '  ALICE ', password: 'correct horse battery' } })).status).toBe(200);
  });

  it('gives an IDENTICAL answer for a wrong password and an unknown user, and sets no cookie', async () => {
    t.user('alice');
    const wrongPassword = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'nope' } });
    const unknownUser = await t.send('POST', '/api/login', { json: { username: 'nobody', password: 'nope' } });
    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    expect(await wrongPassword.text()).toBe(await unknownUser.text());
    expect(wrongPassword.headers.getSetCookie()).toEqual([]);
    expect(unknownUser.headers.getSetCookie()).toEqual([]);
    expect(sessions()).toHaveLength(0);
  });

  it('performs exactly one password verification either way (so timing does not reveal who exists)', async () => {
    t.user('alice');
    const before = t.hasher.verifyCalls;
    await t.send('POST', '/api/login', { json: { username: 'alice', password: 'wrong' } });
    expect(t.hasher.verifyCalls - before).toBe(1);
    await t.send('POST', '/api/login', { json: { username: 'nobody', password: 'wrong' } });
    expect(t.hasher.verifyCalls - before).toBe(2);
    await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' } });
    expect(t.hasher.verifyCalls - before).toBe(3);
  });

  it('re-hashes the password at login when the stored hash uses weaker parameters', async () => {
    const weak = t.td.data.users.create({ username: 'bob', passwordHash: 'fake-weak$hunter2hunter2' });
    t.hasher.verify = async (password, phc) => phc === `fake-weak$${password}` || phc === `fake$${password}`;
    const response = await t.send('POST', '/api/login', { json: { username: 'bob', password: 'hunter2hunter2' } });
    expect(response.status).toBe(200);
    expect(t.td.data.users.get(weak.id)!.passwordHash).toBe('fake$hunter2hunter2');
  });

  it.each([
    ['no body fields', {}],
    ['missing password', { username: 'alice' }],
    ['missing username', { password: 'x' }],
    ['numeric username', { username: 5, password: 'x' }],
    ['numeric password', { username: 'alice', password: 5 }],
    ['empty username', { username: '', password: 'x' }],
    ['empty password', { username: 'alice', password: '' }],
    ['username over 64 characters', { username: 'a'.repeat(65), password: 'x' }],
    ['password over 1024 characters', { username: 'alice', password: 'p'.repeat(1025) }],
    ['null values', { username: null, password: null }],
  ])('rejects %s with 400, before doing any password work', async (_label, json) => {
    const before = t.hasher.verifyCalls;
    const response = await t.send('POST', '/api/login', { json });
    expect(response.status).toBe(400);
    expect(t.hasher.verifyCalls).toBe(before);
  });

  it('rejects a body that is not a JSON object (400) and a non-JSON content type (415)', async () => {
    for (const rawBody of ['not json', '[1,2]', '"str"', 'null', '{"username":']) {
      expect((await t.send('POST', '/api/login', { rawBody })).status).toBe(400);
    }
    expect((await t.send('POST', '/api/login', { rawBody: 'username=alice&password=x', contentType: 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect((await t.send('POST', '/api/login', { rawBody: '{"username":"a","password":"b"}', contentType: 'text/plain' })).status).toBe(415);
    expect((await t.send('POST', '/api/login', { rawBody: '{"username":"a","password":"b"}', contentType: null })).status).toBe(415);
  });

  it('rejects an oversized request by its declared length (413)', async () => {
    const response = await t.send('POST', '/api/login', { json: { username: 'a', password: 'b' }, headers: { 'content-length': String(10 * 1024 * 1024) } });
    expect(response.status).toBe(413);
  });

  describe('request size limit', () => {
    const URL_LOGIN = new URL('/api/login', ORIGIN).toString();
    const env = { incoming: { socket: { remoteAddress: '10.0.0.9' } } };

    /** A request with NO Content-Length (chunked), whose body is produced lazily so we can see how much was consumed. */
    function chunkedRequest(totalBytes: number, chunkBytes = 8 * 1024) {
      const progress = { pulled: 0 };
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (progress.pulled >= totalBytes) return controller.close();
          const size = Math.min(chunkBytes, totalBytes - progress.pulled);
          progress.pulled += size;
          controller.enqueue(new TextEncoder().encode('x'.repeat(size)));
        },
      });
      const request = new Request(URL_LOGIN, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        body,
        duplex: 'half',
      } as RequestInit);
      return { request, progress };
    }

    it('rejects a CHUNKED body (no Content-Length) that exceeds the limit, and stops reading it', async () => {
      const { request, progress } = chunkedRequest(50 * 1024 * 1024); // 50 MB offered
      const response = await t.app.request(request, undefined, env as never);
      expect(response.status).toBe(413);
      // It must not have swallowed the whole 50 MB: a little over the 64 KB limit at most.
      expect(progress.pulled).toBeLessThan(256 * 1024);
    });

    it('accepts a chunked body that is within the limit', async () => {
      t.user();
      const json = JSON.stringify({ username: 'alice', password: 'correct horse battery' });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of [json.slice(0, 10), json.slice(10)]) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      });
      const request = new Request(URL_LOGIN, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        body,
        duplex: 'half',
      } as RequestInit);
      expect((await t.app.request(request, undefined, env as never)).status).toBe(200);
    });

    it('reserves a much larger limit (20 MB) for /api/import, and still enforces it (signed in)', async () => {
      t.user();
      const { cookie } = await t.login();
      const hundredKb = 'x'.repeat(100 * 1024);
      const small = await t.send('POST', '/api/import', { rawBody: hundredKb, cookie }); // too big for any other route...
      expect(small.status).toBe(400); // ...but fine here: it passed the size check and was refused as not being an export file
      expect((await t.send('POST', '/api/login', { rawBody: hundredKb })).status).toBe(413);

      const tooBig = await t.send('POST', '/api/import', { rawBody: 'x', cookie, headers: { 'content-length': String(25 * 1024 * 1024) } });
      expect(tooBig.status).toBe(413);
    });

    // Independent audit 2026-12-01: the size limit READS a chunked body, so it must not run before the sign-in gate.
    it('a signed-out upload (chunked, no Content-Length) is refused at the gate without its body being read', async () => {
      for (const path of ['/api/import', '/api/import/merge', '/api/foods', '/api/no-such-route']) {
        const progress = { pulled: 0 };
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (progress.pulled >= 30 * 1024 * 1024) return controller.close();
            progress.pulled += 8 * 1024;
            controller.enqueue(new TextEncoder().encode('x'.repeat(8 * 1024)));
          },
        });
        const request = new Request(new URL(path, ORIGIN).toString(), {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
          body,
          duplex: 'half',
        } as RequestInit);
        const response = await t.app.request(request, undefined, env as never);
        expect(response.status, path).toBe(401);
        expect(progress.pulled, `${path}: bytes read before refusing`).toBeLessThanOrEqual(64 * 1024); // at most what the stream pre-fills, never the upload
      }
    });

    it('a second import while one is running is refused before ITS body is read', async () => {
      t.user();
      const { cookie } = await t.login();
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const slowBody = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await gate;
          controller.enqueue(new TextEncoder().encode('{}'));
          controller.close();
        },
      });
      const first = t.app.request(
        new Request(new URL('/api/import', ORIGIN).toString(), { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, 'transfer-encoding': 'chunked' }, body: slowBody, duplex: 'half' } as RequestInit),
        undefined,
        env as never,
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
      const progress = { pulled: 0 };
      const secondBody = new ReadableStream<Uint8Array>({
        pull(controller) {
          progress.pulled += 1;
          controller.enqueue(new TextEncoder().encode('{}'));
          controller.close();
        },
      });
      const second = await t.app.request(
        new Request(new URL('/api/import', ORIGIN).toString(), { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, 'transfer-encoding': 'chunked' }, body: secondBody, duplex: 'half' } as RequestInit),
        undefined,
        env as never,
      );
      expect(second.status).toBe(429);
      release();
      expect((await first).status).toBe(400); // '{}' is not an export file
    });

    it('rejects a body of 64 KB + 1 byte but accepts exactly 64 KB', async () => {
      const overhead = JSON.stringify({ username: 'alice', password: 'p', pad: '' }).length;
      const exact = JSON.stringify({ username: 'alice', password: 'p', pad: 'x'.repeat(64 * 1024 - overhead) });
      expect(new TextEncoder().encode(exact).length).toBe(64 * 1024);
      expect((await t.send('POST', '/api/login', { rawBody: exact })).status).not.toBe(413);
      expect((await t.send('POST', '/api/login', { rawBody: exact + ' ' })).status).toBe(413);
    });
  });

  it('does not leak the stored hash or password in any response', async () => {
    t.user('alice');
    const ok = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' } });
    const text = await ok.text();
    expect(text).not.toContain('fake$');
    expect(text).not.toContain('correct horse battery');
  });
});

describe('development cookies (no HTTPS)', () => {
  it('uses a plain cookie name without the Secure attribute', async () => {
    const dev = createTestApp({ config: { production: false, cookieSecure: false, tls: null, publicOrigin: null, trustedProxyIp: null } });
    try {
      dev.user();
      const response = await dev.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, origin: 'http://localhost:3000', headers: { host: 'localhost:3000' } });
      expect(response.status).toBe(200);
      const attrs = cookieAttributes(response);
      expect(attrs['__pair']).toMatch(/^ft_session=/);
      expect(attrs).not.toHaveProperty('secure');
      expect(attrs['samesite']).toBe('Strict');
    } finally {
      dev.cleanup();
    }
  });
});

describe('sessions', () => {
  it('GET /api/me works with the cookie and is 401 without', async () => {
    t.user();
    const { cookie } = await t.login();
    const me = await t.send('GET', '/api/me', { cookie });
    expect(me.status).toBe(200);
    expect((await bodyOf(me)).user.username).toBe('alice');
    expect((await t.send('GET', '/api/me')).status).toBe(401);
  });

  it('rejects garbage, malformed and unknown tokens (and clears the cookie)', async () => {
    t.user();
    for (const value of ['garbage', 'x'.repeat(43) + '!', 'a'.repeat(42), 'a'.repeat(44), 'A'.repeat(43)]) {
      const r = await t.send('GET', '/api/me', { cookie: `${COOKIE}=${value}` });
      expect(r.status, value).toBe(401);
    }
    const unknown = await t.send('GET', '/api/me', { cookie: `${COOKIE}=${'A'.repeat(43)}` });
    expect(cookieAttributes(unknown)['max-age']).toBe('0'); // told to forget it
  });

  it('does not even look up a malformed token in the database', async () => {
    t.user();
    const lookup = vi.spyOn(t.td.data.sessions, 'findValid');
    for (const value of ['garbage', 'x'.repeat(4000), 'a'.repeat(42), 'a'.repeat(44), 'a b c', '../../etc/passwd', "' OR 1=1 --"]) {
      expect((await t.send('GET', '/api/me', { cookie: `${COOKIE}=${value}` })).status, value).toBe(401);
    }
    expect(lookup).not.toHaveBeenCalled();
    // ...whereas a well-formed (if unknown) token is looked up and found wanting.
    expect((await t.send('GET', '/api/me', { cookie: `${COOKIE}=${'A'.repeat(43)}` })).status).toBe(401);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('refuses a session whose user no longer exists, even if the row somehow survived', async () => {
    const alice = t.user();
    const { cookie } = await t.login();
    // Foreign keys cascade-delete sessions with their user; switch them off to simulate an orphan.
    t.td.sqlite.pragma('foreign_keys = OFF');
    t.td.sqlite.prepare('DELETE FROM users WHERE id = ?').run(alice.id);
    t.td.sqlite.pragma('foreign_keys = ON');
    expect(sessions()).toHaveLength(1); // the orphan really is there
    const response = await t.send('GET', '/api/me', { cookie });
    expect(response.status).toBe(401);
    expect(sessions()).toHaveLength(0); // and it is cleaned up
  });

  it('does not accept the cookie under its un-prefixed name (cookie-tossing defence)', async () => {
    t.user();
    const { cookie } = await t.login();
    const token = cookie.split('=')[1]!;
    expect((await t.send('GET', '/api/me', { cookie: `ft_session=${token}` })).status).toBe(401);
  });

  it('logout deletes the session server-side and clears the cookie', async () => {
    t.user();
    const { cookie } = await t.login();
    const out = await t.send('POST', '/api/logout', { cookie });
    expect(out.status).toBe(204);
    expect(cookieAttributes(out)['max-age']).toBe('0');
    expect(sessions()).toHaveLength(0);
    expect((await t.send('GET', '/api/me', { cookie })).status).toBe(401); // the old cookie is dead, not just forgotten
  });

  it('logout without a session still succeeds', async () => {
    expect((await t.send('POST', '/api/logout')).status).toBe(204);
  });

  it('does not touch the database more than hourly while a session is in use', async () => {
    t.user();
    const { cookie } = await t.login();
    const loggedInAt = t.td.clock.now();
    t.td.clock.advance(SESSION_TOUCH_INTERVAL_MS - 1000);
    const early = await t.send('GET', '/api/me', { cookie });
    expect(early.status).toBe(200);
    expect(early.headers.getSetCookie()).toEqual([]);
    expect(sessions()[0]!.last_used_at).toBe(loggedInAt);
  });

  it('slides the expiry forward on use, and re-sends the cookie so the browser lifetime slides too', async () => {
    t.user();
    const { cookie } = await t.login();
    t.td.clock.advance(2 * HOUR);
    const response = await t.send('GET', '/api/me', { cookie });
    expect(response.status).toBe(200);
    expect(cookieOf(response)).toBe(cookie); // same token, refreshed Max-Age
    expect(cookieAttributes(response)['max-age']).toBe(String(SESSION_TTL_MS / 1000));
    expect(sessions()[0]).toMatchObject({ last_used_at: t.td.clock.now(), expires_at: t.td.clock.now() + SESSION_TTL_MS });
  });

  it('stays valid indefinitely while used at least every 80 days', async () => {
    t.user();
    const { cookie } = await t.login();
    for (let i = 0; i < 6; i++) {
      t.td.clock.advance(80 * DAY);
      expect((await t.send('GET', '/api/me', { cookie })).status, `after ${(i + 1) * 80} days`).toBe(200);
    }
  });

  it('expires after 90 idle days, and the dead row is removed', async () => {
    t.user();
    const { cookie } = await t.login();
    t.td.clock.advance(90 * DAY - 1000);
    expect((await t.send('GET', '/api/me', { cookie })).status).toBe(200); // still alive just inside
    t.td.clock.advance(90 * DAY + 1000); // 90 idle days after that last use
    expect((await t.send('GET', '/api/me', { cookie })).status).toBe(401);
    expect(sessions()).toHaveLength(0);
  });

  it('keeps at most 20 sessions per user: logging in again drops the least recently used', async () => {
    t.user();
    t.user('bob', 'bob password here');
    const bob = await t.login('bob', 'bob password here');
    const first = await t.login(); // the oldest login, but it will be the one still in use
    const older: string[] = [];
    for (let i = 0; i < 18; i++) {
      t.td.clock.advance(1000);
      older.push((await t.login()).cookie);
    }
    t.td.clock.advance(2 * HOUR);
    expect((await t.send('GET', '/api/me', { cookie: first.cookie })).status).toBe(200); // recorded as used now
    const newer: string[] = [];
    for (let i = 0; i < 10; i++) {
      t.td.clock.advance(1000);
      newer.push((await t.login()).cookie);
    }

    const alice = t.td.data.users.findByUsername('alice')!;
    expect(t.td.data.sessions.countForUser(alice.id)).toBe(20);
    expect((await t.send('GET', '/api/me', { cookie: first.cookie })).status).toBe(200); // oldest login, but recently used
    for (const cookie of older.slice(0, 9)) expect((await t.send('GET', '/api/me', { cookie })).status).toBe(401);
    for (const cookie of [...older.slice(9), ...newer]) expect((await t.send('GET', '/api/me', { cookie })).status).toBe(200);
    expect((await t.send('GET', '/api/me', { cookie: bob.cookie })).status).toBe(200); // other users untouched
  });

  it('a removed user\'s sessions die with the account', async () => {
    const alice = t.user();
    const { cookie } = await t.login();
    t.td.data.users.remove(alice.id);
    expect((await t.send('GET', '/api/me', { cookie })).status).toBe(401);
  });
});

describe('lockouts', () => {
  const fail = (username: string, ip: string) => t.send('POST', '/api/login', { json: { username, password: 'wrong' }, ip });

  it('locks a username at one address after 10 failures there, even against the right password', async () => {
    t.user('alice');
    for (let i = 0; i < 10; i++) expect((await fail('alice', '10.1.0.1')).status).toBe(401);

    const verifies = t.hasher.verifyCalls;
    const locked = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, ip: '10.1.0.1' });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(locked.headers.get('retry-after'))).toBeLessThanOrEqual(15 * 60);
    expect(t.hasher.verifyCalls).toBe(verifies); // refused before any password work
    expect(locked.headers.getSetCookie()).toEqual([]);
  });

  it('shares one counter across capitalisations of a username', async () => {
    t.user('alice');
    for (let i = 0; i < 5; i++) await fail('alice', '10.1.0.1');
    for (let i = 5; i < 10; i++) await fail('ALICE', '10.1.0.1');
    expect((await fail('Alice', '10.1.0.1')).status).toBe(429);
  });

  it('lets the user back in once the 15-minute window has passed', async () => {
    t.user('alice');
    for (let i = 0; i < 10; i++) await fail('alice', '10.1.0.50');
    expect((await fail('alice', '10.1.0.50')).status).toBe(429);
    t.td.clock.advance(15 * 60 * 1000 + 1000);
    const { response } = await t.login('alice', 'correct horse battery', '10.1.0.50');
    expect(response.status).toBe(200);
  });

  it('locks an address after 20 failures across many usernames', async () => {
    for (let i = 0; i < 20; i++) expect((await fail(`guess${i}`, '10.2.0.5')).status).toBe(401);
    expect((await fail('guess-new', '10.2.0.5')).status).toBe(429);
    expect((await fail('guess-new', '10.2.0.6')).status).toBe(401); // a different address is unaffected
  });

  it('a successful login resets the username counter but NOT the address counter', async () => {
    t.user('alice');
    t.user('mallory', 'mallory-owns-this-account');
    // 19 failed guesses from one address, then it logs into ITS OWN account...
    for (let i = 0; i < 19; i++) await fail(`guess${i}`, '10.3.0.1');
    expect((await t.login('mallory', 'mallory-owns-this-account', '10.3.0.1')).response.status).toBe(200);
    // ...which must not refill its budget: one more failure reaches 20 and it is locked out.
    await fail('guess-x', '10.3.0.1');
    expect((await fail('alice', '10.3.0.1')).status).toBe(429);

    // The per-username-and-address counter, by contrast, does reset on success.
    for (let i = 0; i < 9; i++) await fail('alice', '10.4.0.1');
    expect((await t.login('alice', 'correct horse battery', '10.4.0.1')).response.status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await fail('alice', '10.4.0.1')).status).toBe(401);
  });

  describe('concurrent attempts (the check and the count must not be separated by the slow hash)', () => {
    // A hasher that takes real time, like Argon2: every request is past the lockout check before
    // the first verification finishes, unless the attempt is counted BEFORE the hash.
    const slowApp = () => {
      const hasher = makeFakeHasher();
      const verify = hasher.verify;
      hasher.verify = async (password, phc) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return verify(password, phc);
      };
      return createTestApp({ hasher });
    };

    it('100 simultaneous guesses at one username from one address get at most 10 verifications', async () => {
      const s = slowApp();
      try {
        s.user('alice');
        const responses = await Promise.all(
          Array.from({ length: 100 }, (_, i) => s.send('POST', '/api/login', { json: { username: 'alice', password: `guess${i}` }, ip: '10.8.0.1' })),
        );
        expect(s.hasher.verifyCalls).toBeLessThanOrEqual(10);
        expect(responses.filter((r) => r.status === 429)).toHaveLength(100 - s.hasher.verifyCalls);
      } finally {
        s.cleanup();
      }
    });

    it('300 simultaneous guesses at one username from 300 addresses get at most 100 verifications (the account-wide cap)', async () => {
      const s = slowApp();
      try {
        s.user('alice');
        await Promise.all(
          Array.from({ length: 300 }, (_, i) => s.send('POST', '/api/login', { json: { username: 'alice', password: `guess${i}` }, ip: `10.${8 + Math.floor(i / 250)}.${Math.floor(i / 250)}.${i % 250}` })),
        );
        expect(s.hasher.verifyCalls).toBeLessThanOrEqual(100);
      } finally {
        s.cleanup();
      }
    });

    it('100 simultaneous guesses from one address (many usernames) get at most 20 verifications', async () => {
      const s = slowApp();
      try {
        await Promise.all(Array.from({ length: 100 }, (_, i) => s.send('POST', '/api/login', { json: { username: `u${i}`, password: 'wrong' }, ip: '10.8.1.1' })));
        expect(s.hasher.verifyCalls).toBeLessThanOrEqual(20);
      } finally {
        s.cleanup();
      }
    });

    it('a stolen session firing 50 simultaneous password changes gets at most 5 verifications', async () => {
      const s = slowApp();
      try {
        s.user();
        const { cookie } = await s.login();
        const before = s.hasher.verifyCalls;
        await Promise.all(
          Array.from({ length: 50 }, (_, i) => s.send('POST', '/api/me/password', { cookie, json: { currentPassword: `guess${i}`, newPassword: 'a brand new passphrase' } })),
        );
        expect(s.hasher.verifyCalls - before).toBeLessThanOrEqual(5);
      } finally {
        s.cleanup();
      }
    });

    it('a correct login is not charged as a failure to its address', async () => {
      const s = slowApp();
      try {
        s.user();
        for (let i = 0; i < 25; i++) expect((await s.login('alice', 'correct horse battery', '10.8.2.1')).response.status).toBe(200);
      } finally {
        s.cleanup();
      }
    });
  });

  it('someone guessing from another address does not lock the owner out of their own device', async () => {
    t.user('alice');
    for (let i = 0; i < 15; i++) await fail('alice', '10.5.0.1'); // locked there after 10
    expect((await fail('alice', '10.5.0.1')).status).toBe(429);
    const legit = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, ip: '192.168.1.50' });
    expect(legit.status).toBe(200);
  });

  it('100 failures for one username across many addresses lock it everywhere for the window (the account-wide cap)', async () => {
    t.user('alice');
    for (let i = 0; i < 100; i++) expect((await fail('alice', `10.6.${Math.floor(i / 9)}.${i % 9}`)).status).toBe(401);
    const verifies = t.hasher.verifyCalls;
    expect((await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, ip: '192.168.1.50' })).status).toBe(429);
    expect(t.hasher.verifyCalls).toBe(verifies);
    t.td.clock.advance(15 * 60 * 1000 + 1000);
    expect((await t.login('alice', 'correct horse battery', '192.168.1.50')).response.status).toBe(200);
  });

  it('a successful login takes back only its own charge on the account-wide counter, not the other addresses\' failures', async () => {
    t.user('alice');
    for (let i = 0; i < 99; i++) await fail('alice', `10.7.${Math.floor(i / 9)}.${i % 9}`);
    expect((await t.login('alice', 'correct horse battery', '192.168.1.50')).response.status).toBe(200);
    expect((await fail('alice', '10.7.99.1')).status).toBe(401); // the 100th failure
    expect((await fail('alice', '10.7.99.2')).status).toBe(429);
  });
});

describe('a password changed while a login or another change is being checked (audit 2026-12-01)', () => {
  // Like Argon2, verification takes time; the tests change the password during that time.
  const slowApp = () => {
    const hasher = makeFakeHasher();
    const verify = hasher.verify;
    let pending: (() => void) | null = null;
    hasher.verify = async (password, phc) => {
      await new Promise<void>((resolve) => {
        pending = resolve;
      });
      return verify(password, phc);
    };
    const s = createTestApp({ hasher });
    return { s, release: () => (pending as unknown as () => void)() };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  it('a login verified against the OLD password creates no session once the password has been reset meanwhile', async () => {
    const { s, release } = slowApp();
    try {
      const alice = s.user();
      const login = s.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' } });
      await tick();
      s.td.data.atomically(() => { // what `user reset-password` does
        s.td.data.users.updatePasswordHash(alice.id, 'fake$the new password');
        s.td.data.sessions.deleteAllForUser(alice.id);
      });
      release();
      const reply = await login;
      expect(reply.status).toBe(401);
      expect(reply.headers.getSetCookie()).toEqual([]);
      expect(s.td.data.sessions.countForUser(alice.id)).toBe(0);
    } finally {
      s.cleanup();
    }
  });

  it('upgrading an old hash at login never writes the OLD password back over a new one', async () => {
    const { s, release } = slowApp();
    try {
      const alice = s.user();
      s.td.data.users.updatePasswordHash(alice.id, 'fake-weak$correct horse battery'); // a hash that needs upgrading
      const login = s.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' } });
      await tick();
      s.td.data.users.updatePasswordHash(alice.id, 'fake$the new password');
      release();
      expect((await login).status).toBe(401);
      expect(s.td.data.users.get(alice.id)!.passwordHash).toBe('fake$the new password');
    } finally {
      s.cleanup();
    }
  });

  it('a password change whose current password was replaced meanwhile is refused and changes nothing', async () => {
    const hasher = makeFakeHasher();
    const s = createTestApp({ hasher });
    try {
      const alice = s.user();
      const { cookie } = await s.login();
      const verify = hasher.verify;
      let release: () => void = () => {};
      hasher.verify = async (password, phc) => {
        await new Promise<void>((resolve) => (release = resolve));
        return verify(password, phc);
      };
      const change = s.send('POST', '/api/me/password', { cookie, json: { currentPassword: 'correct horse battery', newPassword: 'a brand new passphrase' } });
      await tick();
      s.td.data.users.updatePasswordHash(alice.id, 'fake$changed elsewhere');
      release();
      const reply = await change;
      expect(reply.status).toBe(409);
      expect(s.td.data.users.get(alice.id)!.passwordHash).toBe('fake$changed elsewhere');
    } finally {
      s.cleanup();
    }
  });
});

describe('trusting X-Forwarded-For only from the gateway', () => {
  const failFrom = (ip: string, xff?: string, username = 'someone') =>
    t.send('POST', '/api/login', { json: { username, password: 'wrong' }, ip, ...(xff ? { headers: { 'x-forwarded-for': xff } } : {}) });

  it('ignores a spoofed X-Forwarded-For from any other peer: rotating it does not reset the budget', async () => {
    for (let i = 0; i < 20; i++) expect((await failFrom('10.9.0.7', `1.2.3.${i}`, `u${i}`)).status).toBe(401);
    expect((await failFrom('10.9.0.7', '9.9.9.9', 'fresh')).status).toBe(429);
  });

  it('keys the limit on the forwarded client address when the peer IS the gateway', async () => {
    for (let i = 0; i < 20; i++) await failFrom(PROXY_IP, '203.0.113.5', `u${i}`);
    expect((await failFrom(PROXY_IP, '203.0.113.5', 'fresh')).status).toBe(429);
    expect((await failFrom(PROXY_IP, '203.0.113.6', 'fresh')).status).toBe(401); // another client behind the same gateway
  });

  it('uses the LAST entry when the gateway appends, since earlier ones are client-supplied', async () => {
    for (let i = 0; i < 20; i++) await failFrom(PROXY_IP, `6.6.6.${i}, 203.0.113.7`, `u${i}`); // client forges the first part
    expect((await failFrom(PROXY_IP, '7.7.7.7, 203.0.113.7', 'fresh')).status).toBe(429);
  });

  it('falls back to the gateway address when the header is missing or not an address', async () => {
    for (let i = 0; i < 20; i++) await failFrom(PROXY_IP, i % 2 ? 'not-an-ip' : undefined, `u${i}`);
    expect((await failFrom(PROXY_IP, undefined, 'fresh')).status).toBe(429);
  });

  it('recognises the gateway when the socket reports it as an IPv4-mapped IPv6 address', async () => {
    for (let i = 0; i < 20; i++) await failFrom(`::ffff:${PROXY_IP}`, '203.0.113.9', `u${i}`);
    expect((await failFrom(PROXY_IP, '203.0.113.9', 'fresh')).status).toBe(429);
  });

  it('trusts nobody when no gateway is configured', async () => {
    const direct = createTestApp({ config: { trustedProxyIp: null } });
    try {
      const attempt = (xff: string, user: string) => direct.send('POST', '/api/login', { json: { username: user, password: 'wrong' }, ip: PROXY_IP, headers: { 'x-forwarded-for': xff } });
      for (let i = 0; i < 20; i++) await attempt(`5.5.5.${i}`, `u${i}`);
      expect((await attempt('8.8.8.8', 'fresh')).status).toBe(429);
    } finally {
      direct.cleanup();
    }
  });
});

describe('CSRF: the Origin check on state-changing requests', () => {
  it.each([
    ['no Origin header', null],
    ['a different site', 'https://evil.example'],
    ['the literal string null', 'null'],
    ['the right host on http', 'http://food.test'],
    ['the right host on another port', 'https://food.test:8443'],
    ['a look-alike host', 'https://food.test.evil.example'],
    ['a trailing slash', 'https://food.test/'],
  ])('rejects a POST with %s (403)', async (_label, origin) => {
    t.user();
    const response = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, origin });
    expect(response.status).toBe(403);
    expect(sessions()).toHaveLength(0);
  });

  it('rejects Sec-Fetch-Site: cross-site even when Origin is right', async () => {
    t.user();
    const response = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(response.status).toBe(403);
  });

  it('accepts the exact origin, with same-origin / same-site / none fetch metadata', async () => {
    t.user();
    for (const site of ['same-origin', 'same-site', 'none', undefined]) {
      const r = await t.send('POST', '/api/login', { json: { username: 'alice', password: 'correct horse battery' }, ...(site ? { headers: { 'sec-fetch-site': site } } : {}) });
      expect(r.status, String(site)).toBe(200);
    }
  });

  it('does not require Origin on GET', async () => {
    t.user();
    const { cookie } = await t.login();
    expect((await t.send('GET', '/api/me', { cookie, origin: null })).status).toBe(200);
  });

  it('guards the other state-changing routes too (logout, password change)', async () => {
    t.user();
    const { cookie } = await t.login();
    expect((await t.send('POST', '/api/logout', { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect(sessions()).toHaveLength(1); // the forged logout did nothing
    const pw = await t.send('POST', '/api/me/password', { cookie, origin: null, json: { currentPassword: 'correct horse battery', newPassword: 'a brand new passphrase' } });
    expect(pw.status).toBe(403);
    expect(t.td.data.users.findByUsername('alice')!.passwordHash).toBe('fake$correct horse battery');
  });

  it('without a configured public origin, compares to the Host header', async () => {
    const dev = createTestApp({ config: { publicOrigin: null, trustedProxyIp: null, tls: null, production: false, cookieSecure: false } });
    try {
      dev.user();
      const body = { json: { username: 'alice', password: 'correct horse battery' } };
      expect((await dev.send('POST', '/api/login', { ...body, origin: 'http://localhost:3000', headers: { host: 'localhost:3000' } })).status).toBe(200);
      expect((await dev.send('POST', '/api/login', { ...body, origin: 'http://evil.example', headers: { host: 'localhost:3000' } })).status).toBe(403);
    } finally {
      dev.cleanup();
    }
  });
});

describe('every /api route needs a session', () => {
  it('lists exactly the public routes that are registered', () => {
    const registered = new Set(t.app.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`));
    for (const route of PUBLIC_ROUTES) expect(registered, `PUBLIC_ROUTES names ${route}, which is not registered`).toContain(route);
  });

  it('returns 401 without a session for every registered route that is not public (new routes are covered automatically)', async () => {
    const protectedRoutes = t.app.routes.filter((r) => r.method !== 'ALL' && !r.path.includes('*') && !PUBLIC_ROUTES.includes(`${r.method} ${r.path}`));
    expect(protectedRoutes.length).toBeGreaterThan(0);
    for (const route of protectedRoutes) {
      const path = route.path.replace(/:\w+/g, 'x');
      const hasBody = !['GET', 'HEAD'].includes(route.method);
      const response = await t.send(route.method, path, hasBody ? { json: {} } : {});
      expect(response.status, `${route.method} ${route.path}`).toBe(401);
    }
  });

  it('answers 401, not 404, for unknown paths when signed out — routes are not revealed', async () => {
    for (const path of ['/api/nope', '/api/foods', '/api/admin', '/api/me/../me']) {
      expect((await t.send('GET', path)).status, path).toBe(401);
    }
  });

  it('answers a JSON 404 for unknown paths once signed in', async () => {
    t.user();
    const { cookie } = await t.login();
    const response = await t.send('GET', '/api/nope', { cookie });
    expect(response.status).toBe(404);
    expect(await bodyOf(response)).toEqual({ error: 'Not found.' });
  });

  it('health is public and reveals nothing', async () => {
    const response = await t.send('GET', '/api/health');
    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ ok: true });
  });
});

describe('response headers', () => {
  it('sets the security headers on every kind of response, including errors', async () => {
    t.user();
    const { cookie } = await t.login();
    const responses = [
      await t.send('GET', '/api/health'),
      await t.send('GET', '/api/me', { cookie }),
      await t.send('GET', '/api/me'), // 401
      await t.send('GET', '/api/nope', { cookie }), // 404
      await t.send('POST', '/api/login', { json: {}, origin: null }), // 403
      await t.send('GET', '/something-outside-api'), // 404 outside /api
    ];
    for (const response of responses) {
      const csp = response.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'"); // WebAssembly for the label-scan OCR, nothing more
      expect(csp.match(/wasm-unsafe-eval/g)).toHaveLength(1); // only in script-src
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).not.toContain('unsafe-inline');
      expect(csp).not.toContain("'unsafe-eval'"); // ('wasm-unsafe-eval' above is a different, narrower keyword)
      expect(csp).not.toContain("'unsafe-hashes'");
      expect(csp).not.toMatch(/(script|worker)-src[^;]*(https?:|\*|blob:)/); // scripts and workers stay same-origin
      // fetches too, with ONE exception: the browser looks a product up by barcode at Open Food Facts directly (docs/adr/0010)
      expect(csp).toMatch(/connect-src 'self' https:\/\/world\.openfoodfacts\.org(;|$)/);
      expect(csp).not.toMatch(/connect-src[^;]*(\*|blob:|http:)/);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('referrer-policy')).toBe('same-origin');
      expect(response.headers.get('strict-transport-security')).toMatch(/^max-age=\d+$/);
      expect(response.headers.get('x-powered-by')).toBeNull();
    }
  });

  it('marks API responses no-store (private data) but not non-API ones', async () => {
    expect((await t.send('GET', '/api/health')).headers.get('cache-control')).toBe('no-store');
    expect((await t.send('GET', '/api/me')).headers.get('cache-control')).toBe('no-store');
    expect((await t.send('GET', '/elsewhere')).headers.get('cache-control')).toBeNull();
  });

  it('omits HSTS outside production', async () => {
    const dev = createTestApp({ config: { production: false } });
    try {
      expect((await dev.send('GET', '/api/health')).headers.get('strict-transport-security')).toBeNull();
    } finally {
      dev.cleanup();
    }
  });
});

describe('POST /api/me/sessions/sign-out-others', () => {
  it('signs out every other session of this user, keeps this one, and leaves other users alone', async () => {
    t.user();
    t.user('bob', 'bob password here');
    const phone = await t.login();
    const laptop = await t.login();
    const stolen = await t.login();
    const bob = await t.login('bob', 'bob password here');

    const response = await t.send('POST', '/api/me/sessions/sign-out-others', { cookie: phone.cookie });
    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ signedOut: 2 });

    expect((await t.send('GET', '/api/me', { cookie: phone.cookie })).status).toBe(200);
    expect((await t.send('GET', '/api/me', { cookie: laptop.cookie })).status).toBe(401);
    expect((await t.send('GET', '/api/me', { cookie: stolen.cookie })).status).toBe(401);
    expect((await t.send('GET', '/api/me', { cookie: bob.cookie })).status).toBe(200);
  });

  it('reports zero when this is the only session', async () => {
    t.user();
    const { cookie } = await t.login();
    expect(await bodyOf(await t.send('POST', '/api/me/sessions/sign-out-others', { cookie }))).toEqual({ signedOut: 0 });
  });

  it('needs a session, and is refused cross-origin (a malicious site cannot sign the user out elsewhere)', async () => {
    t.user();
    const { cookie } = await t.login();
    const other = await t.login();
    expect((await t.send('POST', '/api/me/sessions/sign-out-others')).status).toBe(401);
    expect((await t.send('POST', '/api/me/sessions/sign-out-others', { cookie, origin: 'https://evil.test' })).status).toBe(403);
    expect((await t.send('POST', '/api/me/sessions/sign-out-others', { cookie, origin: null })).status).toBe(403);
    expect((await t.send('GET', '/api/me', { cookie: other.cookie })).status).toBe(200);
  });
});

describe('POST /api/me/password', () => {
  const change = (cookie: string, currentPassword: string, newPassword: string) =>
    t.send('POST', '/api/me/password', { cookie, json: { currentPassword, newPassword } });

  it('changes the password, keeps this session, and signs every other session out', async () => {
    t.user();
    const phone = await t.login();
    const laptop = await t.login();
    expect((await change(phone.cookie, 'correct horse battery', 'a brand new passphrase')).status).toBe(204);

    expect((await t.send('GET', '/api/me', { cookie: phone.cookie })).status).toBe(200); // the device that changed it
    expect((await t.send('GET', '/api/me', { cookie: laptop.cookie })).status).toBe(401); // everyone else
    expect((await t.login('alice', 'correct horse battery')).response.status).toBe(401);
    expect((await t.login('alice', 'a brand new passphrase')).response.status).toBe(200);
  });

  it('refuses a wrong current password (401) and counts it; five misses lock the endpoint even for the right password', async () => {
    t.user();
    const { cookie } = await t.login();
    for (let i = 0; i < 5; i++) expect((await change(cookie, 'wrong', 'a brand new passphrase')).status).toBe(401);
    const locked = await change(cookie, 'correct horse battery', 'a brand new passphrase');
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).not.toBeNull();
    expect(t.td.data.users.findByUsername('alice')!.passwordHash).toBe('fake$correct horse battery');
  });

  it.each([
    ['too short', 'short'],
    ['11 characters', '12345678901'],
    ['over 1024 characters', 'p'.repeat(1025)],
    ['the same as the current one', 'correct horse battery'],
    ['containing the username', 'my-alice-is-great-1'],
  ])('rejects a new password that is %s (400) without changing anything', async (_label, newPassword) => {
    t.user();
    const { cookie } = await t.login();
    expect((await change(cookie, 'correct horse battery', newPassword)).status).toBe(400);
    expect(t.td.data.users.findByUsername('alice')!.passwordHash).toBe('fake$correct horse battery');
  });

  it('rejects non-string fields (400)', async () => {
    t.user();
    const { cookie } = await t.login();
    for (const json of [{}, { currentPassword: 'x' }, { newPassword: 'a brand new passphrase' }, { currentPassword: 1, newPassword: 2 }]) {
      expect((await t.send('POST', '/api/me/password', { cookie, json })).status).toBe(400);
    }
  });

  it('needs a session', async () => {
    expect((await t.send('POST', '/api/me/password', { json: { currentPassword: 'a', newPassword: 'b'.repeat(14) } })).status).toBe(401);
  });
});

describe('unexpected failures', () => {
  it('answers a generic 500 without leaking details, and logs server-side', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const data = new Proxy(t.td.data, {
        get(target, prop, receiver) {
          if (prop === 'users') return { ...target.users, findByUsername: () => { throw new Error('database exploded: secret-detail'); } };
          return Reflect.get(target, prop, receiver);
        },
      });
      const app = createApp({ config: t.config, data, clock: t.td.clock, hasher: t.hasher });
      const response = await app.request(new URL('/api/login', ORIGIN).toString(), {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'x' }),
      });
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).toBe('{"error":"Something went wrong."}');
      expect(text).not.toContain('secret-detail');
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe('unexpected failures: the log line', () => {
  it('quotes the request path and keeps the format string constant (no log forging through the URL)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const data = new Proxy(t.td.data, {
        get(target, prop, receiver) {
          if (prop === 'sessions') return { ...target.sessions, findValid: () => { throw new Error('boom'); } };
          return Reflect.get(target, prop, receiver);
        },
      });
      const app = createApp({ config: t.config, data, clock: t.td.clock, hasher: t.hasher });
      // a path with printf-style codes (the router refuses a path with a newline in it, so the newline is not the way in)
      const response = await app.request(new URL('/api/x%s%d%o', ORIGIN).toString(), { headers: { cookie: '__Host-ft_session=' + 'A'.repeat(43), origin: ORIGIN } });
      expect(response.status).toBe(500);
      const [format, method, path] = log.mock.calls[0] as [string, string, string];
      expect(format).toBe('Unhandled error on %s %s:'); // constant: nothing from the request can act as a format code
      expect(method).toBe('"GET"');
      expect(path).toBe('"/api/x%s%d%o"'); // the request's text is quoted, as data
    } finally {
      log.mockRestore();
    }
  });
});

describe('CLI -> login, with the real Argon2id hasher (end to end)', () => {
  it('a user created by the CLI can sign in with the printed password; after reset-password only the new one works', async () => {
    const real = createTestApp();
    try {
      const printed: string[] = [];
      const cli = (...args: string[]) =>
        runCli(args, { out: (l) => printed.push(l), err: (l) => printed.push(l) }, { data: real.td.data, hasher: argon2Hasher, generatePassword: generateTemporaryPassword, now: Date.now });
      const lastPassword = () => /: (\S{20})$/m.exec([...printed].reverse().find((l) => l.includes('Temporary password')) ?? '')?.[1] ?? '';
      const realApp = createApp({ config: real.config, data: real.td.data, clock: real.td.clock });
      const post = (password: string) =>
        realApp.request(new URL('/api/login', ORIGIN).toString(), {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'erin', password }),
        });

      expect(await cli('user', 'add', 'erin')).toBe(0);
      const first = lastPassword();
      expect(first).toHaveLength(20);
      const signedIn = await post(first);
      expect(signedIn.status).toBe(200);
      const cookie = (signedIn.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';

      expect(await cli('user', 'reset-password', 'erin')).toBe(0);
      const second = lastPassword();
      expect(second).not.toBe(first);
      expect((await post(first)).status).toBe(401); // the old one is dead
      expect((await post(second)).status).toBe(200); // the new one works
      const me = await realApp.request(new URL('/api/me', ORIGIN).toString(), { headers: { cookie } });
      expect(me.status).toBe(401); // and the session from before the reset was ended
    } finally {
      real.cleanup();
    }
  }, 60_000);
});

describe('with the real Argon2id hasher (end to end)', () => {
  it('creates, verifies and rejects passwords for real, and never stores the password', async () => {
    const real = createTestApp();
    try {
      const passwordHash = await argon2Hasher.hash('a long real passphrase');
      real.td.data.users.create({ username: 'carol', passwordHash });
      const realApp = createApp({ config: real.config, data: real.td.data, clock: real.td.clock });
      const post = (password: string) =>
        realApp.request(new URL('/api/login', ORIGIN).toString(), {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'carol', password }),
        });
      expect((await post('a long real passphrase')).status).toBe(200);
      expect((await post('a long real passphrasE')).status).toBe(401);
      expect((await post('')).status).toBe(400);
      expect(passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
      expect(real.td.sqlite.prepare('SELECT password_hash FROM users WHERE username = ?').get('carol')).toEqual({ password_hash: passwordHash });
    } finally {
      real.cleanup();
    }
  }, 30_000);
});
