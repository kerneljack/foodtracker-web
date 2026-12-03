// "Add the file's data to mine": the non-destructive import. Nothing is ever deleted; what the file
// contains is added, and anything that already exists is brought in line with the file ("the import
// wins" - it is assumed to be the later edit). Runs inside the caller's transaction, for ONE user.
//
// Which existing item does a file item correspond to?
//   1. the item with the same id (the file came from this data, or from a copy of it);
//   2. otherwise, for categories and ACTIVE foods and recipes, the existing item with the same name
//      ignoring case. The apps forbid two active foods (or recipes, or categories) with one name, so
//      the name is the item's identity to the person; and each device creates its own "Breakfast",
//      "Lunch", ... with ids of its own, which by id alone would be doubled on the first merge.
//   An archived food or recipe in the file matches by id only (an archived name is free to reuse).
// A matched item takes the file's values (a food: its macros, name, archived flag and ALL of its
// nutrient facts; a recipe: its name and ALL of its ingredients; an entry: every field). References
// in the file (a recipe's ingredient food, an entry's category, food or recipe) are redirected to the
// matched item's id, so nothing ends up pointing at a copy.
import { and, eq } from 'drizzle-orm';
import { lowerKey, portionUnitFromRaw, type FoodTrackerExportDto } from '../../domain/index.ts';
import * as t from '../schema.ts';
import { chunk, type Clock, type Exec } from './executor.ts';
import { serializePortions } from './mappers.ts';

export interface MergeCount {
  /** In the file but not here: created. */
  added: number;
  /** In the file and already here (same id, or same name): brought in line with the file. */
  matched: number;
  /** Of `matched`, those found by name rather than by id (categories, foods, recipes only). */
  matchedByName: number;
}

export interface MergeResult {
  categories: MergeCount;
  foods: MergeCount;
  recipes: MergeCount;
  entries: MergeCount;
}

const BATCH = 50;
const fresh = (): MergeCount => ({ added: 0, matched: 0, matchedByName: 0 });

