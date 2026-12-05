# Recipe is a composition of FoodItems, not a standalone leaf

> **Written for the earlier native iOS and Android apps**, which are not in this repository; any Swift or Kotlin file, `CLAUDE.md` section or ADR 0005/0006 it mentions belongs to them. The web app keeps this model (`src/domain/`), and adds a recipe's cooked weight and servings (ADR 0009).

When the phase 2 Recipe entity is added, it will hold an ingredient list — each ingredient a FoodItem plus a gram quantity — and compute its macros by summing each ingredient's `nutrients(forGrams:)`. This is why `FoodItem` conforms to the `NutrientSource` protocol rather than diary/aggregation code depending on `FoodItem` directly: `Recipe` can plug into the same `NutrientSource` contract once it exists, without restructuring `MealEntry` or the diary total logic.

## Considered Options

- **Standalone leaf** (same shape as `FoodItem`, hand-entered per-100g/per-serving macros) — rejected because it would duplicate data entry for ingredients that already exist as `FoodItem`s, and would drift out of sync if an ingredient's `FoodItem` macros are later corrected.
