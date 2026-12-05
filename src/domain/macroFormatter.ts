// Ported from the Android app's MacroFormatter.
//
// Every function here is locale-independent by construction: `Number.prototype.toFixed` is
// specified to ignore the locale (always "."), unlike `toLocaleString`/`Intl.NumberFormat`, which
// would emit "," in e.g. de-DE. Every editable numeric field round-trips through `Number(...)` on
// the way back in, which only understands ".", so formatting with the user's locale would produce
// values the user can't re-save. Never use a locale-sensitive API in this file.
import { calories, type NutrientValues } from './nutrientValues.ts';

function format(value: number): string {
  return value.toFixed(1);
}

function formatCalories(value: number): string {
  return value.toFixed(0);
}

export const MacroFormatter = {
  summary(values: NutrientValues): string {
    return (
      `C: ${format(values.carbs)}g  F: ${format(values.fat)}g  P: ${format(values.protein)}g  ` +
      `Fi: ${format(values.fiber)}g  \u2022  ${formatCalories(calories(values))}kcal`
    );
  },

  format,
  formatCalories,

  /**
   * Nutrient fact values, capped at one decimal place like every other display in the app. A very
   * small gram value (calcium as "0.12g" rather than "120mg") rounds to "0.1g"; the fix is to use
   * the appropriate unit (mg/µg), not a wider display.
   */
  formatNutrientFact(value: number, _unit: string): string {
    return value.toFixed(1);
  },

  /**
   * One decimal place; 0 displays as an empty string so a freshly-added field starts blank rather
   * than "0.0" (the "0 means blank" convention from docs/adr/0004).
   */
  formatted(value: number): string {
    return value === 0 ? '' : value.toFixed(1);
  },
} as const;
