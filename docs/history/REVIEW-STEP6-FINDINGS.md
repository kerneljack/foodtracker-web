# Security review of Step 6: API routes and user isolation (2026-10-12)

The checkpoint review after Step 6. Scope: `src/server/routes/`, `src/server/validation/`, the new
data-layer code (`data/transfer.ts`, `entries.copyBetween` / `findMostRecentByName`, `foods.update`) and the error mapping
in `app.ts`. The Step 4-5 rules (`REVIEW-STEP5-FINDINGS.md`, O2/O3) were checked against the code.

**Verdict: OK to proceed to Step 7.** I found one bug and fixed it, with a test that fails without the fix. Nothing
I found lets one user read, change or reference another user's data. After the fix: 557 tests pass and typecheck is clean.
The mutation script for this step (`mutate_step6.py`) has 77 mutants; I re-ran the 11 copy mutants and all were caught.

## Fixed (confirmed: failing test first, then the fix)

| # | Severity | Where | Problem | Commit |
|---|---|---|---|---|
| F1 | Low-Medium | `data/entries.ts` `copyBetween` | **A copy could make one request write an unbounded number of rows.** Copying a day onto itself doubles it: reproduced, 12 calls turned 1 entry into 4,096. Around 25 calls would make one request insert tens of millions of rows in a single synchronous transaction. That would stall the server for every user (Node runs one thread) and fill the Pi's disk. Fix: a copy whose source holds more than 200 entries (`MAX_COPY_ENTRIES`) is a 400 and copies nothing. | `6962efb` |

## Open

| # | Severity | Where | Finding | Suggested action |
|---|---|---|---|---|
| O1 | Low / **question for the user** | import (`decode.ts`, `importLimits.ts`) | Imported numbers are only checked to be finite, not checked against the API's ranges. Reproduced: an import with `fatPer100g: -5`, `carbsPer100g: 1e308` and a negative portion is accepted. Totals can then overflow to `Infinity`, which JSON writes as `null`. This only affects the importing user's own data and matches the native apps, so it is not an isolation problem. | Apply the API's ranges at import (0..100000 per 100 g, portions > 0, and so on). This is stricter than the native apps, so it's your call, like the Greek-mu question. |
| O2 | Info (Step 11) | `POST /api/import` | On this Raspberry Pi, a maximum-size import (19 MB, ~57,600 entries) took **3.8 s**, during which every other request waits. The test process peaked at ~420 MB of memory. A full export took 0.9 s. | Acceptable for a rare action. Step 11: set the container's memory limit to at least 768 MB-1 GB. |
| O3 | UI note (Step 7+) | import | Importing a `foodDatabaseAndRecipes` file still replaces the **whole** diary too: the file has no entries, so the user ends up with none. This matches the native apps (ADR 0003, "replaces all existing data"). | The import confirmation must say plainly that the current diary will be deleted, whichever kind of file is imported. |
| O4 | Info | copy | Time of day is kept as an offset from the start of the day, so a copy across a daylight-saving change lands an hour off. This is documented in `CLAUDE.md`. | Accept, or have the browser send each entry's target instant later. |

## Checked and found sound

- **The user id comes only from the session** (`userIdOf`). Request bodies are read field by field (`inputs.ts`), so `id`, `userId`, `user_id` and `isDeleted` in a body are ignored. Import writes `userId` from the session on every row and deletes only that user's rows, in one transaction, after `validateExport`.
- **Every route** is registered on the one app after the session gate. `routes-isolation.test.ts` enumerates `app.routes`, so a route without a probe fails. Another user's id in the path is a 404; inside a body it is a 400, the same answer as an id that doesn't exist (the composite foreign keys, or the up-front checks in copy).
- **No state-changing GET:** `READ_ONLY_GET_ROUTES` must equal the registered GETs, and every GET is run to check that it changes no table. HEAD runs the same read-only handlers. All mutations are POST/PUT/PATCH/DELETE, so the Origin check covers them.
- **Validation before the data layer:** types, finite numbers, ranges, trimmed and bounded strings, NUL rejected, canonical UUIDs, instants limited to 1900-2999, query instants accepted as digits only, list range at most 400 days, copy source range at most 36 h, import counts and lengths bounded.
- **Errors:** `RequestError`, `DataTransferError` and `DataError` messages are written by the code. Everything else is logged and answered with a generic 500. No response includes `user_id`: the mappers build domain objects field by field, and the export goes through `encodeExport`.
- **Search** matches on names only, by substring (no SQL `LIKE`), scoped to the user.
- **The export filename** is built only from the validated scope and a date.
