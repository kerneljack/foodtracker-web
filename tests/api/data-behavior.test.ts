// Behaviour of the data-access layer: ports of the Android repository rules (category delete with
// reassignment and the no-fallback no-op, soft delete, replace-all on save) plus transactionality.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  entryNutrients,
  foodNutrients,
  recipeTotalNutrients,
  recipeIngredientsWeightGrams,
} from '../../src/domain/index.ts';
import { createDataAccess, DataError } from '../../src/server/data/index.ts';
import { createTestDatabase, macros, newUser, T0, type TestDatabase } from './helpers.ts';

let td: TestDatabase;
let userId: string;
beforeEach(() => {
  td = createTestDatabase();
  userId = newUser(td).id;
});
afterEach(() => td.cleanup());

const food = (name: string, extra: Partial<Parameters<TestDatabase['data']['foods']['create']>[1]> = {}) =>
  td.data.foods.create(userId, { name, ...macros(), nutrientFacts: [], ...extra });
const categories = () => td.data.categories.list(userId);
const other = () => categories().find((c) => c.name === 'Other')!;
const thrownKind = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    if (error instanceof DataError) return error.kind;
    throw error;
  }
  return 'no error';
};

describe('categories', () => {
  it('create adds a custom category after the last one', () => {
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    expect(snacks).toMatchObject({ name: 'Snacks', isCustom: true, sortOrder: 4 });
    const second = td.data.categories.create(userId, { name: 'Second Lunch' });
    expect(second.sortOrder).toBe(5);
    expect(categories().map((c) => c.name)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Other', 'Snacks', 'Second Lunch']);
  });

  it('isNameTaken is case-insensitive and can exclude the category being renamed', () => {
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    expect(td.data.categories.isNameTaken(userId, 'sNaCkS')).toBe(true);
    expect(td.data.categories.isNameTaken(userId, 'snacks', snacks.id)).toBe(false);
    expect(td.data.categories.isNameTaken(userId, 'Brunch')).toBe(false);
  });

  it('update changes name and sort order; unknown id gives null; an empty patch changes nothing', () => {
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    expect(td.data.categories.update(userId, snacks.id, { name: 'Nibbles', sortOrder: 1 })).toMatchObject({ name: 'Nibbles', sortOrder: 1 });
    expect(td.data.categories.update(userId, snacks.id, {})?.name).toBe('Nibbles');
    expect(td.data.categories.update(userId, crypto.randomUUID(), { name: 'x' })).toBeNull();
  });

  it('deleting a custom category moves its entries to "Other" first', () => {
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    const almonds = food('Almonds');
    const e1 = td.data.entries.create(userId, { date: T0, portionGrams: 30, categoryId: snacks.id, foodId: almonds.id });
    const e2 = td.data.entries.create(userId, { date: T0 + 1, portionGrams: 20, categoryId: snacks.id, foodId: almonds.id });

    expect(td.data.categories.delete(userId, snacks.id)).toBe('deleted');

    expect(td.data.categories.get(userId, snacks.id)).toBeNull();
    for (const id of [e1.id, e2.id]) expect(td.data.entries.get(userId, id)?.category.id).toBe(other().id);
  });

  it('built-in categories can never be deleted', () => {
    const breakfast = categories()[0]!;
    expect(td.data.categories.delete(userId, breakfast.id)).toBe('not-custom');
    expect(td.data.categories.get(userId, breakfast.id)).not.toBeNull();
  });

  it('deleting an unknown category reports not-found', () => {
    expect(td.data.categories.delete(userId, crypto.randomUUID())).toBe('not-found');
  });

  it('with no non-custom category at all, delete is a silent no-op that never throws (Android security finding)', () => {
    // A crafted import can contain only custom categories; the next delete used to crash.
    td.sqlite.prepare('UPDATE meal_category SET is_custom = 1 WHERE user_id = ?').run(userId);
    const target = categories()[0]!;
    const entryFood = food('F');
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: target.id, foodId: entryFood.id });

    let result: string | undefined;
    expect(() => {
      result = td.data.categories.delete(userId, target.id);
    }).not.toThrow();

    expect(result).toBe('no-fallback');
    expect(td.data.categories.get(userId, target.id)).not.toBeNull();
    expect(td.data.entries.get(userId, entry.id)?.category.id).toBe(target.id);
  });

  it('when "Other" is gone, the first non-custom category is the fallback', () => {
    td.sqlite.prepare("UPDATE meal_category SET name = 'Elevenses' WHERE user_id = ? AND name = 'Other'").run(userId);
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    const f = food('F');
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: snacks.id, foodId: f.id });
    expect(td.data.categories.delete(userId, snacks.id)).toBe('deleted');
    expect(td.data.entries.get(userId, entry.id)?.category.name).toBe('Breakfast');
  });

  it('a CUSTOM category that happens to be named "Other" is not mistaken for the built-in fallback', () => {
    const builtInOther = other();
    const impostor = td.data.categories.create(userId, { name: 'Other 2' });
    td.sqlite.prepare("UPDATE meal_category SET name = 'Other' WHERE user_id = ? AND id = ?").run(userId, impostor.id);
    const snacks = td.data.categories.create(userId, { name: 'Snacks' });
    const f = food('F');
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: snacks.id, foodId: f.id });
    td.data.categories.delete(userId, snacks.id);
    expect(td.data.entries.get(userId, entry.id)?.category.id).toBe(builtInOther.id);
  });
});

