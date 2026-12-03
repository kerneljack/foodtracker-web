// PLAN Step 8: Food Database and Recipes, through a real browser at phone and laptop sizes.
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { E2E_PORT, userFor } from './users.ts';

const ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const goTo = async (page: Page, section: 'Food Database' | 'Recipes') => {
  if (section === 'Recipes' && page.viewportSize()!.width < 900) {
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: /^Recipes/ }).click();
  } else {
    await nav(page).getByRole('link', { name: section, exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: section, level: 1 })).toBeVisible();
};

/** Creates a food through the API as the signed-in user (the page's cookies are shared). */
async function createFood(page: Page, name: string, macros: { carbs: number; fat: number; protein: number; fiber: number }) {
  const response = await page.request.post('/api/foods', {
    headers: { Origin: ORIGIN },
    data: { name, carbsPer100g: macros.carbs, fatPer100g: macros.fat, proteinPer100g: macros.protein, fiberPer100g: macros.fiber, nutrientFacts: [] },
  });
  expect(response.status()).toBe(201);
}

const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });

test.describe('Food Database', () => {
  test('add a food with a pinned and an extra nutrient, find it, edit it, archive it', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'd'));
    await goTo(page, 'Food Database');
    await expect(page.getByRole('heading', { name: 'No Foods Yet' })).toBeVisible();

    // add
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await expect(add.getByLabel(/^Name/)).toBeFocused();
    await add.getByLabel(/^Name/).fill('Rolled Oats');
    await add.getByLabel('Carbohydrates').fill('60');
    await add.getByLabel('Sugars').fill('1.5');
    await add.getByLabel(/^Fat/).fill('7');
    await add.getByLabel('Saturated Fat').fill('1.2');
    await add.getByLabel('Protein').fill('17');
    await add.getByLabel('Fiber').fill('10');
    await add.getByRole('button', { name: 'Add Nutrient' }).click();
    await add.getByLabel('Nutrient 1 name').fill('Sodium');
    await add.getByLabel('Nutrient 1 value').fill('400');
    await add.getByLabel('Nutrient 1 unit').selectOption('mg');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();

    // listed, with the same one-line summary as the native apps (60*4 + 17*4 + 7*9 = 371 kcal)
    const row = page.getByRole('listitem').filter({ hasText: 'Rolled Oats' });
    await expect(row).toContainText('C: 60.0g  F: 7.0g  P: 17.0g  Fi: 10.0g');
    await expect(row).toContainText('371kcal /100g');

    // what was stored: pinned facts in grams, the extra one in its unit, the micro sign untouched
    const stored = (await (await page.request.get('/api/foods')).json()).foods[0];
    expect(stored.nutrientFacts.map((f: { name: string; value: number; unit: string }) => [f.name, f.value, f.unit])).toEqual([
      ['Sugars', 1.5, 'g'],
      ['Saturated Fat', 1.2, 'g'],
      ['Sodium', 400, 'mg'],
    ]);

    // search filters live
    await page.getByRole('searchbox', { name: 'Search foods' }).fill('zzz');
    await expect(page.getByText('No foods match')).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search foods' }).fill('OAT');
    await expect(row).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search foods' }).fill('');

    // edit: the pinned values sit in their own fields, the extra nutrient in the list
    await row.getByRole('button', { name: /Rolled Oats/ }).first().click();
    const edit = sheet(page, 'Edit Food');
    await expect(edit.getByLabel(/^Name/)).toHaveValue('Rolled Oats');
    await expect(edit.getByLabel('Carbohydrates')).toHaveValue('60.0');
    await expect(edit.getByLabel('Sugars')).toHaveValue('1.5');
    await expect(edit.getByLabel('Saturated Fat')).toHaveValue('1.2');
    await expect(edit.getByLabel('Nutrient 1 name')).toHaveValue('Sodium');
    await expect(edit.getByLabel('Nutrient 1 value')).toHaveValue('400.0');
    await expect(edit.getByLabel('Nutrient 1 unit')).toHaveValue('mg');
    await edit.getByLabel('Carbohydrates').fill('50');
    await edit.getByLabel('Sugars').fill('');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(row).toContainText('C: 50.0g'); // 50*4 + 17*4 + 7*9 = 331
    await expect(row).toContainText('331kcal /100g');
    const after = (await (await page.request.get('/api/foods')).json()).foods[0];
    expect(after.nutrientFacts.map((f: { name: string }) => f.name)).toEqual(['Saturated Fat', 'Sodium']); // a blank pinned field removes the fact

    // archive: cancel keeps it, confirm removes it from the list (and it is not deleted)
    await row.getByRole('button', { name: 'Archive Rolled Oats' }).click();
    const confirm = sheet(page, 'Archive Food?');
    await expect(confirm).toContainText('Existing diary entries and recipes using this food will be kept');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Archive Rolled Oats' }).click();
    await confirm.getByRole('button', { name: 'Archive' }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole('heading', { name: 'No Foods Yet' })).toBeVisible();
    expect((await page.request.get(`/api/foods/${stored.id}`)).status()).toBe(200); // archived, not deleted
  });

  test('a mistake keeps the sheet and everything typed: a comma, a missing name, a duplicate name', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await goTo(page, 'Food Database');
    await createFood(page, 'Existing Food', { carbs: 1, fat: 1, protein: 1, fiber: 1 });
    await page.reload();

    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toHaveText('Name is required.');

    await add.getByLabel(/^Name/).fill('Existing Food');
    await add.getByLabel('Carbohydrates').fill('12,5');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toContainText('Carbohydrates must be a number');

    await add.getByLabel('Carbohydrates').fill('12.5');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toHaveText('A food with this name already exists.'); // from the server
    await expect(add.getByLabel(/^Name/)).toHaveValue('Existing Food');
    await expect(add.getByLabel('Carbohydrates')).toHaveValue('12.5');

    await add.getByLabel(/^Name/).fill('A New Food');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'A New Food' })).toBeVisible();
  });

  test('a micro-gram nutrient keeps the micro sign', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'b'));
    await goTo(page, 'Food Database');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel(/^Name/).fill('Fortified Cereal');
    await add.getByRole('button', { name: 'Add Nutrient' }).click();
    await add.getByLabel('Nutrient 1 name').fill('Vitamin D');
    await add.getByLabel('Nutrient 1 value').fill('2.5');
    await add.getByLabel('Nutrient 1 unit').selectOption({ index: 2 }); // g, mg, then the micro-gram option
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();
    const fact = (await (await page.request.get('/api/foods')).json()).foods.find((f: { name: string }) => f.name === 'Fortified Cereal').nutrientFacts[0];
    expect([fact.unit.length, fact.unit.charCodeAt(0).toString(16), fact.unit.slice(1)]).toEqual([2, 'b5', 'g']); // U+00B5, not the Greek mu U+03BC
  });
});

