// Port of android/.../data/repository/RecipeRepository.kt.
import { and, eq } from 'drizzle-orm';
import { equalsIgnoreCase, type Recipe } from '../../domain/index.ts';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { translateConstraintErrors } from './errors.ts';
import { systemClock, type Clock, type Exec } from './executor.ts';
import { hydrateRecipes, sortByName } from './mappers.ts';

export interface RecipeInput {
  name: string;
  /** The weight of the finished dish in grams: required when a recipe is created or saved from the editor. */
  cookedWeightGrams: number;
  /** Optional number of equal servings; one serving is cookedWeightGrams / servings. */
  servings: number | null;
  ingredients: { foodId: string; portionGrams: number }[];
}

export function recipesData(db: Db, clock: Clock = systemClock) {
  const rowsFor = (exec: Exec, userId: string, id?: string) =>
    exec
      .select()
      .from(t.recipe)
      .where(id === undefined ? eq(t.recipe.userId, userId) : and(eq(t.recipe.userId, userId), eq(t.recipe.id, id)))
      .all();

  const all = (exec: Exec, userId: string): Recipe[] => sortByName(hydrateRecipes(exec, userId, rowsFor(exec, userId)));

  const replaceIngredients = (exec: Exec, userId: string, recipeId: string, items: RecipeInput['ingredients']) => {
    exec
      .delete(t.recipeIngredient)
      .where(and(eq(t.recipeIngredient.userId, userId), eq(t.recipeIngredient.recipeId, recipeId)))
      .run();
    if (items.length > 0) {
      // enteredAmount/enteredUnit are always 0 / 'g' now: the cups UI is removed (docs/adr/0004).
      exec
        .insert(t.recipeIngredient)
        .values(
          items.map((i) => ({
            userId,
            id: clock.newId(),
            recipeId,
            foodId: i.foodId,
            portionGrams: i.portionGrams,
            enteredAmount: 0,
            enteredUnit: 'g',
          })),
        )
        .run();
    }
  };

  const get = (exec: Exec, userId: string, id: string): Recipe | null =>
    hydrateRecipes(exec, userId, rowsFor(exec, userId, id))[0] ?? null;

  return {
    listActive(userId: string): Recipe[] {
      return all(db, userId).filter((r) => !r.isDeleted);
    },

    listAll(userId: string): Recipe[] {
      return all(db, userId);
    },

    get(userId: string, id: string): Recipe | null {
      return get(db, userId, id);
    },

    isNameTaken(userId: string, name: string, excludingId?: string): boolean {
      return all(db, userId).some((r) => !r.isDeleted && r.id !== excludingId && equalsIgnoreCase(r.name, name));
    },

    /** Every ingredient's food must be one of this user's foods (archived is allowed). */
    create(userId: string, input: RecipeInput): Recipe {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const id = clock.newId();
          const now = clock.now();
          tx.insert(t.recipe)
            .values({ userId, id, name: input.name, isDeleted: false, createdDate: now, updatedDate: now, cookedWeightGrams: input.cookedWeightGrams, servings: input.servings })
            .run();
          replaceIngredients(tx, userId, id, input.ingredients);
          return get(tx, userId, id)!;
        }),
      );
    },

    /** Replaces the name, the cooked weight, the servings and ALL ingredients (as the editor's save does). */
    update(userId: string, id: string, input: RecipeInput): Recipe | null {
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const result = tx
            .update(t.recipe)
            .set({ name: input.name, cookedWeightGrams: input.cookedWeightGrams, servings: input.servings, updatedDate: clock.now() })
            .where(and(eq(t.recipe.userId, userId), eq(t.recipe.id, id)))
            .run();
          if (result.changes === 0) return null;
          replaceIngredients(tx, userId, id, input.ingredients);
          return get(tx, userId, id);
        }),
      );
    },

    archive(userId: string, id: string): boolean {
      const result = db
        .update(t.recipe)
        .set({ isDeleted: true, updatedDate: clock.now() })
        .where(and(eq(t.recipe.userId, userId), eq(t.recipe.id, id)))
        .run();
      return result.changes > 0;
    },
  };
}
