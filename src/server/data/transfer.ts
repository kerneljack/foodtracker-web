// Export and import for ONE user (docs/adr/0007, docs/adr/0009). Port of android/.../DataTransferService.kt.
// Both methods take `userId` first: an export reads only that user's rows, and an import replaces
// only that user's rows. The user id is NEVER read from the file; the decoder copies a fixed set
// of keys and has no field for one.
import { asc, count, eq } from 'drizzle-orm';
import {
  CURRENT_SCHEMA_VERSION,
  portionUnitFromRaw,
  validateExport,
  type ExportScope,
  type FoodItemDto,
  type FoodTrackerExportDto,
  type MealEntryDto,
  type RecipeDto,
} from '../../domain/index.ts';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { ensureDefaultCategories } from './categories.ts';
import { translateConstraintErrors } from './errors.ts';
import { chunk, systemClock, type Clock, type Exec } from './executor.ts';
import { mergeIntoUser, type MergeResult } from './merge.ts';
import { hydrateEntries, hydrateRecipes, loadFoods, serializePortions, sortByName } from './mappers.ts';

/** Rows per multi-row INSERT: stays far below SQLite's bound-variable limit (12 columns at most). */
const INSERT_BATCH = 50;

function insertAll<T extends object>(rows: readonly T[], insert: (batch: T[]) => void): void {
  for (const batch of chunk(rows, INSERT_BATCH)) insert(batch);
}

