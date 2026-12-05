import type { Db } from '../db.ts';
import { categoriesData } from './categories.ts';
import { entriesData } from './entries.ts';
import { systemClock, type Clock } from './executor.ts';
import { foodsData } from './foods.ts';
import { recipesData } from './recipes.ts';
import { sessionsData } from './sessions.ts';
import { transferData } from './transfer.ts';
import { usersData } from './users.ts';

/**
 * The only way route handlers touch the database. Everything under `categories`, `foods`,
 * `recipes`, `entries` and `transfer` takes `userId` as its FIRST argument and filters by it; only `users`
 * (account administration) does not. A new method on those four must come with a test in
 * tests/api/data-isolation.test.ts — that file fails if one is missing.
 */
export function createDataAccess(db: Db, clock: Clock = systemClock) {
  return {
    users: usersData(db, clock),
    sessions: sessionsData(db),
    categories: categoriesData(db, clock),
    foods: foodsData(db, clock),
    recipes: recipesData(db, clock),
    entries: entriesData(db, clock),
    transfer: transferData(db, clock),
    /**
     * Runs `work` in ONE immediate (write-locked) transaction, so a check and the writes that depend on it cannot be split by another
     * request or another process (the admin CLI). `work` must be synchronous and must not open a transaction itself.
     */
    atomically<T>(work: () => T): T {
      return db.transaction(() => work(), { behavior: 'immediate' });
    },
  };
}

export type DataAccess = ReturnType<typeof createDataAccess>;
export { DataError, type DataErrorKind } from './errors.ts';
export type { Clock } from './executor.ts';
export type { DeleteCategoryResult } from './categories.ts';
export type { FoodInput } from './foods.ts';
export type { RecipeInput } from './recipes.ts';
export type { CopyEntriesInput, EntryInput } from './entries.ts';
export type { SessionRecord } from './sessions.ts';
export type { UserRecord } from './users.ts';
