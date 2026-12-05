// Ported from the Android app's CategoryRepository (+ the seeding in FoodTrackerDatabase).
// EVERY method takes `userId` first and scopes its query by it — see tests/api/data-isolation.
import { and, asc, count, eq, ne } from 'drizzle-orm';
import { equalsIgnoreCase, type MealCategory } from '../../domain/index.ts';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { DataError, translateConstraintErrors } from './errors.ts';
import { systemClock, type Clock, type Exec } from './executor.ts';
import { toCategory } from './mappers.ts';

export const DEFAULT_CATEGORY_NAMES = ['Breakfast', 'Lunch', 'Dinner', 'Other'] as const;

export type DeleteCategoryResult = 'deleted' | 'not-found' | 'not-custom' | 'no-fallback';

function listRows(exec: Exec, userId: string) {
  return exec
    .select()
    .from(t.mealCategory)
    .where(eq(t.mealCategory.userId, userId))
    .orderBy(asc(t.mealCategory.sortOrder), asc(t.mealCategory.createdDate), asc(t.mealCategory.id))
    .all();
}

/**
 * Inserts Breakfast/Lunch/Dinner/Other (isCustom = false, sortOrder 0..3) if the user has NO
 * categories at all. Idempotent. Runs inside the caller's transaction when there is one — the
 * Android app had a real double-seeding race from two uncoordinated call sites;
 * here the only caller is user creation, in the same transaction as the user row.
 */
export function ensureDefaultCategories(exec: Exec, userId: string, clock: Clock): void {
  const existing = exec.select({ n: count() }).from(t.mealCategory).where(eq(t.mealCategory.userId, userId)).get();
  if ((existing?.n ?? 0) > 0) return;
  const now = clock.now();
  exec
    .insert(t.mealCategory)
    .values(
      DEFAULT_CATEGORY_NAMES.map((name, index) => ({
        userId,
        id: clock.newId(),
        name,
        isCustom: false,
        sortOrder: index,
        createdDate: now,
      })),
    )
    .run();
}

export function categoriesData(db: Db, clock: Clock = systemClock) {
  const get = (userId: string, id: string): MealCategory | null => {
    const row = db
      .select()
      .from(t.mealCategory)
      .where(and(eq(t.mealCategory.userId, userId), eq(t.mealCategory.id, id)))
      .get();
    return row ? toCategory(row) : null;
  };

  return {
    list(userId: string): MealCategory[] {
      return listRows(db, userId).map(toCategory);
    },

    get,

    /** Case-insensitive duplicate check among the user's categories, optionally ignoring one id (for rename). */
    isNameTaken(userId: string, name: string, excludingId?: string): boolean {
      return listRows(db, userId).some((c) => c.id !== excludingId && equalsIgnoreCase(c.name, name));
    },

    /** Adds a custom category after the last one. */
    create(userId: string, input: { name: string }): MealCategory {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const existing = listRows(tx, userId);
          const row = {
            userId,
            id: clock.newId(),
            name: input.name,
            isCustom: true,
            sortOrder: existing.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1,
            createdDate: clock.now(),
          };
          tx.insert(t.mealCategory).values(row).run();
          return toCategory(row);
        }),
      );
    },

    update(userId: string, id: string, patch: { name?: string; sortOrder?: number }): MealCategory | null {
      const set: Partial<typeof t.mealCategory.$inferInsert> = {};
      if (patch.name !== undefined) set.name = patch.name;
      if (patch.sortOrder !== undefined) set.sortOrder = patch.sortOrder;
      if (Object.keys(set).length > 0) {
        db.update(t.mealCategory)
          .set(set)
          .where(and(eq(t.mealCategory.userId, userId), eq(t.mealCategory.id, id)))
          .run();
      }
      return get(userId, id);
    },

    /**
     * Deletes a CUSTOM category after moving its entries to a fallback: the non-custom "Other" if
     * present, else the first non-custom category. With no non-custom category at all it does
     * nothing and returns 'no-fallback' — it must never throw here. (A finding of a security review
     * of the earlier Android app: a crafted import whose categories are all custom otherwise crashed the next delete.)
     */
    delete(userId: string, id: string): DeleteCategoryResult {
      return db.transaction((tx) => {
        const all = listRows(tx, userId);
        const target = all.find((c) => c.id === id);
        if (!target) return 'not-found';
        if (!target.isCustom) return 'not-custom';
        const remaining = all.filter((c) => c.id !== id);
        const fallback =
          remaining.find((c) => !c.isCustom && c.name === 'Other') ?? remaining.find((c) => !c.isCustom);
        if (!fallback) return 'no-fallback';
        tx.update(t.mealEntry)
          .set({ categoryId: fallback.id })
          .where(and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.categoryId, id)))
          .run();
        tx.delete(t.mealCategory)
          .where(and(eq(t.mealCategory.userId, userId), eq(t.mealCategory.id, id), ne(t.mealCategory.isCustom, false)))
          .run();
        return 'deleted';
      });
    },

    ensureDefaults(userId: string): void {
      db.transaction((tx) => ensureDefaultCategories(tx, userId, clock));
    },
  };
}

export { DataError };
