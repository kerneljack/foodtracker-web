// PLAN Step 10: Settings — meal categories, export and import — in a real browser, at phone and laptop sizes.
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { decodeExport, validateExport } from '../../src/domain/index.ts';
import { expect, signIn, test } from './helpers.ts';
import { E2E_PORT, userFor } from './users.ts';

const ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
const GOLDEN = 'tests/fixtures/ios-export-v1.json';
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The date-bar label for the browser-local day an instant falls on. */
const labelOf = (iso: string) => {
  const d = new Date(iso);
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
};

async function api<T = any>(page: Page, method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> {
  const response = await page.request.fetch(path, { method, headers: { Origin: ORIGIN }, ...(data !== undefined ? { data } : {}) });
  expect(response.status(), `${method} ${path}`).toBeLessThan(300);
  return response.json();
}

const goSettings = async (page: Page) => {
  await nav(page).getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
};
const goDiary = async (page: Page) => {
  await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Diary', level: 1 })).toBeVisible();
};
const categoryRows = (page: Page) => page.locator('.category-row .category-name');
const findInDiary = async (page: Page, query: string) => {
  await page.getByRole('button', { name: 'Find in Diary' }).click();
  const find = sheet(page, 'Find in Diary');
  await find.getByLabel('Food or recipe name').fill(query);
  await find.getByRole('button', { name: 'Go' }).click();
  return find;
};

test.describe('meal categories', () => {
  test('add, rename, reorder and delete — with the Diary following', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'l'));
    await goSettings(page);
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Lunch/, /Dinner/, /Other/]);
    await expect(categoryRows(page).first()).toContainText('built in');
    // built-in categories can be moved but not renamed or deleted
    await expect(page.getByRole('button', { name: 'Rename Breakfast' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete Breakfast' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Move Breakfast up' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Move Other down' })).toBeDisabled();

    // add: mistakes keep the sheet open
    await page.getByRole('button', { name: 'Add Category' }).click();
    const add = sheet(page, 'Add Category');
    await expect(add.getByLabel('Name')).toBeFocused();
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toHaveText('Name is required.');
    await add.getByLabel('Name').fill('breakfast');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toHaveText('A category with this name already exists.');
    await expect(add.getByLabel('Name')).toHaveValue('breakfast');
    await add.getByLabel('Name').fill('Snacks');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Lunch/, /Dinner/, /Other/, /Snacks/]);
    await expect(categoryRows(page).last()).not.toContainText('built in');

    // rename
    await page.getByRole('button', { name: 'Rename Snacks' }).click();
    const rename = sheet(page, 'Rename Category');
    await expect(rename.getByLabel('Name')).toHaveValue('Snacks');
    await rename.getByLabel('Name').fill('Nibbles');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(rename).toBeHidden();
    await expect(categoryRows(page).last()).toContainText('Nibbles');

    // reorder: Nibbles up twice, and a built-in down once
    await page.getByRole('button', { name: 'Move Nibbles up' }).click();
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Lunch/, /Dinner/, /Nibbles/, /Other/]);
    await page.getByRole('button', { name: 'Move Nibbles up' }).click();
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Lunch/, /Nibbles/, /Dinner/, /Other/]);
    await page.getByRole('button', { name: 'Move Breakfast down' }).click();
    await expect(categoryRows(page)).toHaveText([/Lunch/, /Breakfast/, /Nibbles/, /Dinner/, /Other/]);
    await page.reload(); // it was saved, not just shown
    await expect(categoryRows(page)).toHaveText([/Lunch/, /Breakfast/, /Nibbles/, /Dinner/, /Other/]);

    // the Diary lists its sections in that order
    await goDiary(page);
    await expect(page.getByRole('region').getByRole('heading', { level: 2 })).toHaveText(['Lunch', 'Breakfast', 'Nibbles', 'Dinner', 'Other']);

    // delete: asks first, and moves the entries to Other
    const cats = Object.fromEntries((await api(page, 'GET', '/api/categories')).categories.map((c: { name: string; id: string }) => [c.name, c.id]));
    const apple = await api(page, 'POST', '/api/foods', { name: 'Apple', carbsPer100g: 14, fatPer100g: 0.2, proteinPer100g: 0.3, fiberPer100g: 2.4, nutrientFacts: [] });
    await api(page, 'POST', '/api/entries', { date: Date.now(), portionGrams: 100, notes: null, categoryId: cats['Nibbles'], foodId: apple.id, recipeId: null });
    await page.reload();
    await expect(section(page, 'Nibbles').getByRole('listitem')).toHaveCount(1);
    await goSettings(page);
    await page.getByRole('button', { name: 'Delete Nibbles' }).click();
    const confirm = sheet(page, 'Delete Category?');
    await expect(confirm).toContainText('Entries in Nibbles will be moved to another category.');
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused(); // the safe choice has the focus
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(categoryRows(page)).toHaveCount(5);
    await page.getByRole('button', { name: 'Delete Nibbles' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(confirm).toBeHidden();
    await expect(categoryRows(page)).toHaveText([/Lunch/, /Breakfast/, /Dinner/, /Other/]);
    await goDiary(page);
    await page.reload();
    await expect(section(page, 'Nibbles')).toHaveCount(0);
    await expect(section(page, 'Other').getByRole('listitem')).toContainText('Apple');
  });
});

