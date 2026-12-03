// Meal categories. Port of CategoryRepository / SettingsViewModel rules.
import type { Hono } from 'hono';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { RequestError } from '../validation/errors.ts';
import { categoryCreateInput, categoryPatchInput } from '../validation/inputs.ts';
import { jsonBody, notFound, pathId, userIdOf } from './support.ts';

export function registerCategoryRoutes(app: Hono<AppEnv>, data: DataAccess): void {
  app.get('/api/categories', (c) => c.json({ categories: data.categories.list(userIdOf(c)) }));

  app.post('/api/categories', async (c) => {
    const userId = userIdOf(c);
    const input = categoryCreateInput(await jsonBody(c));
    if (data.categories.isNameTaken(userId, input.name)) throw new RequestError(409, 'A category with this name already exists.');
    return c.json(data.categories.create(userId, input), 201);
  });

  // Reorder (sortOrder) is allowed for every category; renaming only for custom ones — the
  // built-in "Other" is the fallback that a deleted category's entries move to, found by name.
  app.patch('/api/categories/:id', async (c) => {
    const userId = userIdOf(c);
    const id = pathId(c);
    const patch = categoryPatchInput(await jsonBody(c));
    const existing = data.categories.get(userId, id);
    if (!existing) throw notFound('That category');
    if (patch.name !== undefined) {
      if (!existing.isCustom) throw new RequestError(409, 'Built-in categories cannot be renamed.');
      if (data.categories.isNameTaken(userId, patch.name, id)) throw new RequestError(409, 'A category with this name already exists.');
    }
    const updated = data.categories.update(userId, id, patch);
    if (!updated) throw notFound('That category');
    return c.json(updated);
  });

  // Custom categories only; their entries move to the built-in "Other" first (or the first
  // built-in). With no built-in category to move them to, nothing is deleted.
  app.delete('/api/categories/:id', (c) => {
    switch (data.categories.delete(userIdOf(c), pathId(c))) {
      case 'deleted':
        return c.body(null, 204);
      case 'not-found':
        throw notFound('That category');
      case 'not-custom':
        throw new RequestError(409, 'Built-in categories cannot be deleted.');
      case 'no-fallback':
        throw new RequestError(409, 'This category cannot be deleted because there is no built-in category to move its entries to.');
    }
  });
}
