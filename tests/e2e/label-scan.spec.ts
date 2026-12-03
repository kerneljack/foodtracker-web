// v3 label scanning through a real browser: the OCR (PaddleOCR models on onnxruntime-web, WebAssembly) runs in the page, the engine
// and the models come from this server, and the photo goes nowhere. The "photos" are label images rendered here, so this proves
// the plumbing (CSP, WebAssembly, worker, file serving, parser, form) works; it says nothing about accuracy on a real,
// glossy, curved packet: that is checked by trying real packets on a phone.
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { E2E_PORT, userFor } from './users.ts';

const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });

/** Renders an HTML snippet to a PNG, the way a photo of a label would arrive. */
async function picture(page: Page, html: string): Promise<Buffer> {
  // Rendered at 3x, so the image is as large as a phone photo of a label (2280 x 1860 px), not a small screenshot.
  const context = await page.context().browser()!.newContext({ deviceScaleFactor: 3, viewport: { width: 760, height: 620 } });
  const shot = await context.newPage();
  await shot.setContent(`<body style="margin:0;background:#fff;font:600 30px Arial,Helvetica,sans-serif;color:#111">${html}</body>`);
  const png = await shot.screenshot({ type: 'png' });
  await context.close();
  return png;
}

// A UK/EU-style table: name, per 100g, per serving.
const LABEL = `<table style="border-collapse:collapse;margin:30px;width:700px">
  <tr style="border-bottom:3px solid #111"><td>Typical values</td><td>per 100g</td><td>per 30g</td></tr>
  <tr><td>Energy</td><td>1620kJ / 386kcal</td><td>486kJ</td></tr>
  <tr><td>Fat</td><td>6.7g</td><td>2.0g</td></tr>
  <tr><td>&nbsp;&nbsp;of which saturates</td><td>1.2g</td><td>0.4g</td></tr>
  <tr><td>Carbohydrate</td><td>68g</td><td>20g</td></tr>
  <tr><td>&nbsp;&nbsp;of which sugars</td><td>15g</td><td>4.5g</td></tr>
  <tr><td>Fibre</td><td>8.5g</td><td>2.6g</td></tr>
  <tr><td>Protein</td><td>8.0g</td><td>2.4g</td></tr>
  <tr><td>Salt</td><td>0.9g</td><td>0.27g</td></tr>
  <tr><td>Calcium (mg)</td><td>120mg</td><td>36mg</td></tr>
</table>`;

