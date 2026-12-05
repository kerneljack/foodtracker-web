// Shared builders and guards for the domain tests (ported from the Android suite's private helpers).
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import type {
  FoodItem,
  MealCategory,
  MealEntry,
  NutrientFact,
  Recipe,
  RecipeIngredient,
} from '../../src/domain/index.ts';

/** Kotlin's `assertEquals(expected, actual, delta)`: passes when |actual - expected| <= delta. */
export function assertNear(actual: number, expected: number, delta = 0.0001): void {
  expect(Math.abs(actual - expected), `expected ${actual} to be within ${delta} of ${expected}`).toBeLessThanOrEqual(delta);
}

export function makeFact(name: string, value: number, unit: string): NutrientFact {
  return { id: randomUUID(), name, value, unit };
}

export function makeFood(overrides: Partial<FoodItem> = {}): FoodItem {
  return {
    id: randomUUID(),
    name: 'Food',
    carbsPer100g: 10,
    fatPer100g: 5,
    proteinPer100g: 8,
    fiberPer100g: 2,
    isDeleted: false,
    gramsPerCup: 0,
    createdDate: 0,
    updatedDate: 0,
    nutrientFacts: [],
    barcode: null,
    note: null,
    portions: [],
    ...overrides,
  };
}

export function makeIngredient(food: FoodItem, grams: number): RecipeIngredient {
  return { id: randomUUID(), food, portionGrams: grams, enteredAmount: grams, enteredUnit: 'g' };
}

export function makeRecipe(ingredients: RecipeIngredient[], overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: randomUUID(),
    name: 'Test Recipe',
    isDeleted: false,
    createdDate: 0,
    updatedDate: 0,
    ingredients,
    // null = a recipe with no cooked weight (the legacy case, scaled by its ingredients' weight): the tests that are about a cooked weight set one
    cookedWeightGrams: null,
    servings: null,
    ...overrides,
  };
}

export function makeCategory(name: string, sortOrder: number): MealCategory {
  return { id: randomUUID(), name, isCustom: false, sortOrder, createdDate: 0 };
}

export function makeEntry(category: MealCategory, food: FoodItem, grams = 100): MealEntry {
  return {
    id: randomUUID(),
    date: 0,
    portionGrams: grams,
    enteredAmount: grams,
    enteredUnit: 'g',
    enteredServings: null,
    notes: null,
    createdDate: 0,
    updatedDate: 0,
    category,
    food,
    recipe: null,
  };
}

/**
 * The JS analogue of Android's "run under Locale.GERMANY / th-TH". The runtime's default locale
 * can't be swapped mid-process, so instead every locale-sensitive API throws for the duration of
 * `fn` — proving the code under test never reaches for one (and so can't produce "1,5" or a
 * Buddhist-era year on a device whose locale would).
 */
export function withLocaleApisForbidden<T>(fn: () => T): T {
  const boom = (api: string) => () => {
    throw new Error(`locale-sensitive API used: ${api}`);
  };
  const spies = [
    vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(boom('Number#toLocaleString')),
    vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(boom('Date#toLocaleString')),
    vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(boom('Date#toLocaleDateString')),
    vi.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(boom('Date#toLocaleTimeString')),
    vi.spyOn(String.prototype, 'localeCompare').mockImplementation(boom('String#localeCompare')),
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(boom('String#toLocaleLowerCase')),
    vi.spyOn(String.prototype, 'toLocaleUpperCase').mockImplementation(boom('String#toLocaleUpperCase')),
    vi.spyOn(Intl, 'NumberFormat').mockImplementation(boom('Intl.NumberFormat') as never),
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(boom('Intl.DateTimeFormat') as never),
    vi.spyOn(Intl, 'Collator').mockImplementation(boom('Intl.Collator') as never),
  ];
  try {
    return fn();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/**
 * Runs `fn` with the process timezone switched (Node re-reads `process.env.TZ` at runtime), after
 * checking the switch really took effect — a silent no-op would make the test meaningless.
 */
export function withTimezone<T>(tz: string, expectedOffsetMinutes: number, fn: () => T): T {
  const original = process.env['TZ'];
  process.env['TZ'] = tz;
  try {
    // Offset is minutes *behind* UTC, so UTC+5:30 is -330.
    expect(new Date(Date.UTC(2026, 7, 23, 14, 30)).getTimezoneOffset(), `TZ=${tz} did not take effect`).toBe(
      expectedOffsetMinutes,
    );
    return fn();
  } finally {
    if (original === undefined) delete process.env['TZ'];
    else process.env['TZ'] = original;
  }
}
