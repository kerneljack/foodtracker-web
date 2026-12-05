import { randomUUID } from 'node:crypto';
import type { Db } from '../db.ts';

/** Inside `db.transaction(tx => ...)`. Helpers take an `Exec` so they work in either context. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Exec = Db | Tx;

/** Injectable so tests can pin time and ids. */
export interface Clock {
  now(): number;
  newId(): string;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  newId: () => randomUUID(), // lowercase, per RFC 4122 / the schema's CHECK
};

/** SQLite caps bound variables per statement; large `IN (...)` lists are queried in slices. */
export function chunk<T>(items: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
