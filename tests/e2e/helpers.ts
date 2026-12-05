import { expect, test as base, type Page } from '@playwright/test';
import { E2E_PASSWORD } from './users.ts';

/**
 * `test` with one extra guarantee: every page opened in a test is watched for Content-Security-Policy
 * violations, and the test fails if the browser blocked anything (a security review's point: the strict
 * CSP is easy to break with an inline style or a data: font, and only a real browser notices).
 */
export const test = base.extend<{ cspGuard: void }>({
  cspGuard: [
    async ({ context }, use) => {
      const violations: string[] = [];
      const watch = (page: Page) =>
        page.on('console', (message) => {
          if (/content security policy/i.test(message.text())) violations.push(message.text());
        });
      context.pages().forEach(watch);
      context.on('page', watch);
      await use();
      expect(violations, 'the browser blocked something under the Content-Security-Policy').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function signIn(page: Page, username: string, password = E2E_PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}