describe('foods', () => {
  it('create returns the hydrated food with its facts and timestamps from the clock', () => {
    td.clock.set(T0);
    const created = food('Oats', { nutrientFacts: [{ name: 'Sodium', value: 400, unit: 'mg' }, { name: 'Sugars', value: 1, unit: 'g' }], gramsPerCup: 90 });
    expect(created).toMatchObject({ name: 'Oats', isDeleted: false, gramsPerCup: 90, createdDate: T0, updatedDate: T0 });
    expect(created.nutrientFacts.map((f) => f.name).sort()).toEqual(['Sodium', 'Sugars']);
    expect(td.data.foods.get(userId, created.id)).toEqual(created);
  });

  it('update replaces the fields and ALL facts (new fact ids), keeps createdDate, bumps updatedDate', () => {
    td.clock.set(T0);
    const created = food('Oats', { nutrientFacts: [{ name: 'Sodium', value: 400, unit: 'mg' }] });
    td.clock.advance(60_000);
    const updated = td.data.foods.update(userId, created.id, { name: 'Rolled Oats', ...macros(66, 7, 17, 10), nutrientFacts: [{ name: 'Calcium', value: 54, unit: 'mg' }] })!;
    expect(updated).toMatchObject({ name: 'Rolled Oats', carbsPer100g: 66, createdDate: T0, updatedDate: T0 + 60_000 });
    expect(updated.nutrientFacts).toHaveLength(1);
    expect(updated.nutrientFacts[0]).toMatchObject({ name: 'Calcium', value: 54, unit: 'mg' });
    expect(updated.nutrientFacts[0]!.id).not.toBe(created.nutrientFacts[0]!.id);
    expect(td.sqlite.prepare('SELECT count(*) AS n FROM nutrient_fact WHERE user_id = ?').get(userId)).toEqual({ n: 1 });
  });

  it('update keeps gramsPerCup unless one is given; unknown id gives null', () => {
    const created = food('Oats', { gramsPerCup: 90 });
    expect(td.data.foods.update(userId, created.id, { name: 'Oats', ...macros(), nutrientFacts: [] })?.gramsPerCup).toBe(90);
    expect(td.data.foods.update(userId, created.id, { name: 'Oats', ...macros(), nutrientFacts: [], gramsPerCup: 0 })?.gramsPerCup).toBe(0);
    expect(td.data.foods.update(userId, crypto.randomUUID(), { name: 'x', ...macros(), nutrientFacts: [] })).toBeNull();
  });

  it('lists are sorted by name case-insensitively, not by ASCII order', () => {
    for (const name of ['banana', 'Cherry', 'apple', 'Date', 'Apple Pie']) food(name);
    expect(td.data.foods.listActive(userId).map((f) => f.name)).toEqual(['apple', 'Apple Pie', 'banana', 'Cherry', 'Date']);
  });

  it('isNameTaken ignores archived foods, so a retired name can be reused', () => {
    const old = food('Cereal');
    expect(td.data.foods.isNameTaken(userId, 'cereal')).toBe(true);
    td.data.foods.archive(userId, old.id);
    expect(td.data.foods.isNameTaken(userId, 'cereal')).toBe(false);
    expect(td.data.foods.isNameTaken(userId, 'Cereal', old.id)).toBe(false);
  });

  it('archive is soft, idempotent, bumps updatedDate, and reports false for an unknown id', () => {
    td.clock.set(T0);
    const f = food('Oats', { nutrientFacts: [{ name: 'Sodium', value: 1, unit: 'mg' }] });
    td.clock.advance(1000);
    expect(td.data.foods.archive(userId, f.id)).toBe(true);
    expect(td.data.foods.archive(userId, f.id)).toBe(true);
    const archived = td.data.foods.get(userId, f.id)!;
    expect(archived).toMatchObject({ isDeleted: true, updatedDate: T0 + 1000 });
    expect(archived.nutrientFacts).toHaveLength(1);
    expect(td.data.foods.listAll(userId)).toHaveLength(1);
    expect(td.data.foods.archive(userId, crypto.randomUUID())).toBe(false);
  });

  it('a hydrated food plugs straight into the domain maths', () => {
    const oats = food('Oats', { ...macros(66, 7, 17, 10) });
    expect(foodNutrients(oats, 50)).toEqual({ carbs: 33, fat: 3.5, protein: 8.5, fiber: 5 });
  });
});

