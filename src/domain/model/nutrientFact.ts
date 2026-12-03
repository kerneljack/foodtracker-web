// Port of android/.../domain/model/NutrientFact.kt — see docs/adr/0002-generic-nutrient-facts.md.

/** A named, freeform per-100g detail (name + value + unit) attached to a FoodItem. */
export interface NutrientFact {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string;
}
