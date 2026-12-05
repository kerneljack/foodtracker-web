# Cross-platform JSON interchange — the wire contract

> **Written for the earlier native iOS and Android apps**, which are not in this repository; any Swift or Kotlin file, `CLAUDE.md` section or ADR 0005/0006 it mentions belongs to them. The web app reads and writes the same format, with optional additions listed under [Web app additions](#web-app-additions) at the end.

`docs/adr/0003-data-import-export.md` established the iOS export/import feature: replace-only, JSON, scope-chosen-at-export-time, via the system file pickers. The Android port (ADR 0005, which covers the Android app and is not in this repository) needs the *same* file to work in both directions — an iOS export must import cleanly on Android, and vice versa. This ADR is the contract that guarantees that, and is **normative for both platforms**: a change to the export format, a DTO field name, or the date encoding on either side is a cross-platform breaking change and must be checked against this document first.

## Field shapes and names

Every DTO field name matches the Swift `Codable` synthesis verbatim, including the capitalized `ID` suffixes (`foodID`, `recipeID`, `categoryID`) that aren't idiomatic Kotlin. On Android (`data/transfer/TransferDtos.kt`), the Kotlin property itself stays idiomatic (`foodId`, `recipeId`, `categoryId`) and `@SerialName("foodID")` etc. produces the exact wire name — the wire contract wins, not either platform's naming convention.

| DTO | Fields |
|---|---|
| `FoodTrackerExport(Dto)` | `schemaVersion`, `exportedAt`, `scope`, `mealCategories[]`, `foodItems[]`, `recipes[]`, `mealEntries[]` |
| `MealCategoryDto` | `id`, `name`, `isCustom`, `sortOrder`, `createdDate` |
| `FoodItemDto` | `id`, `name`, `carbsPer100g`, `fatPer100g`, `proteinPer100g`, `fiberPer100g`, `isDeleted`, `createdDate`, `updatedDate`, `nutrientFacts[]`, `gramsPerCup?` |
| `NutrientFactDto` | `id`, `name`, `value`, `unit` |
| `RecipeDto` | `id`, `name`, `isDeleted`, `createdDate`, `updatedDate`, `ingredients[]` |
| `RecipeIngredientDto` | `id`, `foodID`, `portionGrams`, `enteredAmount?`, `enteredUnit?` |
| `MealEntryDto` | `id`, `date`, `portionGrams`, `notes?`, `createdDate`, `updatedDate`, `categoryID`, `foodID?`, `recipeID?`, `enteredAmount?`, `enteredUnit?` |

Value encodings: `schemaVersion` = `1` (current); `scope` ∈ `{"full", "foodDatabaseAndRecipes"}`; `enteredUnit` ∈ `{"g", "cups"}`; `unit` ∈ `{"g", "mg", "µg"}` (U+00B5 MICRO SIGN — verified byte-for-byte against the Swift source when this port began, see `docs/adr/0006`).

## UUIDs: `TEXT`, case-insensitive on the way in, lowercase on the way out

Swift's `JSONEncoder` writes `UUID`s uppercase (`E621E1F8-…`); `UUID.toString()` on the JVM produces lowercase. Neither platform should ever compare a UUID as a raw string. Android's `UuidSerializer` (`data/transfer/Serializers.kt`) decodes via `UUID.fromString` (case-insensitive, accepts either case) and always encodes lowercase; iOS's `JSONDecoder`/`JSONEncoder` do the equivalent via `UUID`'s own `Codable` conformance. A file round-tripped through both platforms may change UUID casing in the JSON text — that's expected and harmless, not a bug to "fix" toward byte-identical output. Every DTO carries the source `id`, preserved exactly on import (never regenerated), so the cross-references the DTOs encode by id still resolve after a full replace on either platform.

## Dates: the single highest-risk item in this whole contract

Swift's `.iso8601` `JSONEncoder`/`JSONDecoder` strategy is `ISO8601DateFormatter` with `.withInternetDateTime`, UTC timezone:

> **`yyyy-MM-dd'T'HH:mm:ss'Z'`, always UTC, with NO fractional seconds.** Example: `2026-08-23T14:30:00Z`.

The decoder side is strict: **it rejects fractional seconds outright.** This makes the naive Android implementation actively dangerous rather than merely wrong — `Instant.toString()` and `DateTimeFormatter.ISO_INSTANT` both *emit* fractional seconds whenever nanoseconds are non-zero, which is true of `Instant.now()` essentially all the time. An Android export written with either of those would look correct, and every single date in it would fail to decode on iOS with `dataCorrupted("Expected date string to be ISO8601-formatted.")` — an entire file rejected over a formatting mismatch nobody would notice by inspection.

`domain/IsoDateFormat.kt` is the **only** sanctioned way to cross this boundary on Android, and every DTO date field routes through it via `IsoInstantSerializer` (`data/transfer/Serializers.kt`) rather than any ad hoc formatting:

```kotlin
private val WIRE_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)

fun encode(instant: Instant): String = WIRE_FORMAT.format(instant.truncatedTo(ChronoUnit.SECONDS)) // strict out
fun decode(text: String): Instant = OffsetDateTime.parse(text, DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant() // liberal in
```

Strict on encode (always the canonical `…Z` form, truncated to whole seconds, `Locale.ROOT` so no calendar-system leakage under e.g. a Thai default locale), liberal on decode (also accepts a numeric offset like `+01:00`, for robustness against a differently-configured encoder somewhere). This was built and pinned with its own test suite (`IsoDateFormatTest`, including a run under a hostile locale/timezone) *in Phase 1*, before any DTO existed, specifically because this is the item most likely to break silently.

## kotlinx.serialization configuration — three settings, each closing a real gap versus `Codable`

```kotlin
val transferJson = Json {
    prettyPrint = true       // cosmetic; not attempting byte-identical output — see below
    encodeDefaults = true
    explicitNulls = false
    ignoreUnknownKeys = true
}
```

- **`encodeDefaults = true`.** kotlinx defaults this to `false`, which omits any property whose runtime value equals its declared Kotlin default. None of the DTOs' *required* fields currently have a Kotlin default (deliberately — see `TransferDtos.kt`'s doc comment), so this mostly guards against a future field gaining a convenience default and silently starting to vanish from the wire format whenever its value happens to match. Cheap insurance, not currently load-bearing for any specific field.
- **`explicitNulls = false`.** Matches Swift's `encodeIfPresent`-based encoding of `Optional` properties, which omits the key entirely for `nil` rather than writing `"key": null`. Without this, kotlinx would write explicit `null` values that Swift's decoder *can* still parse for an `Optional` Swift property — so this setting is about matching shape, not correctness, but matching it keeps the two platforms' output visually and structurally comparable.
- **`ignoreUnknownKeys = true`.** Matches `Codable`'s default tolerance of unrecognized keys, which is what makes forward compatibility possible: a future field added by one platform doesn't break decoding on a not-yet-updated build of the other.

