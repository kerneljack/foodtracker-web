// Port of android/.../domain/DiaryAggregation.kt.
import { entryNutrients, entryScaledNutrientFacts, type MealEntry } from './model/mealEntry.ts';
import type { MealCategory } from './model/mealCategory.ts';
import {
  addNutrients,
  summedByName,
  ZERO_NUTRIENTS,
  type NutrientValues,
  type ScaledNutrientFact,
} from './nutrientValues.ts';
import { compareByLowerKey, equalsIgnoreCase } from './strings.ts';

/** One category's entries for a given day. Always present for every category, even if empty. */
export interface CategorySection {
  readonly category: MealCategory;
  readonly entries: readonly MealEntry[];
}

/**
 * Nutrient names shown alongside the macros instead of in the Micronutrients list. Used both by
 * this aggregation (to exclude them) and by the Food Editor's pinned-field UI (to decide which
 * fields get a fixed spot in the form).
 *
 * docs/adr/0002-generic-nutrient-facts.md: an entry belongs here only when the user names BOTH a
 * specific nutrient AND a specific placement for it (Sugars under Carbs and Saturated Fat under
 * Fat both qualify). It is not a way to make a nutrient "more visible" on the assistant's own
 * judgment — Calcium was added once that way and reverted.
 */
export const PINNED_NUTRIENT_NAMES: readonly string[] = ['Sugars', 'Saturated Fat'];

/** Empty categories are kept — every category renders a header even with no entries. */
export function group(entries: readonly MealEntry[], categories: readonly MealCategory[]): CategorySection[] {
  return categories.map((category) => ({
    category,
    entries: entries.filter((entry) => entry.category.id === category.id),
  }));
}

export function total(entries: readonly MealEntry[]): NutrientValues {
  return entries.reduce((acc, entry) => addNutrients(acc, entryNutrients(entry)), ZERO_NUTRIENTS);
}

/**
 * Day-level micronutrient aggregation for the Nutrition tab: excludes PINNED_NUTRIENT_NAMES
 * (case-insensitively), sums with unit conversion, sorted case-insensitively by name.
 */
export function groupedNutrientFacts(entries: readonly MealEntry[]): ScaledNutrientFact[] {
  const facts = entries
    .flatMap(entryScaledNutrientFacts)
    .filter((fact) => !PINNED_NUTRIENT_NAMES.some((pinned) => equalsIgnoreCase(pinned, fact.name)));
  return summedByName(facts).sort((a, b) => compareByLowerKey(a.name, b.name));
}

/** One pinned nutrient's day total, shown under its parent macro instead of in Micronutrients. */
export function pinnedNutrientTotal(name: string, entries: readonly MealEntry[]): ScaledNutrientFact | null {
  const matching = entries.flatMap(entryScaledNutrientFacts).filter((fact) => equalsIgnoreCase(fact.name, name));
  return summedByName(matching)[0] ?? null;
}

export function sugarTotal(entries: readonly MealEntry[]): ScaledNutrientFact | null {
  return pinnedNutrientTotal('Sugars', entries);
}

export function saturatedFatTotal(entries: readonly MealEntry[]): ScaledNutrientFact | null {
  return pinnedNutrientTotal('Saturated Fat', entries);
}
