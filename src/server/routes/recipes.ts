// Recipes. Port of RecipeRepository / RecipeEditorViewModel rules. "Delete" is archive.
import type { Hono } from 'hono';
import {
  calories,
  lowerKey,
  recipeCookedWeightGrams,
  recipeIngredientsWeightGrams,
  recipeNeedsCookedWeight,
  recipeScaledNutrientFacts,
  recipeServingGrams,
  recipeTotalNutrients,
  type Recipe,
} from '../../domain/index.ts';
import type { AppEnv } from '../app.ts';
import type { DataAccess } from '../data/index.ts';
import { RequestError, badRequest } from '../validation/errors.ts';
import { recipeInput } from '../validation/inputs.ts';
import { LIMITS } from '../validation/primitives.ts';
import { jsonBody, notFound, pathId, userIdOf } from './support.ts';

/**
 * The recipe plus what the editor shows: the weight of its raw ingredients, whether it still needs a cooked weight (it cannot be logged
 * until it has one), one serving's weight, and its "as made" totals (macros, calories, nutrients), which do not depend on the weight.
 */
function recipeView(recipe: Recipe) {
  const totals = recipeTotalNutrients(recipe);
  return {
    ...recipe,
    ingredientsWeightGrams: recipeIngredientsWeightGrams(recipe),
    needsCookedWeight: recipeNeedsCookedWeight(recipe),
    servingGrams: recipeServingGrams(recipe),
    totalNutrients: { ...totals, calories: calories(totals) },
    totalNutrientFacts: recipeScaledNutrientFacts(recipe, recipeCookedWeightGrams(recipe)),
  };
}

export function registerRecipeRoutes(app: Hono<AppEnv>, data: DataAccess): void {
  app.get('/api/recipes', (c) => {
    const q = c.req.query('q');
    if (q !== undefined && q.length > LIMITS.query) throw badRequest('The search is too long.');
    const needle = q === undefined ? '' : lowerKey(q.trim());
    const recipes = data.recipes.listActive(userIdOf(c)).filter((r) => lowerKey(r.name).includes(needle));
    return c.json({ recipes: recipes.map(recipeView) });
  });

  app.get('/api/recipes/:id', (c) => {
    const recipe = data.recipes.get(userIdOf(c), pathId(c));
    if (!recipe) throw notFound('That recipe');
    return c.json(recipeView(recipe));
  });

  // Every ingredient's food must be one of this user's foods; another user's id is "invalid reference".
  app.post('/api/recipes', async (c) => {
    const userId = userIdOf(c);
    const input = recipeInput(await jsonBody(c));
    if (data.recipes.isNameTaken(userId, input.name)) throw new RequestError(409, 'A recipe with this name already exists.');
    return c.json(recipeView(data.recipes.create(userId, input)), 201);
  });

  // Replaces the name, the cooked weight, the servings and ALL ingredients, like the editor's save.
  app.put('/api/recipes/:id', async (c) => {
    const userId = userIdOf(c);
    const id = pathId(c);
    const input = recipeInput(await jsonBody(c));
    if (!data.recipes.get(userId, id)) throw notFound('That recipe');
    if (data.recipes.isNameTaken(userId, input.name, id)) throw new RequestError(409, 'A recipe with this name already exists.');
    const updated = data.recipes.update(userId, id, input);
    if (!updated) throw notFound('That recipe');
    return c.json(recipeView(updated));
  });

  app.post('/api/recipes/:id/archive', (c) => {
    if (!data.recipes.archive(userIdOf(c), pathId(c))) throw notFound('That recipe');
    return c.body(null, 204);
  });
}
