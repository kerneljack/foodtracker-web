// Port of `validateFoodTrackerExport` (android/.../data/transfer/DataTransferService.kt).
//
// Every cross-reference in an export must resolve to an id present in the SAME file. The import
// calls this before it deletes anything, so a malformed file can never leave a user's data
// half-wiped. Pure and storage-free, so it is directly unit-testable.
//
// Stricter than Android in two deliberate ways (both still plain rejections of a bad file):
//  - duplicate ids are reported by name. Android would fail on the database's primary-key
//    constraint (rolled back, but with an unhelpful message); here the PK is (user_id, id).
//  - an entry may carry exactly ONE of foodID/recipeID, and that one must resolve. Android's
//    `hasFood == hasRecipe` test lets an entry through whose second, unused reference dangles.
import { invalidReference, unsupportedSchemaVersion } from './errors.ts';
import { CURRENT_SCHEMA_VERSION, type FoodTrackerExportDto } from './dto.ts';

function uniqueIds(items: readonly { id: string }[], what: string): Set<string> {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) throw invalidReference(`Two ${what} share the id ${id}.`);
    seen.add(id);
  }
  return seen;
}

export function validateExport(dto: FoodTrackerExportDto): void {
  if (dto.schemaVersion > CURRENT_SCHEMA_VERSION) throw unsupportedSchemaVersion(dto.schemaVersion);

  const categoryIds = uniqueIds(dto.mealCategories, 'meal categories');
  const foodIds = uniqueIds(dto.foodItems, 'foods');
  const recipeIds = uniqueIds(dto.recipes, 'recipes');
  uniqueIds(dto.mealEntries, 'diary entries');
  uniqueIds(
    dto.foodItems.flatMap((food) => food.nutrientFacts),
    'nutrient facts',
  );
  uniqueIds(
    dto.recipes.flatMap((recipe) => recipe.ingredients),
    'recipe ingredients',
  );

  for (const recipe of dto.recipes) {
    for (const ingredient of recipe.ingredients) {
      if (!foodIds.has(ingredient.foodID)) {
        throw invalidReference('A recipe ingredient references a food id not present in this file.');
      }
    }
  }

  for (const entry of dto.mealEntries) {
    if (!categoryIds.has(entry.categoryID)) {
      throw invalidReference('A diary entry references a category id not present in this file.');
    }
    const food = entry.foodID ?? null;
    const recipe = entry.recipeID ?? null;
    const exactlyOne = (food === null) !== (recipe === null);
    const resolves = food !== null ? foodIds.has(food) : recipe !== null && recipeIds.has(recipe);
    if (!exactlyOne || !resolves) {
      throw invalidReference('A diary entry must reference exactly one food or recipe present in this file.');
    }
  }
}