export function mergeIntoUser(tx: Exec, userId: string, dto: FoodTrackerExportDto, clock: Clock): MergeResult {
  const result: MergeResult = { categories: fresh(), foods: fresh(), recipes: fresh(), entries: fresh() };

  // ---- categories ----------------------------------------------------------------------------------
  const categories = tx.select().from(t.mealCategory).where(eq(t.mealCategory.userId, userId)).all();
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const categoryByName = new Map<string, string>();
  for (const c of [...categories].sort((a, b) => a.sortOrder - b.sortOrder || a.createdDate - b.createdDate)) {
    if (!categoryByName.has(lowerKey(c.name))) categoryByName.set(lowerKey(c.name), c.id);
  }
  let nextSort = categories.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;
  const categoryMap = new Map<string, string>(); // file id -> id here

  for (const c of dto.mealCategories) {
    const sameId = categoryById.get(c.id);
    if (sameId) {
      tx.update(t.mealCategory)
        // The name and kind come from the file; the POSITION stays ours (another device's numbering means nothing here).
        .set({ name: c.name, isCustom: c.isCustom })
        .where(and(eq(t.mealCategory.userId, userId), eq(t.mealCategory.id, c.id)))
        .run();
      categoryMap.set(c.id, c.id);
      result.categories.matched++;
      continue;
    }
    const sameName = categoryByName.get(lowerKey(c.name));
    if (sameName) {
      // The same category under another device's id: keep ours as it is.
      categoryMap.set(c.id, sameName);
      result.categories.matched++;
      result.categories.matchedByName++;
      continue;
    }
    // New: placed after the existing ones (the file's own numbers would interleave with ours).
    tx.insert(t.mealCategory).values({ userId, id: c.id, name: c.name, isCustom: c.isCustom, sortOrder: nextSort++, createdDate: c.createdDate }).run();
    categoryById.set(c.id, { userId, id: c.id, name: c.name, isCustom: c.isCustom, sortOrder: nextSort - 1, createdDate: c.createdDate });
    categoryByName.set(lowerKey(c.name), c.id);
    categoryMap.set(c.id, c.id);
    result.categories.added++;
  }

  // ---- foods and their nutrient facts -----------------------------------------------------------------
  const foods = tx.select().from(t.foodItem).where(eq(t.foodItem.userId, userId)).all();
  const foodById = new Map(foods.map((f) => [f.id, f]));
  const activeFoodByName = new Map<string, string>();
  for (const f of foods) if (!f.isDeleted && !activeFoodByName.has(lowerKey(f.name))) activeFoodByName.set(lowerKey(f.name), f.id);
  const factIds = new Set<string>(); // every fact id in use here
  const factsOfFood = new Map<string, string[]>();
  for (const r of tx.select({ id: t.nutrientFact.id, foodId: t.nutrientFact.foodId }).from(t.nutrientFact).where(eq(t.nutrientFact.userId, userId)).all()) {
    factIds.add(r.id);
    factsOfFood.set(r.foodId, [...(factsOfFood.get(r.foodId) ?? []), r.id]);
  }
  const foodMap = new Map<string, string>();

  for (const f of dto.foodItems) {
    const sameId = foodById.get(f.id);
    const sameNameId = !sameId && !f.isDeleted ? activeFoodByName.get(lowerKey(f.name)) : undefined;
    const existing = sameId ?? (sameNameId ? foodById.get(sameNameId) : undefined);
    let targetId: string;
    if (existing) {
      targetId = existing.id;
      if (activeFoodByName.get(lowerKey(existing.name)) === existing.id) activeFoodByName.delete(lowerKey(existing.name));
      tx.update(t.foodItem)
        .set({
          name: f.name,
          carbsPer100g: f.carbsPer100g,
          fatPer100g: f.fatPer100g,
          proteinPer100g: f.proteinPer100g,
          fiberPer100g: f.fiberPer100g,
          isDeleted: f.isDeleted,
          // the file may not carry a cup size at all (older exports): then ours stays
          gramsPerCup: f.gramsPerCup ?? existing.gramsPerCup,
          barcode: f.barcode ?? existing.barcode, // a barcode in the file wins; a file without one does not erase this account's
          note: f.note ?? existing.note, // the same for the memo and the typical weights
          portions: f.portions ? serializePortions(f.portions) : existing.portions,
          updatedDate: f.updatedDate,
        })
        .where(and(eq(t.foodItem.userId, userId), eq(t.foodItem.id, targetId)))
        .run();
      result.foods.matched++;
      if (!sameId) result.foods.matchedByName++;
    } else {
      targetId = f.id;
      tx.insert(t.foodItem)
        .values({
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
        })
        .run();
      foodById.set(f.id, { userId, id: f.id, name: f.name, carbsPer100g: f.carbsPer100g, fatPer100g: f.fatPer100g, proteinPer100g: f.proteinPer100g, fiberPer100g: f.fiberPer100g, isDeleted: f.isDeleted, gramsPerCup: f.gramsPerCup ?? 0, barcode: f.barcode ?? null, note: f.note ?? null, portions: serializePortions(f.portions), createdDate: f.createdDate, updatedDate: f.updatedDate });
      result.foods.added++;
    }
    foodById.set(targetId, { ...foodById.get(targetId)!, name: f.name, isDeleted: f.isDeleted });
    if (!f.isDeleted && !activeFoodByName.has(lowerKey(f.name))) activeFoodByName.set(lowerKey(f.name), targetId);
    foodMap.set(f.id, targetId);

    // The food's facts become exactly the file's. A fact id that is in use by a DIFFERENT food stays
    // theirs; this one gets a new id.
    tx.delete(t.nutrientFact).where(and(eq(t.nutrientFact.userId, userId), eq(t.nutrientFact.foodId, targetId))).run();
    for (const id of factsOfFood.get(targetId) ?? []) factIds.delete(id);
    const facts = f.nutrientFacts.map((n) => {
      const id = factIds.has(n.id) ? clock.newId() : n.id;
      factIds.add(id);
      return { userId, id, foodId: targetId, name: n.name, value: n.value, unit: n.unit };
    });
    factsOfFood.set(targetId, facts.map((x) => x.id));
    for (const batch of chunk(facts, BATCH)) tx.insert(t.nutrientFact).values(batch).run();
  }

  // ---- recipes and their ingredients ------------------------------------------------------------------
  const recipes = tx.select().from(t.recipe).where(eq(t.recipe.userId, userId)).all();
  const recipeById = new Map(recipes.map((r) => [r.id, r]));
  const activeRecipeByName = new Map<string, string>();
  for (const r of recipes) if (!r.isDeleted && !activeRecipeByName.has(lowerKey(r.name))) activeRecipeByName.set(lowerKey(r.name), r.id);
  const ingredientIds = new Set<string>();
  const ingredientsOfRecipe = new Map<string, string[]>();
  for (const r of tx.select({ id: t.recipeIngredient.id, recipeId: t.recipeIngredient.recipeId }).from(t.recipeIngredient).where(eq(t.recipeIngredient.userId, userId)).all()) {
    ingredientIds.add(r.id);
    ingredientsOfRecipe.set(r.recipeId, [...(ingredientsOfRecipe.get(r.recipeId) ?? []), r.id]);
  }
  const recipeMap = new Map<string, string>();

  for (const r of dto.recipes) {
    const sameId = recipeById.get(r.id);
    const sameNameId = !sameId && !r.isDeleted ? activeRecipeByName.get(lowerKey(r.name)) : undefined;
    const existing = sameId ?? (sameNameId ? recipeById.get(sameNameId) : undefined);
    let targetId: string;
    if (existing) {
      targetId = existing.id;
      if (activeRecipeByName.get(lowerKey(existing.name)) === existing.id) activeRecipeByName.delete(lowerKey(existing.name));
      // A value in the file wins; a recipe the file has no cooked weight (or servings) for keeps this account's own: a missing value means
      // "the file does not know", not "erase it" (an old export must not undo a weight that was already set).
      tx.update(t.recipe)
        .set({
          name: r.name,
          isDeleted: r.isDeleted,
          updatedDate: r.updatedDate,
          ...(r.cookedWeightGrams != null ? { cookedWeightGrams: r.cookedWeightGrams } : {}),
          ...(r.servings != null ? { servings: r.servings } : {}),
        })
        .where(and(eq(t.recipe.userId, userId), eq(t.recipe.id, targetId)))
        .run();
      result.recipes.matched++;
      if (!sameId) result.recipes.matchedByName++;
    } else {
      targetId = r.id;
      const fresh = { userId, id: r.id, name: r.name, isDeleted: r.isDeleted, createdDate: r.createdDate, updatedDate: r.updatedDate, cookedWeightGrams: r.cookedWeightGrams ?? null, servings: r.servings ?? null };
      tx.insert(t.recipe).values(fresh).run();
      recipeById.set(r.id, fresh);
      result.recipes.added++;
    }
    recipeById.set(targetId, { ...recipeById.get(targetId)!, name: r.name, isDeleted: r.isDeleted });
    if (!r.isDeleted && !activeRecipeByName.has(lowerKey(r.name))) activeRecipeByName.set(lowerKey(r.name), targetId);
    recipeMap.set(r.id, targetId);

    tx.delete(t.recipeIngredient).where(and(eq(t.recipeIngredient.userId, userId), eq(t.recipeIngredient.recipeId, targetId))).run();
    for (const id of ingredientsOfRecipe.get(targetId) ?? []) ingredientIds.delete(id);
    const ingredients = r.ingredients.map((i) => {
      const foodId = foodMap.get(i.foodID);
      if (!foodId) throw new Error(`Data integrity: ingredient ${i.id} references a food that was not merged.`); // validateExport rules this out
      const id = ingredientIds.has(i.id) ? clock.newId() : i.id;
      ingredientIds.add(id);
      return { userId, id, recipeId: targetId, foodId, portionGrams: i.portionGrams, enteredAmount: i.enteredAmount ?? 0, enteredUnit: portionUnitFromRaw(i.enteredUnit) };
    });
    for (const batch of chunk(ingredients, BATCH)) tx.insert(t.recipeIngredient).values(batch).run();
    ingredientsOfRecipe.set(targetId, ingredients.map((x) => x.id));
  }

  // ---- diary entries ---------------------------------------------------------------------------------
  const entryIds = new Set(tx.select({ id: t.mealEntry.id }).from(t.mealEntry).where(eq(t.mealEntry.userId, userId)).all().map((e) => e.id));
  const toInsert: (typeof t.mealEntry.$inferInsert)[] = [];

  for (const e of dto.mealEntries) {
    const categoryId = categoryMap.get(e.categoryID);
    const foodId = e.foodID ? foodMap.get(e.foodID) : null;
    const recipeId = e.recipeID ? recipeMap.get(e.recipeID) : null;
    if (!categoryId || (e.foodID && !foodId) || (e.recipeID && !recipeId)) throw new Error(`Data integrity: entry ${e.id} references something that was not merged.`); // validateExport rules this out
    const fields = {
      date: e.date,
      portionGrams: e.portionGrams,
      enteredAmount: e.enteredAmount ?? 0,
      enteredUnit: portionUnitFromRaw(e.enteredUnit),
      enteredServings: e.enteredServings ?? null,
      notes: e.notes ?? null,
      updatedDate: e.updatedDate,
      categoryId,
      foodId: foodId ?? null,
      recipeId: recipeId ?? null,
    };
    if (entryIds.has(e.id)) {
      tx.update(t.mealEntry).set(fields).where(and(eq(t.mealEntry.userId, userId), eq(t.mealEntry.id, e.id))).run();
      result.entries.matched++;
    } else {
      toInsert.push({ userId, id: e.id, createdDate: e.createdDate, ...fields });
      entryIds.add(e.id);
      result.entries.added++;
    }
  }
  for (const batch of chunk(toInsert, BATCH)) tx.insert(t.mealEntry).values(batch).run();

  return result;
}
