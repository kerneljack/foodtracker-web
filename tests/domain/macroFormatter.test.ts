// Ported from android/.../domain/MacroFormatterTest.kt (all 4 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import { MacroFormatter } from '../../src/domain/index.ts';
import { withLocaleApisForbidden } from './helpers.ts';

describe('MacroFormatter', () => {
  it('summary produces the exact expected string shape', () => {
    const result = MacroFormatter.summary({ carbs: 20, fat: 10.5, protein: 15.25, fiber: 3 });
    // calories = 20*4 + 15.25*4 + 10.5*9 = 80 + 61 + 94.5 = 235.5 -> rounds to 236
    // (independently hardcoded here, not recomputed via the function under test)
    expect(result).toBe('C: 20.0g  F: 10.5g  P: 15.3g  Fi: 3.0g  \u2022  236kcal');
  });

  it('formatted returns empty string for zero', () => {
    expect(MacroFormatter.formatted(0)).toBe('');
  });

  it('formatted returns one decimal place for non-zero values', () => {
    expect(MacroFormatter.formatted(1.5)).toBe('1.5');
    expect(MacroFormatter.formatted(20)).toBe('20.0');
  });

  it('formatting is locale-invariant and never emits a comma decimal separator', () => {
    withLocaleApisForbidden(() => {
      expect(MacroFormatter.format(1.5)).toBe('1.5');
      expect(MacroFormatter.formatted(1.5)).toBe('1.5');
      expect(MacroFormatter.formatNutrientFact(1.5, 'g')).toBe('1.5');
      expect(MacroFormatter.formatCalories(1234.5)).toBe('1235');
      expect(MacroFormatter.summary({ carbs: 1.5, fat: 1.5, protein: 1.5, fiber: 1.5 })).not.toContain(',');
    });
  });

  // ---- Web-specific additions ----

  it('everything an editable field shows can be parsed straight back with Number()', () => {
    for (const value of [0.1, 1.5, 12.3, 100, 1234.5, 0.05]) {
      const shown = MacroFormatter.formatted(value);
      expect(Number.isFinite(Number(shown))).toBe(true);
    }
  });

  it('rounds to one decimal and to whole kilocalories', () => {
    expect(MacroFormatter.format(2.34)).toBe('2.3');
    expect(MacroFormatter.format(2.36)).toBe('2.4');
    expect(MacroFormatter.format(0)).toBe('0.0');
    expect(MacroFormatter.formatCalories(0)).toBe('0');
    expect(MacroFormatter.formatCalories(235.4)).toBe('235');
  });

  it('formatNutrientFact ignores the unit and caps at one decimal (documented precision loss)', () => {
    expect(MacroFormatter.formatNutrientFact(0.12, 'g')).toBe('0.1');
    expect(MacroFormatter.formatNutrientFact(120, 'mg')).toBe('120.0');
  });
});
