// Small validators for request data. Every value that reaches the data layer passes through one of
// these first (docs/adr/0009; REVIEW-STEP5-FINDINGS O3): the right type, finite numbers (SQLite
// binds NaN as NULL, which would become a 500), bounded strings, canonical UUIDs, sane instants.
// They throw `RequestError` (400) with a message the user can act on.
import { normalizeUuid } from '../../domain/index.ts';
import { badRequest } from './errors.ts';

export type Body = Record<string, unknown>;

/** Own properties only, so "constructor", "__proto__" and friends are never read as data. */
export function field(body: Body, key: string): unknown {
  return Object.hasOwn(body, key) ? body[key] : undefined;
}

export const LIMITS = {
  name: 200,
  factName: 200,
  notes: 2000,
  /** the memo on a food */
  note: 500,
  /** typical weights on a food, and the length of one's label */
  portions: 20,
  portionLabel: 60,
  query: 100,
  unit: 16,
  /** nutrients in a food, ingredients in a recipe */
  facts: 100,
  ingredients: 200,
  /** per 100 g, for the four macros and for a nutrient fact's value */
  per100g: 100_000,
  factValue: 1_000_000_000,
  portionGrams: 1_000_000,
  /** servings a recipe makes, or servings typed for one diary entry */
  servings: 10_000,
  sortOrder: 1_000_000,
  /** The widest span a `from`/`to` or copy range may cover (a day is 23-25 h; room for week views). */
  maxRangeMs: 400 * 24 * 60 * 60 * 1000,
  maxCopyRangeMs: 36 * 60 * 60 * 1000,
} as const;

/** Instants (epoch ms) outside 1900..2999 are not diary dates; they would also not survive the wire format. */
export const MIN_INSTANT = Date.UTC(1900, 0, 1);
export const MAX_INSTANT = Date.UTC(2999, 11, 31);

export function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw badRequest(`${label} must be text.`);
  if (value.includes('\0')) throw badRequest(`${label} contains an invalid character.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw badRequest(`${label} is required.`);
  if (trimmed.length > max) throw badRequest(`${label} must be at most ${max} characters.`);
  return trimmed;
}

/** Optional text that may be null/absent/empty (notes): empty becomes null. */
export function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${label} must be text.`);
  if (value.includes('\0')) throw badRequest(`${label} contains an invalid character.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw badRequest(`${label} must be at most ${max} characters.`);
  return trimmed.length === 0 ? null : trimmed;
}

export function number(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw badRequest(`${label} must be a number.`);
  if (value < min || value > max) throw badRequest(`${label} must be between ${min} and ${max}.`);
  return value;
}

export function integer(value: unknown, label: string, min: number, max: number): number {
  const n = number(value, label, min, max);
  if (!Number.isInteger(n)) throw badRequest(`${label} must be a whole number.`);
  return n;
}

export function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw badRequest(`${label} must be true or false.`);
  return value;
}

/** A canonical 8-4-4-4-12 UUID in either case, returned lowercase. */
export function uuid(value: unknown, label: string): string {
  const id = typeof value === 'string' ? normalizeUuid(value) : null;
  if (id === null) throw badRequest(`${label} must be a valid id.`);
  return id;
}

export function instant(value: unknown, label: string): number {
  const n = integer(value, label, MIN_INSTANT, MAX_INSTANT);
  if (!Number.isSafeInteger(n)) throw badRequest(`${label} must be a valid time.`);
  return n;
}

export function array(value: unknown, label: string, maxItems: number): unknown[] {
  if (!Array.isArray(value)) throw badRequest(`${label} must be a list.`);
  if (value.length > maxItems) throw badRequest(`${label} may have at most ${maxItems} items.`);
  return value;
}

export function object(value: unknown, label: string): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest(`${label} must be an object.`);
  return value as Body;
}

/** A query-string integer such as `from=1767268800000`: digits only (no "1e3", no spaces, no "NaN"). */
export function queryInstant(raw: string | undefined, label: string): number {
  if (raw === undefined || !/^\d{1,16}$/.test(raw)) throw badRequest(`${label} is required and must be a time in milliseconds.`);
  return instant(Number(raw), label);
}