test.describe('export', () => {
  test('downloads a valid ADR 0007 file in either scope', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'm'));
    const cats = (await api(page, 'GET', '/api/categories')).categories;
    const oats = await api(page, 'POST', '/api/foods', { name: 'Oats', carbsPer100g: 60, fatPer100g: 7, proteinPer100g: 17, fiberPer100g: 10, nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] });
    await api(page, 'POST', '/api/recipes', { name: 'Bowl', cookedWeightGrams: 120, servings: null, ingredients: [{ foodId: oats.id, portionGrams: 50 }] });
    await api(page, 'POST', '/api/entries', { date: Date.now(), portionGrams: 80, notes: 'n', categoryId: cats[0].id, foodId: oats.id, recipeId: null });
    await goSettings(page);

    const download = async (item: string) => {
      await page.getByRole('button', { name: 'Export Data' }).click();
      await expect(page.getByRole('menu')).toContainText('Export');
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: item }).click()]);
      return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, 'utf8') };
    };

    const full = await download('Everything');
    expect(full.name).toMatch(/^foodtracker-full-\d{4}-\d{2}-\d{2}\.json$/);
    const fullDto = decodeExport(full.text);
    validateExport(fullDto);
    expect(fullDto).toMatchObject({ scope: 'full', schemaVersion: 1 });
    expect([fullDto.foodItems.length, fullDto.recipes.length, fullDto.mealEntries.length]).toEqual([1, 1, 1]);
    expect(full.text).not.toMatch(/\.\d{3}Z/); // no fractional seconds: iOS would reject the file
    await expect(page.getByRole('status').filter({ hasText: 'Export complete.' })).toBeVisible();

    const partial = await download('Food Database & Recipes Only');
    expect(partial.name).toMatch(/^foodtracker-foods-recipes-\d{4}-\d{2}-\d{2}\.json$/);
    const partialDto = decodeExport(partial.text);
    validateExport(partialDto);
    expect(partialDto.scope).toBe('foodDatabaseAndRecipes');
    expect([partialDto.foodItems.length, partialDto.recipes.length, partialDto.mealEntries.length]).toEqual([1, 1, 0]);
  });
});

const ADD_INPUT = 'Choose an export file to add';
const REPLACE_INPUT = 'Choose an export file to replace everything with';