describe('recipes', () => {
  it('create hydrates ingredients with their foods (archived foods too) in insertion order', () => {
    const oats = food('Oats', { ...macros(66, 7, 17, 10), nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] });
    const milk = food('Milk', { ...macros(5, 3, 3, 0) });
    td.data.foods.archive(userId, milk.id);
    const recipe = td.data.recipes.create(userId, { name: 'Porridge', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: oats.id, portionGrams: 100 }, { foodId: milk.id, portionGrams: 200 }] });

    expect(recipe.ingredients.map((i) => i.food.name)).toEqual(['Oats', 'Milk']);
    expect(recipe.ingredients[1]!.food.isDeleted).toBe(true);
    expect(recipe.ingredients[0]!.food.nutrientFacts).toHaveLength(1);
    expect(recipe.ingredients.every((i) => i.enteredAmount === 0 && i.enteredUnit === 'g')).toBe(true);
    expect(recipeIngredientsWeightGrams(recipe)).toBe(300);
    expect(recipeTotalNutrients(recipe).carbs).toBeCloseTo(66 + 10, 9);
  });

  it('update replaces the name and all ingredients; unknown id gives null', () => {
    const a = food('A');
    const b = food('B');
    const recipe = td.data.recipes.create(userId, { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: a.id, portionGrams: 1 }] });
    const updated = td.data.recipes.update(userId, recipe.id, { name: 'R2', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: b.id, portionGrams: 2 }, { foodId: a.id, portionGrams: 3 }] })!;
    expect(updated.name).toBe('R2');
    expect(updated.ingredients.map((i) => [i.food.name, i.portionGrams])).toEqual([['B', 2], ['A', 3]]);
    expect(td.data.recipes.update(userId, crypto.randomUUID(), { name: 'x', cookedWeightGrams: 100, servings: null, ingredients: [] })).toBeNull();
  });

  it('a failed update rolls back completely: the old name and ingredients survive', () => {
    const a = food('A');
    const recipe = td.data.recipes.create(userId, { name: 'Keep me', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: a.id, portionGrams: 10 }] });
    expect(thrownKind(() => td.data.recipes.update(userId, recipe.id, { name: 'Changed', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: crypto.randomUUID(), portionGrams: 1 }] }))).toBe('invalid-reference');
    const after = td.data.recipes.get(userId, recipe.id)!;
    expect(after.name).toBe('Keep me');
    expect(after.ingredients.map((i) => [i.food.id, i.portionGrams])).toEqual([[a.id, 10]]);
  });

  it('a failed create leaves no half-built recipe behind', () => {
    expect(thrownKind(() => td.data.recipes.create(userId, { name: 'Broken', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: crypto.randomUUID(), portionGrams: 1 }] }))).toBe('invalid-reference');
    expect(td.data.recipes.listAll(userId)).toEqual([]);
  });

  it('archive is soft; archived recipes drop out of listActive but stay resolvable', () => {
    const recipe = td.data.recipes.create(userId, { name: 'Old', cookedWeightGrams: 100, servings: null, ingredients: [] });
    expect(td.data.recipes.archive(userId, recipe.id)).toBe(true);
    expect(td.data.recipes.listActive(userId)).toEqual([]);
    expect(td.data.recipes.get(userId, recipe.id)?.isDeleted).toBe(true);
    expect(td.data.recipes.isNameTaken(userId, 'old')).toBe(false);
    expect(td.data.recipes.archive(userId, crypto.randomUUID())).toBe(false);
  });

  it('lists are sorted by name case-insensitively', () => {
    for (const name of ['soup', 'Bread', 'apple crumble']) td.data.recipes.create(userId, { name, cookedWeightGrams: 100, servings: null, ingredients: [] });
    expect(td.data.recipes.listActive(userId).map((r) => r.name)).toEqual(['apple crumble', 'Bread', 'soup']);
  });
});

