// A food can carry a memo and typical weights ("1 sausage" = 45 g, "1 tin" = 415 g) that the Diary shows when the food is logged:
// validated on every write, kept through an edit unless the update says otherwise, exported and imported (a merge never erases what a file
// does not carry), and never mixed up between users.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './appHelpers.ts';
import { foodBody, signIn, type Reply, type Session } from './routeHelpers.ts';

let t: TestApp;
let alice: Session;
let bob: Session;
beforeEach(async () => {
  t = createTestApp();
  alice = await signIn(t, 'alice');
  bob = await signIn(t, 'bob');
});
afterEach(() => t.cleanup());

const create = (s: Session, name: string, extra: Record<string, unknown> = {}) => s.post('/api/foods', foodBody(name, extra));
const sausage = { label: '1 sausage', grams: 45 };
const tin = { label: '1 tin', grams: 415.5 };

describe('saving a food with a note and typical weights', () => {
  it('stores and answers them; a food without has no note and an empty list', async () => {
    const reply = await create(alice, 'Sausages', { note: ' pack of 8, cooked ', portions: [sausage, tin] });
    expect(reply.status).toBe(201);
    expect(reply.body.note).toBe('pack of 8, cooked');
    expect(reply.body.portions).toEqual([sausage, tin]);
    const plain = (await create(alice, 'Plain')).body;
    expect(plain.note).toBeNull();
    expect(plain.portions).toEqual([]);
    const listed = (await alice.get('/api/foods')).body.foods.find((f: any) => f.name === 'Sausages');
    expect(listed.portions).toEqual([sausage, tin]);
  });

  it('refuses a weight that is not above 0, a missing label, too many weights or a too long note, saves nothing, and says which', async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ portions: [{ label: 'x', grams: 0 }] }, /Typical weight 1/],
      [{ portions: [{ label: 'x', grams: -5 }] }, /Typical weight 1/],
      [{ portions: [{ label: 'x', grams: 'lots' }] }, /Typical weight 1/],
      [{ portions: [sausage, { label: '  ', grams: 10 }] }, /Typical weight 2: the label/],
      [{ portions: Array.from({ length: 21 }, (_, i) => ({ label: `w${i}`, grams: 1 })) }, /Typical weights/],
      [{ portions: 'nope' }, /Typical weights/],
      [{ note: 'x'.repeat(501) }, /note/i],
      [{ note: 7 }, /note/i],
    ];
    for (const [extra, message] of cases) {
      const reply = await create(alice, 'Bad', extra);
      expect(reply.status, JSON.stringify(extra).slice(0, 60)).toBe(400);
      expect(reply.body.error).toMatch(message);
    }
    expect((await alice.get('/api/foods')).body.foods).toEqual([]);
  });

  it('treats an empty note as no note', async () => {
    expect((await create(alice, 'A', { note: '   ' })).body.note).toBeNull();
    expect((await create(alice, 'B', { note: null })).body.note).toBeNull();
  });
});

describe('editing a food', () => {
  it('keeps them when the update does not mention them, replaces them, and clears them with null / an empty list', async () => {
    const food = (await create(alice, 'Sausages', { note: 'pack of 8', portions: [sausage] })).body;
    const keep = await alice.put(`/api/foods/${food.id}`, foodBody('Sausages, renamed'));
    expect(keep.body).toMatchObject({ name: 'Sausages, renamed', note: 'pack of 8', portions: [sausage] });
    const replace = await alice.put(`/api/foods/${food.id}`, foodBody('Sausages', { note: 'pack of 6', portions: [tin] }));
    expect(replace.body).toMatchObject({ note: 'pack of 6', portions: [tin] });
    const clear = await alice.put(`/api/foods/${food.id}`, foodBody('Sausages', { note: null, portions: [] }));
    expect(clear.body).toMatchObject({ note: null, portions: [] });
    const again = await alice.put(`/api/foods/${food.id}`, foodBody('Sausages', { portions: [sausage] }));
    const cleared = await alice.put(`/api/foods/${food.id}`, foodBody('Sausages', { portions: null }));
    expect(again.body.portions).toEqual([sausage]);
    expect(cleared.body.portions).toEqual([]);
  });

  it('refuses a bad weight on an update and leaves the food as it was', async () => {
    const food = (await create(alice, 'Sausages', { portions: [sausage] })).body;
    expect((await alice.put(`/api/foods/${food.id}`, foodBody('Sausages', { portions: [{ label: 'x', grams: 0 }] }))).status).toBe(400);
    expect((await alice.get(`/api/foods/${food.id}`)).body.portions).toEqual([sausage]);
  });

  it('is private: one user never sees the other\'s note or weights', async () => {
    await create(alice, 'Alice food', { note: 'alice only', portions: [sausage] });
    await create(bob, 'Bob food');
    expect((await bob.get('/api/foods')).body.foods.map((f: any) => [f.name, f.note, f.portions])).toEqual([['Bob food', null, []]]);
  });

  it('shows the food\'s note and weights on a diary entry that uses it', async () => {
    const food = (await create(alice, 'Sausages', { note: 'pack of 8', portions: [sausage] })).body;
    const category = (await alice.get('/api/categories')).body.categories[0];
    const entry = await alice.post('/api/entries', { foodId: food.id, categoryId: category.id, date: Date.UTC(2026, 2, 10, 12), portionGrams: 90 });
    expect(entry.status).toBe(201);
    expect(entry.body.food).toMatchObject({ note: 'pack of 8', portions: [sausage] });
  });
});

