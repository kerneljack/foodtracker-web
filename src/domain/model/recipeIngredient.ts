// Port of android/.../domain/model/RecipeIngredient.kt.
import type { NutrientValues, ScaledNutrientFact } from '../nutrientValues.ts';
import type { PortionUnit } from '../portionUnit.ts';
import { foodNutrients, foodScaledNutrientFacts, type FoodItem } from './foodItem.ts';

/** One food + a portion, scoped to a recipe. */
export interface RecipeIngredient {
  readonly id: string;
  readonly food: FoodItem;
  readonly portionGrams: number;
  /** Legacy/wire only (cups UI removed): the UI always writes 0 / 'g'. */
  readonly enteredAmount: number;
  readonly enteredUnit: PortionUnit;
}

export function ingredientNutrients(ingredient: RecipeIngredient): NutrientValues {
  return foodNutrients(ingredient.food, ingredient.portionGrams);
}

export function ingredientScaledNutrientFacts(ingredient: RecipeIngredient): ScaledNutrientFact[] {
  return foodScaledNutrientFacts(ingredient.food, ingredient.portionGrams);
}
