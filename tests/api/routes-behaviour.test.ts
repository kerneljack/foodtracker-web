// Behaviour of the user-data routes for ONE user: categories, foods, recipes, entries, Find in
// Diary and the two copy affordances. Ports the Android repository rules; isolation between users
// is in routes-isolation.test.ts and bad input in routes-validation.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { DAY, DAY0, DAY1, foodBody, HOUR, signIn, type Session } from './routeHelpers.ts';

let t: TestApp;
let alice: Session;
beforeEach(async () => {
  t = createTestApp();
  alice = await signIn(t, 'alice');
});
afterEach(() => t.cleanup());

const categoryByName = async (s: Session, name: string) => {
  const { body } = await s.get('/api/categories');
  return body.categories.find((c: any) => c.name === name);
};
const makeFood = async (s: Session, name: string, extra: Record<string, unknown> = {}) => (await s.post('/api/foods', foodBody(name, extra))).body;
// The cooked weight defaults to the ingredients' own weight, so a recipe here weighs what it always did unless a test says otherwise.
const makeRecipe = async (s: Session, name: string, ingredients: { foodId: string; portionGrams: number }[], extra: { cookedWeightGrams?: number; servings?: number | null } = {}) =>
  (await s.post('/api/recipes', { name, cookedWeightGrams: ingredients.reduce((sum, i) => sum + i.portionGrams, 0) || 100, servings: null, ingredients, ...extra })).body;
// The clock moves on after each entry, as real time would: the Diary lists a day's entries by creation time.
const makeEntry = async (s: Session, fields: Record<string, unknown>) => {
  const created = (await s.post('/api/entries', { portionGrams: 100, ...fields })).body;
  t.td.clock.advance(1000);
  return created;
};

