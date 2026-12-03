// Request bodies -> the typed inputs the data layer takes. Each function builds its result field by
// field from named keys, so nothing else in the body (an `id`, a `userId`, a `user_id`, an
// `isDeleted`) can ever reach the database: the client cannot choose ids, owners or timestamps.
import { barcodeProblem, normalizeBarcode, NUTRIENT_UNIT_OPTIONS } from '../../domain/index.ts';
import type { CopyEntriesInput, EntryInput, FoodInput, RecipeInput } from '../data/index.ts';
import { badRequest } from './errors.ts';
import {
  array,
  field,
  instant,
  integer,
  LIMITS,
  number,
  object,
  optionalText,
  text,
  uuid,
  type Body,
} from './primitives.ts';

export function categoryCreateInput(body: Body): { name: string } {
  return { name: text(field(body, 'name'), 'The name', LIMITS.name) };
}

/** PATCH: each present field is checked; at least one must be present. */
export function categoryPatchInput(body: Body): { name?: string; sortOrder?: number } {
  const patch: { name?: string; sortOrder?: number } = {};
  if (field(body, 'name') !== undefined) patch.name = text(field(body, 'name'), 'The name', LIMITS.name);
  if (field(body, 'sortOrder') !== undefined) patch.sortOrder = integer(field(body, 'sortOrder'), 'The sort order', 0, LIMITS.sortOrder);
  if (Object.keys(patch).length === 0) throw badRequest('Send a name or a sortOrder to change.');
  return patch;
}

/** The barcode of a food: absent (keep what is stored), null or blank (none), or digits that pass the check, stored in Open Food Facts' form. */
function optionalBarcode(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest('The barcode must be text.');
  const problem = barcodeProblem(value);
  if (problem) throw badRequest(`The barcode is not valid: ${problem}`);
  return normalizeBarcode(value);
}

export function foodInput(body: Body): FoodInput {
  const facts = field(body, 'nutrientFacts');
  const barcode = optionalBarcode(field(body, 'barcode'));
  const noteRaw = field(body, 'note');
  const portionsRaw = field(body, 'portions');
  return {
    ...(barcode !== undefined ? { barcode } : {}),
    ...(noteRaw !== undefined ? { note: optionalText(noteRaw, 'The note', LIMITS.note) } : {}),
    ...(portionsRaw !== undefined && portionsRaw !== null
      ? {
          portions: array(portionsRaw, 'Typical weights', LIMITS.portions).map((raw, i) => {
            const portion = object(raw, `Typical weight ${i + 1}`);
            return {
              label: text(field(portion, 'label'), `Typical weight ${i + 1}: the label`, LIMITS.portionLabel),
              grams: positiveGrams(field(portion, 'grams'), `Typical weight ${i + 1}: the grams`),
            };
          }),
        }
      : portionsRaw === null
        ? { portions: [] }
        : {}),
    name: text(field(body, 'name'), 'The name', LIMITS.name),
    carbsPer100g: number(field(body, 'carbsPer100g'), 'Carbohydrates', 0, LIMITS.per100g),
    fatPer100g: number(field(body, 'fatPer100g'), 'Fat', 0, LIMITS.per100g),
    proteinPer100g: number(field(body, 'proteinPer100g'), 'Protein', 0, LIMITS.per100g),
    fiberPer100g: number(field(body, 'fiberPer100g'), 'Fiber', 0, LIMITS.per100g),
    // gramsPerCup is deliberately not accepted: the cups UI is gone, and an update keeps the stored value.
    nutrientFacts: array(facts === undefined ? [] : facts, 'Nutrients', LIMITS.facts).map((raw, i) => {
      const fact = object(raw, `Nutrient ${i + 1}`);
      const unit = field(fact, 'unit');
      if (typeof unit !== 'string' || !NUTRIENT_UNIT_OPTIONS.includes(unit)) {
        throw badRequest(`Nutrient ${i + 1}: the unit must be one of ${NUTRIENT_UNIT_OPTIONS.join(', ')}.`);
      }
      return {
        name: text(field(fact, 'name'), `Nutrient ${i + 1}: the name`, LIMITS.factName),
        value: number(field(fact, 'value'), `Nutrient ${i + 1}: the value`, 0, LIMITS.factValue),
        unit,
      };
    }),
  };
}

