// Encoding of an export for download. Ported from the encode side of the Android app's DataTransferService
// (`transferJson`), with the properties docs/adr/0007 requires:
//  - dates are the strict wire string with NO fractional seconds, via `encodeIsoDate` only;
//  - UUIDs are written lowercase;
//  - an absent (or null) optional field is OMITTED, never written as `"key": null`;
//  - every required field is always written, whatever its value.
//
// Each DTO is rebuilt field by field, so anything extra on the input (say, a database row with
// bookkeeping columns) can never leak into a file the user downloads.
import { encodeIsoDate } from '../isoDate.ts';
import type {
  FoodItemDto,
  FoodTrackerExportDto,
  MealCategoryDto,
  MealEntryDto,
  NutrientFactDto,
  RecipeDto,
  RecipeIngredientDto,
} from './dto.ts';

/** JSON.stringify would silently turn NaN/Infinity into `null`, which no importer could read. */
function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`Cannot export a non-finite number for ${what}.`);
  return value;
}

/** Adds each optional field that is set (neither undefined nor null); absent ones stay absent. */
function addOptional(target: Record<string, unknown>, optional: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined && value !== null) target[key] = value;
  }
  return target;
}

const optionalNumber = (value: number | null | undefined, what: string) =>
  value === undefined || value === null ? undefined : finite(value, what);

function encodeFact(f: NutrientFactDto) {
  return { id: f.id.toLowerCase(), name: f.name, value: finite(f.value, 'a nutrient fact'), unit: f.unit };
}

function encodeFood(f: FoodItemDto) {
  return addOptional(
    {
      id: f.id.toLowerCase(),
      name: f.name,
      carbsPer100g: finite(f.carbsPer100g, 'carbsPer100g'),
      fatPer100g: finite(f.fatPer100g, 'fatPer100g'),
      proteinPer100g: finite(f.proteinPer100g, 'proteinPer100g'),
      fiberPer100g: finite(f.fiberPer100g, 'fiberPer100g'),
      isDeleted: f.isDeleted,
      createdDate: encodeIsoDate(f.createdDate),
      updatedDate: encodeIsoDate(f.updatedDate),
      nutrientFacts: f.nutrientFacts.map(encodeFact),
    },
    { gramsPerCup: optionalNumber(f.gramsPerCup, 'gramsPerCup'), barcode: f.barcode, note: f.note, portions: f.portions?.map((p) => ({ label: p.label, grams: finite(p.grams, 'a typical weight') })) },
  );
}

function encodeIngredient(i: RecipeIngredientDto) {
  return addOptional(
    { id: i.id.toLowerCase(), foodID: i.foodID.toLowerCase(), portionGrams: finite(i.portionGrams, 'portionGrams') },
    { enteredAmount: optionalNumber(i.enteredAmount, 'enteredAmount'), enteredUnit: i.enteredUnit },
  );
}

function encodeRecipe(r: RecipeDto) {
  return addOptional(
    {
      id: r.id.toLowerCase(),
      name: r.name,
      isDeleted: r.isDeleted,
      createdDate: encodeIsoDate(r.createdDate),
      updatedDate: encodeIsoDate(r.updatedDate),
      ingredients: r.ingredients.map(encodeIngredient),
    },
    { cookedWeightGrams: optionalNumber(r.cookedWeightGrams, 'cookedWeightGrams'), servings: optionalNumber(r.servings, 'servings') },
  );
}

function encodeCategory(c: MealCategoryDto) {
  return {
    id: c.id.toLowerCase(),
    name: c.name,
    isCustom: c.isCustom,
    sortOrder: finite(c.sortOrder, 'sortOrder'),
    createdDate: encodeIsoDate(c.createdDate),
  };
}

function encodeEntry(e: MealEntryDto) {
  return addOptional(
    {
      id: e.id.toLowerCase(),
      date: encodeIsoDate(e.date),
      portionGrams: finite(e.portionGrams, 'portionGrams'),
      createdDate: encodeIsoDate(e.createdDate),
      updatedDate: encodeIsoDate(e.updatedDate),
      categoryID: e.categoryID.toLowerCase(),
    },
    {
      notes: e.notes,
      foodID: e.foodID?.toLowerCase(),
      recipeID: e.recipeID?.toLowerCase(),
      enteredAmount: optionalNumber(e.enteredAmount, 'enteredAmount'),
      enteredUnit: e.enteredUnit,
      enteredServings: optionalNumber(e.enteredServings, 'enteredServings'),
    },
  );
}

/** Pretty-printed JSON (2-space indent). Key order is not part of the contract (docs/adr/0007). */
export function encodeExport(dto: FoodTrackerExportDto): string {
  return JSON.stringify(
    {
      schemaVersion: dto.schemaVersion,
      exportedAt: encodeIsoDate(dto.exportedAt),
      scope: dto.scope,
      mealCategories: dto.mealCategories.map(encodeCategory),
      foodItems: dto.foodItems.map(encodeFood),
      recipes: dto.recipes.map(encodeRecipe),
      mealEntries: dto.mealEntries.map(encodeEntry),
    },
    null,
    2,
  );
}
