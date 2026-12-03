// PLAN Step 9: the Diary and Nutrition tabs through a real browser, at phone and laptop sizes.
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { E2E_PORT, userFor } from './users.ts';

const ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const bannerText = (page: Page) => page.getByTestId('calorie-banner');

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The label the date bar shows for `daysAgo` days before today (the browser and this test share a time zone). */
const label = (daysAgo: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
};
/** Epoch ms of `hour:minute` local time, `daysAgo` days before today. */
const at = (daysAgo: number, hour: number, minute = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, hour, minute).getTime();
};

async function api<T = any>(page: Page, method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> {
  const response = await page.request.fetch(path, { method, headers: { Origin: ORIGIN }, ...(data !== undefined ? { data } : {}) });
  expect(response.status(), `${method} ${path}`).toBeLessThan(300);
  return response.json();
}
const food = (page: Page, name: string, extra: Record<string, unknown> = {}) =>
  api(page, 'POST', '/api/foods', { name, carbsPer100g: 10, fatPer100g: 5, proteinPer100g: 8, fiberPer100g: 2, nutrientFacts: [], ...extra });
const categories = async (page: Page): Promise<Record<string, string>> =>
  Object.fromEntries((await api(page, 'GET', '/api/categories')).categories.map((c: { name: string; id: string }) => [c.name, c.id]));
const entry = (page: Page, fields: Record<string, unknown>) => api(page, 'POST', '/api/entries', { portionGrams: 100, notes: null, recipeId: null, ...fields });

/** A fresh load of the Diary, after test data was created behind the page's back through the API. */
const openDiaryFresh = async (page: Page) => {
  await page.goto('/diary');
  await expect(page.getByRole('heading', { name: 'Diary', level: 1 })).toBeVisible();
};
const goDiary = async (page: Page) => {
  await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Diary', level: 1 })).toBeVisible();
};

test.describe('log a food, see it everywhere', () => {
  test('add, check the totals and the Nutrition tab, edit, move, delete', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'f'));
    await food(page, 'Oats', {
      carbsPer100g: 60, fatPer100g: 7, proteinPer100g: 17, fiberPer100g: 10,
      nutrientFacts: [{ name: 'Sugars', value: 1.5, unit: 'g' }, { name: 'Saturated Fat', value: 1.2, unit: 'g' }, { name: 'Sodium', value: 400, unit: 'mg' }],
    });
    await goDiary(page);
    await expect(page.locator('.date-bar-label')).toHaveText(label(0));
    await expect(bannerText(page)).toHaveText('0 kcal');
    await expect(page.getByRole('region')).toHaveCount(4); // Breakfast, Lunch, Dinner, Other, always shown

    // the sheet answers every mistake with a message and stays open
    await page.getByRole('button', { name: 'Add to Lunch' }).click();
    const add = sheet(page, 'Add Entry');
    await expect(add.getByRole('searchbox', { name: 'Search foods' })).toBeFocused(); // ready to type, no click needed
    await expect(add.getByRole('button', { name: 'Save' })).toHaveCount(0); // nothing chosen yet: only Cancel
    await add.getByRole('searchbox', { name: 'Search foods' }).press('Enter');
    await expect(add.getByRole('alert')).toHaveText('Select a food to log.');
    await add.getByRole('searchbox', { name: 'Search foods' }).fill('oat');
    await add.getByRole('button', { name: 'Oats' }).click();
    // Save sits beside the food's name at the top; there is no Change button when adding; Cancel stays at the bottom
    await expect(add.getByRole('button', { name: 'Change' })).toHaveCount(0);
    const nameRow = add.locator('.page-header').filter({ has: page.getByRole('heading', { name: 'Oats' }) });
    await expect(nameRow.getByRole('button', { name: 'Save' })).toBeVisible();
    await expect(add.locator('.button-row').getByRole('button')).toHaveText(['Cancel']);
    await expect(add.getByLabel('Category')).toHaveValue(/.+/);
    await expect(add.getByLabel('Category').locator('option:checked')).toHaveText('Lunch'); // the section it was opened from
    for (const [text, message] of [['', 'Enter a portion greater than zero.'], ['0', 'Enter a portion greater than zero.'], ['12,5', 'The amount must be a number']] as const) {
      await add.getByLabel('Amount').fill(text);
      await add.getByRole('button', { name: 'Save' }).click();
      await expect(add.getByRole('alert')).toContainText(message);
    }

    // live preview: 150 g = 90 C, 10.5 F, 25.5 P, 15 Fi = 360 + 102 + 94.5 = 556.5 -> 557 kcal
    await add.getByLabel('Amount').fill('150');
    await add.getByLabel('Notes').fill('big bowl');
    await expect(add.getByTestId('preview-macros')).toHaveText('C: 90.0g  F: 10.5g  P: 25.5g  Fi: 15.0g  •  557kcal');
    await expect(add.getByTestId('preview-facts')).toContainText('Sodium');
    await expect(add.getByTestId('preview-facts')).toContainText('600.0 mg');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();

    // in its category, with subtotals, the banner and the daily total
    const lunch = section(page, 'Lunch');
    await expect(lunch.getByRole('listitem')).toHaveCount(1);
    await expect(lunch.getByRole('listitem')).toContainText('Oats');
    await expect(lunch.getByRole('listitem')).toContainText('150.0 g · C: 90.0g  F: 10.5g  P: 25.5g  Fi: 15.0g  •  557kcal');
    await expect(lunch.getByRole('heading', { name: 'Lunch' }).locator('..')).toContainText('C: 90.0g');
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(0);
    await expect(bannerText(page)).toHaveText('557 kcal');
    await expect(page.getByTestId('daily-total')).toContainText('Daily Total');
    await expect(page.getByTestId('daily-total')).toContainText('C: 90.0g  F: 10.5g  P: 25.5g  Fi: 15.0g  •  557kcal');

    // the Nutrition tab agrees: Sugar and Saturated Fat sit under their macro, not in Micronutrients
    await nav(page).getByRole('link', { name: 'Nutrition', exact: true }).click();
    await expect(page.locator('.date-bar-label')).toHaveText(label(0));
    const macros = page.locator('dl[aria-label="Macros"]');
    await expect(macros.locator('.fact-row')).toHaveText([
      /Calories\s*557 kcal/, /Carbohydrates\s*90\.0 g/, /Sugar\s*2\.3 g/, /Fat\s*10\.5 g/, /Saturated Fat\s*1\.8 g/, /Protein\s*25\.5 g/, /Fiber\s*15\.0 g/,
    ]);
    await expect(macros.locator('.fact-row.indented')).toHaveText([/Sugar/, /Saturated Fat/]);
    const micro = page.locator('dl[aria-label="Micronutrients"]');
    await expect(micro.locator('.fact-row')).toHaveText([/Sodium\s*600\.0 mg/]);

    // edit: change the portion and the category
    await goDiary(page);
    await section(page, 'Lunch').getByRole('button', { name: /Oats/ }).first().click();
    const edit = sheet(page, 'Edit Entry');
    await expect(edit.getByRole('button', { name: 'Change' })).toHaveCount(0); // no Change button when editing either
    await expect(edit.locator('.page-header').filter({ has: page.getByRole('heading', { name: 'Oats' }) }).getByRole('button', { name: 'Save' })).toBeVisible();
    await expect(edit.getByLabel('Amount')).toHaveValue('150.0');
    await expect(edit.getByLabel('Notes')).toHaveValue('big bowl');
    await edit.getByLabel('Amount').fill('100');
    await edit.getByLabel('Category').selectOption({ label: 'Dinner' });
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(section(page, 'Lunch').getByRole('listitem')).toHaveCount(0);
    await expect(section(page, 'Dinner').getByRole('listitem')).toContainText('100.0 g'); // 240 + 68 + 63 = 371
    await expect(bannerText(page)).toHaveText('371 kcal');

    // delete: at once, with no confirmation
    await section(page, 'Dinner').getByRole('button', { name: 'Delete Oats' }).click();
    await expect(section(page, 'Dinner').getByRole('listitem')).toHaveCount(0);
    await expect(bannerText(page)).toHaveText('0 kcal');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await nav(page).getByRole('link', { name: 'Nutrition', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No Entries Yet' })).toBeVisible();
  });

  test('a recipe can be logged: the preview shows its totals and its micronutrients flow to Nutrition', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'k'));
    const oats = await food(page, 'Oats', { carbsPer100g: 60, fatPer100g: 7, proteinPer100g: 17, fiberPer100g: 10, nutrientFacts: [{ name: 'Sodium', value: 400, unit: 'mg' }] });
    const milk = await food(page, 'Milk', { carbsPer100g: 5, fatPer100g: 3, proteinPer100g: 3.4, fiberPer100g: 0 });
    await api(page, 'POST', '/api/recipes', { name: 'Porridge', cookedWeightGrams: 250, servings: null, ingredients: [{ foodId: oats.id, portionGrams: 50 }, { foodId: milk.id, portionGrams: 200 }] });

    await goDiary(page);
    await page.getByRole('button', { name: 'Add to Breakfast' }).click();
    const add = sheet(page, 'Add Entry');
    await expect(add.getByRole('button', { name: /Porridge/ })).toContainText('Recipe'); // recipes are marked in the combined picker
    await add.getByRole('button', { name: /Porridge/ }).click();
    await add.getByLabel('Amount').fill('125'); // half of the 250 g (cooked weight) it makes
    await expect(add).toContainText('Whole recipe: 250.0g cooked · C: 40.0g  F: 9.5g  P: 15.3g  Fi: 5.0g  •  307kcal');
    await expect(add.getByTestId('preview-macros')).toHaveText('C: 20.0g  F: 4.8g  P: 7.7g  Fi: 2.5g  •  153kcal');
    await expect(add.getByTestId('preview-facts')).toContainText('Sodium');
    await expect(add.getByTestId('preview-facts')).toContainText('100.0 mg');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('Porridge');
    await expect(bannerText(page)).toHaveText('153 kcal'); // 80 + 30.6 + 42.75: the recipe counts in the day's total
    await expect(page.getByTestId('daily-total')).toContainText('C: 20.0g  F: 4.8g  P: 7.7g  Fi: 2.5g  •  153kcal');
    await nav(page).getByRole('link', { name: 'Nutrition', exact: true }).click();
    await expect(page.locator('dl[aria-label="Micronutrients"] .fact-row')).toHaveText([/Sodium\s*100\.0 mg/]);
  });
});

