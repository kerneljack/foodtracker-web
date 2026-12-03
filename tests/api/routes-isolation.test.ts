// User isolation through the HTTP API (PLAN Step 6). The most important tests in the project:
// user B, signed in, must get a 404, a refusal or an empty answer for every one of user A's ids on
// EVERY route, and must not be able to attach A's food, recipe or category to B's own data.
//
// Self-enforcing: the test enumerates `app.routes`, so a route added without a probe here fails
// `every registered route has an isolation probe` until it gets one. Each probe is the SAME request
// sent by A (accepted) and by B (refused), so a probe cannot pass by being wrong about the request.
import { afterEach, describe, expect, it } from 'vitest';
import { PUBLIC_ROUTES } from '../../src/server/app.ts';
import { READ_ONLY_GET_ROUTES } from '../../src/server/routes/index.ts';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { DAY0, DAY1, DAY, foodBody, signIn, type Reply, type Session } from './routeHelpers.ts';

const open: TestApp[] = [];
afterEach(() => {
  while (open.length) open.pop()!.cleanup();
});

interface World {
  catId: string;
  foodId: string;
  recipeId: string;
  entryId: string;
  /**
   * Strings that identify A's data: none may ever appear in anything B receives. (Not the names
   * 'A-Snacks' and 'A-Oats': names are per user, and some probes have B create its own with them.)
   */
  secrets: string[];
}

/** Two signed-in users; A owns a custom category, a food (with a nutrient), a recipe and an entry. */
async function buildWorld() {
  const t = createTestApp();
  open.push(t);
  const a = await signIn(t, 'alice');
  const b = await signIn(t, 'bob');
  const catId = (await a.post('/api/categories', { name: 'A-Snacks' })).body.id as string;
  const foodId = (await a.post('/api/foods', foodBody('A-Oats', { nutrientFacts: [{ name: 'A-Sodium', value: 4, unit: 'mg' }] }))).body.id as string;
  const recipeId = (await a.post('/api/recipes', { name: 'A-Bowl', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId, portionGrams: 100 }] })).body.id as string;
  const entryId = (await a.post('/api/entries', { date: DAY1 + 1000, portionGrams: 50, notes: 'A-secret-note', categoryId: catId, foodId })).body.id as string;
  const world: World = { catId, foodId, recipeId, entryId, secrets: [catId, foodId, recipeId, entryId, 'A-Sodium', 'A-Bowl', 'A-secret-note'] };
  return { t, a, b, world };
}

interface Probe {
  /** The request, written in terms of A's ids. */
  request: (w: World) => [method: string, path: string, body?: unknown];
  /** Status when A sends it (the control: the request is valid) and when B sends it (refused). */
  owner: number;
  attacker: number;
  /** For reads: A's reply must show A's data (so an empty answer for B means something). */
  ownerSees?: boolean | RegExp;
}