test.describe('scan a nutrition label', () => {
  test.setTimeout(180_000); // the first scan downloads the engine and the model and runs on whatever CPU this is
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'phone', 'the scan does not depend on the screen size; one project is enough');
  });

  test('fills the form from a label, keeps everything else, and never talks to another site', async ({ page }, info) => {
    const origin = `http://127.0.0.1:${E2E_PORT}`;
    const elsewhere: string[] = [];
    const ocrFiles: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        if (url.origin !== origin) elsewhere.push(request.url());
        if (url.pathname.startsWith('/ocr/')) ocrFiles.push(url.pathname);
      }
    });

    await signIn(page, userFor(info.project.name, 'a'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');

    // typed before scanning: the name, and a value for a field the label will NOT give
    await add.getByLabel(/^Name/).fill('Porridge oats');
    await add.getByLabel('Carbohydrates').fill('1');

    await add.getByLabel('Nutrition label photo').setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: await picture(page, LABEL) });
    await expect(add.getByRole('status')).toContainText('Filled in:', { timeout: 150_000 });
    await expect(add.getByRole('status')).toContainText('Calcium');

    // what the parser found replaced those fields; units and layout are the form's own
    await expect(add.getByLabel('Carbohydrates')).toHaveValue('68');
    await expect(add.getByLabel('Sugars')).toHaveValue('15');
    await expect(add.getByLabel(/^Fat/)).toHaveValue('6.7');
    await expect(add.getByLabel('Saturated Fat')).toHaveValue('1.2');
    await expect(add.getByLabel('Protein')).toHaveValue('8');
    await expect(add.getByLabel('Fiber')).toHaveValue('8.5');
    await expect(add.getByLabel('Nutrient 1 name')).toHaveValue('Salt');
    await expect(add.getByLabel('Nutrient 1 value')).toHaveValue('0.9');
    // a mineral row of the same table goes into Additional Nutrients too, with the unit as printed (the per-30g column is not used)
    await expect(add.getByLabel('Nutrient 2 name')).toHaveValue('Calcium');
    await expect(add.getByLabel('Nutrient 2 value')).toHaveValue('120');
    await expect(add.getByLabel('Nutrient 2 unit')).toHaveValue('mg');
    await expect(add.getByLabel(/^Name/)).toHaveValue('Porridge oats'); // never touched
    await expect(add.getByRole('status')).toContainText('Check every number against the packet');

    // "Show what the scanner read": the raw text, to check a wrong number against
    await expect(add.getByLabel('Text the scanner read')).toBeHidden(); // collapsed until asked for
    await add.getByText('Show what the scanner read').click();
    await expect(add.getByLabel('Text the scanner read')).toContainText(/Carbohydrate\s+68/);
    await expect(add.getByLabel('Text the scanner read')).toContainText(/Protein\s+8\./);
    await expect(add.getByText(/How it was read: \d+ names, \d+ amounts/)).toBeVisible();

    // the result can be saved like any typed food
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'Porridge oats' })).toContainText('C: 68.0g  F: 6.7g  P: 8.0g  Fi: 8.5g');

    // everything the scanner needed came from this server, and nothing from anywhere else
    expect(elsewhere, 'requests to another site').toEqual([]);
    for (const file of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'det.onnx', 'rec.onnx', 'rec_dict.txt']) {
      expect(ocrFiles.some((p) => /^\/ocr\/\d+\.\d+\.\d+-[0-9a-f]{8}\//.test(p) && p.endsWith(`/${file}`)), `the reader fetched ${file} from /ocr/`).toBe(true);
    }
  });

  test('when the reader cannot be downloaded, the button says why instead of waiting forever', async ({ page }, info) => {
    await page.route('**/ocr/**/rec.onnx', (route) => route.abort('connectionreset'));
    await signIn(page, userFor(info.project.name, 'b'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel('Nutrition label photo').setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: await picture(page, LABEL) });
    await expect(add.getByRole('alert')).toContainText("The reader's files could not be downloaded", { timeout: 60_000 });
    await expect(add.getByRole('alert')).toContainText('about 30 MB');
    await expect(add.getByRole('button', { name: 'Scan Nutrition Label' })).toBeEnabled(); // ready to try again
  });

  test('a photo with no label on it, and a file that is not a photo, change nothing and say so', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'b'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel(/^Fat/).fill('9');

    await add.getByLabel('Nutrition label photo').setInputFiles({ name: 'blank.png', mimeType: 'image/png', buffer: await picture(page, '<p style="margin:40px">Ingredients: oats, water, a pinch of sea salt.</p>') });
    await expect(add.getByRole('alert')).toContainText("Couldn't read this label reliably", { timeout: 150_000 });
    await expect(add.getByLabel(/^Fat/)).toHaveValue('9'); // untouched
    await add.getByText('Show what the scanner read').click(); // a failed scan shows what it saw, which is the useful thing then
    await expect(add.getByLabel('Text the scanner read')).toContainText('Ingredients');

    await add.getByLabel('Nutrition label photo').setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('this is plainly not an image') });
    await expect(add.getByRole('alert')).toContainText("doesn't look like a photo", { timeout: 30_000 });
    await expect(add.getByLabel(/^Fat/)).toHaveValue('9');
    await expect(add.getByRole('button', { name: 'Scan Nutrition Label' })).toBeEnabled(); // ready to try again
  });

  test('there is no Scan button when editing an existing food', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'c'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await expect(add.getByRole('button', { name: 'Scan Nutrition Label' })).toBeVisible();
    await add.getByLabel(/^Name/).fill('Plain');
    for (const label of [/^Carbohydrates/, /^Fat/, /^Protein/, /^Fiber/]) await add.getByLabel(label).fill('1');
    await add.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: /Plain/ }).first().click();
    const edit = sheet(page, 'Edit Food');
    await expect(edit.getByLabel(/^Name/)).toHaveValue('Plain');
    await expect(edit.getByRole('button', { name: 'Scan Nutrition Label' })).toHaveCount(0);
  });
});