test.describe('adding on another day', () => {
  test('a new entry is stamped with the viewed day at the current time of day', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'k'));
    await food(page, 'Pear');
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.locator('.date-bar-label')).toHaveText(label(1));
    const before = new Date();
    await page.getByRole('button', { name: 'Add to Lunch' }).click();
    const add = sheet(page, 'Add Entry');
    await add.getByRole('button', { name: 'Pear' }).click();
    await add.getByLabel('Amount').fill('80');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(section(page, 'Lunch').getByRole('listitem')).toContainText('Pear');

    const saved = (await api(page, 'GET', `/api/entries?from=${at(1, 0)}&to=${at(0, 0)}`)).entries.find((e: { food: { name: string } }) => e.food?.name === 'Pear');
    const when = new Date(saved.date);
    const yesterday = new Date(before.getFullYear(), before.getMonth(), before.getDate() - 1);
    expect([when.getFullYear(), when.getMonth(), when.getDate()]).toEqual([yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate()]); // the viewed day
    const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();
    expect(Math.abs(minutes(when) - minutes(before))).toBeLessThanOrEqual(2); // at the current time of day
  });
});

test.describe('Find in Diary', () => {
  test('jumps to the most recent day the food was logged; says so when there is none; matches names only', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'g'));
    const cat = await categories(page);
    const pizza = await food(page, 'Margherita Pizza');
    const salad = await food(page, 'Green Salad');
    await entry(page, { date: at(10, 12), categoryId: cat['Lunch'], foodId: pizza.id });
    await entry(page, { date: at(3, 12), categoryId: cat['Lunch'], foodId: pizza.id });
    await entry(page, { date: at(1, 19), categoryId: cat['Dinner'], foodId: salad.id, notes: 'pizza night side' });

    await goDiary(page);
    await page.getByRole('button', { name: 'Find in Diary' }).click();
    const find = sheet(page, 'Find in Diary');
    await expect(find.getByRole('button', { name: 'Go' })).toBeDisabled(); // nothing typed yet
    await expect(find.getByLabel('Food or recipe name')).toBeFocused();

    await find.getByLabel('Food or recipe name').fill('tofu');
    await find.getByRole('button', { name: 'Go' }).click();
    await expect(find.getByRole('alert')).toHaveText('No entries found for "tofu".');
    await expect(page.locator('.date-bar-label')).toHaveText(label(0)); // nothing moved

    await find.getByLabel('Food or recipe name').fill('night'); // only in the NOTES of an entry
    await find.getByRole('button', { name: 'Go' }).click();
    await expect(find.getByRole('alert')).toHaveText('No entries found for "night".');

    await find.getByLabel('Food or recipe name').fill('  PIZZ ');
    await find.getByLabel('Food or recipe name').press('Enter'); // submitting is explicit: Enter or Go
    await expect(find).toBeHidden();
    await expect(page.locator('.date-bar-label')).toHaveText(label(3)); // the most recent of the two pizza days
    await expect(section(page, 'Lunch').getByRole('listitem')).toContainText('Margherita Pizza');

    // the Nutrition tab keeps its own day
    await nav(page).getByRole('link', { name: 'Nutrition', exact: true }).click();
    await expect(page.locator('.date-bar-label')).toHaveText(label(0));
  });
});

