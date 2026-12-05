// The most important tests in the data layer: one user must never be able to read, change,
// delete or reference another user's data through ANY method. Also self-enforcing — it fails if a
// method is added to the data layer without a probe here, or doesn't take `userId` first.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataError, type DataAccess } from '../../src/server/data/index.ts';
import { createTestDatabase, macros, newUser, T0, type TestDatabase } from './helpers.ts';

const NAMESPACES = ['categories', 'foods', 'recipes', 'entries', 'transfer'] as const;
type Namespace = (typeof NAMESPACES)[number];

let td: TestDatabase;
beforeEach(() => {
  td = createTestDatabase();
});
afterEach(() => td.cleanup());

const methodNames = (data: DataAccess, ns: Namespace): string[] =>
  Object.entries(data[ns]).filter(([, v]) => typeof v === 'function').map(([k]) => k);

/** Name of a function's first parameter, read from its source (works for methods and arrows). */
function firstParam(fn: unknown): string | undefined {
  return /^\s*(?:async\s*)?(?:function\s*)?[\w$]*\s*\(\s*([\w$]+)/.exec(String(fn))?.[1];
}

/** User A's data, fully populated; user B is the attacker. */
function buildWorld(data: DataAccess, aId: string) {
  const category = data.categories.create(aId, { name: 'A-Snacks' });
  const food = data.foods.create(aId, { name: 'A-Oats', ...macros(66, 7, 17, 10), nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] });
  const recipe = data.recipes.create(aId, { name: 'A-Bowl', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: food.id, portionGrams: 100 }] });
  const entry = data.entries.create(aId, { date: T0, portionGrams: 50, notes: 'secret', categoryId: category.id, foodId: food.id });
  return { category, food, recipe, entry };
}
type World = ReturnType<typeof buildWorld>;

const snapshot = (data: DataAccess, id: string) => ({
  categories: data.categories.list(id),
  foods: data.foods.listAll(id),
  recipes: data.recipes.listAll(id),
  entries: data.entries.listAll(id),
});

const rejectsWith = (kind: string, fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DataError);
    expect((error as DataError).kind).toBe(kind);
    return;
  }
  throw new Error(`expected a DataError of kind ${kind}`);
};