const range = `from=${DAY0}&to=${DAY1 + DAY}`;
const fileUsingAIds = (w: World) => ({
  schemaVersion: 1, exportedAt: '2026-01-01T00:00:00Z', scope: 'full',
  mealCategories: [{ id: w.catId, name: 'Imported-cat', isCustom: true, sortOrder: 0, createdDate: '2026-01-01T00:00:00Z' }],
  foodItems: [{ id: w.foodId, name: 'Imported-food', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, isDeleted: false, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', nutrientFacts: [] }],
  recipes: [],
  mealEntries: [{ id: w.entryId, date: '2026-03-11T00:00:00Z', portionGrams: 1, createdDate: '2026-01-01T00:00:00Z', updatedDate: '2026-01-01T00:00:00Z', categoryID: w.catId, foodID: w.foodId }],
});
const entryBody = (w: World, extra: Record<string, unknown> = {}) => ({ date: DAY1, portionGrams: 10, categoryId: w.catId, foodId: w.foodId, ...extra });

/** Routes that are not user data. Their own tests are in auth.test.ts. */
const NOT_USER_DATA = ['GET /api/me', 'POST /api/me/password', 'POST /api/me/sessions/sign-out-others'];

const probes: Record<string, Probe> = {
  'GET /api/categories': { request: () => ['GET', '/api/categories'], owner: 200, attacker: 200, ownerSees: true },
  'POST /api/categories': { request: () => ['POST', '/api/categories', { name: 'A-Snacks' }], owner: 409, attacker: 201 }, // names are unique per user, not globally
  'PATCH /api/categories/:id': { request: (w) => ['PATCH', `/api/categories/${w.catId}`, { name: 'pwned', sortOrder: 99 }], owner: 200, attacker: 404 },
  'DELETE /api/categories/:id': { request: (w) => ['DELETE', `/api/categories/${w.catId}`], owner: 204, attacker: 404 },

  'GET /api/foods': { request: () => ['GET', '/api/foods?q=A-Oats'], owner: 200, attacker: 200, ownerSees: true },
  'GET /api/foods/:id': { request: (w) => ['GET', `/api/foods/${w.foodId}`], owner: 200, attacker: 404, ownerSees: true },
  'POST /api/foods': { request: () => ['POST', '/api/foods', foodBody('A-Oats')], owner: 409, attacker: 201 },
  'PUT /api/foods/:id': { request: (w) => ['PUT', `/api/foods/${w.foodId}`, foodBody('pwned', { nutrientFacts: [{ name: 'x', value: 1, unit: 'g' }] })], owner: 200, attacker: 404 },
  'POST /api/foods/:id/archive': { request: (w) => ['POST', `/api/foods/${w.foodId}/archive`], owner: 204, attacker: 404 },

  'GET /api/recipes': { request: () => ['GET', '/api/recipes?q=A-Bowl'], owner: 200, attacker: 200, ownerSees: true },
  'GET /api/recipes/:id': { request: (w) => ['GET', `/api/recipes/${w.recipeId}`], owner: 200, attacker: 404, ownerSees: true },
  // B cannot put A's food into B's recipe
  'POST /api/recipes': { request: (w) => ['POST', '/api/recipes', { name: 'Steal', cookedWeightGrams: 100, servings: null, ingredients: [{ foodId: w.foodId, portionGrams: 5 }] }], owner: 201, attacker: 400 },
  'PUT /api/recipes/:id': { request: (w) => ['PUT', `/api/recipes/${w.recipeId}`, { name: 'pwned', cookedWeightGrams: 100, servings: null, ingredients: [] }], owner: 200, attacker: 404 },
  'POST /api/recipes/:id/archive': { request: (w) => ['POST', `/api/recipes/${w.recipeId}/archive`], owner: 204, attacker: 404 },

  'GET /api/entries': { request: () => ['GET', `/api/entries?${range}`], owner: 200, attacker: 200, ownerSees: true },
  // A's answer is a date; B's is { date: null }
  'GET /api/entries/search': { request: () => ['GET', '/api/entries/search?q=oats'], owner: 200, attacker: 200, ownerSees: /"date":\d+/ },
  // B cannot log A's food, recipe or category on a B entry (or any mixture)
  'POST /api/entries': { request: (w) => ['POST', '/api/entries', entryBody(w)], owner: 201, attacker: 400 },
  'PUT /api/entries/:id': { request: (w) => ['PUT', `/api/entries/${w.entryId}`, entryBody(w, { notes: 'pwned' })], owner: 200, attacker: 404 },
  'DELETE /api/entries/:id': { request: (w) => ['DELETE', `/api/entries/${w.entryId}`], owner: 204, attacker: 404 },
  // A's entries cannot be copied out, nor B's copied into A's category
  'POST /api/entries/copy': {
    request: (w) => ['POST', '/api/entries/copy', { sourceFrom: DAY1, sourceTo: DAY1 + DAY, sourceCategoryId: w.catId, targetCategoryId: w.catId, targetDayStart: DAY1 + 3 * DAY }],
    owner: 201, attacker: 404,
  },

  'GET /api/export': { request: () => ['GET', '/api/export?scope=full'], owner: 200, attacker: 200, ownerSees: true },
  // B importing a file that REUSES A's ids replaces only B's data
  // B merging a file that reuses A's ids adds to B's own data only
  'POST /api/import/merge': { request: (w) => ['POST', '/api/import/merge', fileUsingAIds(w)], owner: 200, attacker: 200 },
  'GET /api/data-summary': { request: () => ['GET', '/api/data-summary'], owner: 200, attacker: 200, ownerSees: /"entries":1/ },
  'POST /api/import': { request: (w) => ['POST', '/api/import', fileUsingAIds(w)], owner: 200, attacker: 200 },
};

const send = (who: Session, probe: Probe, w: World): Promise<Reply> => {
  const [method, path, body] = probe.request(w);
  return who.call(method, path, body);
};

const registeredKeys = (t: TestApp) =>
  t.app.routes.filter((r) => r.method !== 'ALL' && !r.path.includes('*')).map((r) => `${r.method} ${r.path}`);

describe('every registered route is accounted for', () => {
  it('every registered route has an isolation probe (or is public, or is not user data)', async () => {
    const { t } = await buildWorld();
    const expected = registeredKeys(t).filter((k) => !PUBLIC_ROUTES.includes(k) && !NOT_USER_DATA.includes(k)).sort();
    expect(Object.keys(probes).sort()).toEqual(expected);
  });

  it('the exemption lists name routes that exist', async () => {
    const { t } = await buildWorld();
    const keys = registeredKeys(t);
    for (const key of NOT_USER_DATA) expect(keys, key).toContain(key);
  });
});

describe('user B against user A\'s ids, through every route', () => {
  it('gets a refusal, a 404 or an empty answer — and nothing of A\'s ever appears in what B receives', async () => {
    const { a, b, world } = await buildWorld();
    const before = (await a.get('/api/export?scope=full')).text;
    expect(before).toContain('A-secret-note'); // not vacuous: A's export holds the secret

    for (const [name, probe] of Object.entries(probes)) {
      const reply = await send(b, probe, world);
      expect(reply.status, `${name} as the attacker`).toBe(probe.attacker);
      for (const secret of world.secrets) {
        expect(reply.text, `${name}: the attacker's answer contains ${secret}`).not.toContain(secret);
      }
    }

    // A's data is exactly as it was: nothing was changed, archived, deleted, renamed or replaced.
    expect((await a.get('/api/export?scope=full')).text).toBe(before);
  });

  it.each(Object.entries(probes))('control: the same request from the OWNER succeeds — %s', async (name, probe) => {
    const { a, world } = await buildWorld();
    const reply = await send(a, probe, world);
    expect(reply.status, `${name} as the owner`).toBe(probe.owner);
    if (probe.ownerSees) {
      const shows = probe.ownerSees instanceof RegExp ? probe.ownerSees.test(reply.text) : world.secrets.some((s) => reply.text.includes(s));
      expect(shows, `${name}: the owner's answer shows nothing of theirs`).toBe(true);
    }
  });

  it('B\'s own data is never affected by A acting on the same ids', async () => {
    // Both users hold rows with the same ids (what happens when both import the same export).
    const { a, b, world } = await buildWorld();
    expect((await b.call('POST', '/api/import', fileUsingAIds(world))).status).toBe(200);
    const bBefore = (await b.get('/api/export?scope=full')).text;

    for (const [name, probe] of Object.entries(probes)) {
      if (!['PATCH', 'PUT', 'DELETE', 'POST'].includes(probe.request(world)[0]) || name === 'POST /api/import') continue;
      await send(a, probe, world); // A edits, archives, deletes and copies
    }
    expect((await b.get('/api/export?scope=full')).text).toBe(bBefore);
    expect((await b.get(`/api/foods/${world.foodId}`)).body.name).toBe('Imported-food');
  });
});

describe('no GET changes anything (REVIEW-STEP5-FINDINGS O2)', () => {
  const dump = (t: TestApp) =>
    Object.fromEntries(
      ['users', 'meal_category', 'food_item', 'nutrient_fact', 'recipe', 'recipe_ingredient', 'meal_entry'].map((table) => [
        table,
        t.td.sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
      ]),
    );

  it('the GET routes registered are exactly the read-only allow-list', async () => {
    const { t } = await buildWorld();
    const gets = t.app.routes.filter((r) => r.method === 'GET' && !r.path.includes('*')).map((r) => `GET ${r.path}`).sort();
    expect(gets).toEqual([...READ_ONLY_GET_ROUTES].sort());
  });

  it('no handler is registered for every method (app.all) — only middleware uses ALL, and only on wildcard paths', async () => {
    const { t } = await buildWorld();
    const concreteAll = t.app.routes.filter((r) => r.method === 'ALL' && !r.path.includes('*'));
    expect(concreteAll).toEqual([]);
  });

  it('calling every GET route as the owner leaves every table exactly as it was', async () => {
    const { t, a, world } = await buildWorld();
    const before = dump(t);
    const samples: Record<string, string[]> = {
      'GET /api/health': ['/api/health'],
      'GET /api/me': ['/api/me'],
      'GET /api/categories': ['/api/categories'],
      'GET /api/foods': ['/api/foods', '/api/foods?q=oats'],
      'GET /api/foods/:id': [`/api/foods/${world.foodId}`],
      'GET /api/recipes': ['/api/recipes', '/api/recipes?q=bowl'],
      'GET /api/recipes/:id': [`/api/recipes/${world.recipeId}`],
      'GET /api/entries': [`/api/entries?${range}`],
      'GET /api/entries/search': ['/api/entries/search?q=oats'],
      'GET /api/export': ['/api/export?scope=full', '/api/export?scope=foodDatabaseAndRecipes'],
      'GET /api/data-summary': ['/api/data-summary'],
    };
    expect(Object.keys(samples).sort()).toEqual([...READ_ONLY_GET_ROUTES].sort());
    for (const paths of Object.values(samples)) {
      for (const path of paths) expect((await a.get(path)).status, path).toBe(200);
    }
    expect(dump(t)).toEqual(before);
  });

  it('a GET to a mutating path is not a way in: the same paths with GET do nothing', async () => {
    const { t, a, world } = await buildWorld();
    const before = dump(t);
    for (const path of [`/api/foods/${world.foodId}/archive`, `/api/recipes/${world.recipeId}/archive`, '/api/entries/copy', '/api/import', '/api/login', `/api/entries/${world.entryId}/delete`]) {
      const reply = await a.get(path);
      expect([404, 405].includes(reply.status), `${path} -> ${reply.status}`).toBe(true);
    }
    expect(dump(t)).toEqual(before);
  });
});

describe('the routes sit behind the sign-in gate and the Origin check', () => {
  it('every user-data route is 401 without a session, including with a forged cookie', async () => {
    const { t, world } = await buildWorld();
    for (const probe of Object.values(probes)) {
      const [method, path, body] = probe.request(world);
      expect((await t.send(method, path, body === undefined ? {} : { json: body })).status, `${method} ${path}`).toBe(401);
      expect((await t.send(method, path, { cookie: `__Host-ft_session=${'a'.repeat(43)}`, ...(body === undefined ? {} : { json: body }) })).status).toBe(401);
    }
  });

  it('every changing route refuses a request from another origin, signed in or not', async () => {
    const { a, world } = await buildWorld();
    for (const [name, probe] of Object.entries(probes)) {
      const [method, path, body] = probe.request(world);
      if (method === 'GET') continue;
      const reply = await a.call(method, path, body, { origin: 'https://evil.example' });
      expect(reply.status, `${name} from a foreign origin`).toBe(403);
      expect((await a.call(method, path, body, { origin: null })).status, `${name} with no Origin`).toBe(403);
    }
  });
});