test.describe('copying', () => {
  test('copy from yesterday and copy to today, with their rules', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'h'));
    const cat = await categories(page);
    const eggs = await food(page, 'Eggs');
    await entry(page, { date: at(1, 7, 30), portionGrams: 120, notes: 'boiled', categoryId: cat['Breakfast'], foodId: eggs.id });

    await openDiaryFresh(page);
    // only a category that had entries yesterday offers "from yesterday"
    await expect(page.getByRole('button', { name: 'Copy Lunch from yesterday' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy Breakfast to today' })).toHaveCount(0); // nothing to copy yet today
    await page.getByRole('button', { name: 'Copy Breakfast from yesterday' }).click();
    await expect(page.getByRole('status')).toHaveText('Copied 1 entry from yesterday into Breakfast.');
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('Eggs');
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('120.0 g');

    // the copy keeps the time of day and the notes, and is a new entry
    const entries = (await api(page, 'GET', `/api/entries?from=${at(1, 0)}&to=${at(-1, 0)}`)).entries;
    expect(entries).toHaveLength(2);
    const today = entries.find((e: { date: number }) => e.date >= at(0, 0));
    expect([today.date, today.notes, today.portionGrams, today.food.name]).toEqual([at(0, 7, 30), 'boiled', 120, 'Eggs']);

    // "copy to today" from today: every category but this one, under a "Copy to Today" heading
    await page.getByRole('button', { name: 'Copy Breakfast to today' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toContainText('Copy to Today');
    await expect(menu.getByRole('menuitem')).toHaveText(['Lunch', 'Dinner', 'Other']);
    await menu.getByRole('menuitem', { name: 'Lunch' }).click();
    await expect(page.getByRole('status')).toHaveText('Copied 1 entry to Lunch today.');
    await expect(section(page, 'Lunch').getByRole('listitem')).toContainText('Eggs');

    // from another day it lands on TODAY, and may go into the same category
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.locator('.date-bar-label')).toHaveText(label(1));
    await expect(page.getByRole('button', { name: 'Copy Breakfast from yesterday' })).toHaveCount(0); // nothing the day before
    await page.getByRole('button', { name: 'Copy Breakfast to today' }).click();
    await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['Breakfast', 'Lunch', 'Dinner', 'Other']);
    await page.getByRole('menuitem', { name: 'Breakfast' }).click();
    await expect(page.getByRole('status')).toHaveText('Copied 1 entry to Breakfast today.');
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(1); // yesterday itself is unchanged
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(2);
    await expect(section(page, 'Lunch').getByRole('listitem')).toHaveCount(1);
  });
});

