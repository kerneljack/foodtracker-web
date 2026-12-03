// Diary entries, the two copy affordances, and Find in Diary. The server has no concept of a "day":
// the browser sends instants (epoch milliseconds) for the start/end of the day it means.
import type { Hono } from 'hono';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { badRequest } from '../validation/errors.ts';
import { checkRange, copyInput, entryInput } from '../validation/inputs.ts';
import { LIMITS, queryInstant } from '../validation/primitives.ts';
import { jsonBody, notFound, pathId, userIdOf } from './support.ts';

export function registerEntryRoutes(app: Hono<AppEnv>, data: DataAccess): void {
  // Entries with from <= date < to (half-open), hydrated with the food or recipe and the category.
  app.get('/api/entries', (c) => {
    const from = queryInstant(c.req.query('from'), 'from');
    const to = queryInstant(c.req.query('to'), 'to');
    checkRange(from, to, LIMITS.maxRangeMs, 'The date range');
    return c.json({ entries: data.entries.listBetween(userIdOf(c), from, to) });
  });

  // Find in Diary: the date of the most recent entry whose food/recipe NAME contains `q`
  // (case-insensitive; never the notes), or null. Registered before `/api/entries/:id`-style paths.
  app.get('/api/entries/search', (c) => {
    const raw = c.req.query('q');
    const q = raw?.trim() ?? '';
    if (q.length === 0) throw badRequest('Enter something to search for.');
    if (q.length > LIMITS.query) throw badRequest('The search is too long.');
    const match = data.entries.findMostRecentByName(userIdOf(c), q);
    return c.json({ date: match ? match.date : null });
  });

  app.post('/api/entries', async (c) => {
    const input = entryInput(await jsonBody(c));
    return c.json(data.entries.create(userIdOf(c), input), 201);
  });

  // Copies one category's entries from the source day onto the target day, in another (or the
  // same) category. "Copy from yesterday" and "Copy to today" are both this call with different
  // arguments from the browser. Answers the new entries (an empty list if the source had none).
  app.post('/api/entries/copy', async (c) => {
    const userId = userIdOf(c);
    const input = copyInput(await jsonBody(c));
    if (!data.categories.get(userId, input.sourceCategoryId) || !data.categories.get(userId, input.targetCategoryId)) {
      throw notFound('That category');
    }
    return c.json({ entries: data.entries.copyBetween(userId, input) }, 201);
  });

  app.put('/api/entries/:id', async (c) => {
    const userId = userIdOf(c);
    const id = pathId(c);
    const input = entryInput(await jsonBody(c));
    const updated = data.entries.update(userId, id, input);
    if (!updated) throw notFound('That entry');
    return c.json(updated);
  });

  // Hard delete, no confirmation: entries are the one thing the apps delete immediately.
  app.delete('/api/entries/:id', (c) => {
    if (!data.entries.delete(userIdOf(c), pathId(c))) throw notFound('That entry');
    return c.body(null, 204);
  });
}
