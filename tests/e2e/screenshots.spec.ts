// The README screenshots (docs/screenshots/), taken from the real app with made-up demo data. Not a test: it runs only with
// SCREENSHOTS=1, through `pnpm screenshots`, and writes the PNG files (to SCREENSHOTS_OUT, default docs/screenshots).
// SCREENSHOTS_ONLY=diary,nutrition takes only the shots whose file names contain one of those words.
//
// The demo data is an export file built below and loaded through the app's own Import, for the account `demo`; the
// browser's clock is fixed on the demo day, so the Diary opens on it. Re-run this after any change to how the app looks.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { DEMO_USER, E2E_PORT } from './users.ts';

const OUT = process.env['SCREENSHOTS_OUT'] ?? 'docs/screenshots';
const ONLY = (process.env['SCREENSHOTS_ONLY'] ?? '').split(',').filter(Boolean);
const wanted = (file: string) => ONLY.length === 0 || ONLY.some((word) => file.includes(word));
const ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
const DAY = '2026-10-28'; // a Wednesday; London is on GMT then, so these UTC times are the local times
const NOW = new Date(`${DAY}T13:00:00Z`);

// ---- the demo data, as an export file ---------------------------------------------------------------------

let nextId = 1;
const id = () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;
const created = '2026-10-01T09:00:00Z';
type Fact = [name: string, value: number, unit: 'g' | 'mg'];

const categories = ['Breakfast', 'Lunch', 'Dinner', 'Other'].map((name, sortOrder) => ({ id: id(), name, isCustom: false, sortOrder, createdDate: created }));
const category = (name: string) => categories.find((c) => c.name === name)!.id;

const foodRows: [name: string, carbs: number, fat: number, protein: number, fiber: number, facts: Fact[], extra?: object][] = [
  ['Apple', 14.0, 0.2, 0.3, 2.4, [['Sugars', 10.4, 'g']], { portions: [{ label: '1 medium apple', grams: 150 }] }],
  ['Banana', 21.0, 0.3, 1.1, 2.6, [['Sugars', 12.2, 'g']]],
  ['Basmati rice, cooked', 28.0, 0.4, 2.7, 0.4, []],
  ['Basmati rice, dry', 78.0, 0.9, 8.5, 1.3, []],
  ['Beef mince, raw', 0.0, 15.0, 19.0, 0.0, [['Saturated Fat', 6.5, 'g'], ['Salt', 0.2, 'g']]],
  ['Broccoli', 4.0, 0.6, 3.0, 2.6, [['Sugars', 1.5, 'g'], ['Calcium', 47, 'mg']]],
  ['Cheddar cheese', 0.1, 34.0, 25.0, 0.0, [['Saturated Fat', 21.0, 'g'], ['Calcium', 720, 'mg'], ['Salt', 1.8, 'g']]],
  ['Chicken breast, cooked', 0.0, 3.6, 31.0, 0.0, [['Salt', 0.2, 'g']]],
  ['Greek yoghurt', 4.0, 5.0, 9.0, 0.0, [['Sugars', 4.0, 'g'], ['Saturated Fat', 3.4, 'g'], ['Calcium', 110, 'mg']]],
  ['Kidney beans, dry', 45.0, 1.1, 22.0, 25.0, []],
  ['Olive oil', 0.0, 100.0, 0.0, 0.0, [['Saturated Fat', 14.0, 'g']]],
  ['Rolled oats', 60.0, 7.0, 11.0, 9.0, [['Sugars', 1.0, 'g']]],
  ['Salmon fillet', 0.0, 12.0, 20.0, 0.0, [['Saturated Fat', 2.4, 'g']]],
  ['Whole milk', 4.7, 3.6, 3.3, 0.0, [['Sugars', 4.7, 'g'], ['Saturated Fat', 2.3, 'g'], ['Calcium', 120, 'mg']]],
  ['Wholemeal bread', 41.0, 3.4, 12.0, 6.8, [['Sugars', 3.0, 'g'], ['Salt', 1.0, 'g']], { note: 'Large loaf; one slice is about 40 g' }],
];
const foodItems = foodRows.map(([name, carbsPer100g, fatPer100g, proteinPer100g, fiberPer100g, facts, extra]) => ({
  id: id(), name, carbsPer100g, fatPer100g, proteinPer100g, fiberPer100g, isDeleted: false, createdDate: created, updatedDate: created,
  nutrientFacts: facts.map(([n, value, unit]) => ({ id: id(), name: n, value, unit })),
  ...extra,
}));
const food = (name: string) => foodItems.find((f) => f.name === name)!.id;

