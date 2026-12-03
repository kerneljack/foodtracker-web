// Ported from android/.../domain/SummedByNameTest.kt (all 9 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import { summedByName, valueInGrams, type ScaledNutrientFact } from '../../src/domain/index.ts';
import { assertNear } from './helpers.ts';

const fact = (name: string, value: number, unit: string): ScaledNutrientFact => ({ name, value, unit });

describe('summedByName', () => {
  it('mg, ug, and g of the same nutrient sum correctly after gram normalization', () => {
    const result = summedByName([
      fact('Sodium', 500, 'mg'), // 0.5g
      fact('Sodium', 200000, '\u00B5g'), // 0.2g
      fact('Sodium', 0.1, 'g'), // 0.1g
    ]);
    expect(result).toHaveLength(1);
    // total is 0.8g -> displays as mg (>= 0.001, < 1)
    expect(result[0]!.unit).toBe('mg');
    assertNear(result[0]!.value, 800);
  });

  it('case-insensitive grouping merges entries and first-seen display casing wins', () => {
    const result = summedByName([fact('sodium', 100, 'mg'), fact('Sodium', 100, 'mg')]);
    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe('sodium'); // first-seen casing
    assertNear(result[0]!.value, 200);
  });

  it('display-unit threshold - exactly 1g displays as grams', () => {
    const result = summedByName([fact('X', 1, 'g')]);
    expect(result[0]!.unit).toBe('g');
    assertNear(result[0]!.value, 1);
  });

  it('display-unit threshold - just under 1g displays as mg', () => {
    const result = summedByName([fact('X', 0.9999, 'g')]);
    expect(result[0]!.unit).toBe('mg');
    assertNear(result[0]!.value, 999.9, 0.001);
  });

  it('display-unit threshold - exactly 0.001g displays as mg', () => {
    const result = summedByName([fact('X', 0.001, 'g')]);
    expect(result[0]!.unit).toBe('mg');
    assertNear(result[0]!.value, 1);
  });

  it('display-unit threshold - just under 0.001g displays as micrograms', () => {
    expect(summedByName([fact('X', 0.0009999, 'g')])[0]!.unit).toBe('\u00B5g');
  });

  it('zero total displays as 0.0 grams, not micrograms', () => {
    const result = summedByName([fact('X', 0, 'g')]);
    expect(result[0]!.unit).toBe('g');
    assertNear(result[0]!.value, 0);
  });

  it('ug and mcg are recognized as micrograms', () => {
    const viaUg = summedByName([fact('VitaminB12', 5, 'ug')]);
    const viaMcg = summedByName([fact('VitaminB12', 5, 'mcg')]);
    // 5µg = 0.000005g, both should agree and display as µg
    expect(viaUg[0]!.unit).toBe(viaMcg[0]!.unit);
    assertNear(viaUg[0]!.value, viaMcg[0]!.value);
    expect(viaUg[0]!.unit).toBe('\u00B5g');
  });

  it('the micro sign is byte-equal to U+00B5, not the Greek letter mu', () => {
    const outputUnit = summedByName([fact('VitaminB12', 0.000005, 'g')])[0]!.unit;
    expect(outputUnit === '\u00B5g').toBe(true);
    expect(outputUnit === '\u03BCg').toBe(false);
  });

  // ---- Web-specific additions ----

  it('keeps first-seen order of distinct nutrients, even when a later fact updates an earlier one', () => {
    const result = summedByName([fact('Zinc', 1, 'mg'), fact('Calcium', 1, 'mg'), fact('zinc', 1, 'mg')]);
    expect(result.map((f) => f.name)).toEqual(['Zinc', 'Calcium']);
    assertNear(result[0]!.value, 2);
  });

  it('returns an empty list for no facts', () => {
    expect(summedByName([])).toEqual([]);
  });

  it('does not mutate its input', () => {
    const input = [fact('Sodium', 500, 'mg')];
    summedByName(input);
    expect(input).toEqual([fact('Sodium', 500, 'mg')]);
  });

  it('valueInGrams: an unrecognized unit (including Greek mu) is treated as grams, matching Android', () => {
    // Documented parity quirk, not an endorsement: U+03BC "μg" is NOT recognized as micrograms.
    expect(valueInGrams(fact('X', 5, '\u03BCg'))).toBe(5);
    expect(valueInGrams(fact('X', 5, 'furlongs'))).toBe(5);
    expect(valueInGrams(fact('X', 5, 'MG'))).toBe(0.005); // units are matched case-insensitively
  });
});
