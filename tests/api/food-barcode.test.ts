// A food can remember the barcode it was added from (the barcode lookup, docs/adr/0010): stored in Open Food Facts' form, checked, kept
// through an edit, exported and imported (a merge never erases one it is not given), and never mixed up between users.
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

describe('saving a food with a barcode', () => {
  it('stores a valid barcode and answers it; a food without one has null', async () => {
    const lentils = await create(alice, 'TRS Brown Lentils', { barcode: '5017689065690' });
    expect(lentils.status).toBe(201);
    expect(lentils.body.barcode).toBe('5017689065690');
    expect((await create(alice, 'Plain')).body.barcode).toBeNull();
    const list = (await alice.get('/api/foods')).body.foods;
    expect(list.find((f: any) => f.name === 'TRS Brown Lentils').barcode).toBe('5017689065690');
  });

  it('writes a UPC-A the way Open Food Facts does (a leading zero), and accepts spaces and dashes typed in groups', async () => {
    expect((await create(alice, 'Cola', { barcode: '036000291452' })).body.barcode).toBe('0036000291452');
    expect((await create(alice, 'Beans', { barcode: '5 017689 065690' })).body.barcode).toBe('5017689065690');
    expect((await create(alice, 'Short', { barcode: '73513537' })).body.barcode).toBe('73513537');
  });

  it('treats null and an empty string as "no barcode"', async () => {
    expect((await create(alice, 'A', { barcode: null })).body.barcode).toBeNull();
    expect((await create(alice, 'B', { barcode: '' })).body.barcode).toBeNull();
  });

  it('refuses a number that fails the check digit, has the wrong length or has letters, saying what is wrong, and saves nothing', async () => {
    for (const [bad, message] of [
      ['5017689065691', /last digit does not match/],
      ['12345', /8, 12 or 13 digits/],
      ['50176x9065690', /digits only/],
    ] as const) {
      const reply = await create(alice, 'Bad', { barcode: bad });
      expect(reply.status, bad).toBe(400);
      expect(reply.body.error).toMatch(message);
    }
    expect((await create(alice, 'Bad', { barcode: 5017689065690 })).status).toBe(400); // a number, not text
    expect((await alice.get('/api/foods')).body.foods).toEqual([]);
  });
});

describe('editing a food', () => {
  it('keeps the barcode when the update does not mention it, replaces it, and clears it with null', async () => {
    const food = (await create(alice, 'Lentils', { barcode: '5017689065690' })).body;
    const keep = await alice.put(`/api/foods/${food.id}`, foodBody('Lentils, renamed'));
    expect(keep.body).toMatchObject({ name: 'Lentils, renamed', barcode: '5017689065690' });
    const replace = await alice.put(`/api/foods/${food.id}`, foodBody('Lentils', { barcode: '4006381333931' }));
    expect(replace.body.barcode).toBe('4006381333931');
    const clear = await alice.put(`/api/foods/${food.id}`, foodBody('Lentils', { barcode: null }));
    expect(clear.body.barcode).toBeNull();
  });

  it('refuses a bad barcode on an update and leaves the food as it was', async () => {
    const food = (await create(alice, 'Lentils', { barcode: '5017689065690' })).body;
    expect((await alice.put(`/api/foods/${food.id}`, foodBody('Lentils', { barcode: '5017689065699' }))).status).toBe(400);
    expect((await alice.get(`/api/foods/${food.id}`)).body.barcode).toBe('5017689065690');
  });

  it('is private: two users can hold the same barcode, and one never sees the other\'s', async () => {
    await create(alice, 'Alice lentils', { barcode: '5017689065690' });
    await create(bob, 'Bob lentils', { barcode: '5017689065690' });
    expect((await alice.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Alice lentils']);
    expect((await bob.get('/api/foods')).body.foods.map((f: any) => f.name)).toEqual(['Bob lentils']);
  });
});

describe('export and import', () => {
  const exportFull = async (s: Session) => (await s.get('/api/export?scope=full')).text;
  const send = (s: Session, path: string, file: unknown): Promise<Reply> => s.call('POST', path, undefined, { rawBody: typeof file === 'string' ? file : JSON.stringify(file) });

  it('writes the barcode as an optional key (and none for a food without one), and a replace-all import brings it back', async () => {
    const food = (await create(alice, 'Lentils', { barcode: '5017689065690' })).body;
    await create(alice, 'Plain');
    const text = await exportFull(alice);
    const file = JSON.parse(text);
    expect(file.foodItems.find((f: any) => f.name === 'Lentils').barcode).toBe('5017689065690');
    expect('barcode' in file.foodItems.find((f: any) => f.name === 'Plain')).toBe(false);
    expect((await send(alice, '/api/import', text)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body.barcode).toBe('5017689065690');
  });

  it('refuses a file with an invalid barcode, and changes nothing', async () => {
    const food = (await create(alice, 'Lentils', { barcode: '5017689065690' })).body;
    const file = JSON.parse(await exportFull(alice));
    file.foodItems[0].barcode = '5017689065699';
    const reply = await send(alice, '/api/import', file);
    expect(reply.status).toBe(400);
    expect(reply.body.error).toMatch(/invalid barcode/);
    expect((await alice.get(`/api/foods/${food.id}`)).body.barcode).toBe('5017689065690');
  });

  it('a merge keeps this account\'s barcode when the file has none, and takes the file\'s when it has one', async () => {
    const food = (await create(alice, 'Lentils', { barcode: '5017689065690' })).body;
    const file = JSON.parse((await alice.get('/api/export?scope=foodDatabaseAndRecipes')).text);
    delete file.foodItems[0].barcode;
    file.foodItems[0].name = 'Lentils, renamed by the file';
    expect((await send(alice, '/api/import/merge', file)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body).toMatchObject({ name: 'Lentils, renamed by the file', barcode: '5017689065690' });
    file.foodItems[0].barcode = '4006381333931';
    expect((await send(alice, '/api/import/merge', file)).status).toBe(200);
    expect((await alice.get(`/api/foods/${food.id}`)).body.barcode).toBe('4006381333931');
  });

  it('an import stores a 12-digit UPC-A the way the API does (13 digits), so the duplicate check finds it', async () => {
    await create(alice, 'Cola', { barcode: '036000291452' });
    const file = JSON.parse(await exportFull(alice));
    file.foodItems[0].barcode = '036000291452';
    expect((await send(alice, '/api/import', file)).status).toBe(200);
    expect((await alice.get('/api/foods')).body.foods[0].barcode).toBe('0036000291452');
    file.foodItems[0].barcode = '036000291452';
    expect((await send(alice, '/api/import/merge', file)).status).toBe(200);
    expect((await alice.get('/api/foods')).body.foods[0].barcode).toBe('0036000291452');
  });

  it('a file from before barcodes existed still imports, with foods that have none', async () => {
    await create(alice, 'Lentils');
    const file = JSON.parse(await exportFull(alice));
    for (const f of file.foodItems) delete f.barcode;
    expect((await send(alice, '/api/import', file)).status).toBe(200);
    expect((await alice.get('/api/foods')).body.foods[0].barcode).toBeNull();
  });
});
