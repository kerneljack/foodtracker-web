// Ids across the domain are lowercase UUID strings (docs/adr/0007: UUIDs are compared
// case-insensitively and emitted lowercase). Anything coming from outside — an imported file, a
// request — must go through `normalizeUuid` at the boundary so `===` is then correct everywhere.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns the lowercase form of a canonical 8-4-4-4-12 UUID string, or null if it isn't one. */
export function normalizeUuid(text: string): string | null {
  return UUID_PATTERN.test(text) ? text.toLowerCase() : null;
}
