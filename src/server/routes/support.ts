// Helpers shared by the route files. Routes are registered on the ONE app (see app.ts), after the
// authentication gate, so every route here can rely on `c.get('user')` and cannot bypass the gate.
import type { Context } from 'hono';
import { isJsonRequest } from '../auth/request.ts';
import type { AppEnv } from '../app.ts';
import { RequestError, badRequest } from '../validation/errors.ts';
import { object, uuid, type Body } from '../validation/primitives.ts';

export type Ctx = Context<AppEnv, any>;

/** The signed-in user's id, from the session. The only source of a user id in any route. */
export const userIdOf = (c: Ctx): string => c.get('user').id;

/** A JSON object body, or a RequestError (415 for the wrong content type, 400 for bad JSON). */
export async function jsonBody(c: Ctx): Promise<Body> {
  if (!isJsonRequest(c)) throw new RequestError(415, 'Send JSON (Content-Type: application/json).');
  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    throw badRequest('The request body is not valid JSON.');
  }
  return object(parsed, 'The request body');
}

/** `:id` from the path, as a canonical lowercase UUID. Malformed is a 400; unknown or someone else's is the route's 404. */
export function pathId(c: Ctx, name = 'id'): string {
  return uuid(c.req.param(name), 'The id in the address');
}

export const notFound = (what: string): RequestError => new RequestError(404, `${what} not found.`);