describe('entries', () => {
  it('create hydrates the category and food, and feeds the domain maths', () => {
    const oats = food('Oats', { ...macros(66, 7, 17, 10) });
    const breakfast = categories()[0]!;
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 50, notes: 'tasty', categoryId: breakfast.id, foodId: oats.id });
    expect(entry).toMatchObject({ portionGrams: 50, notes: 'tasty', enteredAmount: 0, enteredUnit: 'g', recipe: null });
    expect(entry.category.name).toBe('Breakfast');
    expect(entry.food?.name).toBe('Oats');
    expect(entryNutrients(entry).carbs).toBe(33);
  });

  it('a recipe entry scales relative to the recipe\'s COOKED weight', () => {
    const oats = food('Oats', { ...macros(66, 7, 17, 10) });
    // 200 g of oats (132 g carbs) that cooks up to 400 g: 100 g of the porridge is a quarter of it
    const recipe = td.data.recipes.create(userId, { name: 'Bowl', cookedWeightGrams: 400, servings: null, ingredients: [{ foodId: oats.id, portionGrams: 200 }] });
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 100, categoryId: categories()[0]!.id, recipeId: recipe.id });
    expect(entry.food).toBeNull();
    expect(entry.recipe?.name).toBe('Bowl');
    expect(entryNutrients(entry).carbs).toBe(33);
  });

  it('needs exactly one of food / recipe, and says so without touching the database', () => {
    const f = food('F');
    const r = td.data.recipes.create(userId, { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [] });
    const base = { date: T0, portionGrams: 1, categoryId: categories()[0]!.id };
    expect(thrownKind(() => td.data.entries.create(userId, base))).toBe('invalid-input');
    expect(thrownKind(() => td.data.entries.create(userId, { ...base, foodId: f.id, recipeId: r.id }))).toBe('invalid-input');
    expect(thrownKind(() => td.data.entries.create(userId, { ...base, foodId: null, recipeId: null }))).toBe('invalid-input');
    expect(td.data.entries.listAll(userId)).toEqual([]);
  });

  it('update switches food <-> recipe atomically, keeps createdDate, bumps updatedDate', () => {
    td.clock.set(T0);
    const f = food('F');
    const r = td.data.recipes.create(userId, { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: f.id, portionGrams: 10 }] });
    const [breakfast, lunch] = categories();
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 5, categoryId: breakfast!.id, foodId: f.id });
    td.clock.advance(5000);

    const toRecipe = td.data.entries.update(userId, entry.id, { date: T0 + 1, portionGrams: 7, notes: 'now a recipe', categoryId: lunch!.id, recipeId: r.id })!;
    expect(toRecipe.food).toBeNull();
    expect(toRecipe.recipe?.id).toBe(r.id);
    expect(toRecipe).toMatchObject({ date: T0 + 1, portionGrams: 7, notes: 'now a recipe', createdDate: T0, updatedDate: T0 + 5000 });
    expect(toRecipe.category.id).toBe(lunch!.id);

    const back = td.data.entries.update(userId, entry.id, { date: T0, portionGrams: 5, categoryId: breakfast!.id, foodId: f.id })!;
    expect(back.recipe).toBeNull();
    expect(back.food?.id).toBe(f.id);
    expect(td.data.entries.update(userId, crypto.randomUUID(), { date: T0, portionGrams: 1, categoryId: breakfast!.id, foodId: f.id })).toBeNull();
  });

  it('a failed update leaves the entry untouched', () => {
    const f = food('F');
    const breakfast = categories()[0]!;
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 5, notes: 'orig', categoryId: breakfast.id, foodId: f.id });
    expect(thrownKind(() => td.data.entries.update(userId, entry.id, { date: T0 + 9, portionGrams: 99, categoryId: crypto.randomUUID(), foodId: f.id }))).toBe('invalid-reference');
    expect(td.data.entries.get(userId, entry.id)).toEqual(entry);
  });

  it('delete is a hard delete and reports whether anything was removed', () => {
    const f = food('F');
    const entry = td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: categories()[0]!.id, foodId: f.id });
    expect(td.data.entries.delete(userId, entry.id)).toBe(true);
    expect(td.data.entries.get(userId, entry.id)).toBeNull();
    expect(td.data.entries.delete(userId, entry.id)).toBe(false);
  });

  it('entries that reference archived foods and recipes still hydrate', () => {
    const f = food('Old');
    const r = td.data.recipes.create(userId, { name: 'OldR', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: f.id, portionGrams: 1 }] });
    const breakfast = categories()[0]!;
    td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: breakfast.id, foodId: f.id });
    td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: breakfast.id, recipeId: r.id });
    td.data.foods.archive(userId, f.id);
    td.data.recipes.archive(userId, r.id);
    const listed = td.data.entries.listBetween(userId, T0, T0 + 1);
    expect(listed).toHaveLength(2);
    expect(listed.map((e) => (e.food ?? e.recipe)!.isDeleted)).toEqual([true, true]);
  });

  it('listBetween is ordered by creation time, listAll by date', () => {
    const f = food('F');
    const c = categories()[0]!.id;
    td.clock.set(T0);
    const late = td.data.entries.create(userId, { date: T0 + 5000, portionGrams: 1, categoryId: c, foodId: f.id });
    td.clock.advance(10);
    const early = td.data.entries.create(userId, { date: T0 + 1000, portionGrams: 1, categoryId: c, foodId: f.id });
    expect(td.data.entries.listBetween(userId, T0, T0 + 10_000).map((e) => e.id)).toEqual([late.id, early.id]);
    expect(td.data.entries.listAll(userId).map((e) => e.id)).toEqual([early.id, late.id]);
  });

  it('notes round-trip as null, empty string, and text', () => {
    const f = food('F');
    const c = categories()[0]!.id;
    const make = (notes: string | null | undefined) => td.data.entries.create(userId, { date: T0, portionGrams: 1, categoryId: c, foodId: f.id, notes });
    expect(make(undefined).notes).toBeNull();
    expect(make(null).notes).toBeNull();
    expect(make('').notes).toBe('');
    expect(make('felt great').notes).toBe('felt great');
  });

  it('handles several thousand entries: a one-day range query stays fast and exact', () => {
    const f = food('F');
    const c = categories()[0]!.id;
    const insert = td.sqlite.prepare(
      'INSERT INTO meal_entry (user_id, id, date, portion_grams, created_date, updated_date, category_id, food_id) VALUES (?,?,?,?,?,?,?,?)',
    );
    const day = 86_400_000;
    td.sqlite.transaction(() => {
      // 5,000 entries spread over 100 days (50 per day); raw SQL only to build the data set quickly.
      for (let i = 0; i < 5000; i++) insert.run(userId, crypto.randomUUID(), T0 + (i % 100) * day, 10, T0 + i, T0 + i, c, f.id);
    })();

    const started = performance.now();
    const oneDay = td.data.entries.listBetween(userId, T0 + 7 * day, T0 + 8 * day);
    const elapsed = performance.now() - started;

    expect(oneDay).toHaveLength(50);
    expect(oneDay.every((e) => e.date === T0 + 7 * day)).toBe(true);
    expect(elapsed).toBeLessThan(500);
    expect(td.data.entries.listAll(userId)).toHaveLength(5000);
  });
});