const recipe = (name: string, cookedWeightGrams: number, servings: number | undefined, parts: [string, number][]) => ({
  id: id(), name, isDeleted: false, createdDate: created, updatedDate: created, cookedWeightGrams, ...(servings ? { servings } : {}),
  ingredients: parts.map(([f, portionGrams]) => ({ id: id(), foodID: food(f), portionGrams })),
});
const recipes = [
  recipe('Overnight oats', 355, undefined, [['Rolled oats', 45], ['Whole milk', 150], ['Greek yoghurt', 100], ['Banana', 60]]),
  recipe('Chicken sandwich', 200, 1, [['Wholemeal bread', 80], ['Chicken breast, cooked', 100], ['Cheddar cheese', 20]]),
  recipe('Chilli con carne', 1400, 5, [['Beef mince, raw', 500], ['Kidney beans, dry', 150], ['Basmati rice, dry', 350]]),
];

const entry = (meal: string, time: string, grams: number, target: { foodID: string } | { recipeID: string }, day = DAY) => ({
  id: id(), date: `${day}T${time}:00Z`, portionGrams: grams, createdDate: `${day}T${time}:00Z`, updatedDate: `${day}T${time}:00Z`, categoryID: category(meal), ...target,
});
const YESTERDAY = '2026-10-27'; // so Breakfast and Lunch offer "copy from yesterday"
const mealEntries = [
  entry('Breakfast', '08:00', 355, { recipeID: recipes[0]!.id }),
  entry('Lunch', '12:30', 120, { foodID: food('Chicken breast, cooked') }),
  entry('Lunch', '12:30', 80, { foodID: food('Wholemeal bread') }),
  entry('Lunch', '12:30', 25, { foodID: food('Cheddar cheese') }),
  entry('Dinner', '18:30', 140, { foodID: food('Salmon fillet') }),
  entry('Dinner', '18:30', 180, { foodID: food('Basmati rice, cooked') }),
  entry('Dinner', '18:30', 120, { foodID: food('Broccoli') }),
  entry('Other', '15:00', 150, { foodID: food('Apple') }),
  entry('Breakfast', '08:00', 355, { recipeID: recipes[0]!.id }, YESTERDAY),
  entry('Lunch', '12:30', 200, { recipeID: recipes[1]!.id }, YESTERDAY),
];
const demoExport = { schemaVersion: 1, exportedAt: created, scope: 'full', mealCategories: categories, foodItems, recipes, mealEntries };

// The nutrition table the label scan reads, and the made-up label shown in the README.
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

// ---- helpers ----------------------------------------------------------------------------------------------

const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

async function device(browser: Browser, kind: 'phone' | 'laptop', colorScheme: 'light' | 'dark' = 'light'): Promise<{ context: BrowserContext; page: Page }> {
  // phone: 390 x 844 at 2x (780 x 1688 px); laptop: 1280 x 1000 at 1.5x (1920 x 1500 px, one whole day of the Diary)
  const viewport = kind === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 1000 };
  const context = await browser.newContext({ baseURL: ORIGIN, viewport, deviceScaleFactor: kind === 'phone' ? 2 : 1.5, colorScheme, timezoneId: 'Europe/London', locale: 'en-GB' });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await signIn(page, DEMO_USER);
  return { context, page };
}

async function shoot(page: Page, file: string): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, file), animations: 'disabled', caret: 'hide' });
}

async function openDiary(page: Page): Promise<void> {
  await page.goto('/diary');
  await expect(page.getByText('Wed 28 Oct 2026')).toBeVisible();
}

// ---- the screenshots --------------------------------------------------------------------------------------

