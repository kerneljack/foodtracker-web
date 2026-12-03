// Port of android/.../domain/model/FoodItem.kt.
import type { NutrientSource, NutrientValues, ScaledNutrientFact } from '../nutrientValues.ts';
import { compareByLowerKey } from '../strings.ts';
import type { NutrientFact } from './nutrientFact.ts';

/** A typical weight the person has noted for a food, such as "1 sausage" = 45 g or "1 tin" = 415 g. */
export interface FoodPortion {
  readonly label: string;
  readonly grams: number;
}

/** A reusable food with per-100g macro values and any number of freeform nutrient facts. */
export interface FoodItem {
  readonly id: string;
  readonly name: string;
  readonly carbsPer100g: number;
  readonly fatPer100g: number;
  readonly proteinPer100g: number;
  readonly fiberPer100g: number;
  /** Soft delete ("archive"): kept so existing entries and recipes still resolve. */
  readonly isDeleted: boolean;
  /** 0 means "no cup measurement" (docs/adr/0004). Schema/wire only — no UI sets it any more. */
  readonly gramsPerCup: number;
  /** Epoch milliseconds. */
  readonly createdDate: number;
  readonly updatedDate: number;
  readonly nutrientFacts: readonly NutrientFact[];
  /** The retail barcode of a food added from a barcode lookup (digits), else null: where it came from, and a way to notice a duplicate. */
  readonly barcode: string | null;
  /** The person's own memo for the food, shown when logging it in the Diary; null when there is none. */
  readonly note: string | null;
  /** Typical weights (a sausage, a tin) shown as one-tap amounts when logging the food in the Diary. */
  readonly portions: readonly FoodPortion[];
}

export function hasCupMeasurement(food: FoodItem): boolean {
  return food.gramsPerCup > 0;
}

/** Macros for eating `grams` grams: the per-100g values scaled by grams/100. */
export function foodNutrients(food: FoodItem, grams: number): NutrientValues {
  const factor = grams / 100;
  return {
    carbs: food.carbsPer100g * factor,
    fat: food.fatPer100g * factor,
    protein: food.proteinPer100g * factor,
    fiber: food.fiberPer100g * factor,
  };
}

/** Nutrient facts for `grams` grams, sorted by name (case-insensitive). Scales the value, never the unit. */
export function foodScaledNutrientFacts(food: FoodItem, grams: number): ScaledNutrientFact[] {
  const factor = grams / 100;
  return [...food.nutrientFacts]
    .sort((a, b) => compareByLowerKey(a.name, b.name))
    .map((fact) => ({ name: fact.name, value: fact.value * factor, unit: fact.unit }));
}

export function foodAsNutrientSource(food: FoodItem): NutrientSource {
  return {
    nutrients: (grams) => foodNutrients(food, grams),
    scaledNutrientFacts: (grams) => foodScaledNutrientFacts(food, grams),
  };
}