test.describe('categories', () => {
  test('collapsing hides the entries but not the header; it resets on another day; the day is kept across tabs', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'i'));
    const cat = await categories(page);
    const rice = await food(page, 'Rice');
    await entry(page, { date: at(0, 8), categoryId: cat['Breakfast'], foodId: rice.id });
    await entry(page, { date: at(0, 13), categoryId: cat['Lunch'], foodId: rice.id });
    await entry(page, { date: at(1, 13), categoryId: cat['Lunch'], foodId: rice.id });

    await openDiaryFresh(page);
    const breakfast = section(page, 'Breakfast');
    await expect(breakfast.getByRole('listitem')).toHaveCount(1);
    await breakfast.getByRole('button', { name: 'Collapse Breakfast' }).click();
    await expect(breakfast.getByRole('listitem')).toHaveCount(0);
    await expect(breakfast.getByRole('heading', { name: 'Breakfast' })).toBeVisible();
    await expect(breakfast).toContainText('C: 10.0g'); // the subtotal stays visible
    await expect(breakfast.getByRole('button', { name: 'Expand Breakfast' })).toHaveAttribute('aria-expanded', 'false');
    await expect(section(page, 'Lunch').getByRole('listitem')).toHaveCount(1); // others untouched

    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.locator('.date-bar-label')).toHaveText(label(1));
    await expect(section(page, 'Lunch').getByRole('listitem')).toHaveCount(1);
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(1); // expanded again

    // leaving the tab and coming back keeps the day being viewed
    await page.getByRole('button', { name: 'Previous day' }).click();
    await nav(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await goDiary(page);
    await expect(page.locator('.date-bar-label')).toHaveText(label(1));

    // foods with no extra nutrients: Nutrition says so instead of showing an empty list
    await nav(page).getByRole('link', { name: 'Nutrition', exact: true }).click();
    await expect(page.locator('dl[aria-label="Macros"]')).toContainText('Calories');
    await expect(page.getByText('No micronutrient data logged for foods eaten today.')).toBeVisible();
    await expect(page.locator('dl[aria-label="Micronutrients"]')).toHaveCount(0);
  });
});

