// Size limits for an import, on top of the 20 MB request cap (REVIEW-STEP5-FINDINGS O3). The
// decoder already proves the SHAPE (types, finite numbers, canonical UUIDs, valid dates, no NUL,
// cross-references); this bounds how MUCH there is, so a small-looking file cannot make the server
// write a huge database, and one absurd string or number cannot fill a column or poison the totals. Every limit is far above what
// a real export from the native apps contains.
import { isValidBarcode, type FoodTrackerExportDto } from '../../domain/index.ts';
import { RequestError } from './errors.ts';
import { LIMITS, MAX_INSTANT, MIN_INSTANT } from './primitives.ts';

export const IMPORT_LIMITS = {
  categories: 500,
  foods: 20_000,
  recipes: 10_000,
  entries: 200_000,
  factsPerFood: 200,
  totalFacts: 200_000,
  ingredientsPerRecipe: 500,
  totalIngredients: 100_000,
  name: 200,
  notes: 2000,
  unit: 16,
} as const;

const tooBig = (message: string) => new RequestError(400, `This file is too large to import: ${message}`);

function checkCount(count: number, max: number, what: string): void {
  if (count > max) throw tooBig(`it has ${count} ${what} (the limit is ${max}).`);
}

function checkLength(value: string | null | undefined, max: number, where: string): void {
  if (value != null && value.length > max) throw tooBig(`${where} is longer than ${max} characters.`);
}

// The same upper bounds the API's own forms enforce (LIMITS in primitives.ts), so a file cannot store what the app
// would refuse to accept by hand: a negative or absurd number would reach the totals as -5 g or Infinity. The lower
// bound is 0, not "above 0" as in the forms, because a native app may have saved a zero-gram entry.
function checkNumber(value: number | null | undefined, max: number, where: string): void {
  if (value == null) return;
  if (!(value >= 0 && value <= max)) throw new RequestError(400, `This file has a value out of range: ${where} is ${value} (it must be between 0 and ${max}).`);
}

/** Strictly more than zero (the database refuses 0 for these): a cooked weight, a servings count. */
function checkPositive(value: number | null | undefined, max: number, where: string): void {
  if (value == null) return;
  if (!(value > 0 && value <= max)) throw new RequestError(400, `This file has a value out of range: ${where} is ${value} (it must be more than 0 and at most ${max}).`);
}

// The same 1900..2999 window the API accepts for dates. The file format allows years 0000-9999 with an offset, but
// the app cannot WRITE a date outside this window back out: one such date would make that user's every export fail.
function checkInstant(value: number, where: string): void {
  if (!(value >= MIN_INSTANT && value <= MAX_INSTANT)) throw new RequestError(400, `This file has a date out of range: ${where} must be between the years 1900 and 2999.`);
}