describe('categories', () => {
  it('lists the four defaults a new user is seeded with, in order', async () => {
    const { status, body } = await alice.get('/api/categories');
    expect(status).toBe(200);
    expect(body.categories.map((c: any) => [c.name, c.isCustom, c.sortOrder])).toEqual([
      ['Breakfast', false, 0],
      ['Lunch', false, 1],
      ['Dinner', false, 2],
      ['Other', false, 3],
    ]);
  });

  it('creates a custom category after the last one; a duplicate name (any case) is a 409', async () => {
    const created = await alice.post('/api/categories', { name: '  Snacks ' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Snacks', isCustom: true, sortOrder: 4 });
    expect((await alice.post('/api/categories', { name: 'snacks' })).status).toBe(409);
    expect((await alice.post('/api/categories', { name: 'BREAKFAST' })).status).toBe(409);
  });

  it('renames a custom category and reorders any category; built-ins cannot be renamed', async () => {
    const snacks = (await alice.post('/api/categories', { name: 'Snacks' })).body;
    const renamed = await alice.patch(`/api/categories/${snacks.id}`, { name: 'Nibbles', sortOrder: 0 });
    expect(renamed.body).toMatchObject({ name: 'Nibbles', sortOrder: 0 });
    // renaming to its own name is not a "duplicate"
    expect((await alice.patch(`/api/categories/${snacks.id}`, { name: 'nibbles' })).status).toBe(200);

    const lunch = await categoryByName(alice, 'Lunch');
    expect((await alice.patch(`/api/categories/${lunch.id}`, { name: 'Brunch' })).status).toBe(409);
    expect((await alice.patch(`/api/categories/${lunch.id}`, { sortOrder: 9 })).body.sortOrder).toBe(9);
    expect((await alice.patch(`/api/categories/${snacks.id}`, { name: 'Dinner' })).status).toBe(409);
  });

  it('deleting a custom category moves its entries to the built-in "Other"', async () => {
    const snacks = (await alice.post('/api/categories', { name: 'Snacks' })).body;
    const other = await categoryByName(alice, 'Other');
    const food = await makeFood(alice, 'Apple');
    const entry = await makeEntry(alice, { date: DAY1, categoryId: snacks.id, foodId: food.id });

    expect((await alice.del(`/api/categories/${snacks.id}`)).status).toBe(204);
    const { body } = await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`);
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({ id: entry.id, category: { id: other.id } });
    expect((await alice.get('/api/categories')).body.categories.map((c: any) => c.name)).not.toContain('Snacks');
  });

  it('refuses to delete a built-in category (409) and an unknown one (404)', async () => {
    const lunch = await categoryByName(alice, 'Lunch');
    expect((await alice.del(`/api/categories/${lunch.id}`)).status).toBe(409);
    expect(await categoryByName(alice, 'Lunch')).toBeTruthy();
    expect((await alice.del(`/api/categories/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it('with no built-in category to fall back on, delete does nothing (the Android security-review no-op)', async () => {
    // A file whose categories are all custom is the only way to get here.
    const file = {
      schemaVersion: 1, exportedAt: '2026-01-01T00:00:00Z', scope: 'full',
      mealCategories: [{ id: crypto.randomUUID(), name: 'Mine', isCustom: true, sortOrder: 0, createdDate: '2026-01-01T00:00:00Z' }],
      foodItems: [], recipes: [], mealEntries: [],
    };
    expect((await alice.call('POST', '/api/import', file)).status).toBe(200);
    const mine = (await alice.get('/api/categories')).body.categories[0];
    const reply = await alice.del(`/api/categories/${mine.id}`);
    expect(reply.status).toBe(409);
    expect((await alice.get('/api/categories')).body.categories).toHaveLength(1);
  });
});

describe('foods', () => {
  it('creates a food with nutrient facts; the server chooses the ids and ignores id/owner fields in the body', async () => {
    const stranger = crypto.randomUUID();
    const reply = await alice.post(
      '/api/foods',
      foodBody('Oats', {
        id: stranger, userId: 'someone-else', user_id: 'someone-else', isDeleted: true, gramsPerCup: 99, createdDate: 1,
        nutrientFacts: [{ id: stranger, name: 'Sodium', value: 4, unit: 'mg' }, { name: 'Sugars', value: 1, unit: 'g' }],
      }),
    );
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ name: 'Oats', isDeleted: false, gramsPerCup: 0 });
    expect(reply.body.id).not.toBe(stranger);
    expect(reply.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(reply.body.createdDate).toBe(t.td.clock.now());
    expect(reply.body.nutrientFacts.map((f: any) => [f.name, f.value, f.unit])).toEqual([['Sodium', 4, 'mg'], ['Sugars', 1, 'g']]);
    expect(reply.body.nutrientFacts.every((f: any) => f.id !== stranger)).toBe(true);
    const row = t.td.sqlite.prepare('SELECT user_id FROM food_item WHERE id = ?').get(reply.body.id) as { user_id: string };
    expect(row.user_id).toBe(alice.id);
  });

  it('lists only active foods, sorted by name, and filters by q case-insensitively', async () => {
    await makeFood(alice, 'banana');
    await makeFood(alice, 'Apple');
    const gone = await makeFood(alice, 'Apricot');
    await alice.post(`/api/foods/${gone.id}/archive`);
    expect((await alice.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Apple', 'banana']);
    expect((await alice.get('/api/foods?q=AP')).body.foods.map((f: any) => f.name)).toEqual(['Apple']);
    expect((await alice.get('/api/foods?q=zzz')).body.foods).toEqual([]);
  });

  it('a duplicate name among active foods is a 409, but an archived food does not block its name', async () => {
    const first = await makeFood(alice, 'Oats');
    expect((await alice.post('/api/foods', foodBody('OATS'))).status).toBe(409);
    await alice.post(`/api/foods/${first.id}/archive`);
    expect((await alice.post('/api/foods', foodBody('Oats'))).status).toBe(201);
  });

  it('update replaces the fields and ALL nutrient facts, and keeps a stored gramsPerCup', async () => {
    const food = await makeFood(alice, 'Oats', { nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] });
    t.td.sqlite.prepare('UPDATE food_item SET grams_per_cup = 90 WHERE id = ?').run(food.id); // as an imported file can
    const reply = await alice.put(`/api/foods/${food.id}`, foodBody('Rolled Oats', { carbsPer100g: 66, nutrientFacts: [{ name: 'Calcium', value: 12, unit: 'mg' }] }));
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: food.id, name: 'Rolled Oats', carbsPer100g: 66, gramsPerCup: 90 });
    expect(reply.body.nutrientFacts.map((f: any) => f.name)).toEqual(['Calcium']);
    // renaming a food to its own name (different case) is allowed, to another food's name is not
    expect((await alice.put(`/api/foods/${food.id}`, foodBody('rolled oats'))).status).toBe(200);
    await makeFood(alice, 'Rice');
    expect((await alice.put(`/api/foods/${food.id}`, foodBody('rice'))).status).toBe(409);
  });

  it('archive is a soft delete: gone from the list, still fetchable, still used by entries; repeating it is fine', async () => {
    const food = await makeFood(alice, 'Oats');
    const other = await categoryByName(alice, 'Other');
    const entry = await makeEntry(alice, { date: DAY1, categoryId: other.id, foodId: food.id });
    expect((await alice.post(`/api/foods/${food.id}/archive`)).status).toBe(204);
    expect((await alice.post(`/api/foods/${food.id}/archive`)).status).toBe(204);
    expect((await alice.get('/api/foods')).body.foods).toEqual([]);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ id: food.id, isDeleted: true });
    const entries = (await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries;
    expect(entries[0]).toMatchObject({ id: entry.id, food: { id: food.id, isDeleted: true } });
  });

  it('an unknown id is a 404 on get, put and archive', async () => {
    const id = crypto.randomUUID();
    expect((await alice.get(`/api/foods/${id}`)).status).toBe(404);
    expect((await alice.put(`/api/foods/${id}`, foodBody('x'))).status).toBe(404);
    expect((await alice.post(`/api/foods/${id}/archive`)).status).toBe(404);
  });
});

describe('recipes', () => {
  it('creates a recipe and answers its weight and "as made" totals', async () => {
    const oats = await makeFood(alice, 'Oats', { carbsPer100g: 60, fatPer100g: 10, proteinPer100g: 20, fiberPer100g: 5, nutrientFacts: [{ name: 'Sodium', value: 100, unit: 'mg' }] });
    const milk = await makeFood(alice, 'Milk', { carbsPer100g: 5, fatPer100g: 3, proteinPer100g: 3, fiberPer100g: 0 });
    const reply = await makeRecipe(alice, 'Porridge', [{ foodId: oats.id, portionGrams: 50 }, { foodId: milk.id, portionGrams: 200 }]);
    expect(reply.name).toBe('Porridge');
    expect(reply.ingredients).toHaveLength(2);
    expect(reply.ingredientsWeightGrams).toBe(250);
    expect(reply.totalNutrients).toMatchObject({ carbs: 40, fat: 11, protein: 16, fiber: 2.5 });
    expect(reply.totalNutrients.calories).toBe(40 * 4 + 16 * 4 + 11 * 9);
    expect(reply.totalNutrientFacts).toEqual([{ name: 'Sodium', value: 50, unit: 'mg' }]);
  });

  it('may use an archived food as an ingredient (the editor re-sends what it loaded)', async () => {
    const food = await makeFood(alice, 'Old');
    await alice.post(`/api/foods/${food.id}/archive`);
    expect((await alice.post('/api/recipes', { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: food.id, portionGrams: 10 }] })).status).toBe(201);
  });

  it('lists active recipes with q, replaces ALL ingredients on update, archives', async () => {
    const a = await makeFood(alice, 'A');
    const b = await makeFood(alice, 'B');
    const soup = await makeRecipe(alice, 'Soup', [{ foodId: a.id, portionGrams: 10 }]);
    await makeRecipe(alice, 'Salad', []);
    expect((await alice.get('/api/recipes')).body.recipes.map((r: any) => r.name)).toEqual(['Salad', 'Soup']);
    expect((await alice.get('/api/recipes?q=SOU')).body.recipes.map((r: any) => r.name)).toEqual(['Soup']);

    const updated = await alice.put(`/api/recipes/${soup.id}`, { name: 'Big Soup', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: b.id, portionGrams: 5 }, { foodId: b.id, portionGrams: 6 }] });
    expect(updated.status).toBe(200);
    expect(updated.body.ingredients.map((i: any) => [i.food.name, i.portionGrams])).toEqual([['B', 5], ['B', 6]]);
    expect((await alice.get(`/api/recipes/${soup.id}`)).body.ingredientsWeightGrams).toBe(11);

    expect((await alice.put(`/api/recipes/${soup.id}`, { name: 'salad', cookedWeightGrams: 100, servings: null, ingredients: [] })).status).toBe(409);
    expect((await alice.post(`/api/recipes/${soup.id}/archive`)).status).toBe(204);
    expect((await alice.get('/api/recipes')).body.recipes.map((r: any) => r.name)).toEqual(['Salad']);
    expect((await alice.get(`/api/recipes/${soup.id}`)).body.isDeleted).toBe(true);
  });

  it('an ingredient food that does not exist is a 400 and leaves the recipe as it was', async () => {
    const a = await makeFood(alice, 'A');
    const recipe = await makeRecipe(alice, 'R', [{ foodId: a.id, portionGrams: 10 }]);
    const reply = await alice.put(`/api/recipes/${recipe.id}`, { name: 'R2', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: crypto.randomUUID(), portionGrams: 1 }] });
    expect(reply.status).toBe(400);
    expect((await alice.get(`/api/recipes/${recipe.id}`)).body).toMatchObject({ name: 'R', ingredientsWeightGrams: 10 });
  });
});

