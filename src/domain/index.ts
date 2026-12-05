// Pure domain module. Must stay free of Node and DOM APIs: tsconfig.domain.json has `types: []`
// and no DOM lib, so the compiler enforces it. Shared by the server and the client.
export * from './diaryAggregation.ts';
export * from './isoDate.ts';
export * from './lookup/index.ts';
export * from './macroFormatter.ts';
export * from './model/foodItem.ts';
export * from './model/mealCategory.ts';
export * from './model/mealEntry.ts';
export * from './model/nutrientFact.ts';
export * from './model/recipe.ts';
export * from './model/recipeIngredient.ts';
export * from './nutrientValues.ts';
export * from './ocr/index.ts';
export * from './portionUnit.ts';
export * from './strings.ts';
export * from './transfer/index.ts';
export * from './uuid.ts';