export function checkImportLimits(dto: FoodTrackerExportDto): void {
  const L = IMPORT_LIMITS;
  checkInstant(dto.exportedAt, 'exportedAt');
  checkCount(dto.mealCategories.length, L.categories, 'categories');
  checkCount(dto.foodItems.length, L.foods, 'foods');
  checkCount(dto.recipes.length, L.recipes, 'recipes');
  checkCount(dto.mealEntries.length, L.entries, 'diary entries');

  let facts = 0;
  dto.mealCategories.forEach((c, i) => {
    checkInstant(c.createdDate, `mealCategories[${i}].createdDate`);
    checkLength(c.name, L.name, `mealCategories[${i}].name`);
  });
  dto.foodItems.forEach((f, i) => {
    checkInstant(f.createdDate, `foodItems[${i}].createdDate`);
    checkInstant(f.updatedDate, `foodItems[${i}].updatedDate`);
    checkLength(f.name, L.name, `foodItems[${i}].name`);
    checkCount(f.nutrientFacts.length, L.factsPerFood, `nutrient facts on foodItems[${i}]`);
    facts += f.nutrientFacts.length;
    for (const key of ['carbsPer100g', 'fatPer100g', 'proteinPer100g', 'fiberPer100g'] as const) checkNumber(f[key], LIMITS.per100g, `foodItems[${i}].${key}`);
    checkNumber(f.gramsPerCup, LIMITS.factValue, `foodItems[${i}].gramsPerCup`);
    if (f.barcode != null && !isValidBarcode(f.barcode)) throw new RequestError(400, `This file has a food with an invalid barcode: foodItems[${i}].barcode.`);
    if (f.note != null) checkLength(f.note, LIMITS.note, `foodItems[${i}].note`);
    checkCount(f.portions?.length ?? 0, LIMITS.portions, `typical weights on foodItems[${i}]`);
    f.portions?.forEach((p, j) => {
      checkLength(p.label, LIMITS.portionLabel, `foodItems[${i}].portions[${j}].label`);
      if (p.label.trim() === '') throw new RequestError(400, `This file has a typical weight with no name: foodItems[${i}].portions[${j}].label.`);
      checkNumber(p.grams, LIMITS.portionGrams, `foodItems[${i}].portions[${j}].grams`);
      if (!(p.grams > 0)) throw new RequestError(400, `This file has a typical weight that is not more than 0: foodItems[${i}].portions[${j}].grams.`);
    });
    f.nutrientFacts.forEach((n, j) => {
      checkNumber(n.value, LIMITS.factValue, `foodItems[${i}].nutrientFacts[${j}].value`);
      checkLength(n.name, L.name, `foodItems[${i}].nutrientFacts[${j}].name`);
      checkLength(n.unit, L.unit, `foodItems[${i}].nutrientFacts[${j}].unit`);
    });
  });
  checkCount(facts, L.totalFacts, 'nutrient facts');

  let ingredients = 0;
  dto.recipes.forEach((r, i) => {
    checkInstant(r.createdDate, `recipes[${i}].createdDate`);
    checkInstant(r.updatedDate, `recipes[${i}].updatedDate`);
    checkLength(r.name, L.name, `recipes[${i}].name`);
    checkPositive(r.cookedWeightGrams, LIMITS.portionGrams, `recipes[${i}].cookedWeightGrams`);
    checkPositive(r.servings, LIMITS.servings, `recipes[${i}].servings`);
    checkCount(r.ingredients.length, L.ingredientsPerRecipe, `ingredients on recipes[${i}]`);
    ingredients += r.ingredients.length;
    r.ingredients.forEach((g, j) => {
      checkNumber(g.portionGrams, LIMITS.portionGrams, `recipes[${i}].ingredients[${j}].portionGrams`);
      checkNumber(g.enteredAmount, LIMITS.factValue, `recipes[${i}].ingredients[${j}].enteredAmount`);
      checkLength(g.enteredUnit, L.unit, `recipes[${i}].ingredients[${j}].enteredUnit`);
    });
  });
  checkCount(ingredients, L.totalIngredients, 'recipe ingredients');

  dto.mealEntries.forEach((e, i) => {
    checkInstant(e.date, `mealEntries[${i}].date`);
    checkInstant(e.createdDate, `mealEntries[${i}].createdDate`);
    checkInstant(e.updatedDate, `mealEntries[${i}].updatedDate`);
    checkNumber(e.portionGrams, LIMITS.portionGrams, `mealEntries[${i}].portionGrams`);
    checkNumber(e.enteredAmount, LIMITS.factValue, `mealEntries[${i}].enteredAmount`);
    checkPositive(e.enteredServings, LIMITS.servings, `mealEntries[${i}].enteredServings`);
    if (e.enteredServings != null && !e.recipeID) throw new RequestError(400, `This file has a diary entry with servings but no recipe: mealEntries[${i}].`);
    checkLength(e.notes, L.notes, `mealEntries[${i}].notes`);
    checkLength(e.enteredUnit, L.unit, `mealEntries[${i}].enteredUnit`);
  });
}
