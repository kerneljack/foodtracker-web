# Cup-based portions: per-FoodItem, sentinel-based, remembered on entry — not a Core Data optional

> **Written for the earlier native iOS and Android apps**, which are not in this repository; any Swift or Kotlin file, `CLAUDE.md` section or ADR 0005/0006 it mentions belongs to them. The web app removed cups from every screen; files that carry them still import unchanged (ADR 0009).

Until now every portion in the app was entered and stored purely in grams. `CONTEXT.md` stated this as a hard rule: mass is the universal unit, no volume-based units planned. The ask reverses that for a specific, bounded case: certain foods can optionally define "1 cup = X grams," and once defined, cups becomes a selectable unit anywhere that food's portion is entered.

## Scope: `FoodItem` only, not `Recipe`

`FoodItem.gramsPerCup` is the only place a cup conversion lives. `Recipe` doesn't get one — a Recipe's weight is a derived sum of its ingredients' grams, not a single food's density, so "1 cup of this recipe" has no well-defined meaning the way "1 cup of rolled oats" does. Logging a Recipe as a Diary entry stays grams-only, unchanged. Within a Recipe, individual ingredients (each a `FoodItem`) can still be entered in cups if that ingredient's food has a conversion defined — the Recipe as a whole just never gets one of its own.

## `0` as the sentinel for "no cup measurement," not a Core Data optional

`gramsPerCup` is a scalar `Double` with default `0.0`, not a Core Data optional/`NSNumber?`. No food weighs 0g/cup, so `0` unambiguously means "not set." This mirrors a convention already used throughout the Food Editor (macro and nutrient-fact fields treat `0` as "blank" for display — see `FoodEditorView.formatted(_:)`), and avoids introducing this codebase's first optional-scalar-via-`NSNumber?` pattern for a case a sentinel already handles cleanly. `FoodItem.hasCupMeasurement` (`gramsPerCup > 0`) is the one place that check lives, so call sites never repeat the `> 0` comparison.

## `PortionUnit`: a closed enum, not another freeform unit string

`NutrientFact.unit` is deliberately freeform text (see `docs/adr/0002-generic-nutrient-facts.md`) because the vocabulary of possible nutrients is genuinely open-ended. Portions are the opposite: there are exactly two ways to enter one, ever — grams or cups — so `PortionUnit` is a plain `String`-backed `CaseIterable` enum, not another string picker. Its one behavior, `grams(for:gramsPerCup:)`, is the single place the conversion arithmetic lives.

## Remembering the entered amount+unit: `MealEntry`/`RecipeIngredient` gain `enteredAmount`/`enteredUnit_`, `portionGrams` is untouched

`portionGrams` (and `RecipeIngredient.portionGrams`) stays exactly what it was — the one value every macro/nutrient/total calculation reads, always in grams, never touched by this change. `enteredAmount`/`enteredUnit_` are new, purely for redisplay: reopening a Diary entry or Recipe ingredient to edit shows "1.5 cups" back, not "195g", if that's how it was entered. This was a deliberate, confirmed scope decision — "remembering" only affects **re-opening for edit**, not the Diary list row (which keeps showing grams, unchanged). Widening that to the list display is a plausible, cheap follow-up now that the data exists to support it, but wasn't asked for here.

**Legacy-row compatibility needs no migration script.** Existing rows get `enteredAmount = 0.0` for free from Core Data's lightweight migration default-fill. Code treats `enteredAmount == 0` as "this entry predates cup-based portions" and falls back to displaying `portionGrams`/grams — see `EditEntryView.onAppear` and `RecipeEditorView.populateIfEditing`. No explicit backfill step, no risk of guessing wrong about pre-existing data.

`enteredUnit_` follows the same `name_`/`name`-style pattern as every other non-optional String attribute in this model (`CLAUDE.md`'s existing note on Core Data's String-codegen quirk) — raw storage attribute + a computed `PortionUnit`-typed property (`enteredUnit`) that bridges via `rawValue`.

