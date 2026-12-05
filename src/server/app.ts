import { createHash, randomBytes } from 'node:crypto';
import type { HttpBindings } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { securityHeaders } from './auth/headers.ts';
import { argon2Hasher, type PasswordHasher } from './auth/password.ts';
import { FailureLimiter } from './auth/rateLimit.ts';
import { clientIp, isJsonRequest, isSafeMethod, isSameOriginRequest } from './auth/request.ts';
import type { Config } from './config.ts';
import { DataTransferError } from '../domain/index.ts';
import { DataError, type DataAccess } from './data/index.ts';
import { registerUserDataRoutes } from './routes/index.ts';
import { staticHandler } from './static.ts';
import { RequestError } from './validation/errors.ts';

export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // sliding: renewed on use
export const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000; // write to the DB at most hourly
export const MAX_SESSIONS_PER_USER = 20; // a login beyond this signs out the least recently used
const COOKIE_NAME = 'ft_session'; // becomes __Host-ft_session when the cookie is Secure
const MAX_BODY_BYTES = { default: 64 * 1024, import: 20 * 1024 * 1024 } as const;
const MIN_NEW_PASSWORD = 12;
const MAX_PASSWORD = 1024;
const MAX_USERNAME = 64;
const FIFTEEN_MINUTES = 15 * 60 * 1000;

export interface AuthUser {
  id: string;
  username: string;
}

export type AppEnv = {
  Bindings: HttpBindings;
  Variables: { user: AuthUser; sessionTokenHash: string };
};

