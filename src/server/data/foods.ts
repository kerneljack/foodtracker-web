// Port of android/.../data/repository/FoodRepository.kt. Soft delete ("archive") only: a hard
// delete would break entries and recipes that reference the food (and the database refuses it).
import { and, eq } from 'drizzle-orm';
import { equalsIgnoreCase, type FoodItem, type FoodPortion } from '../../domain/index.ts';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { translateConstraintErrors } from './errors.ts';
import { systemClock, type Clock, type Exec } from './executor.ts';
import { loadFoods, serializePortions, sortByName } from './mappers.ts';

export interface FoodInput {
  name: string;
  carbsPer100g: number;
  fatPer100g: number;
  proteinPer100g: number;
  fiberPer100g: number;
  /** On update, omit to keep the stored value (the cups UI is removed; native preserves it too). */
  gramsPerCup?: number;
  nutrientFacts: { name: string; value: number; unit: string }[];
  /** Digits of a retail barcode (normalised and checked by the caller). On update: undefined keeps the stored one, null clears it. */
  barcode?: string | null;
  /** The memo and typical weights (validated by the caller). On update: undefined keeps what is stored, null / [] clears. */
  note?: string | null;
  portions?: readonly FoodPortion[] | null;
}

export function foodsData(db: Db, clock: Clock = systemClock) {
  const all = (exec: Exec, userId: string): FoodItem[] => sortByName([...loadFoods(exec, userId).values()]);

  const replaceFacts = (exec: Exec, userId: string, foodId: string, facts: FoodInput['nutrientFacts']) => {
    // Same as native FoodEditorView.save(): remove every fact, then recreate (new ids).
    exec.delete(t.nutrientFact).where(and(eq(t.nutrientFact.userId, userId), eq(t.nutrientFact.foodId, foodId))).run();
    if (facts.length > 0) {
      exec
        .insert(t.nutrientFact)
        .values(facts.map((f) => ({ userId, id: clock.newId(), foodId, name: f.name, value: f.value, unit: f.unit })))
        .run();
    }
  };

  const get = (exec: Exec, userId: string, id: string): FoodItem | null => loadFoods(exec, userId, [id]).get(id) ?? null;

  return {
    /** Active (non-archived) foods, sorted by name case-insensitively — what every picker uses. */
    listActive(userId: string): FoodItem[] {
      return all(db, userId).filter((f) => !f.isDeleted);
    },

    /** Everything, archived included (needed for export and for resolving old entries). */
    listAll(userId: string): FoodItem[] {
      return all(db, userId);
    },

    get(userId: string, id: string): FoodItem | null {
      return get(db, userId, id);
    },

    /** Duplicate check among ACTIVE foods only (an archived food does not block reusing its name). */
    isNameTaken(userId: string, name: string, excludingId?: string): boolean {
      return all(db, userId).some((f) => !f.isDeleted && f.id !== excludingId && equalsIgnoreCase(f.name, name));
    },

    create(userId: string, input: FoodInput): FoodItem {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const id = clock.newId();
          const now = clock.now();
          tx.insert(t.foodItem)
            .values({
              userId,
              id,
              name: input.name,
              carbsPer100g: input.carbsPer100g,
              fatPer100g: input.fatPer100g,
              proteinPer100g: input.proteinPer100g,
              fiberPer100g: input.fiberPer100g,
              isDeleted: false,
              gramsPerCup: input.gramsPerCup ?? 0,
              barcode: input.barcode ?? null,
              note: input.note ?? null,
              portions: serializePortions(input.portions),
              createdDate: now,
              updatedDate: now,
            })
            .run();
          replaceFacts(tx, userId, id, input.nutrientFacts);
          return get(tx, userId, id)!;
        }),
      );
    },

    /** Replaces the food's fields and ALL of its nutrient facts. Returns null if it isn't this user's. */
    update(userId: string, id: string, input: FoodInput): FoodItem | null {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const set: Partial<typeof t.foodItem.$inferInsert> = {
            name: input.name,
            carbsPer100g: input.carbsPer100g,
            fatPer100g: input.fatPer100g,
            proteinPer100g: input.proteinPer100g,
            fiberPer100g: input.fiberPer100g,
            updatedDate: clock.now(),
          };
          if (input.gramsPerCup !== undefined) set.gramsPerCup = input.gramsPerCup;
          if (input.barcode !== undefined) set.barcode = input.barcode;
          if (input.note !== undefined) set.note = input.note;
          if (input.portions !== undefined) set.portions = serializePortions(input.portions);
          const result = tx.update(t.foodItem).set(set).where(and(eq(t.foodItem.userId, userId), eq(t.foodItem.id, id))).run();
          if (result.changes === 0) return null;
          replaceFacts(tx, userId, id, input.nutrientFacts);
          return get(tx, userId, id);
        }),
      );
    },

    /** Soft delete. Returns false if the food isn't this user's. Idempotent. */
    archive(userId: string, id: string): boolean {
      const result = db
        .update(t.foodItem)
        .set({ isDeleted: true, updatedDate: clock.now() })
        .where(and(eq(t.foodItem.userId, userId), eq(t.foodItem.id, id)))
        .run();
      return result.changes > 0;
    },
  };
}
