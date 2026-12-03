// Port of android/.../data/repository/MealEntryRepository.kt (the persistence half; the two copy
// operations and Find-in-Diary are built on these in Step 6).
import { and, asc, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import { lowerKey, type MealEntry } from '../../domain/index.ts';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { DataError, translateConstraintErrors } from './errors.ts';
import { chunk, systemClock, type Clock, type Exec } from './executor.ts';
import { hydrateEntries } from './mappers.ts';

export interface EntryInput {
  date: number;
  portionGrams: number;
  notes?: string | null;
  categoryId: string;
  /** Exactly one of foodId / recipeId. */
  foodId?: string | null;
  recipeId?: string | null;
  /**
   * Recipe entries only: the number of servings the person typed. When present the portion is NOT taken from `portionGrams` but worked out here
   * as servings x (cooked weight / servings count) of the recipe as it is now, so the two can never disagree when the entry is saved.
   */
  enteredServings?: number | null;
}

function checkTarget(input: EntryInput): { foodId: string | null; recipeId: string | null } {
  const foodId = input.foodId ?? null;
  const recipeId = input.recipeId ?? null;
  if ((foodId === null) === (recipeId === null)) {
    throw new DataError('invalid-input', 'A diary entry needs exactly one of a food or a recipe.');
  }
  return { foodId, recipeId };
}

/** The recipe's cooked weight and servings count, read for the strict rule and the servings maths. null = no such recipe for this user. */
function recipeWeights(exec: Exec, userId: string, recipeId: string): { cookedWeightGrams: number | null; servings: number | null; name: string } | null {
  return (
    exec
      .select({ cookedWeightGrams: t.recipe.cookedWeightGrams, servings: t.recipe.servings, name: t.recipe.name })
      .from(t.recipe)
      .where(and(eq(t.recipe.userId, userId), eq(t.recipe.id, recipeId)))
      .get() ?? null
  );
}

export const NEEDS_COOKED_WEIGHT = (name: string) => `The recipe "${name}" has no cooked weight yet: set it in Recipes before logging it.`;

/**
 * The strict rule (docs/adr/0009 amendment): a recipe with no cooked weight cannot be logged. `alreadyLogged` lets an entry that ALREADY
 * points at this recipe be edited (its notes, its category) without first fixing the recipe. Returns the grams to store for the entry.
 */
function resolvePortion(exec: Exec, userId: string, input: EntryInput, recipeId: string | null, alreadyLogged: boolean): { portionGrams: number; enteredServings: number | null } {
  const servings = input.enteredServings ?? null;
  if (recipeId === null) {
    if (servings !== null) throw new DataError('invalid-input', 'Servings can only be entered for a recipe.');
    return { portionGrams: input.portionGrams, enteredServings: null };
  }
  const recipe = recipeWeights(exec, userId, recipeId);
  if (!recipe) return { portionGrams: input.portionGrams, enteredServings: servings }; // the foreign key refuses an unknown recipe
  if (recipe.cookedWeightGrams === null && !alreadyLogged) throw new DataError('conflict', NEEDS_COOKED_WEIGHT(recipe.name));
  if (servings === null) return { portionGrams: input.portionGrams, enteredServings: null };
  if (recipe.servings === null || recipe.cookedWeightGrams === null) {
    throw new DataError('invalid-input', `The recipe "${recipe.name}" has no servings count, so an amount in servings cannot be used.`);
  }
  return { portionGrams: servings * (recipe.cookedWeightGrams / recipe.servings), enteredServings: servings };
}

export interface CopyEntriesInput {
  /** Half-open instant range of the source day, as the browser computed it. */
  fromMs: number;
  toMs: number;
  sourceCategoryId: string;
  targetCategoryId: string;
  /** The instant at which the target day starts, as the browser computed it. */
  targetDayStartMs: number;
}

/**
 * The most entries one copy may duplicate. A real category on a real day holds a handful; without a
 * bound, copying a day onto itself doubles it each time, and ~25 calls would make one request write
 * tens of millions of rows (stalling the server for every user and filling the disk).
 */
export const MAX_COPY_ENTRIES = 200;

export function entriesData(db: Db, clock: Clock = systemClock) {
  const hydrate = (exec: Exec, userId: string, where: ReturnType<typeof and>, order = [asc(t.mealEntry.createdDate), asc(t.mealEntry.id)]) =>
    hydrateEntries(exec, userId, exec.select().from(t.mealEntry).where(where).orderBy(...order).all());

  const get = (exec: Exec, userId: string, id: string): MealEntry | null =>
    hydrate(exec, userId, and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.id, id)))[0] ?? null;

  return {
    /** Entries with `fromMs <= date < toMs` (half-open), oldest-created first, fully hydrated. */
    listBetween(userId: string, fromMs: number, toMs: number): MealEntry[] {
      return hydrate(db, userId, and(eq(t.mealEntry.userId, userId), gte(t.mealEntry.date, fromMs), lt(t.mealEntry.date, toMs)));
    },

    /** All of the user's entries, date ascending (Find in Diary scans this; export reads it). */
    listAll(userId: string): MealEntry[] {
      return hydrate(db, userId, eq(t.mealEntry.userId, userId), [asc(t.mealEntry.date), asc(t.mealEntry.createdDate), asc(t.mealEntry.id)]);
    },

    get(userId: string, id: string): MealEntry | null {
      return get(db, userId, id);
    },

    /** The category, food and recipe must all be this user's (the composite foreign keys enforce it). */
    create(userId: string, input: EntryInput): MealEntry {
      const target = checkTarget(input);
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const id = clock.newId();
          const now = clock.now();
          const portion = resolvePortion(tx, userId, input, target.recipeId, false);
          tx.insert(t.mealEntry)
            .values({
              userId,
              id,
              date: input.date,
              portionGrams: portion.portionGrams,
              enteredServings: portion.enteredServings,
              // The cups UI is removed (docs/adr/0004): always 0 / 'g' going forward.
              enteredAmount: 0,
              enteredUnit: 'g',
              notes: input.notes ?? null,
              createdDate: now,
              updatedDate: now,
              categoryId: input.categoryId,
              ...target,
            })
            .run();
          return get(tx, userId, id)!;
        }),
      );
    },

    /** Switching food <-> recipe is one UPDATE, so the other reference is cleared atomically. */
    update(userId: string, id: string, input: EntryInput): MealEntry | null {
      const target = checkTarget(input);
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const existing = tx
            .select({ recipeId: t.mealEntry.recipeId })
            .from(t.mealEntry)
            .where(and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.id, id)))
            .get();
          if (!existing) return null;
          const portion = resolvePortion(tx, userId, input, target.recipeId, target.recipeId !== null && existing.recipeId === target.recipeId);
          const result = tx
            .update(t.mealEntry)
            .set({
              date: input.date,
              portionGrams: portion.portionGrams,
              enteredServings: portion.enteredServings,
              notes: input.notes ?? null,
              updatedDate: clock.now(),
              categoryId: input.categoryId,
              ...target,
            })
            .where(and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.id, id)))
            .run();
          return result.changes === 0 ? null : get(tx, userId, id);
        }),
      );
    },

    /**
     * The most recent entry (by date, across all history) whose food or recipe NAME contains
     * `query`, case-insensitively; null if none. Name only — never the notes (Find in Diary).
     */
    findMostRecentByName(userId: string, query: string): MealEntry | null {
      const needle = lowerKey(query);
      const names = new Map<string, string>();
      for (const f of db.select({ id: t.foodItem.id, name: t.foodItem.name }).from(t.foodItem).where(eq(t.foodItem.userId, userId)).all()) {
        names.set(`f:${f.id}`, lowerKey(f.name));
      }
      for (const r of db.select({ id: t.recipe.id, name: t.recipe.name }).from(t.recipe).where(eq(t.recipe.userId, userId)).all()) {
        names.set(`r:${r.id}`, lowerKey(r.name));
      }
      const rows = db
        .select({ id: t.mealEntry.id, foodId: t.mealEntry.foodId, recipeId: t.mealEntry.recipeId })
        .from(t.mealEntry)
        .where(eq(t.mealEntry.userId, userId))
        .orderBy(desc(t.mealEntry.date), desc(t.mealEntry.createdDate), desc(t.mealEntry.id))
        .all();
      for (const row of rows) {
        const name = names.get(row.foodId ? `f:${row.foodId}` : `r:${row.recipeId}`) ?? '';
        if (name.includes(needle)) return get(db, userId, row.id);
      }
      return null;
    },

    /**
     * Copies the user's entries in `sourceCategoryId` within [fromMs, toMs) into `targetCategoryId`
     * on the target day, in ONE transaction (all or nothing). Both copy affordances use this: the
     * browser decides which days and which categories; the server never computes a day.
     *
     * Each copy keeps its time of day, measured as the distance from the start of the source day
     * and re-applied to the start of the target day (the server has no timezone). That equals the
     * wall-clock time except across a daylight-saving change, where it is an hour off.
     * Preserved from the source (as Android's `copyEntries`): foodId/recipeId, portion, notes and
     * enteredAmount/enteredUnit/enteredServings. New ids and timestamps. Returns the new entries (none if the
     * source is empty). The target category must be this user's (DataError 'invalid-reference').
     */
    copyBetween(userId: string, input: CopyEntriesInput): MealEntry[] {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          // Checked up front: with an empty source nothing would be inserted, so the foreign key
          // would never get the chance to refuse another user's (or an unknown) target category.
          const target = tx
            .select({ id: t.mealCategory.id })
            .from(t.mealCategory)
            .where(and(eq(t.mealCategory.userId, userId), eq(t.mealCategory.id, input.targetCategoryId)))
            .get();
          if (!target) throw new DataError('invalid-reference', 'The target category does not exist.');
          const source = tx
            .select()
            .from(t.mealEntry)
            .where(
              and(
                eq(t.mealEntry.userId, userId),
                eq(t.mealEntry.categoryId, input.sourceCategoryId),
                gte(t.mealEntry.date, input.fromMs),
                lt(t.mealEntry.date, input.toMs),
              ),
            )
            // The order the Diary shows them in (createdDate, as `listBetween`), so the copies can keep it.
            .orderBy(asc(t.mealEntry.createdDate), asc(t.mealEntry.id))
            .all();
          if (source.length > MAX_COPY_ENTRIES) {
            throw new DataError('invalid-input', `There are too many entries to copy at once (${source.length}; the limit is ${MAX_COPY_ENTRIES}).`);
          }
          // A copy is logging again: a recipe with no cooked weight cannot be copied (nothing is copied at all, and the message names them).
          const unweighed = [...new Set(source.flatMap((row) => (row.recipeId ? [row.recipeId] : [])))]
            .map((recipeId) => recipeWeights(tx, userId, recipeId))
            .filter((r): r is NonNullable<typeof r> => r !== null && r.cookedWeightGrams === null)
            .map((r) => `"${r.name}"`);
          if (unweighed.length > 0) {
            throw new DataError('conflict', `Nothing was copied: ${unweighed.join(', ')} ${unweighed.length === 1 ? 'has' : 'have'} no cooked weight yet. Set it in Recipes first.`);
          }
          const now = clock.now();
          const ids: string[] = [];
          for (const [index, row] of source.entries()) {
            const id = clock.newId();
            ids.push(id);
            // The Diary lists a day's entries by createdDate. Native copies all get the same instant,
            // so their order among themselves is arbitrary; one millisecond apart keeps the source order.
            const createdDate = now + index;
            tx.insert(t.mealEntry)
              .values({
                userId,
                id,
                date: input.targetDayStartMs + (row.date - input.fromMs),
                portionGrams: row.portionGrams,
                enteredAmount: row.enteredAmount,
                enteredUnit: row.enteredUnit,
                enteredServings: row.enteredServings,
                notes: row.notes,
                createdDate,
                updatedDate: now,
                categoryId: input.targetCategoryId,
                foodId: row.foodId,
                recipeId: row.recipeId,
              })
              .run();
          }
          const created = chunk(ids).flatMap((slice) =>
            tx.select().from(t.mealEntry).where(and(eq(t.mealEntry.userId, userId), inArray(t.mealEntry.id, slice))).all(),
          );
          created.sort((a, b) => a.createdDate - b.createdDate || (a.id < b.id ? -1 : 1));
          return hydrateEntries(tx, userId, created);
        }),
      );
    },

    /** Hard delete (entries are never archived). Returns false if it isn't this user's. */
    delete(userId: string, id: string): boolean {
      return db.delete(t.mealEntry).where(and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.id, id))).run().changes > 0;
    },
  };
}
