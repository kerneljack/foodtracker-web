// Ported from android/.../data/local/FoodTrackerDatabaseTest.kt (all 7 cases), plus the schema
// rules that are new to the web version: composite per-user keys, CHECK constraints, and what
// happens to a user's rows when the user is removed. Raw SQL is used where the app itself offers
// no such operation (a hard delete), because the point is to test the database's own rules.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataError } from '../../src/server/data/index.ts';
import { createTestDatabase, macros, newUser, T0, type TestDatabase } from './helpers.ts';

let td: TestDatabase;
beforeEach(() => {
  td = createTestDatabase();
});
afterEach(() => td.cleanup());

const rows = (sql: string, ...params: unknown[]) => td.sqlite.prepare(sql).all(...params) as Record<string, any>[];
const count = (table: string, userId: string) =>
  (td.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n;
const sqliteError = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected a ${code} error, but the statement succeeded`);
};

describe('ported from FoodTrackerDatabaseTest', () => {
  it('seeding creates exactly four default categories with correct isCustom and sortOrder', () => {
    const user = newUser(td);
    const categories = td.data.categories.list(user.id);
    expect(categories).toHaveLength(4);
    expect(categories.map((c) => c.name)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Other']);
    expect(categories.every((c) => !c.isCustom)).toBe(true);
    expect(categories.map((c) => c.sortOrder)).toEqual([0, 1, 2, 3]);
  });

  it('seeding is idempotent', () => {
    const user = newUser(td);
    td.data.categories.ensureDefaults(user.id);
    td.data.categories.ensureDefaults(user.id);
    expect(td.data.categories.list(user.id)).toHaveLength(4);
  });

  it('soft-deleted foods are excluded from listActive but retrievable by id', () => {
    const user = newUser(td);
    td.data.foods.create(user.id, { name: 'Oats', ...macros(), nutrientFacts: [] });
    const discontinued = td.data.foods.create(user.id, { name: 'Discontinued Cereal', ...macros(), nutrientFacts: [] });
    expect(td.data.foods.archive(user.id, discontinued.id)).toBe(true);

    expect(td.data.foods.listActive(user.id).map((f) => f.name)).toEqual(['Oats']);
    const fetched = td.data.foods.get(user.id, discontinued.id);
    expect(fetched?.name).toBe('Discontinued Cereal');
    expect(fetched?.isDeleted).toBe(true);
  });

  it('deleting a FoodItem cascades its NutrientFacts', () => {
    const user = newUser(td);
    const banana = td.data.foods.create(user.id, { name: 'Banana', ...macros(), nutrientFacts: [{ name: 'Sugars', value: 12, unit: 'g' }] });
    expect(count('nutrient_fact', user.id)).toBe(1);

    td.sqlite.prepare('DELETE FROM food_item WHERE user_id = ? AND id = ?').run(user.id, banana.id);

    expect(td.data.foods.get(user.id, banana.id)).toBeNull();
    expect(count('nutrient_fact', user.id)).toBe(0);
  });

  it('deleting a Recipe cascades its RecipeIngredients', () => {
    const user = newUser(td);
    const flour = td.data.foods.create(user.id, { name: 'Flour', ...macros(), nutrientFacts: [] });
    const bread = td.data.recipes.create(user.id, { name: 'Bread', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: flour.id, portionGrams: 500 }] });
    expect(td.data.recipes.get(user.id, bread.id)?.ingredients).toHaveLength(1);

    // Recipes are only ever soft-deleted by the app; a raw delete is the only way to exercise the FK.
    td.sqlite.prepare('DELETE FROM recipe WHERE user_id = ? AND id = ?').run(user.id, bread.id);

    expect(td.data.recipes.get(user.id, bread.id)).toBeNull();
    expect(count('recipe_ingredient', user.id)).toBe(0);
  });

  it('deleting a MealCategory with entries is rejected by the NO ACTION foreign key', () => {
    const user = newUser(td);
    const snacks = td.data.categories.create(user.id, { name: 'Snacks' });
    const almonds = td.data.foods.create(user.id, { name: 'Almonds', ...macros(), nutrientFacts: [] });
    td.data.entries.create(user.id, { date: T0, portionGrams: 30, categoryId: snacks.id, foodId: almonds.id });

    sqliteError(
      () => td.sqlite.prepare('DELETE FROM meal_category WHERE user_id = ? AND id = ?').run(user.id, snacks.id),
      'SQLITE_CONSTRAINT_FOREIGNKEY',
    );
    expect(td.data.categories.get(user.id, snacks.id)).not.toBeNull();
  });

  it('listBetween respects the half-open start-inclusive end-exclusive range', () => {
    const user = newUser(td);
    const breakfast = td.data.categories.list(user.id)[0]!;
    const eggs = td.data.foods.create(user.id, { name: 'Eggs', ...macros(), nutrientFacts: [] });
    const dayStart = Date.UTC(2026, 0, 1);
    const dayEnd = Date.UTC(2026, 0, 2);
    const entry = (date: number) => td.data.entries.create(user.id, { date, portionGrams: 50, categoryId: breakfast.id, foodId: eggs.id });
    const onStart = entry(dayStart);
    const justBeforeEnd = entry(dayEnd - 1000);
    const onEnd = entry(dayEnd);
    entry(dayStart - 1); // just before the day

    const ids = new Set(td.data.entries.listBetween(user.id, dayStart, dayEnd).map((e) => e.id));
    expect(ids).toEqual(new Set([onStart.id, justBeforeEnd.id]));
    expect(ids.has(onEnd.id)).toBe(false);
  });
});

describe('per-user keys', () => {
  it('two users can hold rows with the very same ids (imported ids are preserved)', () => {
    const a = newUser(td);
    const b = newUser(td);
    const sharedFoodId = randomUUID();
    const sharedCategoryId = randomUUID();
    const now = T0;
    for (const u of [a, b]) {
      td.sqlite.prepare('INSERT INTO meal_category (user_id, id, name, is_custom, sort_order, created_date) VALUES (?,?,?,?,?,?)').run(u.id, sharedCategoryId, 'Snacks', 1, 9, now);
      td.sqlite.prepare('INSERT INTO food_item (user_id, id, name, created_date, updated_date) VALUES (?,?,?,?,?)').run(u.id, sharedFoodId, `Food of ${u.username}`, now, now);
    }
    expect(td.data.foods.get(a.id, sharedFoodId)?.name).toBe(`Food of ${a.username}`);
    expect(td.data.foods.get(b.id, sharedFoodId)?.name).toBe(`Food of ${b.username}`);
    // ...and an entry in each refers to that user's own copy.
    const entryA = td.data.entries.create(a.id, { date: now, portionGrams: 1, categoryId: sharedCategoryId, foodId: sharedFoodId });
    expect(entryA.food?.name).toBe(`Food of ${a.username}`);
  });

  it('a row cannot reference another user\'s row (composite foreign keys)', () => {
    const a = newUser(td);
    const b = newUser(td);
    const aFood = td.data.foods.create(a.id, { name: 'A food', ...macros(), nutrientFacts: [] });
    const aCategory = td.data.categories.list(a.id)[0]!;
    const bCategory = td.data.categories.list(b.id)[0]!;
    const aRecipe = td.data.recipes.create(a.id, { name: 'A recipe', cookedWeightGrams: 100, servings: null, ingredients: [] });

    const kind = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        expect(error).toBeInstanceOf(DataError);
        return (error as DataError).kind;
      }
      return 'no error';
    };
    expect(kind(() => td.data.entries.create(b.id, { date: T0, portionGrams: 1, categoryId: bCategory.id, foodId: aFood.id }))).toBe('invalid-reference');
    expect(kind(() => td.data.entries.create(b.id, { date: T0, portionGrams: 1, categoryId: aCategory.id, foodId: randomUUID() }))).toBe('invalid-reference');
    expect(kind(() => td.data.entries.create(b.id, { date: T0, portionGrams: 1, categoryId: bCategory.id, recipeId: aRecipe.id }))).toBe('invalid-reference');
    expect(kind(() => td.data.recipes.create(b.id, { name: 'Steals a food', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: aFood.id, portionGrams: 5 }] }))).toBe('invalid-reference');
    expect(count('meal_entry', b.id)).toBe(0);
    expect(count('recipe', b.id)).toBe(0);
  });

  it('removing a user removes every row they own, in one statement', () => {
    const doomed = newUser(td);
    const survivor = newUser(td);
    for (const u of [doomed, survivor]) {
      const category = td.data.categories.create(u.id, { name: 'Snacks' });
      const food = td.data.foods.create(u.id, { name: 'Food', ...macros(), nutrientFacts: [{ name: 'Sodium', value: 1, unit: 'mg' }] });
      const recipe = td.data.recipes.create(u.id, { name: 'Recipe', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: food.id, portionGrams: 10 }] });
      td.data.entries.create(u.id, { date: T0, portionGrams: 5, categoryId: category.id, foodId: food.id });
      td.data.entries.create(u.id, { date: T0, portionGrams: 5, categoryId: category.id, recipeId: recipe.id });
      td.sqlite.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, expires_at) VALUES (?,?,?,?,?)').run(`tok-${u.id}`, u.id, T0, T0, T0 + 1);
    }
    expect(td.data.users.remove(doomed.id)).toBe(true);

    for (const table of ['meal_category', 'food_item', 'nutrient_fact', 'recipe', 'recipe_ingredient', 'meal_entry', 'sessions']) {
      expect(count(table, doomed.id), `${table} rows left for the removed user`).toBe(0);
      expect(count(table, survivor.id), `${table} rows lost by the OTHER user`).toBeGreaterThan(0);
    }
    expect(td.data.users.get(doomed.id)).toBeNull();
    expect(td.data.users.remove(doomed.id)).toBe(false);
  });
});

describe('database rules', () => {
  it('hard-deleting a food that a diary entry or a recipe-less entry references is rejected', () => {
    const user = newUser(td);
    const food = td.data.foods.create(user.id, { name: 'Used', ...macros(), nutrientFacts: [] });
    const category = td.data.categories.list(user.id)[0]!;
    td.data.entries.create(user.id, { date: T0, portionGrams: 1, categoryId: category.id, foodId: food.id });
    sqliteError(() => td.sqlite.prepare('DELETE FROM food_item WHERE user_id = ? AND id = ?').run(user.id, food.id), 'SQLITE_CONSTRAINT_FOREIGNKEY');
    expect(td.data.foods.get(user.id, food.id)).not.toBeNull();
  });

  it('refuses an id that is not lowercase (the domain compares ids with ===)', () => {
    const user = newUser(td);
    const upper = randomUUID().toUpperCase();
    sqliteError(
      () => td.sqlite.prepare('INSERT INTO food_item (user_id, id, name, created_date, updated_date) VALUES (?,?,?,?,?)').run(user.id, upper, 'x', T0, T0),
      'SQLITE_CONSTRAINT_CHECK',
    );
    sqliteError(
      () => td.sqlite.prepare('INSERT INTO meal_category (user_id, id, name, created_date) VALUES (?,?,?,?)').run(user.id, upper, 'x', T0),
      'SQLITE_CONSTRAINT_CHECK',
    );
  });

  it('an entry must have exactly one of food / recipe, enforced by the database too', () => {
    const user = newUser(td);
    const category = td.data.categories.list(user.id)[0]!;
    const food = td.data.foods.create(user.id, { name: 'F', ...macros(), nutrientFacts: [] });
    const recipe = td.data.recipes.create(user.id, { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [] });
    const insert = (foodId: string | null, recipeId: string | null) =>
      td.sqlite
        .prepare('INSERT INTO meal_entry (user_id, id, date, created_date, updated_date, category_id, food_id, recipe_id) VALUES (?,?,?,?,?,?,?,?)')
        .run(user.id, randomUUID(), T0, T0, T0, category.id, foodId, recipeId);
    sqliteError(() => insert(null, null), 'SQLITE_CONSTRAINT_CHECK');
    sqliteError(() => insert(food.id, recipe.id), 'SQLITE_CONSTRAINT_CHECK');
    expect(() => insert(food.id, null)).not.toThrow();
    expect(() => insert(null, recipe.id)).not.toThrow();
  });

  it('usernames are unique regardless of case, and stored lowercase', () => {
    td.data.users.create({ username: 'Alice', passwordHash: 'h' });
    expect(td.data.users.findByUsername('ALICE')?.username).toBe('alice');
    try {
      td.data.users.create({ username: 'aLiCe', passwordHash: 'h2' });
      throw new Error('expected a conflict');
    } catch (error) {
      expect(error).toBeInstanceOf(DataError);
      expect((error as DataError).kind).toBe('conflict');
    }
    expect(rows('SELECT username FROM users')).toEqual([{ username: 'alice' }]);
  });

  it('a user is never left without categories: creating one seeds them atomically', () => {
    const user = newUser(td);
    expect(count('meal_category', user.id)).toBe(4);
    // A failed creation (duplicate name) must not leave stray categories behind.
    const before = (td.sqlite.prepare('SELECT count(*) AS n FROM meal_category').get() as { n: number }).n;
    expect(() => td.data.users.create({ username: user.username, passwordHash: 'x' })).toThrow(DataError);
    expect((td.sqlite.prepare('SELECT count(*) AS n FROM meal_category').get() as { n: number }).n).toBe(before);
  });
});