## Open Food Facts is not a source for cup sizes

OFF's `serving_size` field is inconsistent free text — "30 g", "1 cup (240g)", or simply absent — unlike the structured `nutriments` dictionary the rest of the OFF integration parses. Auto-parsing it into a reliable gram-per-cup value isn't feasible the way the nutrient catalog's structured lookups are (see `docs/adr/0002-generic-nutrient-facts.md`'s rejection of "truly unbounded ingestion" for the same reason: unreliable data shouldn't be presented as if it were trustworthy). Cup size stays a manual, always-optional field; `FoodEditorView.applyOnlineResult` is unchanged.

## DTO backward compatibility: optional fields, no schema-version bump

`FoodItemDTO.gramsPerCup`, `MealEntryDTO`/`RecipeIngredientDTO.enteredAmount`/`enteredUnit` are all optional `Codable` properties. A JSON file exported before this change simply lacks those keys, and `JSONDecoder` decodes a missing key for an `Optional` property as `nil` without erroring — no explicit schema-version bump was needed for a purely additive, backward-compatible change (contrast with `docs/adr/0003-data-import-export.md`'s `schemaVersion` field, which exists for genuinely breaking format changes). Import treats a `nil` value exactly like the live-data legacy-row case: `0`/`.grams`.

## Amendment: UI removed (2026-09)

Removed from every screen on both platforms because, in use, it proved confusing and went unused. The Grams/Cups picker in the Diary Add/Edit Entry flow, the per-ingredient unit picker in the Recipe editor, and the Food Editor's "Serving Size" field are all gone — every portion field is grams-only now.

**Deliberately a UI-only removal, confirmed with the maintainer before starting**: `FoodItem.gramsPerCup`, `MealEntry`/`RecipeIngredient.enteredAmount`/`enteredUnit_`, and `PortionUnit` itself all still exist in the Core Data (and Room, on Android) schema, unused. A schema migration to physically strip them was considered and rejected — this app has real on-device installs with real persisted data on real iPhone and Android installs, and a migration carries real risk for zero user-visible benefit over simply not exposing the fields in any UI control any more. Every place that used to read `enteredAmount`/`enteredUnit` for redisplay (§"Remembering the entered amount+unit" above) now ignores them unconditionally and always displays/edits `portionGrams` directly; every save now unconditionally writes `enteredAmount = 0`/`enteredUnit = .grams`, normalizing rows to "logged in grams" as they're touched, without a bulk migration. `FoodItem.gramsPerCup` specifically is preserved rather than reset on an unrelated edit-save (so tweaking a food's macros doesn't silently wipe historical serving-size data it can no longer show), but is unconditionally `0` for any newly-created food, since there's no field left to set it from.

`DataTransferService`'s JSON export/import (§"DTO backward compatibility" above) is intentionally untouched — it still round-trips these fields exactly as before. This matters for two reasons: the cross-platform JSON contract (`docs/adr/0007-cross-platform-json-interchange.md`) is shared with Android, which made the identical UI-only removal decision; and an export/import round-trip must not silently discard a field just because no UI currently surfaces it.

## Considered Options

- **Cup measurement on `Recipe` too** — rejected; a Recipe has no single density, only a derived total weight from its ingredients. Out of scope for what was asked, and not obviously well-defined even if it had been.
- **Core Data optional (`NSNumber?`) for `gramsPerCup`** — rejected in favor of the `0`-as-sentinel convention already used elsewhere in the Food Editor; avoids introducing a new optionality pattern for a case that doesn't need one.
- **Auto-parsing Open Food Facts' `serving_size` into a cup conversion** — rejected as unreliable; see above.
- **Remembering the entered unit in the Diary list row, not just on edit** — deferred, not rejected; out of the confirmed scope for this change, but the underlying data (`enteredAmount`/`enteredUnit`) already supports it if wanted later.
