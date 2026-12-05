// A recipe's cooked weight and servings, through a real browser (docs/adr/0009, amendment of 2026-10-28):
// the weight is required, a recipe with none cannot be logged (and the Diary sends you to fix it in one tap),
// servings can be logged by, and Duplicate makes a variant for a different batch.
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { E2E_PORT, userFor } from './users.ts';

const ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function api<T = any>(page: Page, method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> {
  const response = await page.request.fetch(path, { method, headers: { Origin: ORIGIN }, ...(data !== undefined ? { data } : {}) });
  expect(response.status(), `${method} ${path}`).toBeLessThan(300);
  return response.json();
}
const food = (page: Page, name: string, extra: Record<string, unknown> = {}) =>
  api(page, 'POST', '/api/foods', { name, carbsPer100g: 80, fatPer100g: 1, proteinPer100g: 7, fiberPer100g: 2, nutrientFacts: [], ...extra });
const goRecipes = async (page: Page) => {
  if (page.viewportSize()!.width < 900) {
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: /^Recipes/ }).click();
  } else {
    await nav(page).getByRole('link', { name: 'Recipes', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Recipes', level: 1 })).toBeVisible();
};

/** A recipe as an old export file (or the iPhone or Android apps) carried it: no cooked weight. Brought in through the merge import. */
async function importRecipeWithoutWeight(page: Page, name: string, foodId: string, foodName: string) {
  const iso = '2026-01-01T00:00:00Z';
  const recipeId = crypto.randomUUID();
  await api(page, 'POST', '/api/import/merge', {
    schemaVersion: 1,
    exportedAt: iso,
    scope: 'foodDatabaseAndRecipes',
    mealCategories: [],
    foodItems: [{ id: foodId, name: foodName, carbsPer100g: 80, fatPer100g: 1, proteinPer100g: 7, fiberPer100g: 2, isDeleted: false, createdDate: iso, updatedDate: iso, nutrientFacts: [] }],
    recipes: [{ id: recipeId, name, isDeleted: false, createdDate: iso, updatedDate: iso, ingredients: [{ id: crypto.randomUUID(), foodID: foodId, portionGrams: 1000 }] }],
    mealEntries: [],
  });
  return recipeId;
}

test.describe('cooked weight', () => {
  test('a very different weight gets a gentle note that never stops you saving', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'u'));
    await food(page, 'Rice');
    await goRecipes(page);
    await page.getByRole('button', { name: 'Add Recipe' }).click();
    const editor = sheet(page, 'New Recipe');
    await editor.getByLabel('Recipe name').fill('Plain rice');
    await editor.getByRole('button', { name: 'Add Ingredient' }).click();
    await editor.getByRole('button', { name: 'Rice', exact: true }).click();
    await editor.getByLabel('Amount of Rice in grams').fill('200');
    await editor.getByLabel('Weight after cooking').fill('600'); // rice triples: 3x, nothing to remark on
    await expect(editor.getByTestId('weight-note')).toHaveCount(0);
    await editor.getByLabel('Weight after cooking').fill('50'); // a typo for 500: a quarter of the raw weight
    await expect(editor.getByTestId('weight-note')).toHaveText('That is 0.3× the weight of the raw ingredients (200.0g), so check it.');
    await editor.getByLabel('Weight after cooking').fill('1200'); // 6x
    await expect(editor.getByTestId('weight-note')).toContainText('6.0×');
    await editor.getByRole('button', { name: 'Save' }).click(); // a note, never a refusal
    await expect(editor).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'Plain rice' })).toContainText('· 1200.0g cooked');
  });

  test('a recipe with no weight is marked, cannot be logged, and one tap from the Diary opens it on the weight field', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'v'));
    const rice = await food(page, 'Rice');
    const recipeId = await importRecipeWithoutWeight(page, 'Old chilli', rice.id, 'Rice');

    // the Recipes list says what is missing
    await goRecipes(page);
    const row = page.getByRole('listitem').filter({ hasText: 'Old chilli' });
    await expect(row).toContainText('· Set cooked weight');

    // the Diary's picker keeps it visible, says why it cannot be logged, and the tap goes to its editor
    await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
    await page.getByRole('button', { name: 'Add to Lunch' }).click();
    const add = sheet(page, 'Add Entry');
    const pick = add.getByRole('button', { name: /Old chilli/ });
    await expect(pick).toContainText('Set cooked weight to log it');
    await pick.click();
    await expect(page).toHaveURL(/\/recipes$/); // the ?edit= parameter is used up and removed
    const edit = sheet(page, 'Edit Recipe');
    await expect(edit.getByLabel('Weight after cooking')).toBeFocused();
    await expect(edit.getByLabel('Weight after cooking')).toHaveValue('');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit.getByRole('alert')).toContainText('Enter the weight of the finished dish');
    await edit.getByLabel('Weight after cooking').fill('1400');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(row).toContainText('· 1400.0g cooked');
    await expect(row).not.toContainText('Set cooked weight');

    // and now it can be logged
    await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
    await page.getByRole('button', { name: 'Add to Lunch' }).click();
    const again = sheet(page, 'Add Entry');
    await again.getByRole('button', { name: /Old chilli/ }).click();
    await again.getByLabel('Amount').fill('140');
    await expect(again.getByTestId('preview-macros')).toHaveText('C: 80.0g  F: 1.0g  P: 7.0g  Fi: 2.0g  •  ' + Math.round(80 * 4 + 7 * 4 + 1 * 9) + 'kcal'); // 140 g of 1400 g is a tenth of 800 g carbs
    await again.getByRole('button', { name: 'Save' }).click();
    await expect(section(page, 'Lunch').getByRole('listitem')).toContainText('Old chilli');
    expect(recipeId).toBeTruthy();
  });
});

