# Data import/export is replace-only, JSON, via the system file pickers

> **Written for the earlier native iOS and Android apps**, which are not in this repository; any Swift or Kotlin file, `CLAUDE.md` section or ADR 0005/0006 it mentions belongs to them. The web app's Import adds to your data instead of replacing it; replacing everything is a separate, guarded action (ADR 0009, `CONTEXT.md`).

The app had no way to move data between devices — everything lived in one on-device Core Data store. The ask was JSON import/export "between devices," with the export ending up somewhere the user could get to via the Files app.

## Replace, not merge

Import replaces all existing data on the device, behind an explicit "this cannot be undone" confirmation, rather than merging the file's contents with what's already there. Merging two independently-edited datasets requires deciding what counts as "the same" `FoodItem`, `Recipe`, or `MealEntry` across two datasets that may have diverged — a much harder problem, with no clean answer, that wasn't actually being asked for once the tradeoff was made concrete. Replace is simple, predictable, and matches how "restore from backup" already works on most platforms.

## Export scope is a runtime choice, not a fixed decision

Both **Everything** (Food Database, Recipes, Meal Categories, full Diary log) and **Food Database & Recipes Only** (skip the day-by-day log) are supported; the user picks per export via a menu, rather than the app committing to one shape. The two scopes produce the *same* JSON structure — only what's included differs — so `importReplacingAllData` never needs to know which scope produced a given file.

**`MealCategory` is included in both scopes**, even though `Food Database & Recipes Only` might read as "skip anything Diary-related." Categories aren't diary-log data, they're closer to app configuration, and the Diary screens assume categories always exist. `CoreDataManager`'s seed-on-first-launch logic only runs once at app init, so nothing would recover automatically if a replace-all import left the device with zero categories. Rather than add recovery logic for that state, both scopes just always include categories — the edge case doesn't exist.

**`.full` includes soft-deleted `FoodItem`s/`Recipe`s**, not just active ones. A `MealEntry` can reference a soft-deleted food (that's the entire point of soft-delete — see `CLAUDE.md`), so a full export that only included active foods would produce dangling references the moment it also included the entries that point at deleted ones. The narrower scope has no `MealEntry`s in it, but it still has an analogous problem via `Recipe`: an active `Recipe` can have an ingredient pointing at an *archived* `FoodItem` (soft-delete only affects search/picker visibility, not existing relationships), so `.foodDatabaseAndRecipes` can't just filter foods down to `fetchAllActive()` on its own — `DataTransferService.export` unions that active-food set with every food actually referenced by an in-scope recipe's ingredients before building `foodItems`. Without this, the export is self-inconsistent the moment it's written: a `RecipeIngredientDTO.foodID` with no matching `FoodItemDTO` in the same file, which fails `validateFoodTrackerExport`'s reference check on the very next import. This was a real bug, not a hypothetical — caught via an actual iOS→Android export/import round-trip on physical devices, surfacing as "A recipe ingredient references a food id not present in this file."

## Validate before mutating; single save; rollback on failure

`DataTransferService.importReplacingAllData` checks every cross-reference in the incoming file (`RecipeIngredient.foodID`, `MealEntry.categoryID`/`foodID`/`recipeID`) resolves to an id present elsewhere in the *same* file, before deleting anything. Deletion and recreation both happen against the `NSManagedObjectContext` without an intermediate save; the only `context.save()` is the very last step, and any thrown error before that point triggers `context.rollback()`. Concretely: a malformed or corrupted JSON file can never leave the device with data already wiped and nothing to replace it with — either the whole replace succeeds, or the store is untouched.

This is also the one place in the app that does **not** go through `CoreDataManager.saveContext()`, which `fatalError`s on any save failure. That's the right behavior for the app's other saves — they're internal, and a failure there means a real bug worth crashing loudly for in development. Import is different: it's parsing untrusted external input (a file could be corrupted, hand-edited, or from an incompatible future version), where failure is an expected, recoverable outcome that has to surface as a message to the user, not a crash. `CLAUDE.md` calls this out explicitly so it isn't "fixed" back to the shared save path later.

## File format

Plain `Codable` DTOs (`FoodTrackerExport` and one DTO per entity in `FoodTracker/Services/DataTransferService.swift`), not `NSManagedObject` — relationships are UUID references, never object graphs, so the file is self-contained and has no dependency on Core Data's runtime representation. Every DTO carries the source `id`, preserved exactly on import (not regenerated), so the UUID cross-references the DTOs encode still resolve after a full replace. A `schemaVersion` field (currently `1`) is checked on decode so a future format change can be detected and rejected with a clear message rather than silently misinterpreted.

## File picker choice: `.fileExporter`/`.fileImporter`, not `ShareLink`

`ShareLink` only self-triggers when tapped — it can't be presented programmatically after a prior UI choice. Since export needs "pick a scope from a menu, *then* show the save dialog," `.fileExporter` was the better fit: it has an imperative `Bool` trigger, and its system "Save to..." panel already covers Files app locations (On My iPhone, iCloud Drive, any Files-integrated provider) — exactly the "ends up in the Files app" requirement. `.fileImporter` is the same picker in reverse for reading a file back in.

## Considered Options

- **Merge on import** — rejected; see above.
- **Fixed export scope (always everything)** — rejected once the maintainer asked for a choice; a full backup and a "just the catalog" export are both legitimate, different use cases.
- **`ShareLink` for export** — rejected: doesn't support "pick an option first, then trigger the share sheet," which the scope-choice menu requires.
- **Routing import's save through `CoreDataManager.saveContext()`** — rejected: that path crashes on any save failure, which is wrong for an operation whose input is an untrusted external file.
