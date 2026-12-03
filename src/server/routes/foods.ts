// Foods. Port of FoodRepository / FoodEditorViewModel rules. "Delete" is archive (soft delete).
import type { Hono } from 'hono';
import { lowerKey } from '../../domain/index.ts';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { RequestError, badRequest } from '../validation/errors.ts';
import { foodInput } from '../validation/inputs.ts';
import { LIMITS } from '../validation/primitives.ts';
import { jsonBody, notFound, pathId, userIdOf } from './support.ts';

export function registerFoodRoutes(app: Hono<AppEnv>, data: DataAccess): void {
  // Active foods only (what every picker shows); `q` filters by name, case-insensitively.
  app.get('/api/foods', (c) => {
    const q = c.req.query('q');
    if (q !== undefined && q.length > LIMITS.query) throw badRequest('The search is too long.');
    const needle = q === undefined ? '' : lowerKey(q.trim());
    const foods = data.foods.listActive(userIdOf(c)).filter((f) => lowerKey(f.name).includes(needle));
    return c.json({ foods });
  });

  // Archived foods can be fetched by id (entries and recipes still point at them).
  app.get('/api/foods/:id', (c) => {
    const food = data.foods.get(userIdOf(c), pathId(c));
    if (!food) throw notFound('That food');
    return c.json(food);
  });

  app.post('/api/foods', async (c) => {
    const userId = userIdOf(c);
    const input = foodInput(await jsonBody(c));
    if (data.foods.isNameTaken(userId, input.name)) throw new RequestError(409, 'A food with this name already exists.');
    return c.json(data.foods.create(userId, input), 201);
  });

  // Replaces the food's fields and ALL of its nutrient facts, like the native editor's save.
  app.put('/api/foods/:id', async (c) => {
    const userId = userIdOf(c);
    const id = pathId(c);
    const input = foodInput(await jsonBody(c));
    if (!data.foods.get(userId, id)) throw notFound('That food');
    if (data.foods.isNameTaken(userId, input.name, id)) throw new RequestError(409, 'A food with this name already exists.');
    const updated = data.foods.update(userId, id, input);
    if (!updated) throw notFound('That food');
    return c.json(updated);
  });

  // Soft delete, idempotent. Nothing is ever hard-deleted: entries and recipes may reference it.
  app.post('/api/foods/:id/archive', (c) => {
    if (!data.foods.archive(userIdOf(c), pathId(c))) throw notFound('That food');
    return c.body(null, 204);
  });
}
