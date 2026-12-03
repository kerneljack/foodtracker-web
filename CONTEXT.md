# FoodTracker

Logging daily food intake and tracking macros (carbs/fat/protein/fiber) across meals.

## Language

The terms below are platform-neutral and apply to both the iOS and Android apps. Where a code identifier is cited (e.g. `FoodItem.gramsPerCup`, `isDeleted_`), that's the iOS spelling; the Android port uses the same domain terms with Kotlin naming (`isDeleted`, no trailing underscore — Core Data's String-codegen quirk that motivated `name_`/`unit_` has no Room equivalent).

**Diary**:
The day-by-day record of eaten food, organized into MealCategory slots.
_Avoid_: Log, journal

**MealEntry**:
A single logged food within a Diary — a Portion of a FoodItem (or, once phase 2 lands, a Recipe) assigned to a MealCategory on a date.
_Avoid_: Entry, log item

**MealCategory**:
A named time/occasion of eating (Breakfast, Lunch, Dinner, or a custom slot like "Second Lunch"). Not a free-form grouping bucket — "Other" is the catch-all slot, not a signal that categories are type-based (e.g. "Snacks").
_Avoid_: Meal type, section

**Portion**:
A quantity of food. Canonically always stored as grams — every macro/nutrient calculation reads only the gram value — but a Diary entry or Recipe ingredient can be *entered* in Cups instead, for a FoodItem that has a Cup Measurement defined; the app converts and remembers the original amount+unit for redisplay on edit. Mass is still the universal unit for all computation; Cups is an input/display convenience layered on top, not a second unit of record.
_Avoid_: Serving, amount

**Cup Measurement**:
An optional, food-specific "1 cup = X grams" conversion set on a FoodItem (`FoodItem.gramsPerCup`) when adding/editing it in the Food Database — most foods don't have one. Once set, Cups becomes a selectable unit anywhere that FoodItem's portion is entered (Diary, Recipe ingredients). Not available on Recipe (a Recipe's weight is a derived sum of its ingredients, not one food's density) — logging a Recipe as a Diary entry stays grams-only. Not sourced from Open Food Facts — its serving-size data is inconsistent free text, unlike the structured fields the rest of the OFF integration relies on — always a manual, optional field. See `docs/adr/0004-cup-based-portions.md`.
_Avoid_: Serving size (that term usually implies a fixed recommended amount; a Cup Measurement is just a unit conversion, not a recommendation)

**Archive** (of a FoodItem):
Retiring a FoodItem from search/add flows while preserving it because existing MealEntry history still depends on it. The code currently uses "delete" language (`isDeleted_`, `deleteFood()`, UI copy) — that's known naming debt, not yet reconciled with this term.
_Avoid_: Delete (in domain language — the code hasn't caught up yet)

**Macro**:
One of carbs, fat, protein, or fiber — four independent, summable nutrient dimensions. Fiber is not treated as a carbs subtype; there is no "net carbs" concept. These four are the only nutrients that are fixed, typed fields and the only ones that feed Calories or diary/recipe totals. Sugar is visually pinned under Carbohydrates in the Food Editor (a detail of carbs, matching the "no net carbs" philosophy) but is *not* a Macro in the code — it's stored as a NutrientFact like everything else, and only special-cased in the UI's layout.
_Avoid_: Nutrient (macro is the more precise term here)

**NutrientFact**:
A named, freeform per-100g detail (name + value + unit) attached to a FoodItem — sugar, calcium, sodium, vitamins, or anything else a user wants to track. Optionally prefilled from Open Food Facts search results, always user-editable, unbounded (a user can add any name, not just what Open Food Facts recognizes). Deliberately does *not* participate in Calories or diary/recipe totals — visible only in the Food Editor, not in the compact per-entry summaries shown elsewhere. Distinct from Macro: Macros are fixed and drive the app's core arithmetic; NutrientFacts are informational extras with no schema cost to adding more of them.
_Avoid_: Micronutrient (too narrow — this also covers things like caffeine or alcohol that aren't micronutrients)

**Calories**:
Derived, not stored — kcal computed from a NutrientValues via the standard 4/4/9 formula (carbs×4 + protein×4 + fat×9). Fiber does not contribute. Shown alongside macros everywhere they already appear.
_Avoid_: Energy

**Recipe**:
A composition of FoodItems — an ingredient list where each ingredient is a FoodItem plus a Portion (grams). A Recipe has a total weight (sum of its ingredients' grams) and total macros "as made" (sum of its ingredients'). A MealEntry referencing a Recipe logs a portion in grams, scaled the same way a FoodItem portion is — just relative to the Recipe's own total weight instead of a fixed 100g.
_Avoid_: Meal (that's MealEntry/MealCategory's territory)

**Export / Import**:
Moving all app data between devices as a single JSON file, via the system Files/share pickers. Export offers a choice of scope (Everything, or just Food Database & Recipes without the Diary log) made fresh each time, not a fixed setting. Import always **replaces** everything on the device — it is not a merge with what's already there — behind an explicit destructive confirmation. See `docs/adr/0003-data-import-export.md`.
_Avoid_: Sync, backup (this is a one-shot manual transfer, not an ongoing background sync or automatic backup)
