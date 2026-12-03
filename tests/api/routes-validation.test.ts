// Bad input is a 400 with a message, never a 500 and never a write (REVIEW-STEP5-FINDINGS O3).
// JSON cannot carry NaN or Infinity, but `1e999` parses to Infinity in JavaScript, so raw bodies
// are used where the literal text matters.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { DAY0, DAY1, foodBody, signIn, type Session } from './routeHelpers.ts';

let t: TestApp;
let alice: Session;
let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  t = createTestApp();
  alice = await signIn(t, 'alice');
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  // A 500 is logged by app.onError. No test in this file may produce one.
  expect(errorLog, 'a request caused an unhandled error (a 500)').not.toHaveBeenCalled();
  errorLog.mockRestore();
  t.cleanup();
});

const count = (table: string) => (t.td.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const raw = (path: string, rawBody: string, method = 'POST') => alice.call(method, path, undefined, { rawBody });
const lunchId = async () => (await alice.get('/api/categories')).body.categories[1].id as string;
const BIG = 'x'.repeat(5000);

describe('bodies that are not what the route expects', () => {
  const writes: [string, string][] = [
    ['POST', '/api/categories'],
    ['PATCH', `/api/categories/${crypto.randomUUID()}`],
    ['POST', '/api/foods'],
    ['PUT', `/api/foods/${crypto.randomUUID()}`],
    ['POST', '/api/recipes'],
    ['PUT', `/api/recipes/${crypto.randomUUID()}`],
    ['POST', '/api/entries'],
    ['PUT', `/api/entries/${crypto.randomUUID()}`],
    ['POST', '/api/entries/copy'],
  ];

  it.each(writes)('%s %s rejects malformed JSON, a non-object body and a wrong content type', async (method, path) => {
    for (const body of ['{not json', '[]', '"text"', '12', 'null', '']) {
      expect((await raw(path, body, method)).status, `${method} ${path} body ${JSON.stringify(body)}`).toBe(400);
    }
    expect((await alice.call(method, path, undefined, { rawBody: '{}', contentType: 'text/plain' })).status).toBe(415);
    expect((await alice.call(method, path, undefined, { rawBody: '{}', contentType: null })).status).toBe(415);
    expect((await alice.call(method, path, {})).status, 'an empty object').toBeLessThan(500);
  });

  // Some junk is legitimately fine (a category needs only a name), so this asserts "never a 500";
  // the afterEach above also fails on any logged unhandled error.
  it.each(writes)('%s %s survives a pile of junk values for every field (never a 5xx)', async (method, path) => {
    const junk: unknown[] = [null, true, false, 0, -1, 1.5, 1e300, '', ' ', 'x', BIG, [], {}, [1], { a: 1 }, ['x'], '\0', '00000000-0000-0000-0000-000000000000'];
    const fields = ['name', 'sortOrder', 'carbsPer100g', 'fatPer100g', 'proteinPer100g', 'fiberPer100g', 'nutrientFacts', 'ingredients', 'date', 'portionGrams', 'notes', 'categoryId', 'foodId', 'recipeId', 'sourceFrom', 'sourceTo', 'sourceCategoryId', 'targetCategoryId', 'targetDayStart'];
    for (const field of fields) {
      for (const value of junk) {
        const reply = await alice.call(method, path, { [field]: value });
        expect(reply.status, `${method} ${path} {${field}: ${JSON.stringify(value)?.slice(0, 30)}}`).toBeLessThan(500);
      }
    }
  });
});

describe('foods', () => {
  const bad = (extra: Record<string, unknown>) => alice.post('/api/foods', foodBody('Oats', extra));

  it('rejects non-finite, negative, absurd and mistyped numbers', async () => {
    for (const field of ['carbsPer100g', 'fatPer100g', 'proteinPer100g', 'fiberPer100g']) {
      for (const value of [-1, 100_001, '10', null, true, [], {}]) {
        expect((await bad({ [field]: value })).status, `${field}=${JSON.stringify(value)}`).toBe(400);
      }
      // Infinity can only arrive as the text 1e999
      const text = JSON.stringify(foodBody('Oats')).replace(`"${field}":10`, `"${field}":1e999`).replace(`"${field}":5`, `"${field}":1e999`).replace(`"${field}":8`, `"${field}":1e999`).replace(`"${field}":2`, `"${field}":1e999`);
      expect(text).toContain('1e999');
      expect((await raw('/api/foods', text)).status, `${field}=1e999`).toBe(400);
    }
    expect(count('food_item')).toBe(0);
  });

  it('a macro is required, not defaulted', async () => {
    const { fiberPer100g: _omitted, ...rest } = foodBody('Oats');
    expect((await alice.post('/api/foods', rest)).status).toBe(400);
  });

  it('rejects a missing, blank, over-long or NUL-containing name, with a message', async () => {
    for (const name of [undefined, '', '   ', 'x'.repeat(201), 'a\0b', 42, null, ['a']]) {
      const reply = await bad({ name });
      expect(reply.status, JSON.stringify(name)?.slice(0, 20)).toBe(400);
      expect(reply.body.error).toMatch(/name/i);
    }
    expect((await bad({ name: 'x'.repeat(200) })).status).toBe(201);
  });

  it('rejects bad nutrient facts: unit, name, value, shape and count', async () => {
    const fact = { name: 'Sodium', value: 4, unit: 'mg' };
    for (const nutrientFacts of [
      [{ ...fact, unit: 'kg' }],
      [{ ...fact, unit: '\u03BCg' }], // Greek mu (U+03BC): looks like the micro sign, would be silently 1,000,000x wrong
      [{ ...fact, unit: 'ug' }],
      [{ ...fact, unit: undefined }],
      [{ ...fact, name: '' }],
      [{ ...fact, name: 'x'.repeat(201) }],
      [{ ...fact, value: -1 }],
      [{ ...fact, value: '4' }],
      [{ ...fact, value: 1e10 }],
      ['Sodium'],
      [null],
      'Sodium',
      {},
      Array.from({ length: 101 }, () => fact),
    ]) {
      expect((await bad({ nutrientFacts })).status, JSON.stringify(nutrientFacts)?.slice(0, 40)).toBe(400);
    }
    expect(count('food_item')).toBe(0);
    // The micro sign (U+00B5) and the other two units are accepted.
    expect((await bad({ nutrientFacts: [{ name: 'A', value: 1, unit: '\u00B5g' }, { name: 'B', value: 1, unit: 'g' }, { name: 'C', value: 0, unit: 'mg' }] })).status).toBe(201);
  });

  it('an infinite nutrient value written as 1e999 is a 400', async () => {
    const text = '{"name":"X","carbsPer100g":1,"fatPer100g":1,"proteinPer100g":1,"fiberPer100g":1,"nutrientFacts":[{"name":"N","value":1e999,"unit":"g"}]}';
    expect((await raw('/api/foods', text)).status).toBe(400);
  });

  it('a failed update changes nothing', async () => {
    const food = (await alice.post('/api/foods', foodBody('Oats', { nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] }))).body;
    expect((await alice.put(`/api/foods/${food.id}`, foodBody('Oats', { carbsPer100g: -5 }))).status).toBe(400);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ carbsPer100g: 10, nutrientFacts: [{ name: 'Sodium' }] });
  });
});

