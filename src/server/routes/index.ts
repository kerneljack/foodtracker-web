// Every user-data route. Registered on the one app by `createApp`, AFTER the authentication gate.
// Rules (REVIEW-STEP5-FINDINGS O2/O3, enforced by tests/api/routes-*.test.ts):
//  - a GET only reads. Every change is POST/PUT/PATCH/DELETE (the CSRF Origin check skips GET).
//  - the user id comes from the session (`userIdOf`), never from the request.
//  - input is validated (src/server/validation) before it reaches the data layer.
import type { Hono } from 'hono';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { registerCategoryRoutes } from './categories.ts';
import { registerEntryRoutes } from './entries.ts';
import { registerFoodRoutes } from './foods.ts';
import { registerRecipeRoutes } from './recipes.ts';
import { registerTransferRoutes } from './transfer.ts';

/** The GET routes that exist, all read-only. A new GET route must be added here AND really only read. */
export const READ_ONLY_GET_ROUTES: readonly string[] = [
  'GET /api/health',
  'GET /api/me',
  'GET /api/categories',
  'GET /api/foods',
  'GET /api/foods/:id',
  'GET /api/recipes',
  'GET /api/recipes/:id',
  'GET /api/entries',
  'GET /api/entries/search',
  'GET /api/export',
  'GET /api/data-summary',
];

export function registerUserDataRoutes(app: Hono<AppEnv>, data: DataAccess, now: () => number): void {
  registerCategoryRoutes(app, data);
  registerFoodRoutes(app, data);
  registerRecipeRoutes(app, data);
  registerEntryRoutes(app, data);
  registerTransferRoutes(app, data, now);
}