describe('entries', () => {
  it('creates a food entry and a recipe entry; lists them hydrated by half-open range', async () => {
    const food = await makeFood(alice, 'Oats');
    const recipe = await makeRecipe(alice, 'Soup', [{ foodId: food.id, portionGrams: 100 }]);
    const lunch = await categoryByName(alice, 'Lunch');
    const created = await alice.post('/api/entries', { date: DAY1, portionGrams: 150, notes: ' big ', categoryId: lunch.id, foodId: food.id });
    t.td.clock.advance(1000);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ date: DAY1, portionGrams: 150, notes: 'big', category: { name: 'Lunch' }, food: { name: 'Oats' }, recipe: null });
    await makeEntry(alice, { date: DAY1 + DAY - 1, categoryId: lunch.id, recipeId: recipe.id });
    await makeEntry(alice, { date: DAY1 + DAY, categoryId: lunch.id, foodId: food.id }); // next day: excluded
    await makeEntry(alice, { date: DAY1 - 1, categoryId: lunch.id, foodId: food.id }); // previous day: excluded

    const { body } = await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`);
    expect(body.entries.map((e: any) => [e.date, e.food?.name ?? null, e.recipe?.name ?? null])).toEqual([
      [DAY1, 'Oats', null],
      [DAY1 + DAY - 1, null, 'Soup'],
    ]);
  });

  it('an entry has exactly one of food or recipe', async () => {
    const food = await makeFood(alice, 'Oats');
    const recipe = await makeRecipe(alice, 'Soup', []);
    const lunch = await categoryByName(alice, 'Lunch');
    const base = { date: DAY1, portionGrams: 1, categoryId: lunch.id };
    expect((await alice.post('/api/entries', base)).status).toBe(400);
    expect((await alice.post('/api/entries', { ...base, foodId: food.id, recipeId: recipe.id })).status).toBe(400);
    expect((await alice.post('/api/entries', { ...base, foodId: food.id, recipeId: null })).status).toBe(201);
    expect((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + 1}`)).body.entries).toHaveLength(1);
  });

  it('update switches an entry from a food to a recipe and clears the food', async () => {
    const food = await makeFood(alice, 'Oats');
    const recipe = await makeRecipe(alice, 'Soup', []);
    const lunch = await categoryByName(alice, 'Lunch');
    const dinner = await categoryByName(alice, 'Dinner');
    const entry = await makeEntry(alice, { date: DAY1, categoryId: lunch.id, foodId: food.id });
    const reply = await alice.put(`/api/entries/${entry.id}`, { date: DAY1 + HOUR, portionGrams: 75, notes: null, categoryId: dinner.id, recipeId: recipe.id });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: entry.id, date: DAY1 + HOUR, portionGrams: 75, food: null, recipe: { name: 'Soup' }, category: { name: 'Dinner' } });
  });

  it('delete is immediate and hard; a second delete is a 404', async () => {
    const food = await makeFood(alice, 'Oats');
    const lunch = await categoryByName(alice, 'Lunch');
    const entry = await makeEntry(alice, { date: DAY1, categoryId: lunch.id, foodId: food.id });
    expect((await alice.del(`/api/entries/${entry.id}`)).status).toBe(204);
    expect((await alice.del(`/api/entries/${entry.id}`)).status).toBe(404);
    expect(t.td.sqlite.prepare('SELECT count(*) AS n FROM meal_entry').get()).toEqual({ n: 0 });
  });
});