/** The number of servings (a recipe makes, or an entry was typed in): more than zero, or absent. */
function optionalServings(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  const servings = number(value, label, 0, LIMITS.servings);
  if (servings <= 0) throw badRequest(`${label} must be more than 0.`);
  return servings;
}

export function recipeInput(body: Body): RecipeInput {
  const ingredients = field(body, 'ingredients');
  const cooked = field(body, 'cookedWeightGrams');
  if (cooked === undefined || cooked === null || cooked === '') throw badRequest('Enter the weight of the finished dish in grams.');
  return {
    name: text(field(body, 'name'), 'The name', LIMITS.name),
    cookedWeightGrams: positiveGrams(cooked, 'The weight after cooking'),
    servings: optionalServings(field(body, 'servings'), 'The number of servings'),
    ingredients: array(ingredients === undefined ? [] : ingredients, 'Ingredients', LIMITS.ingredients).map((raw, i) => {
      const ingredient = object(raw, `Ingredient ${i + 1}`);
      return {
        foodId: uuid(field(ingredient, 'foodId'), `Ingredient ${i + 1}: the food`),
        portionGrams: positiveGrams(field(ingredient, 'portionGrams'), `Ingredient ${i + 1}: the amount`),
      };
    }),
  };
}

/** A portion must be more than zero grams (and finite, and not absurd). */
function positiveGrams(value: unknown, label: string): number {
  const grams = number(value, label, 0, LIMITS.portionGrams);
  if (grams <= 0) throw badRequest(`${label} must be more than 0.`);
  return grams;
}

export function entryInput(body: Body): EntryInput {
  const foodId = field(body, 'foodId');
  const recipeId = field(body, 'recipeId');
  const hasFood = foodId !== undefined && foodId !== null;
  const hasRecipe = recipeId !== undefined && recipeId !== null;
  if (hasFood === hasRecipe) throw badRequest('Choose exactly one of a food or a recipe.');
  if (!hasRecipe && field(body, 'enteredServings') != null) throw badRequest('Servings can only be entered for a recipe.');
  return {
    date: instant(field(body, 'date'), 'The date'),
    portionGrams: positiveGrams(field(body, 'portionGrams'), 'The portion'),
    notes: optionalText(field(body, 'notes'), 'The notes', LIMITS.notes),
    categoryId: uuid(field(body, 'categoryId'), 'The category'),
    foodId: hasFood ? uuid(foodId, 'The food') : null,
    recipeId: hasRecipe ? uuid(recipeId, 'The recipe') : null,
    enteredServings: optionalServings(field(body, 'enteredServings'), 'The number of servings'),
  };
}

/** `from`/`to` of a list request: from < to, and not wider than `maxMs`. */
export function checkRange(fromMs: number, toMs: number, maxMs: number, what: string): void {
  if (fromMs >= toMs) throw badRequest(`${what}: "from" must be before "to".`);
  if (toMs - fromMs > maxMs) throw badRequest(`${what}: the range is too wide.`);
}

export function copyInput(body: Body): CopyEntriesInput {
  const fromMs = instant(field(body, 'sourceFrom'), 'sourceFrom');
  const toMs = instant(field(body, 'sourceTo'), 'sourceTo');
  checkRange(fromMs, toMs, LIMITS.maxCopyRangeMs, 'The source day');
  return {
    fromMs,
    toMs,
    sourceCategoryId: uuid(field(body, 'sourceCategoryId'), 'The source category'),
    targetCategoryId: uuid(field(body, 'targetCategoryId'), 'The target category'),
    targetDayStartMs: instant(field(body, 'targetDayStart'), 'targetDayStart'),
  };
}
