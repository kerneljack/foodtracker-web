// The import size limits that a real request body can never reach (the 20 MB cap trips first), so
// they are checked directly on the function: they exist as a second, independent bound.
import { describe, expect, it } from 'vitest';
import type { FoodTrackerExportDto } from '../../src/domain/index.ts';
import { checkImportLimits, IMPORT_LIMITS } from '../../src/server/validation/importLimits.ts';
import { RequestError } from '../../src/server/validation/errors.ts';

const base = (): FoodTrackerExportDto => ({ schemaVersion: 1, exportedAt: 0, scope: 'full', mealCategories: [], foodItems: [], recipes: [], mealEntries: [] });
const entry = { id: 'x', date: 0, portionGrams: 1, createdDate: 0, updatedDate: 0, categoryID: 'c' };
const many = <T>(n: number, v: T): T[] => Array.from({ length: n }, () => v);
const refused = (dto: FoodTrackerExportDto) => {
  try {
    checkImportLimits(dto);
  } catch (e) {
    expect(e).toBeInstanceOf(RequestError);
    return (e as RequestError).message;
  }
  return null;
};

describe('checkImportLimits', () => {
  it('accepts a file at every limit and refuses one item over', () => {
    expect(refused({ ...base(), mealEntries: many(IMPORT_LIMITS.entries, entry) })).toBeNull();
    expect(refused({ ...base(), mealEntries: many(IMPORT_LIMITS.entries + 1, entry) })).toMatch(/diary entries/);
    expect(refused({ ...base(), recipes: many(IMPORT_LIMITS.recipes + 1, { id: 'r', name: 'R', isDeleted: false, createdDate: 0, updatedDate: 0, ingredients: [] }) })).toMatch(/recipes/);
  });

  it('bounds ingredients per recipe and in total', () => {
    const ingredient = { id: 'i', foodID: 'f', portionGrams: 1 };
    const recipe = (n: number) => ({ id: 'r', name: 'R', isDeleted: false, createdDate: 0, updatedDate: 0, ingredients: many(n, ingredient) });
    expect(refused({ ...base(), recipes: [recipe(IMPORT_LIMITS.ingredientsPerRecipe + 1)] })).toMatch(/ingredients/);
    const perRecipe = IMPORT_LIMITS.ingredientsPerRecipe;
    const recipes = many(Math.floor(IMPORT_LIMITS.totalIngredients / perRecipe) + 1, recipe(perRecipe));
    expect(refused({ ...base(), recipes })).toMatch(/recipe ingredients/);
  });

  it('bounds nutrient facts in total', () => {
    const fact = { id: 'n', name: 'N', value: 1, unit: 'g' };
    const foodWith = (n: number) => ({ id: 'f', name: 'F', carbsPer100g: 0, fatPer100g: 0, proteinPer100g: 0, fiberPer100g: 0, isDeleted: false, createdDate: 0, updatedDate: 0, nutrientFacts: many(n, fact) });
    const foods = many(Math.floor(IMPORT_LIMITS.totalFacts / IMPORT_LIMITS.factsPerFood) + 1, foodWith(IMPORT_LIMITS.factsPerFood));
    expect(refused({ ...base(), foodItems: foods })).toMatch(/nutrient facts/);
  });

  it('refuses numbers the app\'s own forms would refuse: negative, huge, or beyond the bounds', () => {
    const food = (over: object) => ({ id: 'f', name: 'F', carbsPer100g: 1, fatPer100g: 1, proteinPer100g: 1, fiberPer100g: 1, isDeleted: false, createdDate: 0, updatedDate: 0, nutrientFacts: [], ...over });
    const recipe = (ingredient: object) => ({ id: 'r', name: 'R', isDeleted: false, createdDate: 0, updatedDate: 0, ingredients: [{ id: 'i', foodID: 'f', portionGrams: 1, ...ingredient }] });
    expect(refused({ ...base(), mealEntries: [{ ...entry, portionGrams: -5 }] })).toMatch(/mealEntries\[0\]\.portionGrams is -5/);
    expect(refused({ ...base(), mealEntries: [{ ...entry, portionGrams: 1e300 }] })).toMatch(/out of range/);
    expect(refused({ ...base(), mealEntries: [{ ...entry, enteredAmount: -1 }] })).toMatch(/enteredAmount/);
    expect(refused({ ...base(), foodItems: [food({ carbsPer100g: -1e9 })] })).toMatch(/carbsPer100g/);
    expect(refused({ ...base(), foodItems: [food({ fatPer100g: 100_001 })] })).toMatch(/fatPer100g/);
    expect(refused({ ...base(), foodItems: [food({ gramsPerCup: -2 })] })).toMatch(/gramsPerCup/);
    expect(refused({ ...base(), foodItems: [food({ nutrientFacts: [{ id: 'n', name: 'N', value: 2e9, unit: 'g' }] })] })).toMatch(/nutrientFacts\[0\]\.value/);
    expect(refused({ ...base(), recipes: [recipe({ portionGrams: -1 })] })).toMatch(/ingredients\[0\]\.portionGrams/);
    // the edges are accepted: zero (a native app may have saved one) and exactly the bound
    expect(refused({ ...base(), mealEntries: [{ ...entry, portionGrams: 0 }, { ...entry, portionGrams: 1_000_000 }], foodItems: [food({ carbsPer100g: 100_000, gramsPerCup: null })] })).toBeNull();
  });
});