describe('Find in Diary (GET /api/entries/search)', () => {
  let lunch: any;
  beforeEach(async () => {
    lunch = await categoryByName(alice, 'Lunch');
  });

  it('answers the date of the MOST RECENT entry whose food name contains q, ignoring case', async () => {
    const pizza = await makeFood(alice, 'Margherita Pizza');
    await makeEntry(alice, { date: DAY0, categoryId: lunch.id, foodId: pizza.id });
    await makeEntry(alice, { date: DAY1 + 3 * HOUR, categoryId: lunch.id, foodId: pizza.id });
    await makeEntry(alice, { date: DAY1 + 2 * HOUR, categoryId: lunch.id, foodId: pizza.id });
    expect((await alice.get('/api/entries/search?q=pizza')).body).toEqual({ date: DAY1 + 3 * HOUR });
    expect((await alice.get('/api/entries/search?q=%20MARGH%20')).body).toEqual({ date: DAY1 + 3 * HOUR });
  });

  it('matches recipe names too, and archived foods', async () => {
    const food = await makeFood(alice, 'Tofu');
    const recipe = await makeRecipe(alice, 'Laksa', [{ foodId: food.id, portionGrams: 10 }]);
    await makeEntry(alice, { date: DAY0, categoryId: lunch.id, foodId: food.id });
    await makeEntry(alice, { date: DAY1, categoryId: lunch.id, recipeId: recipe.id });
    await alice.post(`/api/foods/${food.id}/archive`);
    expect((await alice.get('/api/entries/search?q=laks')).body).toEqual({ date: DAY1 });
    expect((await alice.get('/api/entries/search?q=tofu')).body).toEqual({ date: DAY0 });
  });

  it('matches the name only, never the notes; no match is { date: null }', async () => {
    const food = await makeFood(alice, 'Rice');
    await makeEntry(alice, { date: DAY1, categoryId: lunch.id, foodId: food.id, notes: 'with extra chilli' });
    expect((await alice.get('/api/entries/search?q=chilli')).body).toEqual({ date: null });
    expect((await alice.get('/api/entries/search?q=rice')).body).toEqual({ date: DAY1 });
  });

  it('treats % and _ as plain characters (the search is not a SQL LIKE)', async () => {
    const food = await makeFood(alice, '100% Juice');
    await makeEntry(alice, { date: DAY1, categoryId: lunch.id, foodId: food.id });
    expect((await alice.get('/api/entries/search?q=%25')).body).toEqual({ date: DAY1 });
    expect((await alice.get('/api/entries/search?q=_')).body).toEqual({ date: null });
  });
});