test.describe('import (adds to your data; never deletes)', () => {
  test('the golden iOS export is added to what is already there: nothing lost, categories not doubled, entries on the right days', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'n'));
    const cats = (await api(page, 'GET', '/api/categories')).categories;
    const mine = await api(page, 'POST', '/api/foods', { name: 'My own food', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, nutrientFacts: [] });
    await api(page, 'POST', '/api/entries', { date: Date.now(), portionGrams: 70, notes: 'logged here', categoryId: cats[1].id, foodId: mine.id, recipeId: null });
    await goSettings(page);

    // choosing a file only asks; cancelling changes nothing
    await page.getByLabel(ADD_INPUT).setInputFiles(GOLDEN);
    const confirm = sheet(page, 'Add data from this file?');
    await expect(confirm).toContainText('Nothing is deleted.');
    await expect(confirm).toContainText('ios-export-v1.json');
    await expect(confirm).toContainText('updated to match the file');
    await expect(confirm).toContainText('The file has 2 categories, 2 foods, 1 recipe and 2 diary entries.');
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    expect((await api(page, 'GET', '/api/foods')).foods.map((f: { name: string }) => f.name)).toEqual(['My own food']);

    // confirming adds
    await page.getByLabel(ADD_INPUT).setInputFiles(GOLDEN);
    await confirm.getByRole('button', { name: 'Add to my data' }).click();
    await expect(confirm).toBeHidden();
    const notice = page.getByRole('status').filter({ hasText: 'Import complete.' });
    await expect(notice).toContainText('Added 2 diary entries, 2 foods, 1 recipe, 1 category.');
    await expect(notice).toContainText('1 item that was already here was updated from the file (1 recognised by name');
    await expect(notice).toContainText('Nothing was deleted.');
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Lunch/, /Dinner/, /Other/, /Snacks/]); // the file's Breakfast is OUR Breakfast
    expect((await api(page, 'GET', '/api/foods')).foods.map((f: { name: string }) => f.name)).toEqual(['My own food', 'Rolled Oats']);

    // the diary: our entry is still there, and the file's are on their own days, in Breakfast
    await goDiary(page);
    await expect(section(page, 'Lunch').getByRole('listitem')).toContainText('My own food');
    let find = await findInDiary(page, 'rolled');
    await expect(find).toBeHidden();
    await expect(page.locator('.date-bar-label')).toHaveText(labelOf('2026-08-20T08:00:00Z'));
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('Rolled Oats');
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('2.5 cups'); // the cup amount the file carries
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('C: 148.5g'); // 225 g of a food with 66 g carbs per 100 g
    find = await findInDiary(page, 'oatmeal');
    await expect(find).toBeHidden();
    await expect(page.locator('.date-bar-label')).toHaveText(labelOf('2026-08-21T12:30:00Z'));
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('Oatmeal Bowl');
  });

  test('adding the same file again says there is nothing new, and changes nothing', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'p'));
    await goSettings(page);
    for (const round of [1, 2]) {
      await page.getByLabel(ADD_INPUT).setInputFiles(GOLDEN);
      await sheet(page, 'Add data from this file?').getByRole('button', { name: 'Add to my data' }).click();
      const notice = page.getByRole('status').filter({ hasText: 'Import complete.' });
      if (round === 2) await expect(notice).toContainText('There was nothing new in the file.');
      await expect(notice).toContainText('Nothing was deleted.');
    }
    expect((await api(page, 'GET', '/api/data-summary'))).toMatchObject({ foods: 2, recipes: 1, entries: 2 });
  });

  test('a Food Database & Recipes file adds foods and leaves the diary alone', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'o'));
    const cats = (await api(page, 'GET', '/api/categories')).categories;
    const rice = await api(page, 'POST', '/api/foods', { name: 'Rice', carbsPer100g: 28, fatPer100g: 0.3, proteinPer100g: 2.7, fiberPer100g: 0.4, nutrientFacts: [] });
    await api(page, 'POST', '/api/entries', { date: Date.now(), portionGrams: 150, notes: null, categoryId: cats[0].id, foodId: rice.id, recipeId: null });
    await goSettings(page);
    const partial = { ...JSON.parse(readFileSync(GOLDEN, 'utf8')), scope: 'foodDatabaseAndRecipes', mealEntries: [] };
    await page.getByLabel(ADD_INPUT).setInputFiles({ name: 'foods-only.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(partial)) });
    await sheet(page, 'Add data from this file?').getByRole('button', { name: 'Add to my data' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Import complete.' })).toContainText('Added 2 foods, 1 recipe, 1 category.');
    await goDiary(page);
    await expect(section(page, 'Breakfast').getByRole('listitem')).toContainText('Rice'); // still logged
  });

  test('bad files are refused with a reason, and nothing changes', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'q'));
    await api(page, 'POST', '/api/foods', { name: 'Keep me', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, nutrientFacts: [] });
    await goSettings(page);
    const choose = (name: string, content: string, input = ADD_INPUT) => page.getByLabel(input).setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
    const stillThere = async () => expect((await api(page, 'GET', '/api/foods')).foods.map((f: { name: string }) => f.name)).toContain('Keep me');
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));

    await choose('notes.json', 'this is not json');
    await expect(page.getByRole('alert')).toContainText('not a valid FoodTracker export');
    await expect(sheet(page, 'Add data from this file?')).toBeHidden(); // never even asked
    await choose('new.json', JSON.stringify({ ...golden, schemaVersion: 2 }));
    await expect(page.getByRole('alert')).toContainText('newer format');
    await choose('shape.json', JSON.stringify({ ...golden, mealCategories: 'no' }), REPLACE_INPUT); // the replace path checks the same way
    await expect(page.getByRole('alert')).toContainText('mealCategories');
    await expect(sheet(page, 'Delete everything and replace it?')).toBeHidden();

    // looks fine by itself but a reference does not resolve: the server refuses it, after the confirmation
    const dangling = { ...golden, mealEntries: [{ ...golden.mealEntries[0], categoryID: 'A9999999-9999-4999-8999-999999999999' }] };
    await choose('dangling.json', JSON.stringify(dangling));
    await sheet(page, 'Add data from this file?').getByRole('button', { name: 'Add to my data' }).click();
    await expect(page.getByRole('alert')).toContainText('corrupted or invalid');
    await expect(page.getByRole('alert')).toContainText('Nothing was changed.');
    await stillThere();
  });
});