describe('users', () => {
  it('create / find / get / list / updatePasswordHash behave', () => {
    const bob = td.data.users.create({ username: 'Bob', passwordHash: 'h1' });
    expect(bob.username).toBe('bob');
    expect(td.data.users.findByUsername('BOB')?.id).toBe(bob.id);
    expect(td.data.users.findByUsername('nobody')).toBeNull();
    expect(td.data.users.get(bob.id)?.passwordHash).toBe('h1');
    expect(td.data.users.updatePasswordHash(bob.id, 'h2')).toBe(true);
    expect(td.data.users.get(bob.id)?.passwordHash).toBe('h2');
    expect(td.data.users.updatePasswordHash(crypto.randomUUID(), 'x')).toBe(false);
    td.data.users.create({ username: 'aaron', passwordHash: 'h' });
    const names = td.data.users.list().map((u) => u.username);
    expect(names).toContain('bob');
    expect(names).toEqual([...names].sort());
    expect(names[0]).toBe('aaron');
  });
});

describe('foods.update translates database rule failures', () => {
  it('a CHECK failure while writing becomes a DataError, not a raw SQLite error', () => {
    // A clock that hands out an UPPER-case fact id violates the lowercase-id CHECK on nutrient_fact.
    const upper = createDataAccess(td.db, { now: () => T0, newId: () => crypto.randomUUID().toUpperCase() });
    const created = td.data.foods.create(userId, { name: 'F', ...macros(), nutrientFacts: [] });
    expect(thrownKind(() => upper.foods.update(userId, created.id, { name: 'F', ...macros(), nutrientFacts: [{ name: 'n', value: 1, unit: 'g' }] }))).toBe('invalid-input');
  });
});
