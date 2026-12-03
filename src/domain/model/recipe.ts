// Port of android/.../domain/model/Recipe.kt, extended (2026-10-28, docs/adr/0009 amendment) with the weight of the COOKED dish and an optional
// number of servings: a portion is a share of the cooked weight, because the ingredients rarely weigh what the finished dish does.
import {
  addNutrients,
  summedByName,
  ZERO_NUTRIENTS,
  type NutrientSource,
  type NutrientValues,
  type ScaledNutrientFact,
} from '../nutrientValues.ts';
import { compareByLowerKey } from '../strings.ts';
import {
  ingredientNutrients,
  ingredientScaledNutrientFacts,
  type RecipeIngredient,
} from './recipeIngredient.ts';

/** A composition of foods — an ingredient list where each ingredient is a food plus a portion in grams. */
export interface Recipe {
  readonly id: string;
  readonly name: string;
  /** Soft delete ("archive"), same as FoodItem. */
  readonly isDeleted: boolean;
  /** Epoch milliseconds. */
  readonly createdDate: number;
  readonly updatedDate: number;
  readonly ingredients: readonly RecipeIngredient[];
  /**
   * The weight in grams of the finished dish: what a portion is a share of. null = not set (a recipe from before this existed or from an
   * imported file): such a recipe cannot be logged, and its existing entries are scaled by the ingredients' weight as they always were.
   */
  readonly cookedWeightGrams: number | null;
  /** How many equal servings the dish makes (optional); one serving weighs `cookedWeightGrams / servings`. */
  readonly servings: number | null;
}

/**
 * Ingredients sorted by food name (case-insensitive) so display-name casing in `summedByName`
 * (first-seen wins) and floating-point summation order are deterministic.
 */
function sortedIngredients(recipe: Recipe): RecipeIngredient[] {
  return [...recipe.ingredients].sort((a, b) => compareByLowerKey(a.food.name, b.food.name));
}

/** What the ingredients weigh as listed (raw, before cooking): NOT what a portion is a share of, see `recipeCookedWeightGrams`. */
export function recipeIngredientsWeightGrams(recipe: Recipe): number {
  return sortedIngredients(recipe).reduce((sum, ingredient) => sum + ingredient.portionGrams, 0);
}

/** A recipe has no cooked weight yet: it cannot be logged until one is set. */
export function recipeNeedsCookedWeight(recipe: Recipe): boolean {
  return recipe.cookedWeightGrams === null;
}

/**
 * The weight a portion is a share of: the cooked weight. A recipe without one (legacy) falls back to the ingredients' weight, which is
 * exactly how it always scaled, so existing entries are unchanged until a weight is set.
 */
export function recipeCookedWeightGrams(recipe: Recipe): number {
  return recipe.cookedWeightGrams ?? recipeIngredientsWeightGrams(recipe);
}

/** One serving in grams, or null when the recipe has no servings count (or no cooked weight to divide). */
export function recipeServingGrams(recipe: Recipe): number | null {
  return recipe.servings !== null && recipe.cookedWeightGrams !== null ? recipe.cookedWeightGrams / recipe.servings : null;
}

/** The recipe's macros as made: the sum of all its ingredients. They do not change when the dish cooks; only its weight does. */
export function recipeTotalNutrients(recipe: Recipe): NutrientValues {
  return sortedIngredients(recipe).reduce(
    (acc, ingredient) => addNutrients(acc, ingredientNutrients(ingredient)),
    ZERO_NUTRIENTS,
  );
}

/** Scales the as-made macros by the portion eaten relative to the COOKED weight of the dish (not a fixed 100g, not the raw ingredients). */
export function recipeNutrients(recipe: Recipe, grams: number): NutrientValues {
  const total = recipeCookedWeightGrams(recipe);
  if (total <= 0) return ZERO_NUTRIENTS;
  const factor = grams / total;
  const totals = recipeTotalNutrients(recipe);
  return {
    carbs: totals.carbs * factor,
    fat: totals.fat * factor,
    protein: totals.protein * factor,
    fiber: totals.fiber * factor,
  };
}

/**
 * Same two-step scaling as `recipeNutrients`: combine every ingredient's nutrient facts into
 * "as made" totals, then scale by the portion eaten. The second `summedByName` pass after scaling
 * re-picks the display unit for the post-scale magnitude, so a trace amount doesn't round to
 * "0.000" — required, not cosmetic.
 */
export function recipeScaledNutrientFacts(recipe: Recipe, grams: number): ScaledNutrientFact[] {
  const total = recipeCookedWeightGrams(recipe);
  if (total <= 0) return [];
  const factor = grams / total;

  const asMade = summedByName(sortedIngredients(recipe).flatMap(ingredientScaledNutrientFacts));
  return summedByName(asMade.map((fact) => ({ name: fact.name, value: fact.value * factor, unit: fact.unit })));
}

export function recipeAsNutrientSource(recipe: Recipe): NutrientSource {
  return {
    nutrients: (grams) => recipeNutrients(recipe, grams),
    scaledNutrientFacts: (grams) => recipeScaledNutrientFacts(recipe, grams),
  };
}
