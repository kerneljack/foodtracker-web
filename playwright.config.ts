import { defineConfig } from '@playwright/test';
import { E2E_PORT } from './tests/e2e/users.ts';

// Two viewports per CLAUDE.md: phone and laptop. The tests run against the REAL server serving
// the BUILT client (tests/e2e/server.ts), so `pnpm test:e2e` builds first. Chromium: the sandbox
// image has one under PLAYWRIGHT_BROWSERS_PATH; PLAYWRIGHT_CHROMIUM_EXECUTABLE points at another.
const executablePath = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE'];
const baseURL = `http://127.0.0.1:${E2E_PORT}`;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  // One worker: the two projects share a server, and "sign out other devices" must not be able to
  // sign out a test running beside it.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL,
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  webServer: {
    command: 'node tests/e2e/server.ts',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [
    { name: 'phone', use: { browserName: 'chromium', viewport: { width: 390, height: 844 } } },
    { name: 'laptop', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
  ],
});