/** What user B (the attacker) tries against user A's data, for every method. */
const probes: Record<string, (data: DataAccess, b: string, a: World) => void> = {
  'categories.list': (d, b, a) => expect(d.categories.list(b).map((c) => c.id)).not.toContain(a.category.id),
  'categories.get': (d, b, a) => expect(d.categories.get(b, a.category.id)).toBeNull(),
  'categories.isNameTaken': (d, b, a) => expect(d.categories.isNameTaken(b, a.category.name)).toBe(false),
  'categories.create': (d, b) => expect(d.categories.create(b, { name: 'B-new' }).name).toBe('B-new'),
  'categories.update': (d, b, a) => expect(d.categories.update(b, a.category.id, { name: 'pwned', sortOrder: 99 })).toBeNull(),
  'categories.delete': (d, b, a) => expect(d.categories.delete(b, a.category.id)).toBe('not-found'),
  'categories.ensureDefaults': (d, b) => d.categories.ensureDefaults(b),

  'foods.listActive': (d, b, a) => expect(d.foods.listActive(b).map((f) => f.id)).not.toContain(a.food.id),
  'foods.listAll': (d, b, a) => expect(d.foods.listAll(b).map((f) => f.id)).not.toContain(a.food.id),
  'foods.get': (d, b, a) => expect(d.foods.get(b, a.food.id)).toBeNull(),
  'foods.isNameTaken': (d, b, a) => expect(d.foods.isNameTaken(b, a.food.name)).toBe(false),
  'foods.create': (d, b) => expect(d.foods.create(b, { name: 'B-food', ...macros(), nutrientFacts: [] }).name).toBe('B-food'),
  'foods.update': (d, b, a) => expect(d.foods.update(b, a.food.id, { name: 'pwned', ...macros(), nutrientFacts: [{ name: 'x', value: 1, unit: 'g' }] })).toBeNull(),
  'foods.archive': (d, b, a) => expect(d.foods.archive(b, a.food.id)).toBe(false),

  'recipes.listActive': (d, b, a) => expect(d.recipes.listActive(b).map((r) => r.id)).not.toContain(a.recipe.id),
  'recipes.listAll': (d, b, a) => expect(d.recipes.listAll(b).map((r) => r.id)).not.toContain(a.recipe.id),
  'recipes.get': (d, b, a) => expect(d.recipes.get(b, a.recipe.id)).toBeNull(),
  'recipes.isNameTaken': (d, b, a) => expect(d.recipes.isNameTaken(b, a.recipe.name)).toBe(false),
  'recipes.create': (d, b, a) => {
    expect(d.recipes.create(b, { name: 'B-recipe', cookedWeightGrams: 100, servings: null, ingredients: [] }).name).toBe('B-recipe');
    rejectsWith('invalid-reference', () => d.recipes.create(b, { name: 'steals', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: a.food.id, portionGrams: 1 }] }));
  },
  'recipes.update': (d, b, a) => expect(d.recipes.update(b, a.recipe.id, { name: 'pwned', cookedWeightGrams: 100, servings: null, ingredients: [] })).toBeNull(),
  'recipes.archive': (d, b, a) => expect(d.recipes.archive(b, a.recipe.id)).toBe(false),

  'entries.listBetween': (d, b) => expect(d.entries.listBetween(b, 0, 4_000_000_000_000)).toEqual([]),
  'entries.listAll': (d, b) => expect(d.entries.listAll(b)).toEqual([]),
  'entries.get': (d, b, a) => expect(d.entries.get(b, a.entry.id)).toBeNull(),
  'entries.create': (d, b, a) => {
    const bCategory = d.categories.list(b)[0]!;
    rejectsWith('invalid-reference', () => d.entries.create(b, { date: T0, portionGrams: 1, categoryId: a.category.id, foodId: a.food.id }));
    rejectsWith('invalid-reference', () => d.entries.create(b, { date: T0, portionGrams: 1, categoryId: bCategory.id, foodId: a.food.id }));
    rejectsWith('invalid-reference', () => d.entries.create(b, { date: T0, portionGrams: 1, categoryId: bCategory.id, recipeId: a.recipe.id }));
  },
  'entries.update': (d, b, a) => {
    const bCategory = d.categories.list(b)[0]!;
    const bFood = d.foods.create(b, { name: 'B-for-entry', ...macros(), nutrientFacts: [] });
    expect(d.entries.update(b, a.entry.id, { date: T0 + 1, portionGrams: 999, categoryId: bCategory.id, foodId: bFood.id })).toBeNull();
  },
  'entries.delete': (d, b, a) => expect(d.entries.delete(b, a.entry.id)).toBe(false),
  'entries.findMostRecentByName': (d, b) => {
    // A's food is called "A-Oats": B must not find A's entry through it, by any spelling.
    expect(d.entries.findMostRecentByName(b, 'oats')).toBeNull();
    expect(d.entries.findMostRecentByName(b, 'A-')).toBeNull();
    expect(d.entries.findMostRecentByName(b, '')).toBeNull();
  },
  'entries.copyBetween': (d, b, a) => {
    const bCategory = d.categories.list(b)[0]!;
    const window = { fromMs: 0, toMs: 4_000_000_000_000, targetDayStartMs: T0 };
    // A's entry sits in A's category within the window: B naming A's category as the SOURCE copies nothing ...
    expect(d.entries.copyBetween(b, { ...window, sourceCategoryId: a.category.id, targetCategoryId: bCategory.id })).toEqual([]);
    // ... and naming it as the TARGET is refused.
    rejectsWith('invalid-reference', () => d.entries.copyBetween(b, { ...window, sourceCategoryId: bCategory.id, targetCategoryId: a.category.id }));
  },

  'transfer.exportData': (d, b, a) => {
    for (const scope of ['full', 'foodDatabaseAndRecipes'] as const) {
      const out = d.transfer.exportData(b, scope);
      expect(JSON.stringify(out)).not.toContain(a.food.id);
      expect(JSON.stringify(out)).not.toContain('A-');
      expect(out.mealEntries).toEqual([]);
    }
  },
  'transfer.counts': (d, b) =>
    // exactly what B holds (earlier probes gave B some rows), and none of A's entry
    expect(d.transfer.counts(b)).toEqual({ categories: d.categories.list(b).length, foods: d.foods.listAll(b).length, recipes: d.recipes.listAll(b).length, entries: 0 }),
  'transfer.importMerge': (d, b, a) => {
    // B merges a file that REUSES A's ids and names: B gets rows of their own, A is untouched.
    const empty = d.transfer.exportData(b, 'full');
    const result = d.transfer.importMerge(b, {
      ...empty,
      mealCategories: [{ id: a.category.id, name: 'B-merged-cat', isCustom: true, sortOrder: 0, createdDate: T0 }],
      foodItems: [{ id: a.food.id, name: 'B-merged-food', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, isDeleted: false, createdDate: T0, updatedDate: T0, nutrientFacts: [] }],
    });
    expect(result.foods).toMatchObject({ added: 1, matched: 0 });
    expect(d.foods.get(b, a.food.id)?.name).toBe('B-merged-food');
  },
  'transfer.importReplace': (d, b, a) => {
    // B imports a file that REUSES A's ids: B ends up with their own copies, and A is untouched.
    const empty = d.transfer.exportData(b, 'full');
    d.transfer.importReplace(b, {
      ...empty,
      mealCategories: [{ id: a.category.id, name: 'B-cat', isCustom: true, sortOrder: 0, createdDate: T0 }],
      foodItems: [{ id: a.food.id, name: 'B-food', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, isDeleted: false, createdDate: T0, updatedDate: T0, nutrientFacts: [] }],
    });
    expect(d.foods.get(b, a.food.id)?.name).toBe('B-food');
  },
};

