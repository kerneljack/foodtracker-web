// Barcode lookup through a real browser: a photo of the digits is read by the in-page OCR, then the PAGE (not the server) asks Open Food
// Facts, here answered from recorded fixtures; no test ever reaches the real service. Also proves the Content-Security-Policy lets exactly
// that one origin through.
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { userFor } from './users.ts';

const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });
const fixture = (name: string) => readFileSync(new URL(`../fixtures/off/${name}.json`, import.meta.url), 'utf8');

/** Answers Open Food Facts product requests from fixtures, and records what the page asked for. */
async function mockOff(page: Page, answers: Record<string, { file?: string; status?: number }>): Promise<string[]> {
  const asked: string[] = [];
  await page.route('https://world.openfoodfacts.org/**', async (route) => {
    const url = new URL(route.request().url());
    asked.push(`${url.pathname}${url.search}`);
    const code = url.pathname.split('/').pop() ?? '';
    const answer = answers[code];
    const headers = { 'access-control-allow-origin': '*' };
    if (!answer) return route.fulfill({ status: 404, headers, body: '{}' });
    if (answer.status && answer.status !== 200) return route.fulfill({ status: answer.status, headers, body: '{}' });
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: fixture(answer.file!) });
  });
  return asked;
}

/** A picture of a barcode's printed digits, like a photo of the packet's barcode. */
async function digitsPicture(page: Page, digits: string): Promise<Buffer> {
  const context = await page.context().browser()!.newContext({ deviceScaleFactor: 3, viewport: { width: 520, height: 300 } });
  const shot = await context.newPage();
  const bars = Array.from({ length: 40 }, (_, i) => `<i style="display:inline-block;height:120px;width:${2 + (i % 3)}px;background:#111;margin-right:${1 + (i % 2)}px"></i>`).join('');
  await shot.setContent(`<body style="margin:0;background:#fff"><div style="margin:40px"><div>${bars}</div><div style="font:600 34px Arial,Helvetica,sans-serif;letter-spacing:6px;margin-top:8px;color:#111">${digits}</div></div></body>`);
  const png = await shot.screenshot({ type: 'png' });
  await context.close();
  return png;
}

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((c) => [...c].map((b) => (b === '1' ? '0' : '1')).join(''));
const G = R.map((c) => [...c].reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** A picture of a real EAN-13 barcode (stripes only, no digits), tilted a little like a hand-held photo. */
async function stripesPicture(page: Page, digits: string): Promise<Buffer> {
  const parity = PARITY[Number(digits[0])]!;
  const modules = `101${[...digits.slice(1, 7)].map((d, i) => (parity[i] === 'L' ? L : G)[Number(d)]).join('')}01010${[...digits.slice(7)].map((d) => R[Number(d)]).join('')}101`;
  const bars = [...modules].map((bit) => `<i style="display:inline-block;height:260px;width:5px;background:${bit === '1' ? '#111' : '#fff'}"></i>`).join('');
  const context = await page.context().browser()!.newContext({ deviceScaleFactor: 2, viewport: { width: 800, height: 520 } });
  const shot = await context.newPage();
  await shot.setContent(`<body style="margin:0;background:#fff"><div style="margin:120px 60px;transform:rotate(-7deg);font-size:0;white-space:nowrap">${bars}</div></body>`);
  const png = await shot.screenshot({ type: 'png' });
  await context.close();
  return png;
}

test.describe('look up a barcode', () => {
  test.setTimeout(180_000);
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'phone', 'the lookup does not depend on the screen size; one project is enough');
  });

  test('photo -> confirmation card -> values filled, barcode kept, a second lookup finds the saved food', async ({ page }, info) => {
    const asked = await mockOff(page, { '5017689065690': { file: 'trs-brown-lentils' } });
    await signIn(page, userFor(info.project.name, 'x'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel('Protein').fill('1'); // typed before: overwritten only if the product has a value

    await add.getByLabel('Barcode photo').setInputFiles({ name: 'barcode.png', mimeType: 'image/png', buffer: await digitsPicture(page, '5017689065690') });
    const card = add.getByRole('group', { name: 'Open Food Facts result' });
    await expect(card).toBeVisible({ timeout: 150_000 });
    await expect(card).toContainText('barcode 5017689065690');
    await expect(card).toContainText('Open Food Facts (ODbL)');
    // nothing is filled in until the person says so
    await expect(add.getByLabel(/^Name/)).toHaveValue('');
    await card.getByRole('button', { name: 'Use these values' }).click();

    await expect(add.getByLabel(/^Name/)).not.toHaveValue('');
    await expect(add.getByLabel('Protein')).not.toHaveValue('1');
    await expect(add.getByText(/From Open Food Facts · barcode 5017689065690/)).toBeVisible();
    // only the barcode and the field list were asked for; nothing else is sent
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^\/api\/v2\/product\/5017689065690\?fields=[a-z_,-]+$/);

    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();

    // the same barcode again: the app says you have it and offers to open it, without asking Open Food Facts
    await page.getByRole('button', { name: 'Add Food' }).click();
    const again = sheet(page, 'Add Food');
    await again.getByLabel('Barcode photo').setInputFiles({ name: 'barcode.png', mimeType: 'image/png', buffer: await digitsPicture(page, '5017689065690') });
    await expect(again.getByText(/You already have/)).toBeVisible({ timeout: 150_000 });
    expect(asked).toHaveLength(1);
    await again.getByRole('button', { name: 'Open it' }).click();
    const edit = sheet(page, 'Edit Food');
    await expect(edit.getByText(/From Open Food Facts · barcode 5017689065690/)).toBeVisible();
  });

  test('digits that cannot be read are typed; a wrong check digit is refused; not found and busy are explained', async ({ page }, info) => {
    const asked = await mockOff(page, { '5000157024886': { file: 'heinz-baked-beans-bad-carbs' }, '5000000000036': { status: 429 } });
    await signIn(page, userFor(info.project.name, 'y'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');

    await add.getByLabel('Barcode photo').setInputFiles({ name: 'none.png', mimeType: 'image/png', buffer: await digitsPicture(page, 'ABC') });
    await expect(add.getByText(/Couldn't read the barcode number/)).toBeVisible({ timeout: 150_000 });
    expect(asked).toEqual([]);

    const digits = add.getByLabel('Barcode digits');
    await digits.fill('5000157024887'); // last digit wrong
    await expect(add.getByRole('button', { name: 'Look up these digits' })).toBeDisabled();
    await expect(add.getByRole('status').filter({ hasText: /last digit/ })).toBeVisible();

    await digits.fill('5000000000036'); // valid, answered 429
    await add.getByRole('button', { name: 'Look up these digits' }).click();
    await expect(add.getByText(/busy right now/)).toBeVisible();

    await digits.fill('5000157024886');
    await add.getByRole('button', { name: 'Look up these digits' }).click();
    const card = add.getByRole('group', { name: 'Open Food Facts result' });
    await expect(card).toContainText('Heinz');
    await expect(card.getByRole('status').first()).toContainText('Check:'); // the energy mismatch is a warning, not a block
    await expect(card.getByRole('button', { name: 'Use these values' })).toBeEnabled();
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toBeHidden();
    await expect(add.getByLabel(/^Name/)).toHaveValue('');
  });

  test('a barcode Open Food Facts does not have, and an entry with impossible values that cannot be used', async ({ page }, info) => {
    await mockOff(page, { '5000000000012': { file: 'sugars-more-than-carbs' } });
    await signIn(page, userFor(info.project.name, 'x'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    // the typed box is shown once a photo has been tried, so use a photo that has no number
    await add.getByLabel('Barcode photo').setInputFiles({ name: 'none.png', mimeType: 'image/png', buffer: await digitsPicture(page, 'ABC') });
    const digits = add.getByLabel('Barcode digits');
    await expect(digits).toBeVisible({ timeout: 150_000 });

    await digits.fill('5000000000029'); // valid check digit, not in the mock -> 404
    await add.getByRole('button', { name: 'Look up these digits' }).click();
    await expect(add.getByText(/doesn't have this barcode/)).toBeVisible();

    await digits.fill('5000000000012');
    await add.getByRole('button', { name: 'Look up these digits' }).click();
    const card = add.getByRole('group', { name: 'Open Food Facts result' });
    await expect(card.getByRole('alert')).toContainText('Sugars');
    await expect(card.getByRole('button', { name: 'Use these values' })).toBeDisabled();
  });

  test('a product given per 100 ml needs what 100 ml weighs before it can be used, and the values are converted', async ({ page }, info) => {
    await mockOff(page, { '49645309': { file: 'kikkoman-soy-sauce-per-100ml' } });
    await signIn(page, userFor(info.project.name, 'y'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel('Barcode photo').setInputFiles({ name: 'none.png', mimeType: 'image/png', buffer: await digitsPicture(page, 'ABC') });
    await add.getByLabel('Barcode digits').fill('49645309');
    await add.getByRole('button', { name: 'Look up these digits' }).click();
    const card = add.getByRole('group', { name: 'Open Food Facts result' });
    await expect(card.getByRole('button', { name: 'Use these values' })).toBeDisabled();
    await card.getByLabel(/What does 100 ml weigh/).fill('125');
    await expect(card.getByRole('button', { name: 'Use these values' })).toBeEnabled();
    await card.getByRole('button', { name: 'Use these values' }).click();
    await expect(add.getByLabel(/^Name/)).toHaveValue(/Kikkoman/i);
  });

  test('a photo of the stripes alone (no readable digits) is decoded without loading the text reader', async ({ page }, info) => {
    const asked = await mockOff(page, { '5000157024886': { file: 'heinz-baked-beans-bad-carbs' } });
    const ocrFiles: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/ocr/')) ocrFiles.push(request.url());
    });
    await signIn(page, userFor(info.project.name, 'x'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel('Barcode photo').setInputFiles({ name: 'stripes.png', mimeType: 'image/png', buffer: await stripesPicture(page, '5000157024886') });
    await expect(add.getByRole('group', { name: 'Open Food Facts result' })).toContainText('barcode 5000157024886', { timeout: 60_000 });
    expect(asked).toHaveLength(1);
    expect(ocrFiles, 'the stripes were enough: no reader download').toEqual([]);
  });
});
