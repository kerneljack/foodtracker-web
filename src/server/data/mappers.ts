// Database rows -> domain types (src/domain). Hydrating helpers load related rows in batches,
// always scoped by user_id.
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  compareByLowerKey,
  portionUnitFromRaw,
  type FoodItem,
  type FoodPortion,
  type MealCategory,
  type MealEntry,
  type NutrientFact,
  type Recipe,
  type RecipeIngredient,
} from '../../domain/index.ts';
import * as t from '../schema.ts';
import { chunk, type Exec } from './executor.ts';

export type CategoryRow = typeof t.mealCategory.$inferSelect;
export type FoodRow = typeof t.foodItem.$inferSelect;
export type FactRow = typeof t.nutrientFact.$inferSelect;
export type RecipeRow = typeof t.recipe.$inferSelect;
export type IngredientRow = typeof t.recipeIngredient.$inferSelect;
export type EntryRow = typeof t.mealEntry.$inferSelect;

export function toCategory(r: CategoryRow): MealCategory {
  return { id: r.id, name: r.name, isCustom: r.isCustom, sortOrder: r.sortOrder, createdDate: r.createdDate };
}

function toFact(r: FactRow): NutrientFact {
  return { id: r.id, name: r.name, value: r.value, unit: r.unit };
}

export function toFood(r: FoodRow, facts: readonly FactRow[]): FoodItem {
  return {
    id: r.id,
    name: r.name,
    carbsPer100g: r.carbsPer100g,
    fatPer100g: r.fatPer100g,
    proteinPer100g: r.proteinPer100g,
    fiberPer100g: r.fiberPer100g,
    isDeleted: r.isDeleted,
    gramsPerCup: r.gramsPerCup,
    barcode: r.barcode,
    note: r.note,
    portions: parsePortions(r.portions),
    createdDate: r.createdDate,
    updatedDate: r.updatedDate,
    nutrientFacts: facts.map(toFact),
  };
}

const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
  compareByLowerKey(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function sortByName<T extends { name: string; id: string }>(items: T[]): T[] {
  return items.sort(byName);
}

/** Loads foods (archived included) with their facts. `ids` undefined means every food of the user. */
export function loadFoods(exec: Exec, userId: string, ids?: readonly string[]): Map<string, FoodItem> {
  let foodRows: FoodRow[];
  let factRows: FactRow[];
  if (ids === undefined) {
    foodRows = exec.select().from(t.foodItem).where(eq(t.foodItem.userId, userId)).all();
    factRows = exec.select().from(t.nutrientFact).where(eq(t.nutrientFact.userId, userId)).all();
  } else {
    const unique = [...new Set(ids)];
    foodRows = chunk(unique).flatMap((slice) =>
      exec.select().from(t.foodItem).where(and(eq(t.foodItem.userId, userId), inArray(t.foodItem.id, slice))).all(),
    );
    factRows = chunk(unique).flatMap((slice) =>
      exec.select().from(t.nutrientFact).where(and(eq(t.nutrientFact.userId, userId), inArray(t.nutrientFact.foodId, slice))).all(),
    );
  }
  const factsByFood = new Map<string, FactRow[]>();
  for (const fact of factRows) {
    const list = factsByFood.get(fact.foodId) ?? [];
    list.push(fact);
    factsByFood.set(fact.foodId, list);
  }
  return new Map(foodRows.map((row) => [row.id, toFood(row, factsByFood.get(row.id) ?? [])]));
}

/** Builds full Recipe objects (ingredients -> foods -> facts, archived foods included). */
export function hydrateRecipes(exec: Exec, userId: string, rows: readonly RecipeRow[]): Recipe[] {
  if (rows.length === 0) return [];
  const recipeIds = rows.map((r) => r.id);
  const ingredientRows = chunk(recipeIds).flatMap((slice) =>
    exec
      .select()
      .from(t.recipeIngredient)
      .where(and(eq(t.recipeIngredient.userId, userId), inArray(t.recipeIngredient.recipeId, slice)))
      .orderBy(sql`rowid`)
      .all(),
  );
  const foods = loadFoods(exec, userId, ingredientRows.map((i) => i.foodId));
  const byRecipe = new Map<string, RecipeIngredient[]>();
  for (const row of ingredientRows) {
    const food = foods.get(row.foodId);
    if (!food) throw new Error(`Data integrity: ingredient ${row.id} references a missing food.`);
    const list = byRecipe.get(row.recipeId) ?? [];
    list.push({
      id: row.id,
      food,
      portionGrams: row.portionGrams,
      enteredAmount: row.enteredAmount,
      enteredUnit: portionUnitFromRaw(row.enteredUnit),
    });
    byRecipe.set(row.recipeId, list);
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    isDeleted: r.isDeleted,
    createdDate: r.createdDate,
    updatedDate: r.updatedDate,
    ingredients: byRecipe.get(r.id) ?? [],
    cookedWeightGrams: r.cookedWeightGrams,
    servings: r.servings,
  }));
}

/** Builds full MealEntry objects (category, and the food or recipe, each fully hydrated). */
export function hydrateEntries(exec: Exec, userId: string, rows: readonly EntryRow[]): MealEntry[] {
  if (rows.length === 0) return [];
  const categories = new Map(
    exec.select().from(t.mealCategory).where(eq(t.mealCategory.userId, userId)).all().map((r) => [r.id, toCategory(r)]),
  );
  const foodIds = rows.flatMap((r) => (r.foodId ? [r.foodId] : []));
  const recipeIds = [...new Set(rows.flatMap((r) => (r.recipeId ? [r.recipeId] : [])))];
  const foods = loadFoods(exec, userId, foodIds);
  const recipeRows = chunk(recipeIds).flatMap((slice) =>
    exec.select().from(t.recipe).where(and(eq(t.recipe.userId, userId), inArray(t.recipe.id, slice))).all(),
  );
  const recipes = new Map(hydrateRecipes(exec, userId, recipeRows).map((r) => [r.id, r]));

  return rows.map((r) => {
    const category = categories.get(r.categoryId);
    if (!category) throw new Error(`Data integrity: entry ${r.id} references a missing category.`);
    const food = r.foodId ? (foods.get(r.foodId) ?? null) : null;
    const recipe = r.recipeId ? (recipes.get(r.recipeId) ?? null) : null;
    if ((r.foodId && !food) || (r.recipeId && !recipe)) {
      throw new Error(`Data integrity: entry ${r.id} references a missing food or recipe.`);
    }
    return {
      id: r.id,
      date: r.date,
      portionGrams: r.portionGrams,
      enteredAmount: r.enteredAmount,
      enteredUnit: portionUnitFromRaw(r.enteredUnit),
      enteredServings: r.enteredServings,
      notes: r.notes,
      createdDate: r.createdDate,
      updatedDate: r.updatedDate,
      category,
      food,
      recipe,
    };
  });
}

/** Typical weights as stored (JSON text) -> a list; anything unreadable is an empty list rather than an error on every food page. */
export function parsePortions(json: string | null): FoodPortion[] {
  if (json === null) return [];
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.flatMap((p: unknown) => {
      const o = p as { label?: unknown; grams?: unknown };
      return typeof o?.label === 'string' && typeof o.grams === 'number' ? [{ label: o.label, grams: o.grams }] : [];
    });
  } catch {
    return [];
  }
}

/** A list of typical weights as stored: null for none. */
export function serializePortions(portions: readonly FoodPortion[] | null | undefined): string | null {
  return portions && portions.length > 0 ? JSON.stringify(portions.map((p) => ({ label: p.label, grams: p.grams }))) : null;
}
