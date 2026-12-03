// Export and import through the API (ADR 0007 / PLAN Step 6). Ports DataTransferServiceRoomTest.kt
// (round trip with source ids preserved, replace not merge, a malformed file rejected before
// anything is deleted) and adds what the web version needs on top: the owner of imported rows
// comes from the session, a failure rolls everything back, and one user's import never touches
// another's data.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeExport, validateExport, type FoodTrackerExportDto } from '../../src/domain/index.ts';
import { IMPORT_LIMITS } from '../../src/server/validation/importLimits.ts';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { DAY1, foodBody, signIn, type Reply, type Session } from './routeHelpers.ts';

const GOLDEN = readFileSync('tests/fixtures/ios-export-v1.json', 'utf8');
const GOLDEN_IDS = { oats: 'b1111111-1111-4111-8111-111111111111', snackBar: 'b2222222-2222-4222-8222-222222222222', breakfast: 'a1111111-1111-4111-8111-111111111111', recipe: 'd1111111-1111-4111-8111-111111111111' };

let t: TestApp;
let alice: Session;
let bob: Session;
beforeEach(async () => {
  t = createTestApp();
  alice = await signIn(t, 'alice');
  bob = await signIn(t, 'bob');
});
afterEach(() => t.cleanup());

const importText = (s: Session, text: string, options: Record<string, unknown> = {}): Promise<Reply> => s.call('POST', '/api/import', undefined, { rawBody: text, ...options });
const importJson = (s: Session, value: unknown) => importText(s, JSON.stringify(value));
const exportFull = (s: Session) => s.get('/api/export?scope=full');
const exportFoods = (s: Session) => s.get('/api/export?scope=foodDatabaseAndRecipes');
/** An export as the decoded DTO, validated. */
const decoded = (reply: Reply): FoodTrackerExportDto => {
  const dto = decodeExport(reply.text);
  validateExport(dto);
  return dto;
};
/** Everything a user owns, as stored (no timestamps of the export itself). */
const rows = (userId: string) =>
  Object.fromEntries(
    ['meal_category', 'food_item', 'nutrient_fact', 'recipe', 'recipe_ingredient', 'meal_entry'].map((table) => [
      table,
      t.td.sqlite.prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY id`).all(userId),
    ]),
  );
const emptyFile = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, exportedAt: '2026-01-01T00:00:00Z', scope: 'full', mealCategories: [], foodItems: [], recipes: [], mealEntries: [], ...extra,
});
const cat = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, isCustom: false, sortOrder: 0, createdDate: '2026-01-01T00:00:00Z', ...extra });
const food = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, carbsPer100g: 1, fatPer100g: 2, proteinPer100g: 3, fiberPer100g: 4, isDeleted: false,
  createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', nutrientFacts: [], ...extra,
});
const uuid = () => crypto.randomUUID();

describe('importing the golden iOS fixture', () => {
  it('imports, preserving the source ids (lowercased), and answers what it imported', async () => {
    const reply = await importText(alice, GOLDEN);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ imported: { categories: 2, foods: 2, recipes: 1, entries: 2 } });

    const foods = (await alice.get('/api/foods')).body.foods;
    expect(foods.map((f: any) => f.name)).toEqual(['Rolled Oats']); // the archived one is not listed
    expect(foods[0]).toMatchObject({ id: GOLDEN_IDS.oats, gramsPerCup: 90 });
    expect(foods[0].nutrientFacts.map((f: any) => [f.name, f.value, f.unit])).toEqual([['Sugars', 1, 'g'], ['Sodium', 400, 'mg']]);
    expect((await alice.get(`/api/foods/${GOLDEN_IDS.snackBar}`)).body.isDeleted).toBe(true);
    expect((await alice.get('/api/categories')).body.categories.map((c: any) => c.id)).toEqual([GOLDEN_IDS.breakfast, 'a2222222-2222-4222-8222-222222222222']);
  });

  it('its entries show on the right dates, hydrated, with their cups fields kept', async () => {
    await importText(alice, GOLDEN);
    const day = (iso: string) => Date.parse(iso);
    const first = (await alice.get(`/api/entries?from=${day('2026-08-20T00:00:00Z')}&to=${day('2026-08-21T00:00:00Z')}`)).body.entries;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ date: day('2026-08-20T08:00:00Z'), portionGrams: 225, notes: 'Breakfast, felt great', enteredAmount: 2.5, enteredUnit: 'cups', food: { name: 'Rolled Oats' }, category: { name: 'Breakfast' } });
    const second = (await alice.get(`/api/entries?from=${day('2026-08-21T00:00:00Z')}&to=${day('2026-08-22T00:00:00Z')}`)).body.entries;
    expect(second[0]).toMatchObject({ date: day('2026-08-21T12:30:00Z'), notes: null, recipe: { name: 'Oatmeal Bowl' } });
    expect((await alice.get('/api/entries/search?q=oatmeal')).body).toEqual({ date: day('2026-08-21T12:30:00Z') });
  });

  it('replaces what was there rather than merging with it', async () => {
    await alice.post('/api/foods', foodBody('Stale food'));
    await alice.post('/api/categories', { name: 'Stale category' });
    await importText(alice, GOLDEN);
    expect((await alice.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Rolled Oats']);
    expect((await alice.get('/api/categories')).body.categories.map((c: any) => c.name)).toEqual(['Breakfast', 'Snacks']);
  });
});

describe('export', () => {
  it('is a download of a valid ADR 0007 file: strict dates, lowercase ids, no nulls, no database bookkeeping', async () => {
    await importText(alice, GOLDEN);
    const reply = await exportFull(alice);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-type')).toMatch(/^application\/json/);
    expect(reply.headers.get('content-disposition')).toMatch(/^attachment; filename="foodtracker-full-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(reply.headers.get('cache-control')).toBe('no-store');

    const text = reply.text;
    for (const [, value] of text.matchAll(/"(?:exportedAt|createdDate|updatedDate|date)": "([^"]*)"/g)) {
      expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/); // never ".000Z": iOS would reject the whole file
    }
    for (const [, value] of text.matchAll(/"(?:id|foodID|recipeID|categoryID)": "([^"]*)"/g)) expect(value).toBe(value!.toLowerCase());
    expect(text).not.toMatch(/: null/);
    expect(text).not.toMatch(/user_?id/i);
    expect(text).not.toContain(alice.id);
    const dto = decoded(reply);
    expect(dto).toMatchObject({ schemaVersion: 1, scope: 'full' });
    expect(dto.mealEntries.map((e) => e.id)).toEqual(['f1111111-1111-4111-8111-111111111111', 'f2222222-2222-4222-8222-222222222222']);
  });

  it('full includes archived foods and recipes; foodDatabaseAndRecipes has no entries but all categories', async () => {
    await importText(alice, GOLDEN);
    const full = decoded(await exportFull(alice));
    expect(full.foodItems.map((f) => f.name).sort()).toEqual(['Discontinued Snack Bar', 'Rolled Oats']);
    const partial = decoded(await exportFoods(alice));
    expect(partial).toMatchObject({ scope: 'foodDatabaseAndRecipes', mealEntries: [] });
    expect(partial.mealCategories).toHaveLength(2);
    expect(partial.foodItems.map((f) => f.name)).toEqual(['Rolled Oats']); // the archived, unreferenced one is out
    expect(partial.recipes).toHaveLength(1);
  });

  it('foodDatabaseAndRecipes includes an ARCHIVED food that an active recipe uses (the iOS bug), so the file re-imports', async () => {
    const used = (await alice.post('/api/foods', foodBody('Used then archived'))).body;
    const unused = (await alice.post('/api/foods', foodBody('Archived, unused'))).body;
    await alice.post('/api/recipes', { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: used.id, portionGrams: 10 }] });
    await alice.post(`/api/foods/${used.id}/archive`);
    await alice.post(`/api/foods/${unused.id}/archive`);

    const reply = await exportFoods(alice);
    const dto = decoded(reply); // validateExport throws if the recipe's food is missing from the file
    expect(dto.foodItems.map((f) => f.name)).toEqual(['Used then archived']);
    expect(dto.foodItems[0]!.isDeleted).toBe(true);
    expect((await importText(bob, reply.text)).status).toBe(200);
  });

  it('a food used only by an ARCHIVED recipe is left out of foodDatabaseAndRecipes, along with that recipe', async () => {
    const f = (await alice.post('/api/foods', foodBody('Only in old recipe'))).body;
    const r = (await alice.post('/api/recipes', { name: 'Old', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: f.id, portionGrams: 10 }] })).body;
    await alice.post(`/api/recipes/${r.id}/archive`);
    await alice.post(`/api/foods/${f.id}/archive`);
    const dto = decoded(await exportFoods(alice));
    expect(dto.recipes).toEqual([]);
    expect(dto.foodItems).toEqual([]);
  });

  it('the scope is required and must be one of the two', async () => {
    for (const q of ['', '?scope=', '?scope=everything', '?scope=FULL', '?scope=full&scope=x']) {
      const reply = await alice.get(`/api/export${q}`);
      expect(reply.status, q).toBe(q === '?scope=full&scope=x' ? 200 : 400);
    }
  });
});

describe('round trip: export -> wipe -> import reproduces the same data', () => {
  const normalised = (text: string) => ({ ...JSON.parse(text), exportedAt: 'ignored' });

  it('with the golden fixture, source ids and every field preserved', async () => {
    await importText(alice, GOLDEN);
    const first = (await exportFull(alice)).text;

    expect((await importJson(alice, emptyFile())).status).toBe(200); // wipe
    expect((await alice.get('/api/foods')).body.foods).toEqual([]);
    expect(decoded(await exportFull(alice)).mealEntries).toEqual([]);

    expect((await importText(alice, first)).status).toBe(200);
    expect(normalised((await exportFull(alice)).text)).toEqual(normalised(first));
  });

  it('with data made through the API, including an archived food and a custom category with entries', async () => {
    const snacks = (await alice.post('/api/categories', { name: 'Snacks' })).body;
    const oats = (await alice.post('/api/foods', foodBody('Oats', { nutrientFacts: [{ name: 'Sodium', value: 3, unit: 'mg' }, { name: 'Vitamin D', value: 2, unit: '\u00B5g' }] }))).body;
    const old = (await alice.post('/api/foods', foodBody('Old'))).body;
    const bowl = (await alice.post('/api/recipes', { name: 'Bowl', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: oats.id, portionGrams: 60 }, { foodId: old.id, portionGrams: 40 }] })).body;
    await alice.post('/api/entries', { date: DAY1, portionGrams: 30, notes: 'n', categoryId: snacks.id, foodId: oats.id });
    await alice.post('/api/entries', { date: DAY1 + 5000, portionGrams: 90, categoryId: snacks.id, recipeId: bowl.id });
    await alice.post(`/api/foods/${old.id}/archive`);

    const first = (await exportFull(alice)).text;
    await importJson(alice, emptyFile());
    await importText(alice, first);
    expect(normalised((await exportFull(alice)).text)).toEqual(normalised(first));
    // and it computes the same: the recipe's totals survive
    expect((await alice.get(`/api/recipes/${bowl.id}`)).body.ingredientsWeightGrams).toBe(100);
    expect(decoded(await exportFoods(alice)).foodItems.map((f) => f.name).sort()).toEqual(['Oats', 'Old']);
  });

  it('moves between users: bob imports alice\'s export and gets his own identical copy', async () => {
    await importText(alice, GOLDEN);
    const exported = (await exportFull(alice)).text;
    expect((await importText(bob, exported)).status).toBe(200);
    expect(normalised((await exportFull(bob)).text)).toEqual(normalised(exported));
    // same ids, two owners, no collision
    expect(t.td.sqlite.prepare('SELECT count(*) AS n FROM food_item WHERE id = ?').get(GOLDEN_IDS.oats)).toEqual({ n: 2 });
  });
});

describe('a bad file leaves the database untouched', () => {
  const dangling = () =>
    emptyFile({
      mealCategories: [cat(uuid(), 'X')],
      mealEntries: [{ id: uuid(), date: '2026-01-01T00:00:00Z', portionGrams: 1, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', categoryID: uuid(), foodID: uuid() }],
    });

  async function assertRejected(text: string, status: number, message: RegExp) {
    await importText(alice, GOLDEN);
    await alice.post('/api/foods', foodBody('Mine'));
    const before = rows(alice.id);
    const bobBefore = rows(bob.id);
    const reply = await importText(alice, text);
    expect(reply.status).toBe(status);
    expect(reply.body.error).toMatch(message);
    expect(rows(alice.id), 'the user\'s data must be untouched').toEqual(before);
    expect(rows(bob.id)).toEqual(bobBefore);
  }

  it('not JSON, not an object, an empty body', async () => {
    await assertRejected('{oops', 400, /not valid JSON/i);
    await assertRejected('[]', 400, /file/i);
    await assertRejected('', 400, /not valid JSON/i);
  });

  it('a wrong shape: names the field', async () => {
    await assertRejected(JSON.stringify(emptyFile({ mealCategories: 'no' })), 400, /mealCategories/);
    await assertRejected(JSON.stringify(emptyFile({ scope: 'partial' })), 400, /scope/);
  });

  it('a newer schemaVersion', async () => {
    await assertRejected(JSON.stringify(emptyFile({ schemaVersion: 2 })), 400, /newer format/i);
  });

  it('a dangling reference (checked before anything is deleted)', async () => {
    await assertRejected(JSON.stringify(dangling()), 400, /corrupted or invalid/i);
  });

  it('a duplicate id', async () => {
    const id = uuid();
    await assertRejected(JSON.stringify(emptyFile({ mealCategories: [cat(id, 'A'), cat(id.toUpperCase(), 'B')] })), 400, /share the id/);
  });

  it('a non-finite number (1e999) and a NUL in a name', async () => {
    const withInfinity = JSON.stringify(emptyFile({ foodItems: [food(uuid(), 'F')] })).replace('"carbsPer100g":1', '"carbsPer100g":1e999');
    await assertRejected(withInfinity, 400, /finite/);
    await assertRejected(JSON.stringify(emptyFile({ foodItems: [food(uuid(), 'a\0b')] })), 400, /NUL/);
  });

  it('a wrong content type is a 415', async () => {
    const reply = await importText(alice, GOLDEN, { contentType: 'text/plain' });
    expect(reply.status).toBe(415);
    expect((await alice.get('/api/foods')).body.foods).toEqual([]);
  });

  it('a failure in the middle of the replace rolls everything back (the transaction really is one)', async () => {
    await importText(alice, GOLDEN);
    const before = rows(alice.id);
    // Passes decoding and validation, then fails when written: NaN is bound as NULL, which violates NOT NULL.
    // The data layer is called directly because the HTTP decoder (rightly) refuses to produce a NaN.
    const poisoned = decodeExport(JSON.stringify(emptyFile({ mealCategories: [cat(uuid(), 'New')], foodItems: [food(uuid(), 'Good'), food(uuid(), 'Bad')] })));
    poisoned.foodItems[1]!.carbsPer100g = Number.NaN;
    expect(() => t.td.data.transfer.importReplace(alice.id, poisoned)).toThrow();
    expect(rows(alice.id), 'the deletes must have been rolled back').toEqual(before);
    expect((await alice.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Rolled Oats']);
  });
});

describe('an import only ever touches the importing user', () => {
  it('alice\'s import leaves bob\'s data byte-for-byte alone, even when both hold the same ids', async () => {
    await importText(bob, GOLDEN);
    await bob.post('/api/foods', foodBody('Bob only'));
    const bobBefore = rows(bob.id);
    const bobExport = (await exportFull(bob)).text;

    await importText(alice, GOLDEN); // the same ids as bob's
    await importJson(alice, emptyFile({ mealCategories: [cat(GOLDEN_IDS.breakfast, 'Alice breakfast')], foodItems: [food(GOLDEN_IDS.oats, 'Alice oats')] }));
    await importJson(alice, emptyFile()); // alice wipes everything

    expect(rows(bob.id)).toEqual(bobBefore);
    expect((await exportFull(bob)).text).toBe(bobExport);
  });

  it('a file cannot name its owner: user_id / userId keys anywhere in it are ignored', async () => {
    const file = JSON.parse(GOLDEN);
    const plant = (value: any) => {
      if (Array.isArray(value)) value.forEach(plant);
      else if (value && typeof value === 'object') {
        value.user_id = bob.id;
        value.userId = bob.id;
        Object.values(value).forEach(plant);
      }
    };
    plant(file);
    file.user_id = bob.id;
    expect((await importJson(alice, file)).status).toBe(200);

    expect(rows(bob.id)).toEqual({ meal_category: expect.any(Array), food_item: [], nutrient_fact: [], recipe: [], recipe_ingredient: [], meal_entry: [] });
    expect((rows(bob.id) as any).meal_category).toHaveLength(4); // only bob's four defaults
    expect((rows(alice.id) as any).food_item).toHaveLength(2);
    expect((await alice.get('/api/foods')).body.foods).toHaveLength(1);
    expect((await bob.get('/api/foods')).body.foods).toEqual([]);
  });

  it('a file with no categories leaves the user with the four defaults (nowhere to put an entry otherwise)', async () => {
    await importJson(alice, emptyFile());
    expect((await alice.get('/api/categories')).body.categories.map((c: any) => c.name)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Other']);
  });

  it('removing a user removes what they imported and nothing of anyone else\'s', async () => {
    await importText(alice, GOLDEN);
    await importText(bob, GOLDEN);
    t.td.data.users.remove(alice.id);
    expect(rows(alice.id)).toEqual({ meal_category: [], food_item: [], nutrient_fact: [], recipe: [], recipe_ingredient: [], meal_entry: [] });
    expect((rows(bob.id) as any).meal_entry).toHaveLength(2);
  });
});

describe('import limits (on top of the 20 MB body cap)', () => {
  const L = IMPORT_LIMITS;
  const many = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

  it('too many items of any kind is a 400 that names the kind', async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ['categories', { mealCategories: many(L.categories + 1, (i) => cat(uuid(), `c${i}`)) }, /categories/],
      ['foods', { foodItems: many(L.foods + 1, (i) => food(uuid(), `f${i}`)) }, /foods/],
      ['facts per food', { foodItems: [food(uuid(), 'F', { nutrientFacts: many(L.factsPerFood + 1, (i) => ({ id: uuid(), name: `n${i}`, value: 1, unit: 'g' })) })] }, /nutrient facts/],
    ];
    for (const [what, extra, message] of cases) {
      const reply = await importJson(alice, emptyFile(extra));
      expect(reply.status, what).toBe(400);
      expect(reply.body.error, what).toMatch(message);
    }
    expect((await alice.get('/api/categories')).body.categories).toHaveLength(4); // untouched
  });

  it('over-long names, units and notes are a 400', async () => {
    const id = uuid();
    const longNames: Record<string, unknown>[] = [
      { mealCategories: [cat(uuid(), 'x'.repeat(L.name + 1))] },
      { foodItems: [food(uuid(), 'x'.repeat(L.name + 1))] },
      { foodItems: [food(uuid(), 'F', { nutrientFacts: [{ id: uuid(), name: 'x'.repeat(L.name + 1), value: 1, unit: 'g' }] })] },
      { foodItems: [food(uuid(), 'F', { nutrientFacts: [{ id: uuid(), name: 'n', value: 1, unit: 'x'.repeat(L.unit + 1) }] })] },
      { mealCategories: [cat(id, 'C')], foodItems: [food(uuid(), 'F')], recipes: [{ id: uuid(), name: 'x'.repeat(L.name + 1), isDeleted: false, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', ingredients: [] }] },
    ];
    for (const extra of longNames) expect((await importJson(alice, emptyFile(extra))).status, JSON.stringify(extra).slice(0, 60)).toBe(400);

    const fid = uuid();
    const entryFile = (notes: string) => emptyFile({
      mealCategories: [cat(id, 'C')], foodItems: [food(fid, 'F')],
      mealEntries: [{ id: uuid(), date: '2026-01-01T00:00:00Z', portionGrams: 1, notes, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', categoryID: id, foodID: fid }],
    });
    expect((await importJson(alice, entryFile('n'.repeat(L.notes + 1)))).status).toBe(400);
    expect((await importJson(alice, entryFile('n'.repeat(L.notes)))).status).toBe(200);
  });

  it('a file at the limits of what a real export holds still imports', async () => {
    const reply = await importJson(alice, emptyFile({ mealCategories: many(L.categories, (i) => cat(uuid(), `c${i}`)), foodItems: many(2000, (i) => food(uuid(), `f${i}`, { nutrientFacts: many(5, (j) => ({ id: uuid(), name: `n${j}`, value: j, unit: 'mg' })) })) }));
    expect(reply.status).toBe(200);
    expect(reply.body.imported).toMatchObject({ categories: L.categories, foods: 2000 });
  });

  it('a body over 20 MB is a 413 (the cap for this one path), and over 64 KB is fine here', async () => {
    const big = JSON.stringify(emptyFile({ mealCategories: [cat(uuid(), 'x'.repeat(100_000))] }));
    expect(big.length).toBeGreaterThan(64 * 1024);
    expect((await importText(alice, big)).status).toBe(400); // too-long name, but it got past the 64 KB cap
    const huge = ' '.repeat(20 * 1024 * 1024 + 1);
    expect((await importText(alice, huge)).status).toBe(413);
  });

  describe('one import at a time (a pile-up of large imports used to exhaust memory)', () => {
    /** Starts an import whose body stays open until `finish()` is called, so the request is genuinely "in flight".
     *  It declares its Content-Length (as a browser does), so the handler, not the body-limit middleware, waits for the body. */
    const startHeldImport = (s: Session, path = '/api/import', length = Buffer.byteLength(GOLDEN)) => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
      const init = { method: 'POST', headers: { origin: 'https://food.test', cookie: s.cookie, 'content-type': 'application/json', 'content-length': String(length) }, body, duplex: 'half' } as RequestInit;
      const response = t.app.request(`https://food.test${path}`, init, { incoming: { socket: { remoteAddress: '10.0.0.5' } } } as never);
      return {
        response,
        finish: (text: string) => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      };
    };

    for (const path of ['/api/import', '/api/import/merge']) {
      it(`refuses a second ${path} with 429 while one is running, then works again afterwards`, async () => {
        const held = startHeldImport(alice, path);
        await new Promise((resolve) => setTimeout(resolve, 50)); // let the first request reach the point where it waits for its body
        const second = await s_post(bob, path);
        expect(second.status).toBe(429);
        expect(second.text).toMatch(/Another import is running/);

        held.finish(GOLDEN);
        expect((await held.response).status).toBe(200);
        expect((await s_post(bob, path)).status).toBe(200); // the lock was released
      });
    }

    it('releases the lock when the file is bad', async () => {
      const bad = 'not json';
      const held = startHeldImport(alice, '/api/import', bad.length);
      await new Promise((resolve) => setTimeout(resolve, 50));
      held.finish(bad);
      expect((await held.response).status).toBe(400);
      expect((await importText(bob, GOLDEN)).status).toBe(200);
    });

    const s_post = (s: Session, path: string) => importText(s, GOLDEN, { }).then((r) => (path === '/api/import' ? r : s.call('POST', path, undefined, { rawBody: GOLDEN })));
  });

  it('refuses dates outside 1900..2999 that the app could not write back out (an export would fail with a 500)', async () => {
    const file = JSON.parse(GOLDEN) as { mealCategories: { createdDate: string }[] };
    for (const date of ['0000-01-01T00:00:00+01:00', '9999-12-31T23:59:59-05:00']) {
      file.mealCategories[0]!.createdDate = date;
      const replace = await importText(alice, JSON.stringify(file));
      expect(replace.status, `replace ${date}`).toBe(400);
      expect(replace.text).toMatch(/date out of range.*1900 and 2999/);
      const merge = await alice.call('POST', '/api/import/merge', undefined, { rawBody: JSON.stringify(file) });
      expect(merge.status, `merge ${date}`).toBe(400);
    }
    expect((await exportFull(alice)).status).toBe(200); // nothing was stored, so export still works
  });
});