describe('recipes', () => {
  const food = async () => (await alice.post('/api/foods', foodBody('Oats'))).body.id as string;

  it('rejects bad ingredients: ids, grams, shape and count', async () => {
    const id = await food();
    for (const ingredients of [
      [{ foodId: 'not-a-uuid', portionGrams: 10 }],
      [{ foodId: id.replace(/-/g, ''), portionGrams: 10 }],
      [{ foodId: `${id}0`, portionGrams: 10 }],
      [{ foodId: id, portionGrams: 0 }],
      [{ foodId: id, portionGrams: -1 }],
      [{ foodId: id, portionGrams: 1_000_001 }],
      [{ foodId: id, portionGrams: '10' }],
      [{ foodId: id }],
      [{ portionGrams: 10 }],
      [null],
      ['x'],
      'x',
      Array.from({ length: 201 }, () => ({ foodId: id, portionGrams: 1 })),
    ]) {
      expect((await alice.post('/api/recipes', { name: 'R', ingredients })).status, JSON.stringify(ingredients)?.slice(0, 40)).toBe(400);
    }
    expect(count('recipe')).toBe(0);
  });

  it('accepts an upper-case id and stores it lowercase', async () => {
    const id = await food();
    const reply = await alice.post('/api/recipes', { name: 'R', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: id.toUpperCase(), portionGrams: 10 }] });
    expect(reply.status).toBe(201);
    expect(reply.body.ingredients[0].food.id).toBe(id);
  });
});

