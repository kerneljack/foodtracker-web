// Helpers for tests that drive the user-data routes through the real Hono app as a signed-in user.
import type { SendOptions, TestApp } from './appHelpers.ts';

export interface Reply {
  status: number;
  /** Parsed JSON, or the raw text when the body is not JSON (a download, an empty 204). */
  body: any;
  text: string;
  headers: Headers;
}

export interface Session {
  id: string;
  name: string;
  cookie: string;
  call(method: string, path: string, json?: unknown, options?: SendOptions): Promise<Reply>;
  get(path: string): Promise<Reply>;
  post(path: string, json?: unknown): Promise<Reply>;
  put(path: string, json?: unknown): Promise<Reply>;
  patch(path: string, json?: unknown): Promise<Reply>;
  del(path: string): Promise<Reply>;
}

/** Creates the user, logs in, and returns a small client bound to that user's cookie. */
export async function signIn(t: TestApp, name: string): Promise<Session> {
  const record = t.user(name);
  const { cookie } = await t.login(name);
  if (!cookie) throw new Error(`could not sign in as ${name}`);
  const call: Session['call'] = async (method, path, json, options = {}) => {
    const response = await t.send(method, path, { cookie, ...(json !== undefined ? { json } : {}), ...options });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON (a 204, an HTML page, ...)
    }
    return { status: response.status, body, text, headers: response.headers };
  };
  return {
    id: record.id,
    name,
    cookie,
    call,
    get: (path) => call('GET', path),
    post: (path, json) => call('POST', path, json ?? {}),
    put: (path, json) => call('PUT', path, json ?? {}),
    patch: (path, json) => call('PATCH', path, json ?? {}),
    del: (path) => call('DELETE', path),
  };
}

/** A valid food body; override any field. */
export const foodBody = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  carbsPer100g: 10,
  fatPer100g: 5,
  proteinPer100g: 8,
  fiberPer100g: 2,
  nutrientFacts: [],
  ...extra,
});

/** Day boundaries for the tests, computed in UTC (the server never looks at a timezone). */
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
export const DAY0 = Date.UTC(2026, 2, 10); // start of "yesterday"
export const DAY1 = DAY0 + DAY; // start of "today"
