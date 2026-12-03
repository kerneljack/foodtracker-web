// Port of android/.../data/transfer/TransferDtos.kt — the cross-platform JSON wire contract,
// normative for all three apps (docs/adr/0007-cross-platform-json-interchange.md).
//
// These are the DECODED shapes: ids are lowercase UUID strings, dates are epoch milliseconds
// (converted from/to the strict wire string by `decodeExport`/`encodeExport`), and an optional
// field that was absent in the file is simply absent here. Field names are the exact wire names,
// including the capitalised `ID` suffixes (`foodID`, `recipeID`, `categoryID`).
//
// Optional fields accept `null` as well as absence: Swift omits nil, and `decodeIfPresent` treats
// an explicit null as nil too. Adding an optional field never needs a `schemaVersion` bump
// (docs/adr/0004).

export const CURRENT_SCHEMA_VERSION = 1;

export type ExportScope = 'full' | 'foodDatabaseAndRecipes';
export const EXPORT_SCOPES: readonly ExportScope[] = ['full', 'foodDatabaseAndRecipes'];

export interface NutrientFactDto {
  id: string;
  name: string;
  value: number;
  unit: string;
}

export interface FoodItemDto {
  id: string;
  name: string;
  carbsPer100g: number;
  fatPer100g: number;
  proteinPer100g: number;
  fiberPer100g: number;
  isDeleted: boolean;
  /** Epoch milliseconds. */
  createdDate: number;
  updatedDate: number;
  nutrientFacts: NutrientFactDto[];
  gramsPerCup?: number | null;
  /** The retail barcode (digits) of a food that was added from a barcode lookup; optional. */
  barcode?: string | null;
  /** The person's own memo for the food; optional. */
  note?: string | null;
  /** Typical weights, e.g. { label: "1 sausage", grams: 45 }; optional. */
  portions?: { label: string; grams: number }[] | null;
}

export interface RecipeIngredientDto {
  id: string;
  foodID: string;
  portionGrams: number;
  enteredAmount?: number | null;
  /** The raw wire string. Anything other than "cups" is treated as grams downstream. */
  enteredUnit?: string | null;
}

export interface RecipeDto {
  id: string;
  name: string;
  isDeleted: boolean;
  createdDate: number;
  updatedDate: number;
  ingredients: RecipeIngredientDto[];
  /** The weight of the finished dish in grams; absent in files from before it existed (the recipe then cannot be logged until one is set). */
  cookedWeightGrams?: number | null;
  /** How many equal servings the dish makes; optional. */
  servings?: number | null;
}

export interface MealCategoryDto {
  id: string;
  name: string;
  isCustom: boolean;
  sortOrder: number;
  createdDate: number;
}

export interface MealEntryDto {
  id: string;
  date: number;
  portionGrams: number;
  notes?: string | null;
  createdDate: number;
  updatedDate: number;
  categoryID: string;
  foodID?: string | null;
  recipeID?: string | null;
  enteredAmount?: number | null;
  enteredUnit?: string | null;
  /** Recipe entries: the number of servings that was typed ("1.5"); the grams in portionGrams stay the canonical amount. */
  enteredServings?: number | null;
}

export interface FoodTrackerExportDto {
  schemaVersion: number;
  exportedAt: number;
  scope: ExportScope;
  mealCategories: MealCategoryDto[];
  foodItems: FoodItemDto[];
  recipes: RecipeDto[];
  mealEntries: MealEntryDto[];
}