describe('copy (POST /api/entries/copy)', () => {
  let breakfast: any;
  let lunch: any;
  let oats: any;
  let soup: any;
  beforeEach(async () => {
    breakfast = await categoryByName(alice, 'Breakfast');
    lunch = await categoryByName(alice, 'Lunch');
    oats = await makeFood(alice, 'Oats');
    soup = await makeRecipe(alice, 'Soup', [{ foodId: oats.id, portionGrams: 100 }]);
  });

  const copy = (fields: Record<string, unknown>) =>
    alice.post('/api/entries/copy', {
      sourceFrom: DAY0, sourceTo: DAY1, sourceCategoryId: breakfast.id, targetCategoryId: breakfast.id, targetDayStart: DAY1, ...fields,
    });

  it('"copy from yesterday": copies yesterday\'s entries of the category onto the viewed day, keeping time of day', async () => {
    await makeEntry(alice, { date: DAY0 + 7 * HOUR + 30 * 60_000, portionGrams: 40, notes: 'warm', categoryId: breakfast.id, foodId: oats.id });
    await makeEntry(alice, { date: DAY0 + 9 * HOUR, portionGrams: 250, categoryId: breakfast.id, recipeId: soup.id });
    await makeEntry(alice, { date: DAY0 + 12 * HOUR, categoryId: lunch.id, foodId: oats.id }); // other category: not copied

    const reply = await copy({});
    expect(reply.status).toBe(201);
    expect(reply.body.entries).toHaveLength(2);
    expect(reply.body.entries.map((e: any) => [e.date, e.portionGrams, e.notes, e.food?.id ?? null, e.recipe?.id ?? null, e.category.name])).toEqual([
      [DAY1 + 7 * HOUR + 30 * 60_000, 40, 'warm', oats.id, null, 'Breakfast'],
      [DAY1 + 9 * HOUR, 250, null, null, soup.id, 'Breakfast'],
    ]);

    // Yesterday is untouched; the new entries have new ids and fresh timestamps.
    const yesterday = (await alice.get(`/api/entries?from=${DAY0}&to=${DAY1}`)).body.entries;
    expect(yesterday).toHaveLength(3);
    const copied = (await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries;
    expect(copied).toHaveLength(2);
    for (const entry of copied) {
      expect(yesterday.map((e: any) => e.id)).not.toContain(entry.id);
      expect(entry.createdDate).toBeGreaterThanOrEqual(t.td.clock.now());
      expect(entry.createdDate).toBeLessThan(t.td.clock.now() + 10);
    }
  });

  it('"copy to today": any target category, onto the day the browser names, adding to what is already there', async () => {
    const existing = await makeEntry(alice, { date: DAY1 + HOUR, categoryId: lunch.id, foodId: oats.id });
    await makeEntry(alice, { date: DAY0 + 8 * HOUR, categoryId: breakfast.id, foodId: oats.id });
    const reply = await copy({ targetCategoryId: lunch.id, targetDayStart: DAY1 + 5 * DAY });
    expect(reply.body.entries.map((e: any) => [e.date, e.category.name])).toEqual([[DAY1 + 5 * DAY + 8 * HOUR, 'Lunch']]);
    expect((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries.map((e: any) => e.id)).toEqual([existing.id]);
  });

  it('preserves enteredAmount/enteredUnit exactly (the cups fields of an imported entry)', async () => {
    const entry = await makeEntry(alice, { date: DAY0 + HOUR, categoryId: breakfast.id, foodId: oats.id });
    t.td.sqlite.prepare("UPDATE meal_entry SET entered_amount = 2, entered_unit = 'cups' WHERE id = ?").run(entry.id);
    const reply = await copy({});
    expect(reply.body.entries[0]).toMatchObject({ enteredAmount: 2, enteredUnit: 'cups' });
  });

  it('an empty source is a 201 with no entries and changes nothing', async () => {
    const reply = await copy({});
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ entries: [] });
  });

  it('the source range is half-open: an entry at the end instant belongs to the next day', async () => {
    await makeEntry(alice, { date: DAY1, categoryId: breakfast.id, foodId: oats.id });
    await makeEntry(alice, { date: DAY0, categoryId: breakfast.id, foodId: oats.id });
    expect((await copy({})).body.entries).toHaveLength(1);
  });

  it('copying can be repeated: each call adds another set (it never overwrites or removes)', async () => {
    await makeEntry(alice, { date: DAY0 + HOUR, categoryId: breakfast.id, foodId: oats.id });
    await copy({});
    await copy({});
    expect((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries).toHaveLength(2);
  });

  it('refuses to copy more than 200 entries at once (400, nothing copied), so repeated self-copies cannot double a day without limit', async () => {
    const insert = t.td.sqlite.prepare(
      "INSERT INTO meal_entry (user_id, id, date, portion_grams, created_date, updated_date, category_id, food_id) VALUES (?, ?, ?, 100, ?, ?, ?, ?)",
    );
    const add = (n: number) => {
      for (let i = 0; i < n; i++) insert.run(alice.id, crypto.randomUUID(), DAY0 + HOUR + i, DAY0, DAY0, breakfast.id, oats.id);
    };
    add(200);
    expect((await copy({})).body.entries).toHaveLength(200); // exactly the limit is fine
    add(1);
    const refused = await copy({});
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/200/);
    expect((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries).toHaveLength(200); // only the first copy
  });

  it('an unknown source or target category is a 404 and copies nothing', async () => {
    await makeEntry(alice, { date: DAY0 + HOUR, categoryId: breakfast.id, foodId: oats.id });
    expect((await copy({ sourceCategoryId: crypto.randomUUID() })).status).toBe(404);
    expect((await copy({ targetCategoryId: crypto.randomUUID() })).status).toBe(404);
    expect((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries).toEqual([]);
  });
});

describe('copy keeps the Diary order, and search/list ignore smuggled user ids', () => {
  it('copies list in the same order as their sources (the copies are all made in one instant)', async () => {
    const breakfast = await categoryByName(alice, 'Breakfast');
    const foods = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map((n) => makeFood(alice, n)));
    // created in this order, at times of day that do NOT follow the creation order
    const hours = [9, 7, 8, 11, 6, 10];
    for (const [i, food] of foods.entries()) {
      await makeEntry(alice, { date: DAY0 + hours[i]! * HOUR, portionGrams: 10, categoryId: breakfast.id, foodId: food.id });
    }
    const reply = await alice.post('/api/entries/copy', { sourceFrom: DAY0, sourceTo: DAY1, sourceCategoryId: breakfast.id, targetCategoryId: breakfast.id, targetDayStart: DAY1 });
    const names = (list: any[]) => list.map((e) => e.food.name).join('');
    expect(names(reply.body.entries)).toBe('ABCDEF');
    expect(names((await alice.get(`/api/entries?from=${DAY1}&to=${DAY1 + DAY}`)).body.entries)).toBe('ABCDEF');
  });

  it('a user id in the query string changes nothing on any GET', async () => {
    const bob = await signIn(t, 'bob');
    const lunch = await categoryByName(bob, 'Lunch');
    const food = await makeFood(bob, 'Bobs lunch');
    await makeEntry(bob, { date: DAY1, categoryId: lunch.id, foodId: food.id });
    for (const param of [`user=${bob.id}`, `userId=${bob.id}`, `user_id=${bob.id}`]) {
      expect((await alice.get(`/api/entries?from=${DAY0}&to=${DAY1 + DAY}&${param}`)).body.entries).toEqual([]);
      expect((await alice.get(`/api/entries/search?q=bobs&${param}`)).body).toEqual({ date: null });
      expect((await alice.get(`/api/foods?${param}`)).body.foods).toEqual([]);
      expect((await alice.get(`/api/export?scope=full&${param}`)).text).not.toContain('Bobs lunch');
    }
  });

  it('the entry rule is stated to the user: exactly one of a food or a recipe', async () => {
    const lunch = await categoryByName(alice, 'Lunch');
    const reply = await alice.post('/api/entries', { date: DAY1, portionGrams: 1, categoryId: lunch.id });
    expect(reply.body.error).toMatch(/Choose exactly one/);
  });
});

describe('Find in Diary with colliding ids (two users who imported the same export)', () => {
  it('searches only the caller\'s own names, even when ids are shared', async () => {
    const bob = await signIn(t, 'bob');
    // bob's entry has its own id and a LATER date, so an unfiltered scan would find it first
    const file = (name: string, entryId = '33333333-3333-4333-8333-333333333333', date = '2026-03-11T08:00:00Z') => ({
      schemaVersion: 1, exportedAt: '2026-01-01T00:00:00Z', scope: 'full',
      mealCategories: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Meals', isCustom: false, sortOrder: 0, createdDate: '2026-01-01T00:00:00Z' }],
      foodItems: [{ id: '22222222-2222-4222-8222-222222222222', name, carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, isDeleted: false, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', nutrientFacts: [] }],
      recipes: [],
      mealEntries: [{ id: entryId, date, portionGrams: 5, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', categoryID: '11111111-1111-4111-8111-111111111111', foodID: '22222222-2222-4222-8222-222222222222' }],
    });
    await alice.call('POST', '/api/import', file('Alphafood'));
    await bob.call('POST', '/api/import', file('Betafood', '44444444-4444-4444-8444-444444444444', '2026-04-01T08:00:00Z'));
    expect((await alice.get('/api/entries/search?q=alpha')).body.date).toBe(Date.parse('2026-03-11T08:00:00Z'));
    expect((await alice.get('/api/entries/search?q=beta')).body).toEqual({ date: null });
    expect((await bob.get('/api/entries/search?q=beta')).body.date).toBe(Date.parse('2026-04-01T08:00:00Z'));
    expect((await bob.get('/api/entries/search?q=alpha')).body).toEqual({ date: null });
  });
});
