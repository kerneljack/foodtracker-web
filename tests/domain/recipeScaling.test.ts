// Ported from android/.../domain/RecipeScalingTest.kt (all 5 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import {
  recipeCookedWeightGrams,
  recipeNeedsCookedWeight,
  recipeNutrients,
  recipeServingGrams,
  recipeScaledNutrientFacts,
  recipeTotalNutrients,
  recipeIngredientsWeightGrams,
  ZERO_NUTRIENTS,
} from '../../src/domain/index.ts';
import { assertNear, makeFact, makeFood, makeIngredient, makeRecipe } from './helpers.ts';

const food = (name: string, carbs: number, fat: number, protein: number, fiber: number) =>
  makeFood({ name, carbsPer100g: carbs, fatPer100g: fat, proteinPer100g: protein, fiberPer100g: fiber });

describe('Recipe scaling', () => {
  it('totalWeightGrams sums every ingredient portion', () => {
    const oats = makeIngredient(food('Oats', 66, 7, 17, 10), 100);
    const milk = makeIngredient(food('Milk', 5, 3, 3, 0), 200);
    assertNear(recipeIngredientsWeightGrams(makeRecipe([oats, milk])), 300);
  });

  it('totalNutrients is the sum of ingredient nutrients', () => {
    const oats = makeIngredient(food('Oats', 66, 7, 17, 10), 100); // full per-100g values
    const milk = makeIngredient(food('Milk', 5, 3, 3, 0), 100);
    const totals = recipeTotalNutrients(makeRecipe([oats, milk]));
    assertNear(totals.carbs, 71);
    assertNear(totals.fat, 10);
    assertNear(totals.protein, 20);
    assertNear(totals.fiber, 10);
  });

  it('nutrients(grams) scales relative to the ingredients\' weight while no cooked weight is set (the legacy case), not a fixed 100g', () => {
    const oats = makeIngredient(food('Oats', 66, 7, 17, 10), 100);
    const milk = makeIngredient(food('Milk', 5, 3, 3, 0), 200);
    const recipe = makeRecipe([oats, milk]); // total weight 300g
    const eatenHalf = recipeNutrients(recipe, 150);
    const fullTotals = recipeTotalNutrients(recipe);
    assertNear(eatenHalf.carbs, fullTotals.carbs / 2);
    assertNear(eatenHalf.fat, fullTotals.fat / 2);
  });

  it('empty recipe returns ZERO, not NaN, for nutrients', () => {
    expect(recipeNutrients(makeRecipe([]), 100)).toEqual(ZERO_NUTRIENTS);
  });

  it('empty recipe returns empty list, not a crash, for scaledNutrientFacts', () => {
    expect(recipeScaledNutrientFacts(makeRecipe([]), 100)).toEqual([]);
  });

  // ---- Web-specific additions ----

  it('a recipe whose ingredients all weigh 0g behaves like an empty one (no divide-by-zero)', () => {
    const recipe = makeRecipe([makeIngredient(food('Air', 1, 1, 1, 1), 0)]);
    expect(recipeNutrients(recipe, 50)).toEqual(ZERO_NUTRIENTS);
    expect(recipeScaledNutrientFacts(recipe, 50)).toEqual([]);
  });

  it('eating the whole recipe returns its as-made totals', () => {
    const recipe = makeRecipe([
      makeIngredient(food('Oats', 66, 7, 17, 10), 100),
      makeIngredient(food('Milk', 5, 3, 3, 0), 200),
    ]);
    const whole = recipeNutrients(recipe, recipeIngredientsWeightGrams(recipe));
    const totals = recipeTotalNutrients(recipe);
    assertNear(whole.carbs, totals.carbs);
    assertNear(whole.protein, totals.protein);
  });

  it('does not reorder the stored ingredient list', () => {
    const zebra = makeIngredient(food('Zebra', 1, 1, 1, 1), 10);
    const apple = makeIngredient(food('apple', 1, 1, 1, 1), 10);
    const recipe = makeRecipe([zebra, apple]);
    recipeTotalNutrients(recipe);
    recipeScaledNutrientFacts(recipe, 10);
    expect(recipe.ingredients.map((i) => i.food.name)).toEqual(['Zebra', 'apple']);
  });

  it('ingredient order does not change the result, and first-seen display casing follows food-name order', () => {
    const a = makeIngredient(makeFood({ name: 'Apple', nutrientFacts: [makeFact('sodium', 1, 'mg')] }), 100);
    const b = makeIngredient(makeFood({ name: 'banana', nutrientFacts: [makeFact('Sodium', 1, 'mg')] }), 100);
    const forward = recipeScaledNutrientFacts(makeRecipe([a, b]), 200);
    const backward = recipeScaledNutrientFacts(makeRecipe([b, a]), 200);
    expect(forward).toEqual(backward);
    expect(forward[0]!.name).toBe('sodium'); // Apple sorts before banana, so its casing wins
  });
});