test.describe('swipe to delete on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('a long swipe left deletes at once; a short one springs back', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'j'));
    const cat = await categories(page);
    const rice = await food(page, 'Rice');
    await entry(page, { date: at(0, 8), categoryId: cat['Breakfast'], foodId: rice.id });
    await openDiaryFresh(page);

    const swipe = async (dx: number) => {
      const box = (await section(page, 'Breakfast').locator('.entry-row').boundingBox())!;
      const y = box.y + box.height / 2;
      const x0 = box.x + box.width * 0.8;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
      for (let step = 1; step <= 6; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (dx * step) / 6, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    await swipe(-30);
    await page.waitForTimeout(600); // long enough for a (wrongly) triggered delete to have completed
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(1);
    expect((await api(page, 'GET', `/api/entries?from=${at(0, 0)}&to=${at(-1, 0)}`)).entries).toHaveLength(1);
    await expect(sheet(page, 'Edit Entry')).toBeHidden(); // a swipe is not a tap
    await swipe(-160);
    await expect(section(page, 'Breakfast').getByRole('listitem')).toHaveCount(0);
    await expect(bannerText(page)).toHaveText('0 kcal');
    expect((await api(page, 'GET', `/api/entries?from=${at(0, 0)}&to=${at(-1, 0)}`)).entries).toEqual([]);
  });
});