test.describe('replace everything (advanced, and hard to do by mistake)', () => {
  test('is out of the way, says exactly what it deletes, and needs a typed phrase', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'r'));
    const cats = (await api(page, 'GET', '/api/categories')).categories;
    const rice = await api(page, 'POST', '/api/foods', { name: 'Rice', carbsPer100g: 28, fatPer100g: 0.3, proteinPer100g: 2.7, fiberPer100g: 0.4, nutrientFacts: [] });
    for (const hour of [8, 12, 18]) await api(page, 'POST', '/api/entries', { date: Date.now() + hour * 1000, portionGrams: 100, notes: null, categoryId: cats[0].id, foodId: rice.id, recipeId: null });
    await goSettings(page);

    // not offered until "Advanced" is opened; the ordinary import is the primary button
    await expect(page.getByRole('button', { name: 'Import Data' })).toHaveClass(/primary/);
    await expect(page.getByRole('button', { name: /Replace all data/ })).toBeHidden();
    await page.getByText('Advanced: replace everything').click();
    await expect(page.getByRole('button', { name: /Replace all data/ })).toBeVisible();

    await page.getByLabel(REPLACE_INPUT).setInputFiles(GOLDEN);
    const dialog = sheet(page, 'Delete everything and replace it?');
    await expect(dialog).toContainText('This permanently deletes all of your current data. It cannot be undone.');
    await expect(dialog.getByTestId('replace-deleted')).toHaveText('3 diary entries, 1 food, 0 recipes, 4 categories'); // THIS account's real numbers
    await expect(dialog.getByTestId('replace-added')).toHaveText('2 diary entries, 2 foods, 1 recipe, 2 categories');
    await expect(dialog).toContainText('Only want to add what is in the file?');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

    const go = dialog.getByRole('button', { name: 'Delete everything and replace' });
    await expect(go).toBeDisabled();
    const phrase = dialog.getByLabel(/To go ahead, type/);
    for (const wrong of ['replace', 'REPLACE', 'replace all', 'Replace All', 'yes', 'REPLACE ALL!', '']) {
      await phrase.fill(wrong);
      await expect(go, `typed "${wrong}"`).toBeDisabled();
    }

    // a backup can be downloaded from the dialog itself
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: /Download a backup/ }).click()]);
    expect(download.suggestedFilename()).toMatch(/^foodtracker-full-/);
    await expect(dialog.getByRole('status')).toHaveText('Backup downloaded.');
    await expect(go).toBeDisabled(); // a backup alone does not unlock it

    // cancelling changes nothing
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(await api(page, 'GET', '/api/data-summary')).toMatchObject({ entries: 3, foods: 1 });

    // only the typed phrase unlocks it; then it really replaces everything
    await page.getByLabel(REPLACE_INPUT).setInputFiles(GOLDEN);
    await dialog.getByLabel(/To go ahead, type/).fill('REPLACE ALL');
    await expect(go).toBeEnabled();
    await go.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: 'Everything was replaced' })).toContainText('2 diary entries, 2 foods, 1 recipe and 2 categories');
    await expect(categoryRows(page)).toHaveText([/Breakfast/, /Snacks/]);
    expect(await api(page, 'GET', '/api/data-summary')).toMatchObject({ entries: 2, foods: 2, recipes: 1, categories: 2 });
    expect((await api(page, 'GET', '/api/foods')).foods.map((f: { name: string }) => f.name)).toEqual(['Rolled Oats']); // Rice is gone
  });

  test('a file with no diary entries gets an extra warning naming the entries that would go', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 's'));
    await goSettings(page);
    await page.getByText('Advanced: replace everything').click();
    const cats = (await api(page, 'GET', '/api/categories')).categories;
    const rice = await api(page, 'POST', '/api/foods', { name: 'Rice2', carbsPer100g: 28, fatPer100g: 0.3, proteinPer100g: 2.7, fiberPer100g: 0.4, nutrientFacts: [] });
    await api(page, 'POST', '/api/entries', { date: Date.now(), portionGrams: 100, notes: null, categoryId: cats[0].id, foodId: rice.id, recipeId: null });
    const partial = { ...JSON.parse(readFileSync(GOLDEN, 'utf8')), scope: 'foodDatabaseAndRecipes', mealEntries: [] };
    await page.getByLabel(REPLACE_INPUT).setInputFiles({ name: 'foods-only.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(partial)) });
    const dialog = sheet(page, 'Delete everything and replace it?');
    await expect(dialog).toContainText('This file has no diary entries, so your 1 diary entry will be deleted and your diary will be empty.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });
});
