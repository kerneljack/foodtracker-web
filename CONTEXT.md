# FoodTracker

Logging daily food intake and tracking calories, macros (carbohydrate, fat, protein, fiber) and other nutrients across meals.

## Language

The words below are used the same way in the code, the interface and the documentation. They also match the earlier iOS and Android versions of the app (not in this repository), whose export files the web app imports.

**Diary**:
The day-by-day record of eaten food, organised into MealCategory slots.
_Avoid_: Log, journal

**MealEntry**:
One logged food or recipe in the Diary: a Portion of a FoodItem or of a Recipe, assigned to a MealCategory at a date and time, with an optional note.
_Avoid_: Entry, log item

**MealCategory**:
A named time or occasion of eating (Breakfast, Lunch, Dinner, Other, or a custom one such as "Second lunch"). The four built-in ones cannot be deleted; deleting a custom one moves its entries to a built-in one. "Other" is the catch-all, not a hint that categories are food types.
_Avoid_: Meal type, section

**Portion**:
A quantity of food, always stored as grams; every calculation reads only the grams. A recipe that has a number of Servings can also be logged in servings, which the app converts to grams from the recipe's cooked weight. (An older cups unit was removed from every screen; files from the native apps may still carry it and are imported unchanged.)
_Avoid_: Serving (except for a Recipe's servings), amount

**Typical weight**:
A named weight a person records on a FoodItem, such as "1 sausage" = 45 g or "1 tin" = 415 g, offered as a one-tap Portion (times "How many") when logging it. Together with a FoodItem's note, it is a reminder, not part of the nutrition data.
_Avoid_: Serving size (that usually means a manufacturer's recommendation)

**Archive** (of a FoodItem or Recipe):
Retiring it from search and pickers while keeping it, because existing MealEntries and recipes still refer to it. Stored as `isDeleted`.
_Avoid_: Delete (in domain language)

**Macro**:
One of carbohydrate, fat, protein or fiber: four independent, summable values per 100 g on every FoodItem, and the only ones that feed Calories. Fiber is not a subtype of carbohydrate; there is no "net carbs". Sugars and saturated fat are NutrientFacts, shown beneath carbohydrate and fat as their details.
_Avoid_: Nutrient (macro is the more precise term)

**NutrientFact**:
A named per-100 g detail of a FoodItem (name, value, unit of g, mg or µg): sugars, saturated fat, salt, vitamins, minerals or anything else. Filled by hand, from a label scan or from a barcode lookup. Summed per day on the Nutrition tab (converting units) and shown in an entry's preview, but never part of Calories.
_Avoid_: Micronutrient (too narrow: it also covers sugars or salt)

**Calories**:
Derived, never typed: kcal from the Macros by the standard 4/4/9 formula (carbohydrate × 4 + protein × 4 + fat × 9). Fiber does not count.
_Avoid_: Energy

**Recipe**:
A composition of FoodItems, each with a Portion in grams, plus the **cooked weight** of the finished dish and an optional number of **Servings**. Its "as made" totals are the sum of its ingredients; a Portion of a recipe is a share of its cooked weight (140 g of a 1400 g dish is a tenth of it). A recipe with no cooked weight (an old or imported one) cannot be logged until one is set.
_Avoid_: Meal (that is MealEntry and MealCategory's territory)

**Label scan**:
Reading the per-100 g values from a photo of a nutrition table, in the browser. Fills only the values it found, and refuses rather than guesses.

**Barcode lookup**:
Reading a barcode from a photo (or typed digits) and asking Open Food Facts for the product, in the browser; the values are confirmed by the person before they fill the form.

**Export / Import**:
Moving a person's data as one JSON file (`docs/adr/0007-cross-platform-json-interchange.md`). Export offers Everything or Food Database & Recipes only. **Import Data merges**: it adds what is new, updates matching items from the file, and never deletes. Replacing everything from a file is a separate, guarded action.
_Avoid_: Sync, backup (this is a manual transfer, not a background sync or an automatic backup)