export interface AppDeps {
  config: Config;
  data: DataAccess;
  clock?: { now(): number };
  /** The built client (dist/client). Without it the app serves the API only (tests, `pnpm dev` uses Vite). */
  staticDir?: string;
  hasher?: PasswordHasher;
  /** Overridable so tests can use tiny limits; production uses the defaults below. */
  limiters?: { ip: FailureLimiter; username: FailureLimiter; account?: FailureLimiter; password: FailureLimiter };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Routes that work without a session. Everything else under /api requires one. */
export const PUBLIC_ROUTES: readonly string[] = ['GET /api/health', 'POST /api/login', 'POST /api/logout'];

export function createApp(deps: AppDeps) {
  const { config, data } = deps;
  const clock = deps.clock ?? { now: () => Date.now() };
  const hasher = deps.hasher ?? argon2Hasher;
  // Login failures are counted three ways (2026-12-02, after the independent audit's lockout finding):
  //   ip       - per client address, any usernames (20 / 15 min): one address cannot try many accounts;
  //   username - per username AND address (10 / 15 min): one address cannot keep guessing one account, but someone guessing from
  //              elsewhere no longer locks the real owner out of their own device;
  //   account  - per username, all addresses together (100 / 15 min): a guesser spread over many addresses is still stopped.
  const limiters = {
    ip: deps.limiters?.ip ?? new FailureLimiter({ maxFailures: 20, windowMs: FIFTEEN_MINUTES, now: clock.now }),
    username: deps.limiters?.username ?? new FailureLimiter({ maxFailures: 10, windowMs: FIFTEEN_MINUTES, now: clock.now }),
    account: deps.limiters?.account ?? new FailureLimiter({ maxFailures: 100, windowMs: FIFTEEN_MINUTES, now: clock.now }),
    password: deps.limiters?.password ?? new FailureLimiter({ maxFailures: 5, windowMs: FIFTEEN_MINUTES, now: clock.now }),
  };

  const app = new Hono<AppEnv>();

  // ---- cookie helpers -------------------------------------------------------------------------
  const cookieOptions = (maxAgeSeconds: number) => ({
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'Strict' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  });
  const writeSessionCookie = (c: Context, token: string) =>
    setCookie(c, COOKIE_NAME, token, { ...cookieOptions(SESSION_TTL_MS / 1000), ...(config.cookieSecure ? { prefix: 'host' as const } : {}) });
  const clearSessionCookie = (c: Context) =>
    deleteCookie(c, COOKIE_NAME, { path: '/', secure: config.cookieSecure, ...(config.cookieSecure ? { prefix: 'host' as const } : {}) });
  const readSessionToken = (c: Context): string | null => {
    const token = config.cookieSecure ? getCookie(c, COOKIE_NAME, 'host') : getCookie(c, COOKIE_NAME);
    return token && SESSION_TOKEN.test(token) ? token : null;
  };

  /** Writes a new session row (call inside `data.atomically`); the caller sends the cookie once the transaction has committed. */
  const createSessionRow = (userId: string): string => {
    const token = randomBytes(32).toString('base64url');
    const now = clock.now();
    data.sessions.create({ tokenHash: sha256(token), userId, createdAt: now, lastUsedAt: now, expiresAt: now + SESSION_TTL_MS });
    // Bounded per user, so repeated logins cannot grow the table without limit.
    data.sessions.trimForUser(userId, MAX_SESSIONS_PER_USER);
    return token;
  };

  const error = (c: Context, status: 400 | 401 | 403 | 409 | 413 | 415 | 429, message: string) => c.json({ error: message }, status);

  /** Parses a JSON object body, or returns a ready-made error response. */
  const readJson = async (c: Context): Promise<Record<string, unknown> | Response> => {
    if (!isJsonRequest(c)) return error(c, 415, 'Send JSON (Content-Type: application/json).');
    try {
      const body: unknown = await c.req.json();
      if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
    } catch {
      // fall through
    }
    return error(c, 400, 'The request body is not a valid JSON object.');
  };

  // ---- global middleware ----------------------------------------------------------------------
  app.use('*', securityHeaders(config));

  // Request size cap. Hono's bodyLimit checks a declared Content-Length up front; for a body with no Content-Length (chunked) it
  // reads and holds the body, counting bytes, and stops at the cap. Because that READS the body, the limit runs as late as possible
  // (independent audit 2026-12-01): headers-only checks first (origin, then the sign-in gate), so a signed-out request is answered
  // without reading any of its body. Only the three public routes need a limit before the gate.
  const tooLarge = (c: Context) => error(c, 413, 'The request is too large.');
  const limitDefault = bodyLimit({ maxSize: MAX_BODY_BYTES.default, onError: tooLarge });
  const limitImport = bodyLimit({ maxSize: MAX_BODY_BYTES.import, onError: tooLarge });
  const isImportPath = (path: string) => path === '/api/import' || path === '/api/import/merge';
  const isPublic = (c: Context) => PUBLIC_ROUTES.includes(`${c.req.method} ${c.req.path}`);

  app.use('/api/*', async (c, next) => {
    if (!isSafeMethod(c.req.method) && !isSameOriginRequest(c, config)) return error(c, 403, 'Cross-origin request blocked.');
    await next();
  });

  app.use('/api/*', (c, next) => (isPublic(c) ? limitDefault(c, next) : next()));

  // ---- public routes --------------------------------------------------------------------------
  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/login', async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const { username: rawUsername, password } = body;
    if (typeof rawUsername !== 'string' || typeof password !== 'string' || rawUsername.length === 0 || rawUsername.length > MAX_USERNAME || password.length === 0 || password.length > MAX_PASSWORD) {
      return error(c, 400, 'Enter a username and password.');
    }
    const username = rawUsername.trim().toLowerCase();
    const ip = clientIp(c, config);

    // Locked-out callers are refused BEFORE any password work, and even a correct password is
    // refused during the lockout (otherwise the lockout would leak which guesses were right).
    const pairKey = `${username}\u0000${ip}`; // username AND address (a NUL cannot occur in either)
    const blocked = [limiters.ip.check(ip), limiters.username.check(pairKey), limiters.account.check(username)].find((r) => !r.allowed);
    if (blocked && !blocked.allowed) {
      c.header('Retry-After', String(blocked.retryAfterSeconds));
      return error(c, 429, `Too many failed attempts. Try again in ${Math.ceil(blocked.retryAfterSeconds / 60)} minute(s).`);
    }
    // Count the attempt as a failure NOW, in the same synchronous step as the check: the hash below
    // takes ~260 ms, and counting only afterwards let any number of simultaneous guesses through.
    limiters.ip.recordFailure(ip);
    limiters.username.recordFailure(pairKey);
    limiters.account.recordFailure(username);

    const user = data.users.findByUsername(username);
    // Exactly one hash verification either way, so timing does not reveal which usernames exist.
    const ok = await hasher.verify(password, user ? user.passwordHash : await hasher.dummy());
    if (!user || !ok) return error(c, 401, 'Invalid username or password.');

    // The password was checked against the hash read BEFORE the (slow) verification. If it was changed or reset meanwhile, this login
    // must not create a session (the change has just signed everyone out), and an upgrade of the hash must not write the OLD password
    // back over the new one. So: the session (and any re-hash) is written only if the stored hash is still the one that was verified,
    // checked and written in one transaction.
    const verifiedHash = user.passwordHash;
    const upgraded = hasher.needsRehash(verifiedHash) ? await hasher.hash(password) : null;
    const token = data.atomically(() => {
      const current = data.users.get(user.id);
      if (!current || current.passwordHash !== verifiedHash) return null;
      if (upgraded) data.users.updatePasswordHash(user.id, upgraded);
      return createSessionRow(user.id);
    });
    if (token === null) return error(c, 401, 'Invalid username or password.');

    // Reset the per-username-and-address counter, but only take back THIS attempt's charge on the address and on the account: resetting
    // those would let an attacker keep a budget topped up by logging in to an account they own (address), or let any successful
    // login wipe out a distributed guessing campaign (account).
    limiters.ip.forgive(ip);
    limiters.username.reset(pairKey);
    limiters.account.forgive(username);
    writeSessionCookie(c, token);
    return c.json({ user: { id: user.id, username: user.username } });
  });

  app.post('/api/logout', (c) => {
    const token = readSessionToken(c);
    if (token) data.sessions.delete(sha256(token));
    clearSessionCookie(c);
    return c.body(null, 204);
  });

  // ---- authentication gate: EVERYTHING else under /api ----------------------------------------
  app.use('/api/*', async (c, next) => {
    const token = readSessionToken(c);
    const unauthorized = () => {
      if (token) clearSessionCookie(c);
      return error(c, 401, 'Not signed in.');
    };
    if (!token) return unauthorized();

    const tokenHash = sha256(token);
    const now = clock.now();
    const session = data.sessions.findValid(tokenHash, now);
    if (!session) return unauthorized();
    const user = data.users.get(session.userId);
    if (!user) {
      data.sessions.delete(tokenHash);
      return unauthorized();
    }

    // Sliding expiry. Re-send the cookie too: Max-Age counts from when the browser received it.
    if (now - session.lastUsedAt >= SESSION_TOUCH_INTERVAL_MS) {
      data.sessions.touch(tokenHash, now, now + SESSION_TTL_MS);
      writeSessionCookie(c, token);
    }
    c.set('user', { id: user.id, username: user.username });
    c.set('sessionTokenHash', tokenHash);
    await next();
  });

  // One import at a time for the whole process, taken BEFORE the body is read (by the size limit below or by the route): an import
  // buffers and parses a file of up to 20 MB (about 420 MB of memory, measured on a Raspberry Pi) and then blocks the event loop while it writes; ten at once
  // reached 2.6 GB against a 1 GB container limit. A refused request costs nothing. Released in `finally`, whatever happens.
  let importing = false;
  app.use('/api/*', async (c, next) => {
    if (!isImportPath(c.req.path) || c.req.method !== 'POST') return next();
    if (importing) return c.json({ error: 'Another import is running. Wait a moment and try again.' }, 429);
    importing = true;
    try {
      await next();
    } finally {
      importing = false;
    }
  });

  // The size limit for everything behind the gate (signed in only).
  app.use('/api/*', (c, next) => (isImportPath(c.req.path) ? limitImport : limitDefault)(c, next));

  // ---- protected routes -----------------------------------------------------------------------
  app.get('/api/me', (c) => c.json({ user: c.get('user') }));

  app.post('/api/me/password', async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const { currentPassword, newPassword } = body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || currentPassword.length === 0 || currentPassword.length > MAX_PASSWORD) {
      return error(c, 400, 'Enter your current and new password.');
    }
    if (newPassword.length < MIN_NEW_PASSWORD || newPassword.length > MAX_PASSWORD) {
      return error(c, 400, `The new password must be ${MIN_NEW_PASSWORD} to ${MAX_PASSWORD} characters.`);
    }
    const me = c.get('user');
    if (newPassword === currentPassword) return error(c, 400, 'Choose a different password from the current one.');
    if (newPassword.toLowerCase().includes(me.username)) return error(c, 400, 'The password must not contain your username.');

    // A stolen session must not be able to guess the current password at full speed.
    const key = `pw:${me.id}`;
    const blocked = limiters.password.check(key);
    if (!blocked.allowed) {
      c.header('Retry-After', String(blocked.retryAfterSeconds));
      return error(c, 429, `Too many failed attempts. Try again in ${Math.ceil(blocked.retryAfterSeconds / 60)} minute(s).`);
    }
    limiters.password.recordFailure(key); // counted before the slow hash, as at login; reset on success below
    const record = data.users.get(me.id);
    if (!record || !(await hasher.verify(currentPassword, record.passwordHash))) {
      return error(c, 401, 'The current password is not correct.');
    }

    const verifiedHash = record.passwordHash;
    const newHash = await hasher.hash(newPassword);
    // Written only if the password is still the one just verified (not changed by another device or reset by the admin meanwhile),
    // and together with signing the other devices out, in one transaction.
    const changed = data.atomically(() => {
      const current = data.users.get(me.id);
      if (!current || current.passwordHash !== verifiedHash) return false;
      data.users.updatePasswordHash(me.id, newHash);
      data.sessions.deleteOthersForUser(me.id, c.get('sessionTokenHash')); // other devices must sign in again
      return true;
    });
    if (!changed) return error(c, 409, 'Your password was changed somewhere else a moment ago. Sign in again and retry.');
    limiters.password.reset(key);
    return c.body(null, 204);
  });

  // "Sign out other devices": the way to end a stolen session without changing the password.
  app.post('/api/me/sessions/sign-out-others', (c) => {
    const signedOut = data.sessions.deleteOthersForUser(c.get('user').id, c.get('sessionTokenHash'));
    return c.json({ signedOut });
  });

  // ---- user data: categories, foods, recipes, entries, copy, search, export, import -----------
  // Registered on THIS app, after the gate above, so none of it can be reached signed out.
  registerUserDataRoutes(app, data, clock.now);

  // ---- the built client: everything outside /api (GET/HEAD only), registered LAST --------------
  if (deps.staticDir) app.get('*', staticHandler(deps.staticDir));

  // ---- fallbacks ------------------------------------------------------------------------------
  app.notFound((c) => c.json({ error: 'Not found.' }, 404));
  app.onError((err, c) => {
    // Errors the code raises ON PURPOSE become 4xx answers with a message written for the user.
    // Anything else is a bug: log it here, tell the client nothing.
    if (err instanceof RequestError) return c.json({ error: err.message }, err.status);
    if (err instanceof DataTransferError) return c.json({ error: err.message }, 400); // a bad import file
    if (err instanceof DataError) {
      // Backstop: validation should have caught these first. A foreign-key failure means "that id
      // does not exist FOR THIS USER", which is also what another user's id looks like.
      const status = err.kind === 'conflict' ? 409 : 400;
      return c.json({ error: err.message }, status);
    }
    // A constant format string, and the request's own text quoted: the path is attacker-controlled, and `%s`-style codes or a decoded
    // newline in it must not garble or forge log lines.
    console.error('Unhandled error on %s %s:', JSON.stringify(c.req.method), JSON.stringify(c.req.path), err instanceof Error ? err.stack ?? err.message : err);
    return c.json({ error: 'Something went wrong.' }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