**Not attempting**: byte-identical JSON output (iOS additionally uses `.sortedKeys`; Android does not sort keys). This was explicitly descoped when the cross-platform requirement was confirmed — "matching field names/shapes/value encodings, not necessarily byte-identical formatting like sorted-key ordering." Key ordering has no bearing on JSON object decoding on either platform.

## Backward-compatible optional fields: nullable-with-`= null` is not optional, it's mandatory

This is the trap most likely to silently break the additive-field guarantee `docs/adr/0004-cup-based-portions.md` establishes for iOS (`gramsPerCup`, `enteredAmount`, `enteredUnit` all predate that ADR's cup-portions work and must decode from older files that lack the keys entirely).

Swift's `JSONDecoder` decodes a **missing key** for a Swift `Optional` property as `nil`, no error, no annotation needed. kotlinx.serialization's default behavior for a **nullable-but-no-default** property is the opposite: a missing key throws `MissingFieldException`. The fix is not "make it nullable" — it's **nullable *with* an explicit `= null` default**:

```kotlin
val gramsPerCup: Double? = null   // correct: missing key decodes to null
val gramsPerCup: Double?          // WRONG: missing key throws MissingFieldException
```

Every optional DTO field in `TransferDtos.kt` follows the first form. This is the Android-side restatement of `docs/adr/0004`'s "DTO backward compatibility: optional fields, no schema-version bump" rule — a purely additive field never needs a `schemaVersion` bump on either platform, provided this pattern is followed exactly.

## Schema versioning

`schemaVersion` is checked on decode (`decodeFoodTrackerExport`/`validateFoodTrackerExport` in `data/transfer/DataTransferService.kt`, mirroring `DataTransferService.decode`/`.validate` in Swift): a file whose `schemaVersion` is **greater than** the current app's supported version is rejected with a clear "newer format" message rather than silently misinterpreted; a version **less than or equal to** current is always accepted, since the additive-optional-field pattern above is what makes old files decode correctly without a version bump. Bump `schemaVersion` only for a genuinely breaking change — a removed or renamed required field, a changed value encoding — never for a purely additive one.

## Import contract: validate the whole graph, then one transaction, rollback on any failure

Both platforms follow the identical sequence, and it must stay identical:

1. **Validate every cross-reference before touching storage.** Every `RecipeIngredientDto.foodId` must resolve to an id in `foodItems[]`. Every `MealEntryDto.categoryId` must resolve to an id in `mealCategories[]`. Every entry must reference **exactly one** of a present food or a present recipe (an XOR check — both-set and neither-set are both rejected).
2. **Delete everything, then recreate, inside a single transaction** — Room's `database.withTransaction { }` on Android, an unsaved `NSManagedObjectContext` mutation sequence on iOS. No intermediate commit; a thrown error anywhere rolls the whole thing back automatically (Room) or via explicit `context.rollback()` (Core Data). Android's explicit delete order (`MealEntry` → `RecipeIngredient` → `Recipe` → `NutrientFact` → `FoodItem` → `MealCategory`) exists because Room enforces real SQLite foreign-key constraints that Core Data's relationship graph doesn't need worrying about in the same way — see `docs/adr/0006`'s "Import wipe delete order" note.
3. **Preserve every source id exactly.** Never regenerate a UUID during import — the file's cross-references depend on the original ids resolving.
4. **Errors are caught and surface as a message, never a crash.** This is the one write path on both platforms that deliberately does not go through the normal crash-on-failure save path (`CoreDataManager.saveContext()` on iOS, letting a `SQLiteException` propagate on Android) — the input here is an untrusted external file, and a malformed one is an expected, recoverable outcome.

## Considered Options

- **Byte-identical JSON output (matching iOS's `.sortedKeys`)** — rejected; not required once the actual cross-platform need (round-trip correctness) was made concrete, and sorting keys buys nothing that field-name/shape matching doesn't already provide.
- **A shared schema-definition format (protobuf, JSON Schema codegen, etc.) to generate both platforms' DTOs from one source** — not pursued. The DTO surface is small and stable enough that hand-maintaining two structurally-identical definitions, cross-checked against this ADR, is simpler than introducing a code-generation pipeline for six small types.
- **Bumping `schemaVersion` for the cup-based-portions fields** — rejected on iOS already (`docs/adr/0004`) and not reconsidered here; the nullable-with-default pattern makes a version bump unnecessary for purely additive fields on either platform.

## Web app additions

The web app (ADR 0009) reads and writes this same format: `schemaVersion` stays `1`, field names and the date encoding are unchanged, and files from the native apps import as they are. Its own additions are all **optional keys**, following the rule above, so older files and older readers are unaffected. An optional key is omitted when it has no value, and an explicit `null` reads as absent.

| DTO | Optional key | Meaning |
|---|---|---|
| `FoodItemDto` | `barcode` | The retail barcode (8, 12 or 13 digits, check digit valid) of a food added through a barcode lookup (ADR 0010). A 12-digit UPC-A is stored with a leading 0, as Open Food Facts does. |
| `FoodItemDto` | `note` | The person's own memo for the food. |
| `FoodItemDto` | `portions` | Typical weights: `[{ "label": "1 sausage", "grams": 45 }, ...]`, each with a non-blank label and grams above 0. |
| `RecipeDto` | `cookedWeightGrams` | The weight of the finished dish, which a logged portion is a share of. A recipe without one cannot be logged until it is set. |
| `RecipeDto` | `servings` | How many equal servings the dish makes. |
| `MealEntryDto` | `enteredServings` | For a recipe entry, the servings that were typed; `portionGrams` stays the amount every calculation uses. |

The web app reads `enteredUnit` `"cups"` and `gramsPerCup` from older files and keeps them, but no longer offers cups anywhere.

**Importing** differs from step 2 of the import contract above. The web app's ordinary import **adds** a file to the account's data: an item with the same id, or (for categories and active foods and recipes) the same name ignoring case, is updated from the file, and nothing is deleted (`src/server/data/merge.ts`). The replace-everything import described above is still there, under Settings, Advanced, behind a confirmation. Both validate the whole file first and write in one transaction.

The exact shapes are `src/domain/transfer/dto.ts`; what is accepted is `src/domain/transfer/decode.ts` and `validate.ts`; the size and range limits a file must meet are checked in `src/server/validation/importLimits.ts`, with the values in `LIMITS` (`src/server/validation/primitives.ts`).
