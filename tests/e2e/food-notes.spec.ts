// A note and typical weights on a food, through a real browser: typed in the Food Database editor, shown (and tappable) when the food is logged.
import type { Page } from '@playwright/test';
import { expect, signIn, test } from './helpers.ts';
import { userFor } from './users.ts';

const sheet = (page: Page, name: string) => page.getByRole('dialog', { name });

test.describe('notes and typical weights', () => {
  test('type them on a food, then use them when logging it', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'z'));
    await page.goto('/foods');
    await page.getByRole('button', { name: 'Add Food' }).click();
    const add = sheet(page, 'Add Food');
    await add.getByLabel(/^Name/).fill('Pork sausages');
    await add.getByLabel('Carbohydrates').fill('3');
    await add.getByLabel(/^Fat/).fill('20');
    await add.getByLabel('Protein').fill('13');
    await add.getByLabel('Fiber').fill('1');
    await add.getByLabel('Note', { exact: true }).fill('pack of 8, grilled');
    await add.getByRole('button', { name: 'Add Typical Weight' }).click();
    await add.getByLabel('Typical weight 1 name').fill('1 sausage');
    await add.getByLabel('Typical weight 1 grams').fill('45');
    await add.getByRole('button', { name: 'Add Typical Weight' }).click();
    await add.getByLabel('Typical weight 2 name').fill('whole pack');
    await add.getByLabel('Typical weight 2 grams').fill('360');
    // a weight that makes no sense is refused with its name, and nothing typed is lost
    await add.getByLabel('Typical weight 2 grams').fill('lots');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add.getByRole('alert')).toContainText('Typical weight 2 (whole pack)');
    await add.getByLabel('Typical weight 2 grams').fill('360');
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toBeHidden();

    // reopening the food shows what was saved
    await page.getByRole('button', { name: /Pork sausages/ }).first().click();
    const edit = sheet(page, 'Edit Food');
    await expect(edit.getByLabel('Note', { exact: true })).toHaveValue('pack of 8, grilled');
    await expect(edit.getByLabel('Typical weight 1 grams')).toHaveValue('45');
    await edit.getByRole('button', { name: 'Cancel' }).click();

    // logging it: the note is shown, the weights are one tap, and "how many" multiplies
    await page.goto('/diary');
    await page.getByRole('button', { name: /^Add Entry$|^Add entry$/i }).first().click();
    const entry = page.getByRole('dialog').first();
    await entry.getByRole('searchbox', { name: 'Search foods' }).fill('Pork');
    await entry.getByRole('button', { name: /Pork sausages/ }).click();
    await expect(entry.getByTestId('food-note')).toHaveText('pack of 8, grilled');
    const amount = entry.getByLabel('Amount');
    const sausage = entry.getByRole('button', { name: '1 sausage · 45 g' });
    const pack = entry.getByRole('button', { name: 'whole pack · 360 g' });
    // with several weights, "how many" does nothing until one is chosen
    await entry.getByLabel('How many').fill('2');
    await expect(amount).toHaveValue('');
    await sausage.click();
    await expect(sausage).toHaveAttribute('aria-pressed', 'true');
    await expect(amount).toHaveValue('90'); // 2 x 45: the number already typed is used
    // changing "how many" multiplies the chosen weight straight away, no second tap
    await entry.getByLabel('How many').fill('3');
    await expect(amount).toHaveValue('135');
    await entry.getByLabel('How many').fill('0.5');
    await expect(amount).toHaveValue('22.5');
    await entry.getByLabel('How many').fill('abc'); // not a number: Amount is left alone
    await expect(amount).toHaveValue('22.5');
    await entry.getByLabel('How many').fill('3');
    await pack.click();
    await expect(pack).toHaveAttribute('aria-pressed', 'true');
    await expect(sausage).toHaveAttribute('aria-pressed', 'false');
    await expect(amount).toHaveValue('1080');
    await entry.getByLabel('How many').fill('1');
    await expect(amount).toHaveValue('360');
    // typing an amount by hand lets go of the weight: "how many" no longer overwrites it
    await amount.fill('50');
    await expect(pack).toHaveAttribute('aria-pressed', 'false');
    await entry.getByLabel('How many').fill('2');
    await expect(amount).toHaveValue('50');
    await entry.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(/Pork sausages/).first()).toBeVisible();
  });

  test('a food with no note and no weights shows nothing extra when logged', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'z'));
    const response = await page.request.fetch('/api/foods', {
      method: 'POST',
      headers: { Origin: new URL(page.url() === 'about:blank' ? 'http://127.0.0.1' : page.url()).origin },
      data: { name: 'Plain rice', carbsPer100g: 80, fatPer100g: 1, proteinPer100g: 7, fiberPer100g: 1, nutrientFacts: [] },
    });
    expect(response.status()).toBe(201);
    await page.goto('/diary');
    await page.getByRole('button', { name: /^Add Entry$|^Add entry$/i }).first().click();
    const entry = page.getByRole('dialog').first();
    await entry.getByRole('button', { name: /Plain rice/ }).click();
    await expect(entry.getByLabel('Amount')).toBeVisible();
    await expect(entry.getByLabel('Notes for this food')).toHaveCount(0);
    await expect(entry.getByRole('group', { name: 'Typical weights' })).toHaveCount(0);
  });

  test('a food with one typical weight needs no tap: "how many" alone fills the Amount', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'z'));
    const response = await page.request.fetch('/api/foods', {
      method: 'POST',
      headers: { Origin: new URL(page.url() === 'about:blank' ? 'http://127.0.0.1' : page.url()).origin },
      data: { name: 'Fish fingers', carbsPer100g: 15, fatPer100g: 8, proteinPer100g: 12, fiberPer100g: 1, nutrientFacts: [], portions: [{ label: '1 finger', grams: 28 }] },
    });
    expect(response.status()).toBe(201);
    await page.goto('/diary');
    await page.getByRole('button', { name: /^Add Entry$|^Add entry$/i }).first().click();
    const entry = page.getByRole('dialog').first();
    await entry.getByRole('button', { name: /Fish fingers/ }).click();
    await entry.getByLabel('How many').fill('4');
    await expect(entry.getByLabel('Amount')).toHaveValue('112');
  });
});
