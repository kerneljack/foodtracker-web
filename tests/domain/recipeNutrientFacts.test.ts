// Ported from android/.../domain/RecipeNutrientFactsTest.kt (the 1 case, with its exact numbers).
// The two-pass summedByName() in Recipe.scaledNutrientFacts: a recipe whose as-made total is
// gram-scale but whose eaten portion is trace must re-pick its display unit after scaling.
import { describe, expect, it } from 'vitest';
import { recipeScaledNutrientFacts } from '../../src/domain/index.ts';
import { assertNear, makeFact, makeFood, makeIngredient, makeRecipe } from './helpers.ts';

describe('Recipe nutrient facts', () => {
  it('a trace-amount eaten portion re-picks its display unit after scaling', () => {
    // A food with 100mg of Vitamin C per 100g.
    const fruit = makeFood({
      name: 'Fruit',
      carbsPer100g: 10,
      fatPer100g: 0,
      proteinPer100g: 0,
      fiberPer100g: 0,
      nutrientFacts: [makeFact('Vitamin C', 100, 'mg')],
    });
    // A large recipe (2000g total), so the "as made" total is grams-scale, but eating a tiny 1g
    // portion should be much smaller.
    const recipe = makeRecipe([makeIngredient(fruit, 2000)], { name: 'Big Batch' });

    // "As made" vitamin C total: 2000g * (100mg/100g) = 2000mg = 2g -> displays as "g".
    const asMade = recipeScaledNutrientFacts(recipe, 2000);
    expect(asMade.find((f) => f.name === 'Vitamin C')!.unit).toBe('g');

    // Eating 1g of the 2000g recipe: 2g * (1/2000) = 0.001g = 1mg, which is >= 0.001g so it
    // displays as mg, not rounded down to "0.000 g".
    const tiny = recipeScaledNutrientFacts(recipe, 1).find((f) => f.name === 'Vitamin C')!;
    expect(tiny.value).not.toBe(0);
    expect(tiny.unit).toBe('mg');
    assertNear(tiny.value, 1, 0.01);
  });

  // Web-specific addition: the case the second pass exists for, taken one step further so the
  // unit has to drop all the way to micrograms.
  it('a much smaller portion drops all the way to micrograms', () => {
    const fruit = makeFood({ name: 'Fruit', nutrientFacts: [makeFact('Vitamin C', 100, 'mg')] });
    const recipe = makeRecipe([makeIngredient(fruit, 2000)]);
    const tiny = recipeScaledNutrientFacts(recipe, 0.1).find((f) => f.name === 'Vitamin C')!;
    expect(tiny.unit).toBe('\u00B5g'); // 2g * (0.1/2000) = 0.0001g = 100µg
    assertNear(tiny.value, 100, 0.01);
  });
});