test.describe('servings', () => {
  test('log a recipe in servings: the switch converts, the entry shows both, and it reopens in servings', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'w'));
    const rice = await food(page, 'Rice');
    await api(page, 'POST', '/api/recipes', { name: 'Chilli', cookedWeightGrams: 1400, servings: 5, ingredients: [{ foodId: rice.id, portionGrams: 1000 }] });
    await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
    await page.getByRole('button', { name: 'Add to Dinner' }).click();
    const add = sheet(page, 'Add Entry');
    await add.getByRole('button', { name: /Chilli/ }).click();

    // a recipe with servings gets the switch; a plain food does not
    await expect(add.getByRole('group', { name: 'Grams or servings' })).toBeVisible();
    await expect(add.getByTestId('per-serving-preview')).toContainText('One serving (280.0g): C: 160.0g');
    await add.getByLabel('Amount').fill('300');
    await add.getByRole('button', { name: 'servings' }).click(); // 300 g is a little over one serving: converted, not just relabelled
    await expect(add.getByLabel('Amount')).toHaveValue('1.07'); // 300 / 280
    await add.getByLabel('Amount').fill('1.5');
    await expect(add.getByTestId('serving-equivalent')).toHaveText('= 420.0 g (280.0 g per serving)');
    await expect(add.getByTestId('preview-macros')).toContainText('C: 240.0g'); // 30% of the 800 g of carbohydrate in the dish
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();

    const entry = section(page, 'Dinner').getByRole('listitem');
    await expect(entry).toContainText('1.5 servings · 420.0 g');

    // the editor reopens in servings, with the number that was typed
    await entry.getByRole('button', { name: /Chilli/ }).first().click();
    const edit = sheet(page, 'Edit Entry');
    await expect(edit.getByLabel('Amount')).toHaveValue('1.5');
    await expect(edit.getByRole('button', { name: 'servings' })).toHaveAttribute('aria-pressed', 'true');
    await edit.getByRole('button', { name: 'g', exact: true }).click();
    await expect(edit.getByLabel('Amount')).toHaveValue('420.0'); // back to grams, the same portion
    await edit.getByLabel('Amount').fill('300');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(section(page, 'Dinner').getByRole('listitem')).toContainText('300.0 g'); // typed in grams again: no servings shown
    await expect(section(page, 'Dinner').getByRole('listitem')).not.toContainText('servings');
  });

  test('a recipe without a servings count has no switch', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'u'));
    const rice = await food(page, 'Brown rice');
    await api(page, 'POST', '/api/recipes', { name: 'Pilaf', cookedWeightGrams: 500, servings: null, ingredients: [{ foodId: rice.id, portionGrams: 300 }] });
    await nav(page).getByRole('link', { name: 'Diary', exact: true }).click();
    await page.getByRole('button', { name: 'Add to Lunch' }).click();
    const add = sheet(page, 'Add Entry');
    await add.getByRole('button', { name: /Pilaf/ }).click();
    await expect(add.getByRole('group', { name: 'Grams or servings' })).toHaveCount(0);
  });
});

test.describe('duplicate', () => {
  test('makes a new recipe from an existing one: same ingredients and servings, a new name, no cooked weight', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'v'));
    const rice = await food(page, 'Basmati');
    await api(page, 'POST', '/api/recipes', { name: 'Biryani', cookedWeightGrams: 900, servings: 3, ingredients: [{ foodId: rice.id, portionGrams: 400 }] });
    await goRecipes(page);
    await page.getByRole('button', { name: 'Duplicate Biryani' }).click();
    const editor = sheet(page, 'New Recipe');
    await expect(editor.getByLabel('Recipe name')).toHaveValue('Copy of Biryani');
    await expect(editor.getByLabel('Amount of Basmati in grams')).toHaveValue('400');
    await expect(editor.getByLabel('Servings (optional)')).toHaveValue('3');
    await expect(editor.getByLabel('Weight after cooking')).toHaveValue(''); // a different batch weighs what it weighs
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toContainText('Enter the weight of the finished dish');
    await editor.getByLabel('Recipe name').fill('Biryani, second batch');
    await editor.getByLabel('Weight after cooking').fill('820');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'Biryani, second batch' })).toContainText('· 820.0g cooked · 3 servings');
    await expect(page.getByRole('listitem').filter({ hasText: 'Biryani' }).first()).toBeVisible();
    // the original is untouched
    await expect(page.getByRole('listitem').filter({ hasText: /^Biryani(?!,)/ })).toContainText('· 900.0g cooked');
  });
});
