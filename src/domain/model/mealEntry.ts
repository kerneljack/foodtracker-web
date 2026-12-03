// Port of android/.../domain/model/MealEntry.kt.
import { ZERO_NUTRIENTS, type NutrientValues, type ScaledNutrientFact } from '../nutrientValues.ts';
import type { PortionUnit } from '../portionUnit.ts';
import { foodNutrients, foodScaledNutrientFacts, type FoodItem } from './foodItem.ts';
import type { MealCategory } from './mealCategory.ts';
import { recipeNutrients, recipeScaledNutrientFacts, type Recipe } from './recipe.ts';

/**
 * A single logged food within a Diary — a portion of a food OR a recipe (exactly one of the two;
 * enforced where entries are created, not by this type) assigned to a category on a date.
 */
export interface MealEntry {
  readonly id: string;
  /** Epoch milliseconds. */
  readonly date: number;
  /** The canonical portion every calculation reads. */
  readonly portionGrams: number;
  /** Legacy/wire only (cups UI removed): the UI always writes 0 / 'g'. */
  readonly enteredAmount: number;
  readonly enteredUnit: PortionUnit;
  /** Recipe entries only: the number of servings the person typed ("1.5"), kept to show and to edit it; null when the amount was typed in grams. */
  readonly enteredServings: number | null;
  readonly notes: string | null;
  readonly createdDate: number;
  readonly updatedDate: number;
  readonly category: MealCategory;
  readonly food: FoodItem | null;
  readonly recipe: Recipe | null;
}

export function entryNutrients(entry: MealEntry): NutrientValues {
  if (entry.food) return foodNutrients(entry.food, entry.portionGrams);
  if (entry.recipe) return recipeNutrients(entry.recipe, entry.portionGrams);
  return ZERO_NUTRIENTS;
}

export function entryScaledNutrientFacts(entry: MealEntry): ScaledNutrientFact[] {
  if (entry.food) return foodScaledNutrientFacts(entry.food, entry.portionGrams);
  if (entry.recipe) return recipeScaledNutrientFacts(entry.recipe, entry.portionGrams);
  return [];
}
