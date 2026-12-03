// Export (download) and import (replace all of THIS user's data). ADR 0007 format.
import type { Hono } from 'hono';
import { EXPORT_SCOPES, decodeExport, encodeExport, encodeIsoDate, type ExportScope } from '../../domain/index.ts';
import { isJsonRequest } from '../auth/request.ts';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { RequestError, badRequest } from '../validation/errors.ts';
import { checkImportLimits } from '../validation/importLimits.ts';
import { userIdOf } from './support.ts';

export function registerTransferRoutes(app: Hono<AppEnv>, data: DataAccess, now: () => number): void {
  // One import at a time: the lock is in app.ts, taken before the body is read (and before the 20 MB size limit runs).

  // A read (GET): changes nothing. The scope is required, so a typo is not silently a full export.
  app.get('/api/export', (c) => {
    const scope = c.req.query('scope');
    if (scope === undefined || !EXPORT_SCOPES.includes(scope as ExportScope)) {
      throw badRequest(`scope must be one of ${EXPORT_SCOPES.join(', ')}.`);
    }
    const dto = data.transfer.exportData(userIdOf(c), scope as ExportScope);
    const stamp = encodeIsoDate(now()).slice(0, 10);
    return c.body(encodeExport(dto), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="foodtracker-${scope === 'full' ? 'full' : 'foods-recipes'}-${stamp}.json"`,
    });
  });

  // How much the signed-in user has: shown in the replace-all warning ("this deletes your N entries").
  app.get('/api/data-summary', (c) => c.json(data.transfer.counts(userIdOf(c))));

  // Adds the file's data to the user's own and brings matching items in line with the file (the file
  // wins). Deletes nothing. Same checks as the replace-all import below.
  app.post('/api/import/merge', async (c) => {
    if (!isJsonRequest(c)) throw new RequestError(415, 'Send the export file as JSON (Content-Type: application/json).');
    const dto = decodeExport(await c.req.text());
    checkImportLimits(dto);
    return c.json({ merged: data.transfer.importMerge(userIdOf(c), dto) });
  });

  // Replaces ALL of the signed-in user's data with the file's. The owner is the session's user;
  // the file has no say. The whole file is checked before anything is deleted, and the replace is
  // one transaction, so a bad file changes nothing. The body cap for this path (20 MB) is in app.ts.
  app.post('/api/import', async (c) => {
    if (!isJsonRequest(c)) throw new RequestError(415, 'Send the export file as JSON (Content-Type: application/json).');
    const dto = decodeExport(await c.req.text()); // DataTransferError (400) if the file is not a valid export
    checkImportLimits(dto);
    const userId = userIdOf(c);
    data.transfer.importReplace(userId, dto); // validates every cross-reference first; DataTransferError (400)
    return c.json({
      imported: {
        categories: dto.mealCategories.length,
        foods: dto.foodItems.length,
        recipes: dto.recipes.length,
        entries: dto.mealEntries.length,
      },
    });
  });
}