test.describe('README screenshots', () => {
  test.skip(process.env['SCREENSHOTS'] !== '1', 'only with SCREENSHOTS=1 (pnpm screenshots)');
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'phone', 'takes the phone and laptop shots itself, once');
  });
  test.setTimeout(300_000);

  test('take them', async ({ browser }) => {
    // load the demo data once (Import adds to the account and matches by id, so running this again changes nothing)
    {
      const { context, page } = await device(browser, 'phone');
      const response = await page.request.post('/api/import/merge', { data: demoExport, headers: { Origin: ORIGIN } });
      expect(response.status(), await response.text()).toBe(200);
      await context.close();
    }

    if (wanted('07a-label-example.png')) {
      const context = await browser.newContext({ deviceScaleFactor: 3, viewport: { width: 760, height: 620 } });
      const page = await context.newPage();
      await page.setContent(`<body style="margin:0;background:#fff;font:600 30px Arial,Helvetica,sans-serif;color:#111">${LABEL}</body>`);
      mkdirSync(OUT, { recursive: true });
      await page.locator('table').screenshot({ path: join(OUT, '07a-label-example.png') });
      await context.close();
    }

    const { context, page } = await device(browser, 'phone');

    if (wanted('02-diary-phone.png')) {
      await openDiary(page);
      await shoot(page, '02-diary-phone.png');
    }
    if (wanted('03b-add-entry-preview-phone.png')) {
      await openDiary(page);
      await page.getByRole('button', { name: 'Add to Dinner' }).click();
      const add = sheet(page, 'Add Entry');
      await add.getByRole('searchbox', { name: 'Search foods' }).fill('salmon');
      await add.getByRole('button', { name: 'Salmon fillet' }).click();
      await add.getByLabel('Amount').fill('140');
      await add.getByLabel('Amount').blur();
      await shoot(page, '03b-add-entry-preview-phone.png');
    }
    if (wanted('04-nutrition-phone.png')) {
      await openDiary(page);
      await nav(page).getByRole('link', { name: 'Nutrition' }).click();
      await expect(page.getByRole('heading', { name: 'Nutrition', level: 1 })).toBeVisible();
      await shoot(page, '04-nutrition-phone.png');
    }
    if (wanted('05-food-database-phone.png')) {
      await page.goto('/foods');
      await expect(page.getByRole('listitem').filter({ hasText: 'Apple' })).toBeVisible();
      await shoot(page, '05-food-database-phone.png');
    }
    if (wanted('06-food-editor-phone.png')) {
      await page.goto('/foods');
      await page.getByRole('listitem').filter({ hasText: 'Cheddar cheese' }).getByRole('button', { name: /Cheddar cheese/ }).first().click();
      await expect(sheet(page, 'Edit Food')).toBeVisible();
      await shoot(page, '06-food-editor-phone.png');
    }
    if (wanted('07c-add-food-after-scan-phone.png')) {
      const photo = await browser.newContext({ deviceScaleFactor: 3, viewport: { width: 760, height: 620 } });
      const shot = await photo.newPage();
      await shot.setContent(`<body style="margin:0;background:#fff;font:600 30px Arial,Helvetica,sans-serif;color:#111">${LABEL}</body>`);
      const png = await shot.screenshot({ type: 'png' });
      await photo.close();
      await page.goto('/foods');
      await page.getByRole('button', { name: 'Add Food' }).click();
      const add = sheet(page, 'Add Food');
      await add.getByLabel(/^Name/).fill('Muesli');
      await add.getByLabel('Nutrition label photo').setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: png });
      await expect(add.getByRole('status')).toContainText('Filled in:', { timeout: 200_000 });
      await add.getByLabel(/^Name/).click();
      await shoot(page, '07c-add-food-after-scan-phone.png');
    }
    if (wanted('13-recipe-editor-phone.png')) {
      await page.goto('/recipes');
      await page.getByRole('listitem').filter({ hasText: 'Chilli con carne' }).getByRole('button', { name: /Chilli con carne/ }).first().click();
      const editor = sheet(page, 'Edit Recipe');
      await editor.getByRole('button', { name: 'Cancel' }).scrollIntoViewIfNeeded();
      await shoot(page, '13-recipe-editor-phone.png');
    }
    if (wanted('14-entry-in-servings-phone.png')) {
      await openDiary(page);
      await page.getByRole('button', { name: 'Add to Dinner' }).click();
      const add = sheet(page, 'Add Entry');
      await add.getByRole('searchbox', { name: 'Search foods' }).fill('chilli');
      await add.getByRole('button', { name: /Chilli con carne/ }).click();
      await add.getByRole('button', { name: 'servings' }).click();
      await add.getByLabel('Amount').fill('1.5');
      await add.getByLabel('Amount').blur();
      await shoot(page, '14-entry-in-servings-phone.png');
    }
    if (wanted('10b-settings-data-phone.png')) {
      await page.goto('/settings');
      await page.getByRole('heading', { name: 'Account' }).evaluate((h) => h.scrollIntoView({ block: 'start' }));
      await shoot(page, '10b-settings-data-phone.png');
    }
    await context.close();

    for (const [scheme, file] of [['light', '11-diary-laptop.png'], ['dark', '11-diary-laptop-dark.png']] as const) {
      if (!wanted(file)) continue;
      const laptop = await device(browser, 'laptop', scheme);
      await openDiary(laptop.page);
      await shoot(laptop.page, file);
      await laptop.context.close();
    }
  });
});

