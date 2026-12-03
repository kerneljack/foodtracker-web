// Ported from android/.../domain/FoodItemScalingTest.kt (all 5 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import {
  foodAsNutrientSource,
  foodNutrients,
  foodScaledNutrientFacts,
  hasCupMeasurement,
  ZERO_NUTRIENTS,
  type NutrientFact,
} from '../../src/domain/index.ts';
import { assertNear, makeFact, makeFood } from './helpers.ts';

const oats = (nutrientFacts: NutrientFact[] = []) =>
  makeFood({
    name: 'Oats',
    carbsPer100g: 66,
    fatPer100g: 7,
    proteinPer100g: 17,
    fiberPer100g: 10,
    gramsPerCup: 90,
    nutrientFacts,
  });

describe('FoodItem scaling', () => {
  it('50g yields exactly half of the per-100g values', () => {
    const result = foodNutrients(oats(), 50);
    assertNear(result.carbs, 33);
    assertNear(result.fat, 3.5);
    assertNear(result.protein, 8.5);
    assertNear(result.fiber, 5);
  });

  it('0g yields zero for every macro', () => {
    expect(foodNutrients(oats(), 0)).toEqual(ZERO_NUTRIENTS);
  });

  it('250g scales by 2.5x', () => {
    const result = foodNutrients(oats(), 250);
    assertNear(result.carbs, 165);
    assertNear(result.fat, 17.5);
    assertNear(result.protein, 42.5);
    assertNear(result.fiber, 25);
  });

  it('scaledNutrientFacts scales value but never the unit', () => {
    const result = foodScaledNutrientFacts(oats([makeFact('Sodium', 4, 'mg')]), 50);
    expect(result).toHaveLength(1);
    assertNear(result[0]!.value, 2);
    expect(result[0]!.unit).toBe('mg');
  });

  it('hasCupMeasurement is false when gramsPerCup is the zero sentinel', () => {
    expect(hasCupMeasurement({ ...oats(), gramsPerCup: 0 })).toBe(false);
    expect(hasCupMeasurement({ ...oats(), gramsPerCup: 90 })).toBe(true);
  });

  // ---- Web-specific additions ----

  it('scaledNutrientFacts is sorted by name case-insensitively and does not reorder the stored list', () => {
    const stored = [makeFact('sodium', 1, 'mg'), makeFact('Calcium', 1, 'mg'), makeFact('Zinc', 1, 'mg')];
    const food = oats(stored);
    expect(foodScaledNutrientFacts(food, 100).map((f) => f.name)).toEqual(['Calcium', 'sodium', 'Zinc']);
    expect(food.nutrientFacts.map((f) => f.name)).toEqual(['sodium', 'Calcium', 'Zinc']);
  });

  it('the NutrientSource adapter delegates to the same functions', () => {
    const food = oats([makeFact('Sodium', 4, 'mg')]);
    const source = foodAsNutrientSource(food);
    expect(source.nutrients(50)).toEqual(foodNutrients(food, 50));
    expect(source.scaledNutrientFacts(50)).toEqual(foodScaledNutrientFacts(food, 50));
  });
});