describe('entries', () => {
  let lunch: string;
  let foodId: string;
  beforeEach(async () => {
    lunch = await lunchId();
    foodId = (await alice.post('/api/foods', foodBody('Oats'))).body.id;
  });
  const entry = (extra: Record<string, unknown>) => ({ date: DAY1, portionGrams: 100, categoryId: lunch, foodId, ...extra });

  it('rejects a bad date, portion, notes, category or food', async () => {
    for (const bad of [
      { date: null }, { date: '2026-03-11T00:00:00Z' }, { date: 1.5 }, { date: -1e15 }, { date: 1e15 }, { date: Date.UTC(1800, 0, 1) }, { date: Date.UTC(3500, 0, 1) },
      { portionGrams: 0 }, { portionGrams: -5 }, { portionGrams: '100' }, { portionGrams: 1e9 }, { portionGrams: null },
      { notes: 5 }, { notes: BIG }, { notes: 'a\0b' },
      { categoryId: 'x' }, { categoryId: null }, { categoryId: undefined },
      { foodId: 'x' }, { foodId: 5 },
    ]) {
      expect((await alice.post('/api/entries', entry(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(count('meal_entry')).toBe(0);
  });

  it('an unknown category, food or recipe id is a 400, not a 500 (and not a way to probe other users)', async () => {
    expect((await alice.post('/api/entries', entry({ categoryId: crypto.randomUUID() }))).status).toBe(400);
    expect((await alice.post('/api/entries', entry({ foodId: crypto.randomUUID() }))).status).toBe(400);
    expect((await alice.post('/api/entries', entry({ foodId: null, recipeId: crypto.randomUUID() }))).status).toBe(400);
    expect(count('meal_entry')).toBe(0);
  });

  it('empty notes are stored as no notes', async () => {
    expect((await alice.post('/api/entries', entry({ notes: '   ' }))).body.notes).toBeNull();
  });
});

describe('ranges and queries', () => {
  it('rejects a missing, malformed, reversed, empty or too-wide from/to', async () => {
    const list = (q: string) => alice.get(`/api/entries${q}`);
    for (const q of [
      '', `?from=${DAY0}`, `?to=${DAY1}`, '?from=NaN&to=5', `?from=abc&to=${DAY1}`, `?from=1e3&to=${DAY1}`, `?from=-1&to=${DAY1}`, `?from=${DAY0}.5&to=${DAY1}`,
      `?from=${DAY1}&to=${DAY0}`, `?from=${DAY0}&to=${DAY0}`, `?from=${DAY0}&to=${DAY0 + 500 * 86_400_000}`,
      '?from=99999999999999999999&to=1', `?from=${DAY0}&to=%20${DAY1}`, `?from=${DAY0}&from=${DAY0}&to=`,
    ]) {
      expect((await list(q)).status, q).toBe(400);
    }
    expect((await list(`?from=${DAY0}&to=${DAY1}`)).status).toBe(200);
  });

  it('search needs a non-blank, bounded q', async () => {
    for (const q of ['', '?q=', '?q=%20%20', `?q=${'x'.repeat(101)}`]) {
      expect((await alice.get(`/api/entries/search${q}`)).status, q).toBe(400);
    }
    expect((await alice.get(`/api/entries/search?q=${'x'.repeat(100)}`)).status).toBe(200);
  });

  it('list filters (q) are bounded too', async () => {
    expect((await alice.get(`/api/foods?q=${'x'.repeat(101)}`)).status).toBe(400);
    expect((await alice.get(`/api/recipes?q=${'x'.repeat(101)}`)).status).toBe(400);
  });

  it('a copy needs a real, bounded source range and valid ids', async () => {
    const lunch = await lunchId();
    const ok = { sourceFrom: DAY0, sourceTo: DAY1, sourceCategoryId: lunch, targetCategoryId: lunch, targetDayStart: DAY1 };
    expect((await alice.post('/api/entries/copy', ok)).status).toBe(201);
    for (const bad of [
      { sourceFrom: DAY1, sourceTo: DAY0 }, { sourceFrom: DAY0, sourceTo: DAY0 }, { sourceFrom: DAY0, sourceTo: DAY0 + 37 * 3_600_000 },
      { sourceFrom: '0' }, { sourceTo: 1.5 }, { targetDayStart: null }, { targetDayStart: 1e18 },
      { sourceCategoryId: 'x' }, { targetCategoryId: undefined },
    ]) {
      expect((await alice.post('/api/entries/copy', { ...ok, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });
});

describe('ids in the address', () => {
  it('a malformed id is a 400 on every route that takes one', async () => {
    for (const id of ['x', '123', 'not-a-uuid', '00000000-0000-0000-0000-00000000000g', `${crypto.randomUUID()}0`]) {
      for (const [method, path] of [
        ['PATCH', `/api/categories/${id}`], ['DELETE', `/api/categories/${id}`],
        ['GET', `/api/foods/${id}`], ['PUT', `/api/foods/${id}`], ['POST', `/api/foods/${id}/archive`],
        ['GET', `/api/recipes/${id}`], ['PUT', `/api/recipes/${id}`], ['POST', `/api/recipes/${id}/archive`],
        ['PUT', `/api/entries/${id}`], ['DELETE', `/api/entries/${id}`],
      ] as const) {
        const reply = await alice.call(method, path, method === 'GET' || method === 'DELETE' ? undefined : foodBody('x'));
        expect(reply.status, `${method} ${path}`).toBe(400);
      }
    }
  });

  it('an upper-case id is understood (ids are case-insensitive, stored lowercase)', async () => {
    const food = (await alice.post('/api/foods', foodBody('Oats'))).body;
    expect((await alice.get(`/api/foods/${food.id.toUpperCase()}`)).status).toBe(200);
  });
});

describe('prototype pollution and mass assignment', () => {
  it('__proto__ / constructor keys in a body are inert', async () => {
    const text = '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"x":1}},"name":"Evil","carbsPer100g":1,"fatPer100g":1,"proteinPer100g":1,"fiberPer100g":1}';
    expect((await raw('/api/foods', text)).status).toBe(201);
    expect(({} as Record<string, unknown>)['isAdmin']).toBeUndefined();
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });
});

describe('size limits', () => {
  it('a body over 64 KB is a 413 on a normal route', async () => {
    const reply = await raw('/api/foods', JSON.stringify(foodBody('x', { nutrientFacts: [], padding: 'y'.repeat(70_000) })));
    expect(reply.status).toBe(413);
  });
});