/**
 * Two users holding rows with IDENTICAL ids but their own content — what happens when both import
 * the same export (imports preserve ids, ADR 0003/0007). Raw SQL, because the app never lets two
 * users choose ids; the point is that the database and the data layer cope when it happens.
 */
function buildCollidingWorld(td: TestDatabase) {
  const a = newUser(td, 'alice');
  const b = newUser(td, 'bob');
  const ids = {
    category: crypto.randomUUID(), food: crypto.randomUUID(), fact: crypto.randomUUID(),
    recipe: crypto.randomUUID(), ingredient: crypto.randomUUID(), entryFood: crypto.randomUUID(), entryRecipe: crypto.randomUUID(),
  };
  const db = td.sqlite;
  for (const u of [a, b]) {
    const who = u.username;
    db.prepare('INSERT INTO meal_category (user_id, id, name, is_custom, sort_order, created_date) VALUES (?,?,?,?,?,?)').run(u.id, ids.category, `${who}-category`, 1, 9, T0);
    db.prepare('INSERT INTO food_item (user_id, id, name, carbs_per_100g, created_date, updated_date) VALUES (?,?,?,?,?,?)').run(u.id, ids.food, `${who}-food`, who === 'alice' ? 11 : 22, T0, T0);
    db.prepare('INSERT INTO nutrient_fact (user_id, id, food_id, name, value, unit) VALUES (?,?,?,?,?,?)').run(u.id, ids.fact, ids.food, `${who}-fact`, 5, 'mg');
    db.prepare('INSERT INTO recipe (user_id, id, name, created_date, updated_date) VALUES (?,?,?,?,?)').run(u.id, ids.recipe, `${who}-recipe`, T0, T0);
    db.prepare('INSERT INTO recipe_ingredient (user_id, id, recipe_id, food_id, portion_grams) VALUES (?,?,?,?,?)').run(u.id, ids.ingredient, ids.recipe, ids.food, who === 'alice' ? 100 : 200);
    db.prepare('INSERT INTO meal_entry (user_id, id, date, portion_grams, created_date, updated_date, category_id, food_id) VALUES (?,?,?,?,?,?,?,?)').run(u.id, ids.entryFood, T0, 1, T0, T0, ids.category, ids.food);
    db.prepare('INSERT INTO meal_entry (user_id, id, date, portion_grams, created_date, updated_date, category_id, recipe_id) VALUES (?,?,?,?,?,?,?,?)').run(u.id, ids.entryRecipe, T0 + 1, 1, T0 + 1, T0 + 1, ids.category, ids.recipe);
  }
  return { a, b, ids };
}

