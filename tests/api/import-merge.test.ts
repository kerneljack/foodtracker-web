// The non-destructive import ("add the file's data to mine"): nothing is deleted; new things are
// added; anything that already exists takes the file's values (the import wins); items are matched
// by id, and categories / active foods / active recipes also by name. See src/server/data/merge.ts.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeExport } from '../../src/domain/index.ts';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { foodBody, signIn, type Reply, type Session } from './routeHelpers.ts';

const GOLDEN = readFileSync('tests/fixtures/ios-export-v1.json', 'utf8');
const ISO = '2026-01-01T00:00:00Z';
const uuid = () => crypto.randomUUID();

let t: TestApp;
let alice: Session;
let bob: Session;
beforeEach(async () => {
  t = createTestApp();
  alice = await signIn(t, 'alice');
  bob = await signIn(t, 'bob');
});
afterEach(() => t.cleanup());

const merge = (s: Session, file: unknown | string): Promise<Reply> =>
  s.call('POST', '/api/import/merge', undefined, { rawBody: typeof file === 'string' ? file : JSON.stringify(file) });
const exportFull = async (s: Session) => ({ ...JSON.parse((await s.get('/api/export?scope=full')).text), exportedAt: 'ignored' });
const rows = (userId: string) =>
  Object.fromEntries(
    ['meal_category', 'food_item', 'nutrient_fact', 'recipe', 'recipe_ingredient', 'meal_entry'].map((table) => [table, t.td.sqlite.prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY id`).all(userId)]),
  );

const file = (parts: Record<string, unknown[]> = {}, scope = 'full') => ({ schemaVersion: 1, exportedAt: ISO, scope, mealCategories: [], foodItems: [], recipes: [], mealEntries: [], ...parts });
const cat = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, isCustom: false, sortOrder: 0, createdDate: ISO, ...extra });
const food = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, carbsPer100g: 1, fatPer100g: 2, proteinPer100g: 3, fiberPer100g: 4, isDeleted: false, createdDate: ISO, updatedDate: '2026-02-02T00:00:00Z', nutrientFacts: [], ...extra,
});
const recipe = (id: string, name: string, ingredients: { id: string; foodID: string; portionGrams: number }[], extra: Record<string, unknown> = {}) => ({
  id, name, isDeleted: false, createdDate: ISO, updatedDate: '2026-02-02T00:00:00Z', ingredients, ...extra,
});
const entry = (id: string, categoryID: string, target: { foodID?: string; recipeID?: string }, extra: Record<string, unknown> = {}) => ({
  id, date: '2026-03-01T12:00:00Z', portionGrams: 100, createdDate: ISO, updatedDate: '2026-03-01T12:00:00Z', categoryID, ...target, ...extra,
});

/** What the user has, by name, in the order the apps list it. */
const state = async (s: Session) => {
  const full = await exportFull(s);
  return {
    categories: full.mealCategories.map((c: any) => c.name),
    foods: full.foodItems.map((f: any) => `${f.name}${f.isDeleted ? ' (archived)' : ''}`).sort(),
    recipes: full.recipes.map((r: any) => r.name).sort(),
    entries: full.mealEntries.length,
  };
};

describe('it only adds and updates: nothing is ever deleted', () => {
  it('keeps the existing diary, foods, recipes and categories, and adds what is new', async () => {
    const lunch = (await alice.get('/api/categories')).body.categories[1];
    const mine = (await alice.post('/api/foods', foodBody('My porridge'))).body;
    await alice.post('/api/recipes', { name: 'My soup', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: mine.id, portionGrams: 50 }] });
    await alice.post('/api/entries', { date: Date.parse('2026-03-01T08:00:00Z'), portionGrams: 80, notes: 'kept', categoryId: lunch.id, foodId: mine.id });

    const c = uuid(), f = uuid();
    const reply = await merge(alice, file({ mealCategories: [cat(c, 'Snacks', { isCustom: true })], foodItems: [food(f, 'Phone apple')], mealEntries: [entry(uuid(), c, { foodID: f })] }));
    expect(reply.status).toBe(200);
    expect(reply.body.merged).toMatchObject({ categories: { added: 1 }, foods: { added: 1, matched: 0 }, recipes: { added: 0 }, entries: { added: 1, matched: 0 } });

    expect(await state(alice)).toEqual({
      categories: ['Breakfast', 'Lunch', 'Dinner', 'Other', 'Snacks'],
      foods: ['My porridge', 'Phone apple'],
      recipes: ['My soup'],
      entries: 2,
    });
    expect((await alice.get(`/api/entries?from=${Date.parse('2026-03-01T00:00:00Z')}&to=${Date.parse('2026-03-02T00:00:00Z')}`)).body.entries.map((e: any) => e.notes).sort()).toEqual(['kept', null]);
  });

  it('a Food Database & Recipes file adds its foods and leaves the diary alone (the point of this import)', async () => {
    const lunch = (await alice.get('/api/categories')).body.categories[1];
    const rice = (await alice.post('/api/foods', foodBody('Rice'))).body;
    await alice.post('/api/entries', { date: Date.now(), portionGrams: 150, categoryId: lunch.id, foodId: rice.id });
    const before = await state(alice);

    const reply = await merge(alice, file({ foodItems: [food(uuid(), 'Tofu')], mealCategories: [cat(uuid(), 'Lunch')] }, 'foodDatabaseAndRecipes'));
    expect(reply.status).toBe(200);
    const after = await state(alice);
    expect(after.entries).toBe(1);
    expect(after.foods).toEqual(['Rice', 'Tofu']);
    expect(after.categories).toEqual(before.categories); // "Lunch" was recognised, not doubled
  });

  it('merging the same file again changes nothing', async () => {
    const lunch = (await alice.get('/api/categories')).body.categories[1];
    const oats = uuid();
    const f = file({
      mealCategories: [cat(lunch.id, 'Lunch'), cat(uuid(), 'Snacks', { isCustom: true })],
      foodItems: [food(oats, 'Oats', { nutrientFacts: [{ id: uuid(), name: 'Sodium', value: 4, unit: 'mg' }] })],
      recipes: [recipe(uuid(), 'Bowl', [{ id: uuid(), foodID: oats, portionGrams: 60 }])],
      mealEntries: [entry(uuid(), lunch.id, { foodID: oats })],
    });
    const first = await merge(alice, f);
    expect(first.body.merged).toMatchObject({ foods: { added: 1 }, recipes: { added: 1 }, entries: { added: 1 }, categories: { added: 1 } });
    const afterFirst = await exportFull(alice);
    const second = await merge(alice, f);
    expect(second.body.merged).toMatchObject({
      categories: { added: 0, matched: 2 }, // Lunch (by id) and Snacks (now here)
      foods: { added: 0, matched: 1 },
      recipes: { added: 0, matched: 1 },
      entries: { added: 0, matched: 1 },
    });
    expect(await exportFull(alice)).toEqual(afterFirst);
  });

  it("another user's data is not touched, and a user_id written into the file means nothing", async () => {
    await bob.post('/api/foods', foodBody('Bob only'));
    const bobBefore = rows(bob.id);
    const f = file({ foodItems: [food(uuid(), 'Alice gets this', { user_id: bob.id, userId: bob.id })] });
    (f as Record<string, unknown>)['user_id'] = bob.id;
    expect((await merge(alice, f)).status).toBe(200);
    expect(rows(bob.id)).toEqual(bobBefore);
    expect((await alice.get('/api/foods')).body.foods.map((x: any) => x.name)).toEqual(['Alice gets this']);
  });
});

describe('the file wins when something exists on both sides', () => {
  it('a food with the same id takes the file\'s values and ALL of its facts; its own history stays', async () => {
    const id = uuid();
    await merge(alice, file({ foodItems: [food(id, 'Oats', { carbsPer100g: 10, nutrientFacts: [{ id: uuid(), name: 'Sodium', value: 1, unit: 'mg' }] })] }));
    const today = (await alice.get('/api/categories')) && Date.now();
    const lunch = (await alice.get('/api/categories')).body.categories[1];
    const logged = (await alice.post('/api/entries', { date: Date.now(), portionGrams: 50, categoryId: lunch.id, foodId: id })).body;
    const createdBefore = (await alice.get(`/api/foods/${id}`)).body.createdDate;

    const reply = await merge(alice, file({ foodItems: [food(id, 'Rolled Oats', { carbsPer100g: 66, isDeleted: true, createdDate: '2020-01-01T00:00:00Z', updatedDate: '2026-05-05T00:00:00Z', nutrientFacts: [{ id: uuid(), name: 'Sugars', value: 1.5, unit: 'g' }] })] }));
    expect(reply.body.merged.foods).toEqual({ added: 0, matched: 1, matchedByName: 0 });
    const now = (await alice.get(`/api/foods/${id}`)).body;
    expect(now).toMatchObject({ name: 'Rolled Oats', carbsPer100g: 66, isDeleted: true, updatedDate: Date.parse('2026-05-05T00:00:00Z'), createdDate: createdBefore });
    expect(now.nutrientFacts.map((n: any) => [n.name, n.value])).toEqual([['Sugars', 1.5]]); // the old Sodium fact is replaced, not kept
    expect((await alice.get(`/api/entries?from=${today - 86_400_000}&to=${today + 86_400_000}`)).body.entries.map((e: any) => e.id)).toEqual([logged.id]); // the entry still points at it
  });

  it('a recipe takes the file\'s name and ingredients; an entry takes every field, including its category', async () => {
    const oats = uuid(), milk = uuid(), r = uuid(), e = uuid();
    const dinner = (await alice.get('/api/categories')).body.categories[2];
    await merge(alice, file({
      mealCategories: [cat(dinner.id, 'Dinner')],
      foodItems: [food(oats, 'Oats'), food(milk, 'Milk')],
      recipes: [recipe(r, 'Porridge', [{ id: uuid(), foodID: oats, portionGrams: 50 }])],
      mealEntries: [entry(e, dinner.id, { recipeID: r }, { portionGrams: 100, notes: 'old' })],
    }));
    const breakfast = (await alice.get('/api/categories')).body.categories[0];

    const reply = await merge(alice, file({
      mealCategories: [cat(breakfast.id, 'Breakfast')],
      foodItems: [food(oats, 'Oats'), food(milk, 'Milk')],
      recipes: [recipe(r, 'Porridge deluxe', [{ id: uuid(), foodID: milk, portionGrams: 200 }, { id: uuid(), foodID: oats, portionGrams: 20 }])],
      mealEntries: [entry(e, breakfast.id, { foodID: milk }, { portionGrams: 250, notes: 'new', date: '2026-04-01T09:30:00Z' })],
    }));
    expect(reply.body.merged).toMatchObject({ recipes: { matched: 1, added: 0 }, entries: { matched: 1, added: 0 } });
    const r2 = (await alice.get(`/api/recipes/${r}`)).body;
    expect(r2.name).toBe('Porridge deluxe');
    expect(r2.ingredients.map((i: any) => [i.food.name, i.portionGrams]).sort()).toEqual([['Milk', 200], ['Oats', 20]]);
    const e2 = (await exportFull(alice)).mealEntries.find((x: any) => x.id === e);
    expect(e2).toMatchObject({ categoryID: breakfast.id, foodID: milk, portionGrams: 250, notes: 'new', date: '2026-04-01T09:30:00Z' });
    expect(e2.recipeID).toBeUndefined(); // switched from a recipe to a food, cleanly
  });

  it('a category with the same id takes the file\'s name but keeps its place; new categories go after the existing ones', async () => {
    const existing = (await alice.get('/api/categories')).body.categories;
    await merge(alice, file({ mealCategories: [cat(existing[3].id, 'Everything else', { sortOrder: 0 }), cat(uuid(), 'Snacks', { isCustom: true, sortOrder: 0 }), cat(uuid(), 'Supper', { isCustom: true, sortOrder: 1 })] }));
    const positions = Object.fromEntries((await alice.get('/api/categories')).body.categories.map((c: any) => [c.name, c.sortOrder]));
    expect(positions).toEqual({ Breakfast: 0, Lunch: 1, Dinner: 2, 'Everything else': 3, Snacks: 4, Supper: 5 }); // renamed by the file but still in its place; the new two after the old four
  });
});

describe('items are recognised by name too, so a second device does not double everything', () => {
  it('the four default categories of another device are the same four, and its entries land in ours', async () => {
    const mine = (await alice.get('/api/categories')).body.categories;
    const theirBreakfast = uuid(), theirLunch = uuid();
    const f = uuid();
    const reply = await merge(alice, file({
      mealCategories: [cat(theirBreakfast, 'breakfast'), cat(theirLunch, 'LUNCH', { sortOrder: 1 })],
      foodItems: [food(f, 'Egg')],
      mealEntries: [entry(uuid(), theirBreakfast, { foodID: f }), entry(uuid(), theirLunch, { foodID: f })],
    }));
    expect(reply.body.merged.categories).toEqual({ added: 0, matched: 2, matchedByName: 2 });
    expect((await alice.get('/api/categories')).body.categories.map((c: any) => c.id)).toEqual(mine.map((c: any) => c.id));
    const entries = (await exportFull(alice)).mealEntries;
    expect(entries.map((e: any) => e.categoryID).sort()).toEqual([mine[0].id, mine[1].id].sort());
  });

  it('an active food with the same name (any case) is the same food: it is updated, and the file\'s recipes and entries are redirected to it', async () => {
    const ours = (await alice.post('/api/foods', foodBody('oats', { carbsPer100g: 5 }))).body;
    const theirs = uuid(), r = uuid();
    const lunch = (await alice.get('/api/categories')).body.categories[1];
    const reply = await merge(alice, file({
      mealCategories: [cat(lunch.id, 'Lunch')],
      foodItems: [food(theirs, 'Oats', { carbsPer100g: 66 })],
      recipes: [recipe(r, 'Bowl', [{ id: uuid(), foodID: theirs, portionGrams: 40 }])],
      mealEntries: [entry(uuid(), lunch.id, { foodID: theirs })],
    }));
    expect(reply.body.merged.foods).toEqual({ added: 0, matched: 1, matchedByName: 1 });
    const foods = (await alice.get('/api/foods')).body.foods;
    expect(foods).toHaveLength(1);
    expect(foods[0]).toMatchObject({ id: ours.id, name: 'Oats', carbsPer100g: 66 }); // our id, the file's values
    expect((await alice.get(`/api/recipes/${r}`)).body.ingredients[0].food.id).toBe(ours.id);
    expect((await exportFull(alice)).mealEntries[0].foodID).toBe(ours.id);
  });

  it('an archived food is not matched by name: a name can be reused', async () => {
    const old = (await alice.post('/api/foods', foodBody('Oats'))).body;
    await alice.post(`/api/foods/${old.id}/archive`);
    const theirs = uuid();
    const reply = await merge(alice, file({ foodItems: [food(theirs, 'Oats')] }));
    expect(reply.body.merged.foods).toEqual({ added: 1, matched: 0, matchedByName: 0 });
    expect(await state(alice).then((s) => s.foods)).toEqual(['Oats', 'Oats (archived)']);
  });

  it('an archived food in the file never takes over an active one of the same name', async () => {
    const ours = (await alice.post('/api/foods', foodBody('Oats', { carbsPer100g: 5 }))).body;
    await merge(alice, file({ foodItems: [food(uuid(), 'Oats', { isDeleted: true, carbsPer100g: 99 })] }));
    expect((await alice.get(`/api/foods/${ours.id}`)).body).toMatchObject({ carbsPer100g: 5, isDeleted: false });
    expect(await state(alice).then((s) => s.foods)).toEqual(['Oats', 'Oats (archived)']);
  });

  it('an active recipe with the same name is the same recipe', async () => {
    const f = (await alice.post('/api/foods', foodBody('Egg'))).body;
    const ours = (await alice.post('/api/recipes', { name: 'omelette', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: f.id, portionGrams: 60 }] })).body;
    const reply = await merge(alice, file({ foodItems: [food(f.id, 'Egg')], recipes: [recipe(uuid(), 'Omelette', [{ id: uuid(), foodID: f.id, portionGrams: 120 }])] }));
    expect(reply.body.merged.recipes).toEqual({ added: 0, matched: 1, matchedByName: 1 });
    const recipes = (await alice.get('/api/recipes')).body.recipes;
    expect(recipes).toHaveLength(1);
    expect([recipes[0].id, recipes[0].name, recipes[0].ingredientsWeightGrams]).toEqual([ours.id, 'Omelette', 120]);
  });

  it('a nutrient-fact id that belongs to a different food here stays theirs; the incoming fact gets a new id', async () => {
    const shared = uuid();
    const a = uuid();
    await merge(alice, file({ foodItems: [food(a, 'A food', { nutrientFacts: [{ id: shared, name: 'Sodium', value: 1, unit: 'mg' }] })] }));
    const b = uuid();
    const reply = await merge(alice, file({ foodItems: [food(b, 'B food', { nutrientFacts: [{ id: shared, name: 'Calcium', value: 2, unit: 'mg' }] })] }));
    expect(reply.status).toBe(200);
    expect((await alice.get(`/api/foods/${a}`)).body.nutrientFacts.map((n: any) => [n.id, n.name])).toEqual([[shared, 'Sodium']]);
    const bFacts = (await alice.get(`/api/foods/${b}`)).body.nutrientFacts;
    expect(bFacts.map((n: any) => n.name)).toEqual(['Calcium']);
    expect(bFacts[0].id).not.toBe(shared);
  });
});

describe('a real iPhone-shaped file (the golden fixture) into an account that already has the default categories', () => {
  it('adds its foods, recipe and entries, recognises Breakfast, adds Snacks after Other, and points the entries at our Breakfast', async () => {
    const mine = (await alice.get('/api/categories')).body.categories;
    const reply = await merge(alice, GOLDEN);
    expect(reply.status).toBe(200);
    expect(reply.body.merged).toEqual({
      categories: { added: 1, matched: 1, matchedByName: 1 },
      foods: { added: 2, matched: 0, matchedByName: 0 },
      recipes: { added: 1, matched: 0, matchedByName: 0 },
      entries: { added: 2, matched: 0, matchedByName: 0 },
    });
    const categories = (await alice.get('/api/categories')).body.categories;
    expect(categories.map((c: any) => c.name)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Other', 'Snacks']);
    expect(categories[0].id).toBe(mine[0].id); // our Breakfast, not the file's
    const entries = (await exportFull(alice)).mealEntries;
    expect(entries.map((e: any) => e.categoryID)).toEqual([mine[0].id, mine[0].id]);
    expect(entries.map((e: any) => e.date)).toEqual(['2026-08-20T08:00:00Z', '2026-08-21T12:30:00Z']);
    expect((await alice.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Rolled Oats']); // the archived one stays archived
  });
});

describe('a bad file or a failure changes nothing', () => {
  it('refuses unreadable, mis-shaped, newer and dangling files with a reason, and leaves the data as it was', async () => {
    await alice.post('/api/foods', foodBody('Keep me'));
    const before = rows(alice.id);
    const golden = JSON.parse(GOLDEN);
    const dangling = { ...golden, mealEntries: [{ ...golden.mealEntries[0], categoryID: 'A9999999-9999-4999-8999-999999999999' }] };
    for (const [bad, message] of [
      ['not json', /not valid JSON/],
      [JSON.stringify({ ...golden, schemaVersion: 2 }), /newer format/],
      [JSON.stringify({ ...golden, mealCategories: 'no' }), /mealCategories/],
      [JSON.stringify(dangling), /corrupted or invalid/],
    ] as const) {
      const reply = await merge(alice, bad);
      expect(reply.status, bad.slice(0, 30)).toBe(400);
      expect(reply.body.error).toMatch(message);
    }
    expect(rows(alice.id)).toEqual(before);
  });

  it('a failure half-way rolls back everything it had done', async () => {
    const c = uuid();
    const dto = decodeExport(JSON.stringify(file({ mealCategories: [cat(c, 'Added first')], foodItems: [food(uuid(), 'Good'), food(uuid(), 'Bad')] })));
    dto.foodItems[1]!.carbsPer100g = Number.NaN; // the decoder refuses a NaN, so it is planted afterwards: NOT NULL fails at the second food
    await alice.post('/api/foods', foodBody('Mine'));
    const before = rows(alice.id);
    expect(() => t.td.data.transfer.importMerge(alice.id, dto)).toThrow();
    expect(rows(alice.id)).toEqual(before);
  });

  it('is limited like the other imports (size, wrong content type)', async () => {
    const tooLong = file({ foodItems: [food(uuid(), 'x'.repeat(201))] });
    const reply = await merge(alice, tooLong);
    expect(reply.status).toBe(400);
    expect(reply.body.error).toMatch(/too large/i);
    expect((await alice.call('POST', '/api/import/merge', undefined, { rawBody: '{}', contentType: 'text/plain' })).status).toBe(415);
    expect((await state(alice)).foods).toEqual([]);
  });
});

describe('size', () => {
  it('accepts a file far larger than an ordinary request (it has the import size limit, not the 64 KB one)', async () => {
    const foods = Array.from({ length: 1500 }, (_, i) => food(uuid(), `Food number ${i}`));
    const body = JSON.stringify(file({ foodItems: foods }));
    expect(body.length).toBeGreaterThan(64 * 1024);
    const reply = await merge(alice, body);
    expect(reply.status).toBe(200);
    expect(reply.body.merged.foods.added).toBe(1500);
  });
});

describe('GET /api/data-summary', () => {
  it('counts what the signed-in user has, and only that', async () => {
    expect((await alice.get('/api/data-summary')).body).toEqual({ categories: 4, foods: 0, recipes: 0, entries: 0 });
    await merge(alice, GOLDEN);
    expect((await alice.get('/api/data-summary')).body).toEqual({ categories: 5, foods: 2, recipes: 1, entries: 2 }); // archived foods count: they are stored
    expect((await bob.get('/api/data-summary')).body).toEqual({ categories: 4, foods: 0, recipes: 0, entries: 0 });
  });
});