describe('export and import', () => {
  const exportFull = async (s: Session) => (await s.get('/api/export?scope=full')).text;
  const send = (s: Session, path: string, file: unknown): Promise<Reply> => s.call('POST', path, undefined, { rawBody: typeof file === 'string' ? file : JSON.stringify(file) });

  it('writes them as optional keys (none for a plain food), and a replace-all import brings them back', async () => {
    const food = (await create(alice, 'Sausages', { note: 'pack of 8', portions: [sausage, tin] })).body;
    await create(alice, 'Plain');
    const text = await exportFull(alice);
    const file = JSON.parse(text);
    expect(file.foodItems.find((f: any) => f.name === 'Sausages')).toMatchObject({ note: 'pack of 8', portions: [sausage, tin] });
    const plain = file.foodItems.find((f: any) => f.name === 'Plain');
    expect('note' in plain || 'portions' in plain).toBe(false);
    expect((await send(alice, '/api/import', text)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ note: 'pack of 8', portions: [sausage, tin] });
  });

  it('refuses a file with a weight that is not above 0, or too long a note, and changes nothing', async () => {
    const food = (await create(alice, 'Sausages', { portions: [sausage] })).body;
    const file = JSON.parse(await exportFull(alice));
    file.foodItems[0].portions = [{ label: 'x', grams: 0 }];
    expect((await send(alice, '/api/import', file)).status).toBe(400);
    file.foodItems[0].portions = [sausage];
    file.foodItems[0].note = 'x'.repeat(501);
    expect((await send(alice, '/api/import', file)).status).toBe(400);
    expect((await alice.get(`/api/foods/${food.id}`)).body.portions).toEqual([sausage]);
  });

  it('refuses a typical weight with a blank name, and stores a blank note as none, as the API does', async () => {
    const food = (await create(alice, 'Sausages', { portions: [sausage] })).body;
    const file = JSON.parse(await exportFull(alice));
    file.foodItems[0].portions = [{ label: '   ', grams: 45 }];
    const refused = await send(alice, '/api/import', file);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/no name/);
    file.foodItems[0].portions = [{ label: '  1 sausage  ', grams: 45 }];
    file.foodItems[0].note = '   ';
    expect((await send(alice, '/api/import', file)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ note: null, portions: [{ label: '1 sausage', grams: 45 }] });
  });

  it('a merge keeps this account\'s note and weights when the file has none, and takes the file\'s when it has some', async () => {
    const food = (await create(alice, 'Sausages', { note: 'pack of 8', portions: [sausage] })).body;
    const file = JSON.parse((await alice.get('/api/export?scope=foodDatabaseAndRecipes')).text);
    delete file.foodItems[0].note;
    delete file.foodItems[0].portions;
    file.foodItems[0].name = 'Sausages, renamed by the file';
    expect((await send(alice, '/api/import/merge', file)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ name: 'Sausages, renamed by the file', note: 'pack of 8', portions: [sausage] });
    file.foodItems[0].note = 'pack of 6';
    file.foodItems[0].portions = [tin];
    expect((await send(alice, '/api/import/merge', file)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ note: 'pack of 6', portions: [tin] });
  });

  it('a file from before notes existed still imports, with foods that have none', async () => {
    await create(alice, 'Sausages');
    const file = JSON.parse(await exportFull(alice));
    for (const f of file.foodItems) {
      delete f.note;
      delete f.portions;
    }
    expect((await send(alice, '/api/import', file)).status).toBe(200);
    expect((await alice.get('/api/foods')).body.foods[0]).toMatchObject({ note: null, portions: [] });
  });
});