describe('data-layer isolation between users', () => {
  it('every method of categories / foods / recipes / entries takes userId as its FIRST parameter', () => {
    const data = td.data;
    const wrong = NAMESPACES.flatMap((ns) =>
      methodNames(data, ns).flatMap((m) => ((data[ns] as Record<string, unknown>)[m] && firstParam((data[ns] as Record<string, unknown>)[m]) !== 'userId' ? [`${ns}.${m} (first param: ${firstParam((data[ns] as Record<string, unknown>)[m])})`] : [])),
    );
    expect(wrong, 'these methods must take userId first and filter by it').toEqual([]);
  });

  it('every method has an attack probe in this file (add one when you add a method)', () => {
    const actual = NAMESPACES.flatMap((ns) => methodNames(td.data, ns).map((m) => `${ns}.${m}`)).sort();
    expect(actual.length).toBeGreaterThan(20);
    expect(Object.keys(probes).sort()).toEqual(actual);
  });

  it('the attacker finds nothing, changes nothing and deletes nothing — through every method', () => {
    const a = newUser(td, 'victim');
    const b = newUser(td, 'attacker');
    const world = buildWorld(td.data, a.id);
    const before = snapshot(td.data, a.id);

    for (const [name, probe] of Object.entries(probes)) {
      try {
        probe(td.data, b.id, world);
      } catch (error) {
        throw new Error(`probe ${name} failed: ${(error as Error).message}`, { cause: error });
      }
    }

    expect(snapshot(td.data, a.id), "the victim's data must be byte-for-byte unchanged").toEqual(before);
  });

  it('the probes are not vacuous: the owner can see every item the attacker could not', () => {
    const a = newUser(td, 'victim');
    const world = buildWorld(td.data, a.id);
    expect(td.data.categories.get(a.id, world.category.id)).not.toBeNull();
    expect(td.data.foods.get(a.id, world.food.id)?.nutrientFacts).toHaveLength(1);
    expect(td.data.recipes.get(a.id, world.recipe.id)?.ingredients).toHaveLength(1);
    expect(td.data.entries.get(a.id, world.entry.id)?.notes).toBe('secret');
    expect(td.data.entries.listBetween(a.id, 0, 4_000_000_000_000)).toHaveLength(1);
    expect(td.data.categories.isNameTaken(a.id, 'A-Snacks')).toBe(true);
    expect(td.data.foods.isNameTaken(a.id, 'a-oats')).toBe(true);
    expect(td.data.recipes.isNameTaken(a.id, 'A-BOWL')).toBe(true);
  });

  it('colliding ids across users never bleed into hydrated results (two users importing the same export)', () => {
    const { a, b, ids } = buildCollidingWorld(td);

    for (const [u, carbs, grams] of [[a, 11, 100], [b, 22, 200]] as const) {
      const who = u.username;
      const entries = td.data.entries.listBetween(u.id, T0 - 1, T0 + 10);
      expect(entries).toHaveLength(2);
      for (const e of entries) expect(e.category.name, `${who}'s entry shows another user's category`).toBe(`${who}-category`);
      const foodEntry = entries.find((e) => e.food)!;
      expect(foodEntry.food).toMatchObject({ name: `${who}-food`, carbsPer100g: carbs });
      expect(foodEntry.food!.nutrientFacts.map((f) => f.name)).toEqual([`${who}-fact`]);
      const recipeEntry = entries.find((e) => e.recipe)!;
      expect(recipeEntry.recipe?.name).toBe(`${who}-recipe`);
      expect(recipeEntry.recipe?.ingredients).toHaveLength(1);
      expect(recipeEntry.recipe?.ingredients[0]).toMatchObject({ portionGrams: grams });
      expect(recipeEntry.recipe?.ingredients[0]!.food).toMatchObject({ name: `${who}-food`, carbsPer100g: carbs });
      expect(recipeEntry.recipe?.ingredients[0]!.food.nutrientFacts.map((f) => f.name)).toEqual([`${who}-fact`]);
      // Direct reads, and the LIST methods (which load facts for every food at once), agree.
      expect(td.data.categories.get(u.id, ids.category)?.name).toBe(`${who}-category`);
      expect(td.data.foods.get(u.id, ids.food)?.nutrientFacts.map((f) => f.name)).toEqual([`${who}-fact`]);
      expect(td.data.foods.listAll(u.id).map((f) => f.nutrientFacts.map((x) => x.name))).toEqual([[`${who}-fact`]]);
      expect(td.data.foods.listActive(u.id)[0]?.nutrientFacts.map((f) => f.name)).toEqual([`${who}-fact`]);
      expect(td.data.recipes.get(u.id, ids.recipe)?.ingredients[0]!.portionGrams).toBe(grams);
      expect(td.data.recipes.listAll(u.id)[0]?.ingredients.map((i) => i.portionGrams)).toEqual([grams]);
    }
  });

  it('WRITES under colliding ids only ever touch the acting user (an edit must not wipe the other user\'s data)', () => {
    const { a, b, ids } = buildCollidingWorld(td);
    const snap = (userId: string) => ({
      facts: td.sqlite.prepare('SELECT * FROM nutrient_fact WHERE user_id = ? ORDER BY id').all(userId),
      ingredients: td.sqlite.prepare('SELECT * FROM recipe_ingredient WHERE user_id = ? ORDER BY id').all(userId),
      entries: td.sqlite.prepare('SELECT * FROM meal_entry WHERE user_id = ? ORDER BY id').all(userId),
      foods: td.sqlite.prepare('SELECT * FROM food_item WHERE user_id = ? ORDER BY id').all(userId),
      recipes: td.sqlite.prepare('SELECT * FROM recipe WHERE user_id = ? ORDER BY id').all(userId),
      categories: td.sqlite.prepare('SELECT * FROM meal_category WHERE user_id = ? ORDER BY id').all(userId),
    });
    const bobBefore = snap(b.id);

    // Alice edits the shared food (replaces ALL its facts) ...
    td.data.foods.update(a.id, ids.food, { name: 'alice-food-v2', ...macros(), nutrientFacts: [{ name: 'alice-new-fact', value: 1, unit: 'g' }] });
    // ... edits the shared recipe (replaces ALL its ingredients) ...
    td.data.recipes.update(a.id, ids.recipe, { name: 'alice-recipe-v2', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: ids.food, portionGrams: 7 }] });
    // ... archives both ...
    td.data.foods.archive(a.id, ids.food);
    td.data.recipes.archive(a.id, ids.recipe);
    // ... edits and deletes one of her entries ...
    const category = td.data.categories.list(a.id).find((c) => c.name === 'Other')!;
    td.data.entries.update(a.id, ids.entryFood, { date: T0 + 5, portionGrams: 77, categoryId: category.id, foodId: ids.food });
    td.data.entries.delete(a.id, ids.entryRecipe);
    // ... and deletes the shared custom category (which reassigns HER entries to "Other").
    expect(td.data.categories.delete(a.id, ids.category)).toBe('deleted');

    expect(snap(b.id), "Bob's rows must be exactly as they were").toEqual(bobBefore);
    expect(td.data.foods.get(b.id, ids.food)).toMatchObject({ name: 'bob-food', isDeleted: false });
    expect(td.data.foods.get(b.id, ids.food)!.nutrientFacts.map((f) => f.name)).toEqual(['bob-fact']);
    expect(td.data.recipes.get(b.id, ids.recipe)!.ingredients.map((i) => i.portionGrams)).toEqual([200]);
    expect(td.data.entries.listAll(b.id)).toHaveLength(2);
    expect(td.data.entries.listAll(b.id).every((e) => e.category.id === ids.category)).toBe(true);

    // And Alice's edits really did happen (so the comparison above is not trivially true).
    expect(td.data.foods.get(a.id, ids.food)).toMatchObject({ name: 'alice-food-v2', isDeleted: true });
    expect(td.data.foods.get(a.id, ids.food)!.nutrientFacts.map((f) => f.name)).toEqual(['alice-new-fact']);
    expect(td.data.recipes.get(a.id, ids.recipe)!.ingredients.map((i) => i.portionGrams)).toEqual([7]);
    expect(td.data.entries.get(a.id, ids.entryFood)).toMatchObject({ portionGrams: 77 });
    expect(td.data.entries.get(a.id, ids.entryRecipe)).toBeNull();
    expect(td.data.categories.get(a.id, ids.category)).toBeNull();
  });

  it('the attacker cannot read the victim by guessing at a name collision either', () => {
    const a = newUser(td, 'victim');
    const b = newUser(td, 'attacker');
    buildWorld(td.data, a.id);
    // The same name is simply free for B: names are unique per user, not globally.
    expect(td.data.foods.create(b.id, { name: 'A-Oats', ...macros(), nutrientFacts: [] }).name).toBe('A-Oats');
    expect(td.data.foods.isNameTaken(b.id, 'A-Oats')).toBe(true);
    expect(td.data.foods.listActive(a.id)).toHaveLength(1);
    expect(td.data.foods.listActive(b.id)).toHaveLength(1);
  });
});