describe('Recipe cooked weight and servings (2026-10-28)', () => {
  // 1000 g of ingredients that cook down to 1400 g (water taken up): eating 140 g is 10% of the dish, not 14%.
  const dish = () => makeRecipe([makeIngredient(food('Rice', 80, 1, 7, 2), 400), makeIngredient(food('Beans', 20, 1, 20, 8), 600)], { cookedWeightGrams: 1400 });

  it('divides a portion by the COOKED weight: 140 g of a 1400 g dish is a tenth of its totals', () => {
    const recipe = dish();
    const totals = recipeTotalNutrients(recipe);
    const eaten = recipeNutrients(recipe, 140);
    assertNear(eaten.carbs, totals.carbs / 10);
    assertNear(eaten.fat, totals.fat / 10);
    assertNear(eaten.protein, totals.protein / 10);
    assertNear(eaten.fiber, totals.fiber / 10);
  });

  it('leaves the as-made totals alone: only the divisor changes, never what the ingredients add up to', () => {
    const cooked = dish();
    const legacy = { ...cooked, cookedWeightGrams: null };
    expect(recipeTotalNutrients(cooked)).toEqual(recipeTotalNutrients(legacy));
    assertNear(recipeIngredientsWeightGrams(cooked), 1000);
  });

  it('eating the whole cooked dish returns the as-made totals, however much it weighs', () => {
    const recipe = dish();
    const whole = recipeNutrients(recipe, 1400);
    const totals = recipeTotalNutrients(recipe);
    assertNear(whole.carbs, totals.carbs);
    assertNear(whole.protein, totals.protein);
  });

  it('a recipe with no cooked weight scales by its ingredients exactly as before (so existing entries do not change), and says it needs one', () => {
    const legacy = { ...dish(), cookedWeightGrams: null };
    expect(recipeNeedsCookedWeight(legacy)).toBe(true);
    assertNear(recipeCookedWeightGrams(legacy), 1000);
    assertNear(recipeNutrients(legacy, 100).carbs, recipeTotalNutrients(legacy).carbs / 10);
    expect(recipeNeedsCookedWeight(dish())).toBe(false);
    assertNear(recipeCookedWeightGrams(dish()), 1400);
  });

  it('scales the nutrient facts by the cooked weight too (the micronutrient lines follow the same rule)', () => {
    const calcium = makeFood({ name: 'Calcium food', carbsPer100g: 0, fatPer100g: 0, proteinPer100g: 0, fiberPer100g: 0, nutrientFacts: [makeFact('Calcium', 100, 'mg')] });
    const recipe = makeRecipe([makeIngredient(calcium, 1000)], { cookedWeightGrams: 2000 }); // 1000 mg in the dish, in 2000 g
    const facts = recipeScaledNutrientFacts(recipe, 200); // a tenth of it
    expect(facts).toHaveLength(1);
    assertNear(facts[0]!.value, 100);
    expect(facts[0]!.unit).toBe('mg');
  });

  it('one serving weighs the cooked weight divided by the servings; no servings (or no cooked weight) means no serving weight', () => {
    assertNear(recipeServingGrams({ ...dish(), servings: 5 }) ?? -1, 280);
    expect(recipeServingGrams(dish())).toBeNull();
    expect(recipeServingGrams({ ...dish(), cookedWeightGrams: null, servings: 5 })).toBeNull();
    assertNear(recipeServingGrams({ ...dish(), servings: 2.5 }) ?? -1, 560);
  });

  it('a serving is a fifth of a five-serving dish', () => {
    const recipe = { ...dish(), servings: 5 };
    const serving = recipeNutrients(recipe, recipeServingGrams(recipe) ?? 0);
    assertNear(serving.carbs, recipeTotalNutrients(recipe).carbs / 5);
  });
});