export function transferData(db: Db, clock: Clock = systemClock) {
  const readFoods = (exec: Exec, userId: string) => sortByName([...loadFoods(exec, userId).values()]);
  const readRecipes = (exec: Exec, userId: string) =>
    sortByName(hydrateRecipes(exec, userId, exec.select().from(t.recipe).where(eq(t.recipe.userId, userId)).all()));

  return {
    /**
     * `full`: every category, every food and recipe INCLUDING archived ones (an entry can reference
     * an archived one), every entry. `foodDatabaseAndRecipes`: every category, the active foods and
     * recipes, no entries — plus every food an exported recipe uses, archived or not. An active
     * recipe can contain an archived food; leaving that food out would write a file that fails the
     * reference check on re-import (a real bug on iOS, and very likely still on Android).
     */
    exportData(userId: string, scope: ExportScope): FoodTrackerExportDto {
      return db.transaction((tx) => {
        const categories = tx
          .select()
          .from(t.mealCategory)
          .where(eq(t.mealCategory.userId, userId))
          .orderBy(asc(t.mealCategory.sortOrder), asc(t.mealCategory.createdDate), asc(t.mealCategory.id))
          .all();
        const allFoods = readFoods(tx, userId);
        const allRecipes = readRecipes(tx, userId);

        const recipes = scope === 'full' ? allRecipes : allRecipes.filter((r) => !r.isDeleted);
        const usedFoodIds = new Set(recipes.flatMap((r) => r.ingredients.map((i) => i.food.id)));
        const foods = scope === 'full' ? allFoods : allFoods.filter((f) => !f.isDeleted || usedFoodIds.has(f.id));
        const entries =
          scope === 'full'
            ? hydrateEntries(tx, userId, tx.select().from(t.mealEntry).where(eq(t.mealEntry.userId, userId)).orderBy(asc(t.mealEntry.date), asc(t.mealEntry.createdDate), asc(t.mealEntry.id)).all())
            : [];

        const foodDtos: FoodItemDto[] = foods.map((f) => ({
          id: f.id,
          name: f.name,
          carbsPer100g: f.carbsPer100g,
          fatPer100g: f.fatPer100g,
          proteinPer100g: f.proteinPer100g,
          fiberPer100g: f.fiberPer100g,
          isDeleted: f.isDeleted,
          createdDate: f.createdDate,
          updatedDate: f.updatedDate,
          nutrientFacts: f.nutrientFacts.map((n) => ({ id: n.id, name: n.name, value: n.value, unit: n.unit })),
          gramsPerCup: f.gramsPerCup,
          barcode: f.barcode,
          note: f.note,
          portions: f.portions.length > 0 ? f.portions.map((p) => ({ label: p.label, grams: p.grams })) : undefined, // no key at all for a food with none
        }));
        const recipeDtos: RecipeDto[] = recipes.map((r) => ({
          id: r.id,
          name: r.name,
          isDeleted: r.isDeleted,
          createdDate: r.createdDate,
          updatedDate: r.updatedDate,
          cookedWeightGrams: r.cookedWeightGrams,
          servings: r.servings,
          ingredients: r.ingredients.map((i) => ({
            id: i.id,
            foodID: i.food.id,
            portionGrams: i.portionGrams,
            enteredAmount: i.enteredAmount,
            enteredUnit: i.enteredUnit,
          })),
        }));
        const entryDtos: MealEntryDto[] = entries.map((e) => ({
          id: e.id,
          date: e.date,
          portionGrams: e.portionGrams,
          notes: e.notes,
          createdDate: e.createdDate,
          updatedDate: e.updatedDate,
          categoryID: e.category.id,
          foodID: e.food?.id ?? null,
          recipeID: e.recipe?.id ?? null,
          enteredAmount: e.enteredAmount,
          enteredUnit: e.enteredUnit,
          enteredServings: e.enteredServings,
        }));

        return {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          exportedAt: clock.now(),
          scope,
          mealCategories: categories.map((c) => ({ id: c.id, name: c.name, isCustom: c.isCustom, sortOrder: c.sortOrder, createdDate: c.createdDate })),
          foodItems: foodDtos,
          recipes: recipeDtos,
          mealEntries: entryDtos,
        };
      });
    },

    /** How much this user has of each kind (the active and archived foods and recipes together). */
    counts(userId: string): { categories: number; foods: number; recipes: number; entries: number } {
      const n = (table: typeof t.mealCategory | typeof t.foodItem | typeof t.recipe | typeof t.mealEntry) =>
        db.select({ n: count() }).from(table).where(eq(table.userId, userId)).get()?.n ?? 0;
      return { categories: n(t.mealCategory), foods: n(t.foodItem), recipes: n(t.recipe), entries: n(t.mealEntry) };
    },

    /**
     * The non-destructive import: adds what the file has that this user lacks and brings what they
     * already have in line with the file; deletes NOTHING (see merge.ts for how items are matched).
     * Validated first, one transaction, so a bad file or a failure leaves the data exactly as it was.
     */
    importMerge(userId: string, dto: FoodTrackerExportDto): MergeResult {
      validateExport(dto);
      return translateConstraintErrors(() => db.transaction((tx) => mergeIntoUser(tx, userId, dto, clock)));
    },

    /**
     * Destructive replace-all for ONE user, in one transaction. Every cross-reference in the file is
     * validated first (`DataTransferError` if not, before anything is deleted); any failure after
     * that rolls the whole transaction back, so the user's data is either the old data or the new,
     * never a mixture. Rows of other users are never touched: every DELETE is filtered by `userId`
     * and every INSERT writes `userId`. Source ids are preserved.
     *
     * Delete order as in Android (docs/adr/0006): entries first (their category reference blocks a
     * category delete), then ingredients, recipes, facts, foods, then categories.
     *
     * One deliberate addition over Android: a file with NO categories would leave the Diary with
     * nowhere to put an entry and nothing re-seeds, so the four defaults are created in that case.
     */
    importReplace(userId: string, dto: FoodTrackerExportDto): void {
      validateExport(dto);
      translateConstraintErrors(() =>
        db.transaction((tx) => {
          tx.delete(t.mealEntry).where(eq(t.mealEntry.userId, userId)).run();
          tx.delete(t.recipeIngredient).where(eq(t.recipeIngredient.userId, userId)).run();
          tx.delete(t.recipe).where(eq(t.recipe.userId, userId)).run();
          tx.delete(t.nutrientFact).where(eq(t.nutrientFact.userId, userId)).run();
          tx.delete(t.foodItem).where(eq(t.foodItem.userId, userId)).run();
          tx.delete(t.mealCategory).where(eq(t.mealCategory.userId, userId)).run();

          insertAll(dto.mealCategories, (batch) =>
            tx.insert(t.mealCategory).values(batch.map((c) => ({ userId, id: c.id, name: c.name, isCustom: c.isCustom, sortOrder: c.sortOrder, createdDate: c.createdDate }))).run(),
          );
          insertAll(dto.foodItems, (batch) =>
            tx
              .insert(t.foodItem)
              .values(
                batch.map((f) => ({
                  userId,
                  id: f.id,
                  name: f.name,
                  carbsPer100g: f.carbsPer100g,
                  fatPer100g: f.fatPer100g,
                  proteinPer100g: f.proteinPer100g,
                  fiberPer100g: f.fiberPer100g,
                  isDeleted: f.isDeleted,
                  gramsPerCup: f.gramsPerCup ?? 0,
                  barcode: f.barcode ?? null,
                  note: f.note ?? null,
                  portions: serializePortions(f.portions),
                  createdDate: f.createdDate,
                  updatedDate: f.updatedDate,
                })),
              )
              .run(),
          );
          insertAll(
            dto.foodItems.flatMap((f) => f.nutrientFacts.map((n) => ({ foodId: f.id, ...n }))),
            (batch) => tx.insert(t.nutrientFact).values(batch.map((n) => ({ userId, id: n.id, foodId: n.foodId, name: n.name, value: n.value, unit: n.unit }))).run(),
          );
          insertAll(dto.recipes, (batch) =>
            tx
              .insert(t.recipe)
              .values(batch.map((r) => ({ userId, id: r.id, name: r.name, isDeleted: r.isDeleted, createdDate: r.createdDate, updatedDate: r.updatedDate, cookedWeightGrams: r.cookedWeightGrams ?? null, servings: r.servings ?? null })))
              .run(),
          );
          insertAll(
            dto.recipes.flatMap((r) => r.ingredients.map((i) => ({ recipeId: r.id, ...i }))),
            (batch) =>
              tx
                .insert(t.recipeIngredient)
                .values(
                  batch.map((i) => ({
                    userId,
                    id: i.id,
                    recipeId: i.recipeId,
                    foodId: i.foodID,
                    portionGrams: i.portionGrams,
                    enteredAmount: i.enteredAmount ?? 0,
                    enteredUnit: portionUnitFromRaw(i.enteredUnit),
                  })),
                )
                .run(),
          );
          insertAll(dto.mealEntries, (batch) =>
            tx
              .insert(t.mealEntry)
              .values(
                batch.map((e) => ({
                  userId,
                  id: e.id,
                  date: e.date,
                  portionGrams: e.portionGrams,
                  enteredAmount: e.enteredAmount ?? 0,
                  enteredUnit: portionUnitFromRaw(e.enteredUnit),
                  enteredServings: e.enteredServings ?? null,
                  notes: e.notes ?? null,
                  createdDate: e.createdDate,
                  updatedDate: e.updatedDate,
                  categoryId: e.categoryID,
                  foodId: e.foodID ?? null,
                  recipeId: e.recipeID ?? null,
                })),
              )
              .run(),
          );

          if (dto.mealCategories.length === 0) ensureDefaultCategories(tx, userId, clock);
        }),
      );
    },
  };
}