test.describe('Recipes', () => {
  test('create a recipe from two foods, see the running totals, save, edit, archive', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'c'));
    await createFood(page, 'Oats', { carbs: 60, fat: 7, protein: 17, fiber: 10 });
    await createFood(page, 'Milk', { carbs: 5, fat: 3, protein: 3.4, fiber: 0 });
    await goTo(page, 'Recipes');
    await expect(page.getByRole('heading', { name: 'No Recipes Yet' })).toBeVisible();

    await page.getByRole('button', { name: 'Add Recipe' }).click();
    const editor = sheet(page, 'New Recipe');
    await expect(editor.getByLabel('Recipe name')).toBeFocused();
    await editor.getByLabel('Recipe name').fill('Porridge');
    await expect(editor.getByTestId('total-weight')).toHaveText('0.0g');
    await expect(editor.getByLabel('Weight after cooking')).toHaveValue(''); // starts empty: it has to be weighed, never guessed

    // ingredient 1
    await editor.getByRole('button', { name: 'Add Ingredient' }).click();
    await editor.getByRole('searchbox', { name: 'Search foods' }).fill('oat');
    await expect(editor.getByRole('button', { name: 'Milk', exact: true })).toHaveCount(0); // the picker filters
    await editor.getByRole('button', { name: 'Oats', exact: true }).click();
    await editor.getByLabel('Amount of Oats in grams').fill('50');
    await expect(editor.getByTestId('total-weight')).toHaveText('50.0g');
    await expect(editor.getByTestId('total-macros')).toHaveText('As made: C: 30.0g  F: 3.5g  P: 8.5g  Fi: 5.0g  •  186kcal');

    // ingredient 2: the food already used is no longer offered
    await editor.getByRole('button', { name: 'Add Ingredient' }).click();
    await expect(editor.getByRole('button', { name: 'Oats', exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: 'Milk', exact: true }).click();
    await editor.getByLabel('Amount of Milk in grams').fill('200');
    await expect(editor.getByTestId('total-weight')).toHaveText('250.0g');
    // carbs 30+10, fat 3.5+6, protein 8.5+6.8, fiber 5 -> 160 + 61.2 + 85.5 = 306.7 kcal
    await expect(editor.getByTestId('total-macros')).toHaveText('As made: C: 40.0g  F: 9.5g  P: 15.3g  Fi: 5.0g  •  307kcal');

    // the finished dish weighs more than its ingredients (they took up water): that weight, not the raw 250 g, is what a portion is a share of
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the weight of the finished dish in grams');
    await editor.getByLabel('Weight after cooking').fill('500');
    await editor.getByLabel('Servings (optional)').fill('4');
    await expect(editor.getByTestId('per-100g')).toHaveText('Per 100 g cooked: C: 8.0g  F: 1.9g  P: 3.1g  Fi: 1.0g  •  61kcal');
    await expect(editor.getByTestId('per-serving')).toHaveText('Per serving (125.0g): C: 10.0g  F: 2.4g  P: 3.8g  Fi: 1.3g  •  77kcal');
    await expect(editor.getByTestId('weight-note')).toHaveCount(0); // 2x the raw weight: nothing to remark on

    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    const row = page.getByRole('listitem').filter({ hasText: 'Porridge' });
    await expect(row).toContainText('C: 40.0g  F: 9.5g  P: 15.3g  Fi: 5.0g  •  307kcal · 500.0g cooked · 4 servings');

    // edit: amounts come back, removing an ingredient updates the totals
    await row.getByRole('button', { name: /Porridge/ }).first().click();
    const edit = sheet(page, 'Edit Recipe');
    await expect(edit.getByLabel('Amount of Oats in grams')).toHaveValue('50');
    await expect(edit.getByLabel('Amount of Milk in grams')).toHaveValue('200');
    await expect(edit.getByTestId('total-weight')).toHaveText('250.0g');
    await edit.getByRole('button', { name: 'Remove Milk' }).click();
    await expect(edit.getByTestId('total-weight')).toHaveText('50.0g');
    await expect(edit.getByLabel('Weight after cooking')).toHaveValue('500'); // the saved weight comes back
    await expect(edit.getByLabel('Servings (optional)')).toHaveValue('4');
    await edit.getByLabel('Weight after cooking').fill('120');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(row).toContainText('· 120.0g cooked · 4 servings');

    // archive with confirmation
    await row.getByRole('button', { name: 'Archive Porridge' }).click();
    const confirm = sheet(page, 'Archive Recipe?');
    await confirm.getByRole('button', { name: 'Archive' }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole('heading', { name: 'No Recipes Yet' })).toBeVisible();
  });

  test('a recipe needs a name, an ingredient and an amount above 0 — and keeps the sheet when it does not', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'b'));
    await createFood(page, 'Rice', { carbs: 28, fat: 0.3, protein: 2.7, fiber: 0.4 });
    await goTo(page, 'Recipes');
    await page.getByRole('button', { name: 'Add Recipe' }).click();
    const editor = sheet(page, 'New Recipe');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toHaveText('Name is required.');
    await editor.getByLabel('Recipe name').fill('Rice bowl');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toHaveText('Add at least one ingredient.');
    await editor.getByRole('button', { name: 'Add Ingredient' }).click();
    await editor.getByRole('button', { name: 'Rice', exact: true }).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the amount of Rice in grams');
    await editor.getByLabel('Amount of Rice in grams').fill('0');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the amount of Rice in grams');
    await editor.getByLabel('Amount of Rice in grams').fill('150');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the weight of the finished dish in grams');
    await editor.getByLabel('Weight after cooking').fill('0');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the weight of the finished dish in grams');
    await editor.getByLabel('Weight after cooking').fill('400');
    await editor.getByLabel('Servings (optional)').fill('0');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the number of servings');
    await editor.getByLabel('Servings (optional)').fill('');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'Rice bowl' })).toContainText('· 400.0g cooked');
  });

  test('ingredient rows keep the name, the amount, its unit and the remove button apart, even for a very long food name', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 't'));
    const longName = 'Extra virgin cold-pressed olive oil from the small family farm in the hills';
    await createFood(page, longName, { carbs: 0, fat: 100, protein: 0, fiber: 0 });
    await createFood(page, 'Rice', { carbs: 28, fat: 0.3, protein: 2.7, fiber: 0.4 });
    await goTo(page, 'Recipes');
    await page.getByRole('button', { name: 'Add Recipe' }).click();
    const editor = sheet(page, 'New Recipe');
    for (const food of [longName, 'Rice']) {
      await editor.getByRole('button', { name: 'Add Ingredient' }).click();
      await editor.getByRole('button', { name: food, exact: true }).click();
      await editor.getByLabel(`Amount of ${food} in grams`).fill('123.45');
    }

    const box = async (locator: import('@playwright/test').Locator) => (await locator.boundingBox())!;
    const dialogBox = await box(editor);
    for (const food of [longName, 'Rice']) {
      const row = editor.locator('.ingredient-row').filter({ hasText: food });
      const name = await box(row.locator('.row-title'));
      const amount = await box(row.getByLabel(`Amount of ${food} in grams`));
      const unit = await box(row.locator('.suffix'));
      const remove = await box(row.getByRole('button', { name: `Remove ${food}` }));
      // left to right, nothing underneath anything else
      expect(name.x + name.width, `${food}: the name runs under the amount field`).toBeLessThanOrEqual(amount.x + 0.5);
      expect(amount.x + amount.width, `${food}: the amount overlaps its unit`).toBeLessThanOrEqual(unit.x + 0.5);
      expect(unit.x + unit.width, `${food}: the unit overlaps the remove button`).toBeLessThanOrEqual(remove.x + 0.5);
      // the unit sits BESIDE the field (same line), not under it
      expect(unit.y + unit.height / 2).toBeGreaterThan(amount.y);
      expect(unit.y + unit.height / 2).toBeLessThan(amount.y + amount.height);
      // and the whole row stays inside the sheet
      expect(remove.x + remove.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
      expect(amount.width, `${food}: the amount field is too narrow to read`).toBeGreaterThanOrEqual(60);
    }
  });

  test('an archived food in an existing recipe stays visible and usable, marked as archived', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await createFood(page, 'Old Flour', { carbs: 76, fat: 1, protein: 10, fiber: 3 });
    await goTo(page, 'Recipes');
    await page.getByRole('button', { name: 'Add Recipe' }).click();
    const editor = sheet(page, 'New Recipe');
    await editor.getByLabel('Recipe name').fill('Flatbread');
    await editor.getByRole('button', { name: 'Add Ingredient' }).click();
    await editor.getByRole('button', { name: 'Old Flour', exact: true }).click();
    await editor.getByLabel('Amount of Old Flour in grams').fill('100');
    await editor.getByLabel('Weight after cooking').fill('140');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();

    await goTo(page, 'Food Database');
    await page.getByRole('button', { name: 'Archive Old Flour' }).click();
    await sheet(page, 'Archive Food?').getByRole('button', { name: 'Archive' }).click();
    await goTo(page, 'Recipes');
    await page.getByRole('listitem').filter({ hasText: 'Flatbread' }).getByRole('button', { name: /Flatbread/ }).first().click();
    const edit = sheet(page, 'Edit Recipe');
    await expect(edit).toContainText('Old Flour');
    await expect(edit).toContainText('(archived)');
    await expect(edit.getByTestId('total-weight')).toHaveText('100.0g');
    await edit.getByRole('button', { name: 'Save' }).click(); // saving still works
    await expect(edit).toBeHidden();
  });
});
