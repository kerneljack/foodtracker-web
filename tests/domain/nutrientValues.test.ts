// Ported from android/.../domain/NutrientValuesTest.kt (all 4 cases) + the U+00B5 code-point check
// that PLAN Step 2 requires.
import { describe, expect, it } from 'vitest';
import {
  addNutrients,
  calories,
  NUTRIENT_UNIT_OPTIONS,
  ZERO_NUTRIENTS,
  type NutrientValues,
} from '../../src/domain/index.ts';
import { assertNear } from './helpers.ts';

describe('NutrientValues', () => {
  it('calories uses the standard 4-4-9 formula', () => {
    const values: NutrientValues = { carbs: 10, fat: 5, protein: 20, fiber: 0 };
    // 10*4 + 20*4 + 5*9 = 40 + 80 + 45 = 165
    assertNear(calories(values), 165);
  });

  it('fiber does not contribute to calories', () => {
    assertNear(calories({ carbs: 0, fat: 0, protein: 0, fiber: 100 }), 0);
  });

  it('plus is componentwise', () => {
    const sum = addNutrients({ carbs: 1, fat: 2, protein: 3, fiber: 4 }, { carbs: 10, fat: 20, protein: 30, fiber: 40 });
    expect(sum).toEqual({ carbs: 11, fat: 22, protein: 33, fiber: 44 });
  });

  it('ZERO is the additive identity', () => {
    const values: NutrientValues = { carbs: 1.5, fat: 2.5, protein: 3.5, fiber: 4.5 };
    expect(addNutrients(values, ZERO_NUTRIENTS)).toEqual(values);
    expect(addNutrients(ZERO_NUTRIENTS, values)).toEqual(values);
  });

  // Web-specific additions
  it('addNutrients does not mutate its inputs, and ZERO_NUTRIENTS is frozen', () => {
    const a: NutrientValues = { carbs: 1, fat: 1, protein: 1, fiber: 1 };
    addNutrients(a, a);
    expect(a).toEqual({ carbs: 1, fat: 1, protein: 1, fiber: 1 });
    expect(Object.isFrozen(ZERO_NUTRIENTS)).toBe(true);
  });
});

describe('NUTRIENT_UNIT_OPTIONS', () => {
  it('is exactly g, mg, and the micro sign U+00B5 + "g" (not Greek mu U+03BC)', () => {
    expect(NUTRIENT_UNIT_OPTIONS).toEqual(['g', 'mg', '\u00B5g']);
    const micro = NUTRIENT_UNIT_OPTIONS[2]!;
    expect(micro.codePointAt(0)).toBe(0x00b5);
    expect(micro.codePointAt(0)).not.toBe(0x03bc);
    expect(micro.length).toBe(2);
  });
});
