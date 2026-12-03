// Port of android/.../domain/NutrientValues.kt (itself a port of NutrientValues.swift).
import { lowerKey } from './strings.ts';

/** A snapshot of macro nutrients for a given quantity of food. */
export interface NutrientValues {
  readonly carbs: number;
  readonly fat: number;
  readonly protein: number;
  readonly fiber: number;
}

export const ZERO_NUTRIENTS: NutrientValues = Object.freeze({ carbs: 0, fat: 0, protein: 0, fiber: 0 });

/**
 * Standard 4/4/9 kcal-per-gram formula. Fiber is excluded — it's tracked as an independent macro
 * in this app, not a carb subtype, so it doesn't contribute here.
 */
export function calories(values: NutrientValues): number {
  return values.carbs * 4 + values.protein * 4 + values.fat * 9;
}

export function addNutrients(a: NutrientValues, b: NutrientValues): NutrientValues {
  return {
    carbs: a.carbs + b.carbs,
    fat: a.fat + b.fat,
    protein: a.protein + b.protein,
    fiber: a.fiber + b.fiber,
  };
}

/**
 * A nutrient fact (stored as an unscaled per-100g value) scaled to an actual portion. `unit` is
 * one of `NUTRIENT_UNIT_OPTIONS`, but stays a plain string because stored/imported data can hold
 * anything.
 */
export interface ScaledNutrientFact {
  readonly name: string;
  readonly value: number;
  readonly unit: string;
}

/** Anything that can report nutrients for a portion in grams — a FoodItem or a Recipe. */
export interface NutrientSource {
  nutrients(grams: number): NutrientValues;
  scaledNutrientFacts(grams: number): ScaledNutrientFact[];
}

/**
 * Nutrient-fact values are restricted to these three units app-wide — no freeform unit text — so
 * `summedByName` can convert between them exactly (fixed powers of 1000).
 *
 * The third entry is U+00B5 MICRO SIGN, **not** U+03BC GREEK SMALL LETTER MU. They look identical.
 * A mismatch wouldn't fail to compile; it would make µg values fall through to the "grams" branch
 * in `valueInGrams` and come out 1,000,000x wrong. It is written as an escape on purpose, and
 * `nutrientValues.test.ts` asserts the code point.
 */
export const NUTRIENT_UNIT_OPTIONS: readonly string[] = ['g', 'mg', '\u00B5g'];

const MICROGRAM_UNIT = '\u00B5g';

/**
 * Converts a fact's value to grams. Units are restricted to g/mg/µg, related by fixed powers of
 * 1000, so this is exact conversion. Also leniently recognizes "ug"/"mcg" as micrograms in case
 * of stray non-canonical data; any other unit string is treated as grams (matching Android).
 */
export function valueInGrams(fact: ScaledNutrientFact): number {
  switch (lowerKey(fact.unit)) {
    case MICROGRAM_UNIT:
    case 'ug':
    case 'mcg':
      return fact.value / 1_000_000;
    case 'mg':
      return fact.value / 1_000;
    default:
      return fact.value;
  }
}

/**
 * Sums facts by name (case-insensitively; first-seen casing wins for the display name),
 * converting to grams first so the same nutrient recorded in different units across foods still
 * totals correctly. Then picks a display unit per total: grams for >= 1g, milligrams for the
 * sub-gram range most minerals/vitamins fall in, micrograms only for genuinely trace amounts.
 *
 * Output is in first-seen order (a `Map` preserves insertion order, even when a key is updated).
 */
export function summedByName(facts: readonly ScaledNutrientFact[]): ScaledNutrientFact[] {
  const totals = new Map<string, { name: string; grams: number }>();
  for (const fact of facts) {
    const key = lowerKey(fact.name);
    const existing = totals.get(key) ?? { name: fact.name, grams: 0 };
    totals.set(key, { name: existing.name, grams: existing.grams + valueInGrams(fact) });
  }
  return [...totals.values()].map(({ name, grams }) => {
    const magnitude = Math.abs(grams);
    if (magnitude === 0 || magnitude >= 1) return { name, value: grams, unit: 'g' };
    if (magnitude >= 0.001) return { name, value: grams * 1_000, unit: 'mg' };
    return { name, value: grams * 1_000_000, unit: MICROGRAM_UNIT };
  });
}
