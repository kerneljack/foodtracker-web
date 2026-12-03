// PLAN Step 7: login, the responsive shell, logout, change password, sign out other devices, the
// date bar and the PWA pieces. Runs at phone (390x844) and laptop (1280x800) sizes against the
// built client served by the real server.
import { expect, signIn, test } from './helpers.ts';
import { E2E_PASSWORD, userFor } from './users.ts';

const nav = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: 'Main' });

test.describe('login and the shell', () => {
  test('login shows the shell, with the right navigation for the screen size', async ({ page }, info) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/); // not signed in: the login page
    await signIn(page, userFor(info.project.name, 'a'));
    await expect(page).toHaveURL(/\/diary$/);
    await expect(page.getByRole('heading', { name: 'Diary' })).toBeVisible();

    const links = await nav(page).getByRole('link').allTextContents();
    const box = (await nav(page).boundingBox())!;
    const viewport = page.viewportSize()!;
    if (info.project.name === 'phone') {
      expect(links).toEqual(['Diary', 'Nutrition', 'Food Database', 'Settings']); // Recipes is NOT a tab
      expect(box.y + box.height).toBeGreaterThan(viewport.height - 2); // along the bottom edge
      expect(box.width).toBeGreaterThan(viewport.width - 2);
      await expect(page.getByText('FoodTracker', { exact: true })).toHaveCount(0); // no sidebar brand
    } else {
      expect(links).toEqual(['Diary', 'Nutrition', 'Food Database', 'Recipes', 'Settings']); // Recipes promoted
      expect(box.x).toBeLessThan(2); // down the left edge
      expect(box.height).toBeGreaterThan(viewport.height - 2);
      await expect(page.getByText('FoodTracker', { exact: true })).toBeVisible();
    }
    await expect(page.locator('nav')).toHaveCount(1); // only one navigation exists, not two with one hidden
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); // no sideways scroll
  });

  test('every section opens from the navigation', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    const sections = info.project.name === 'phone' ? ['Nutrition', 'Food Database', 'Settings', 'Diary'] : ['Nutrition', 'Food Database', 'Recipes', 'Settings', 'Diary'];
    for (const name of sections) {
      await nav(page).getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
      await expect(nav(page).getByRole('link', { name, exact: true })).toHaveClass(/active/);
    }
  });

  test('Recipes: reached from Settings on a phone, its own entry on a laptop', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    const fromSettings = page.getByRole('link', { name: /^Recipes/ }).and(page.locator('main a'));
    if (info.project.name === 'phone') {
      await fromSettings.click();
      await expect(page.getByRole('heading', { name: 'Recipes', level: 1 })).toBeVisible();
      await page.getByRole('link', { name: /Settings/ }).and(page.locator('main a')).click(); // back
      await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    } else {
      await expect(fromSettings).toHaveCount(0);
    }
  });

  test('a wrong password shows the server\'s message and keeps what was typed', async ({ page }, info) => {
    const username = userFor(info.project.name, 'a');
    await page.goto('/login');
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
    await expect(page.getByLabel('Username')).toHaveValue(username);
    await expect(page.getByLabel('Password')).toHaveValue('not the password');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Password').fill(E2E_PASSWORD); // fix and retry
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(nav(page)).toBeVisible();
  });

  test('a protected page signed out goes to login, and back to that page afterwards', async ({ page }, info) => {
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Username').fill(userFor(info.project.name, 'a'));
    await page.getByLabel('Password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });

  test('log out ends the session: the app is locked again, even after a reload', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(nav(page)).toHaveCount(0);
    await page.goto('/diary');
    await expect(page).toHaveURL(/\/login$/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect((await page.request.get('/api/me')).status()).toBe(401);
  });
});

test.describe('Settings', () => {
  test('change password: a wrong current password keeps the form; success lets you sign in with the new one', async ({ page }, info) => {
    const username = userFor(info.project.name, 'c');
    const fresh = 'a brand new passphrase 42';
    await signIn(page, username);
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Change password' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    await expect(dialog).toBeVisible();

    // sheet on a phone (bottom edge), centred dialog on a laptop
    const box = (await dialog.boundingBox())!;
    const viewport = page.viewportSize()!;
    if (info.project.name === 'phone') {
      expect(box.y + box.height).toBeGreaterThan(viewport.height - 2);
      expect(box.width).toBeGreaterThan(viewport.width - 2);
    } else {
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(2);
      expect(box.width).toBeLessThan(viewport.width / 2);
    }

    await dialog.getByLabel('Current password', { exact: true }).fill('wrong password here');
    await dialog.getByLabel('New password', { exact: true }).fill(fresh);
    await dialog.getByLabel('New password again').fill('something else entirely');
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The new passwords do not match.');

    await dialog.getByLabel('New password again').fill(fresh);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The current password is not correct.');
    // nothing typed was lost
    await expect(dialog.getByLabel('Current password', { exact: true })).toHaveValue('wrong password here');
    await expect(dialog.getByLabel('New password', { exact: true })).toHaveValue(fresh);
    await expect(dialog.getByLabel('New password again')).toHaveValue(fresh);
    await expect(nav(page)).toBeVisible(); // a wrong current password does not log you out

    await dialog.getByLabel('Current password', { exact: true }).fill(E2E_PASSWORD);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('status')).toHaveText('Password changed. Other devices have been signed out.');

    await page.getByRole('button', { name: 'Log out' }).click();
    await signIn(page, username, fresh);
  });

  test('Escape and the close button dismiss the sheet', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await nav(page).getByRole('link', { name: 'Settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Change password' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
  });

  test('"Sign out other devices" signs out a second browser, and this one stays signed in', async ({ browser, page }, info) => {
    const username = userFor(info.project.name, 'e');
    const viewport = page.viewportSize()!;
    const other = await browser.newContext({ viewport });
    const otherPage = await other.newPage();
    try {
      await signIn(page, username);
      await signIn(otherPage, username);
      await nav(page).getByRole('link', { name: 'Settings' }).click();
      await nav(otherPage).getByRole('link', { name: 'Settings' }).click();

      await page.getByRole('button', { name: 'Sign out other devices' }).click();
      await expect(page.getByRole('status')).toHaveText('Signed out 1 other device.');
      // this device is still signed in, also after a reload
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
      expect((await page.request.get('/api/me')).status()).toBe(200);

      // the other device finds out the next time it talks to the server — no reload needed
      await otherPage.getByRole('button', { name: 'Sign out other devices' }).click();
      await expect(otherPage).toHaveURL(/\/login$/);
      expect((await otherPage.request.get('/api/me')).status()).toBe(401);

      // with nobody else signed in the count says so
      await page.getByRole('button', { name: 'Sign out other devices' }).click();
      await expect(page.getByRole('status')).toHaveText('No other devices were signed in.');
    } finally {
      await other.close();
    }
  });
});

test.describe('date navigation', () => {
  test('previous, next and today, in the browser\'s own days', async ({ page }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    const label = page.locator('.date-bar-label');
    const today = await label.textContent();
    const todayButton = page.getByRole('button', { name: 'Today' });
    await expect(todayButton).toBeDisabled();

    await page.getByRole('button', { name: 'Previous day' }).click();
    const yesterday = await label.textContent();
    expect(yesterday).not.toBe(today);
    await expect(todayButton).toBeEnabled();
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(label).toHaveText(today!);
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(todayButton).toBeEnabled();
    await todayButton.click();
    await expect(label).toHaveText(today!);

    const expected = await page.evaluate(() => {
      const d = new Date();
      return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getDate()}`;
    });
    expect(today!.startsWith(expected)).toBe(true);
  });
});

test.describe('PWA', () => {
  test('manifest and icons are served and valid', async ({ page, request }) => {
    await page.goto('/login');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    const manifest = await (await request.get(href!)).json();
    expect(manifest).toMatchObject({ name: 'FoodTracker', display: 'standalone', start_url: '/', scope: '/' });
    const purposes = manifest.icons.map((i: { purpose: string }) => i.purpose).sort();
    expect(purposes).toEqual(['any', 'any', 'maskable']);
    for (const icon of manifest.icons) {
      const response = await request.get(icon.src);
      expect(response.status(), icon.src).toBe(200);
      expect(response.headers()['content-type']).toBe('image/png');
    }
    expect((await request.get('/apple-touch-icon.png')).status()).toBe(200);
    expect(await page.locator('link[rel="apple-touch-icon"]').count()).toBe(1);
  });

  test('the service worker caches the app shell and nothing from /api, and the app opens offline with a clear message', async ({ page, context }, info) => {
    await signIn(page, userFor(info.project.name, 'a'));
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.reload(); // now controlled by the worker
    await expect(nav(page)).toBeVisible();

    const cached = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
      return urls;
    });
    expect(cached).toContain('/index.html');
    expect(cached.some((p) => p.startsWith('/assets/') && p.endsWith('.js'))).toBe(true);
    expect(cached.filter((p) => p.startsWith('/api'))).toEqual([]);

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('Could not reach the server');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(nav(page)).toBeVisible();
  });
});
