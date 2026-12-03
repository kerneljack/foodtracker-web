// SQLite schema (docs/adr/0009). Mirrors the six Room entities of android/.../data/local/entity/
// plus `users` and `sessions`. Migrations are hand-written SQL in drizzle/ (see tests/api/migrations-match-schema.test.ts).
//
// Conventions:
//  - Every user-owned table is keyed by (user_id, id) and every foreign key between them is
//    COMPOSITE (user_id, x_id). Imported UUIDs are preserved exactly (ADR 0003/0007), so two users
//    can legitimately hold rows with the same id; and a row can never reference another user's row.
//  - ids are lowercase UUID text (CHECK id = lower(id)): the domain compares them with ===.
//  - dates are INTEGER epoch milliseconds (a private storage detail; the wire format is ISO text).
//  - booleans are INTEGER 0/1. gramsPerCup / enteredAmount use 0 as the "unset" sentinel (ADR 0004).
//  - Every table's user_id cascades from users, so removing a user removes all of their data in one statement.
//  - Delete rules follow Room's, with one forced deviation: entry -> food/recipe is NO ACTION, not
//    SET NULL, because SQLite's SET NULL on a composite key would null user_id too. Foods and
//    recipes are only ever soft-deleted, so nothing relies on SET NULL; a hard delete of a
//    referenced food is simply rejected by the database.
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    // Stored lowercase; the unique constraint is therefore effectively case-insensitive.
    username: text('username').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    check('users_id_lowercase', sql`${t.id} = lower(${t.id})`),
    check('users_username_lowercase', sql`${t.username} = lower(${t.username})`),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    // SHA-256 of the random session token; the token itself is never stored.
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)],
);

export const mealCategory = sqliteTable(
  'meal_category',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    name: text('name').notNull(),
    isCustom: integer('is_custom', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdDate: integer('created_date').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('meal_category_id_lowercase', sql`${t.id} = lower(${t.id})`),
    index('meal_category_sort_idx').on(t.userId, t.sortOrder),
  ],
);

export const foodItem = sqliteTable(
  'food_item',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    name: text('name').notNull(),
    carbsPer100g: real('carbs_per_100g').notNull().default(0),
    fatPer100g: real('fat_per_100g').notNull().default(0),
    proteinPer100g: real('protein_per_100g').notNull().default(0),
    fiberPer100g: real('fiber_per_100g').notNull().default(0),
    isDeleted: integer('is_deleted', { mode: 'boolean' }).notNull().default(false),
    gramsPerCup: real('grams_per_cup').notNull().default(0),
    createdDate: integer('created_date').notNull(),
    updatedDate: integer('updated_date').notNull(),
    // The retail barcode (EAN-13 / EAN-8 / UPC-A digits) of a food that was added from a barcode lookup; NULL for any other food. Only a record of
    // where the food came from and a way to notice a duplicate: the values are the person's own and stay editable.
    barcode: text('barcode'),
    // The person's own memo for the food (e.g. "tin of beans, drained"), and its typical weights as JSON text: [{"label":"1 sausage","grams":45}, ...].
    // Shown when logging the food in the Diary. Validated on every write (validation/inputs.ts), so the CHECK only guards against broken JSON.
    note: text('note'),
    portions: text('portions'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('food_item_id_lowercase', sql`${t.id} = lower(${t.id})`),
    check('food_item_barcode_digits', sql`${t.barcode} IS NULL OR (length(${t.barcode}) IN (8, 12, 13) AND ${t.barcode} NOT GLOB '*[^0-9]*')`),
    check('food_item_portions_json', sql`${t.portions} IS NULL OR json_valid(${t.portions})`),
    index('food_item_barcode_idx').on(t.userId, t.barcode),
  ],
);

export const nutrientFact = sqliteTable(
  'nutrient_fact',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    foodId: text('food_id').notNull(),
    name: text('name').notNull(),
    value: real('value').notNull().default(0),
    unit: text('unit').notNull().default('g'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('nutrient_fact_id_lowercase', sql`${t.id} = lower(${t.id})`),
    foreignKey({ columns: [t.userId, t.foodId], foreignColumns: [foodItem.userId, foodItem.id] }).onDelete('cascade'),
    index('nutrient_fact_food_idx').on(t.userId, t.foodId),
  ],
);

export const recipe = sqliteTable(
  'recipe',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    name: text('name').notNull(),
    isDeleted: integer('is_deleted', { mode: 'boolean' }).notNull().default(false),
    createdDate: integer('created_date').notNull(),
    updatedDate: integer('updated_date').notNull(),
    // The weight of the finished dish, which is what a portion is a share of (the raw ingredients weigh less or more than the cooked dish).
    // NULL = a recipe from before this existed or from an imported file: it cannot be logged until one is set (docs/adr/0009 amendment).
    cookedWeightGrams: real('cooked_weight_grams'),
    // How many equal servings the dish makes; optional. A serving weighs cookedWeightGrams / servings.
    servings: real('servings'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('recipe_id_lowercase', sql`${t.id} = lower(${t.id})`),
    check('recipe_cooked_weight_positive', sql`${t.cookedWeightGrams} IS NULL OR ${t.cookedWeightGrams} > 0`),
    check('recipe_servings_positive', sql`${t.servings} IS NULL OR ${t.servings} > 0`),
  ],
);

export const recipeIngredient = sqliteTable(
  'recipe_ingredient',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    recipeId: text('recipe_id').notNull(),
    foodId: text('food_id').notNull(),
    portionGrams: real('portion_grams').notNull().default(0),
    enteredAmount: real('entered_amount').notNull().default(0),
    enteredUnit: text('entered_unit').notNull().default('g'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('recipe_ingredient_id_lowercase', sql`${t.id} = lower(${t.id})`),
    foreignKey({ columns: [t.userId, t.recipeId], foreignColumns: [recipe.userId, recipe.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.userId, t.foodId], foreignColumns: [foodItem.userId, foodItem.id] }).onDelete('cascade'),
    index('recipe_ingredient_recipe_idx').on(t.userId, t.recipeId),
    index('recipe_ingredient_food_idx').on(t.userId, t.foodId),
  ],
);

export const mealEntry = sqliteTable(
  'meal_entry',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    date: integer('date').notNull(),
    portionGrams: real('portion_grams').notNull().default(0),
    enteredAmount: real('entered_amount').notNull().default(0),
    enteredUnit: text('entered_unit').notNull().default('g'),
    notes: text('notes'),
    createdDate: integer('created_date').notNull(),
    updatedDate: integer('updated_date').notNull(),
    categoryId: text('category_id').notNull(),
    foodId: text('food_id'),
    recipeId: text('recipe_id'),
    // The number of servings the person typed (recipe entries only), so the Diary can show "1.5 servings" as well as the grams.
    // portionGrams stays the canonical amount every calculation reads; this is for display and editing.
    enteredServings: real('entered_servings'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check('meal_entry_id_lowercase', sql`${t.id} = lower(${t.id})`),
    // Exactly one of food / recipe (Android enforces this only in code).
    check('meal_entry_one_target', sql`(${t.foodId} IS NULL) <> (${t.recipeId} IS NULL)`),
    check('meal_entry_servings_valid', sql`${t.enteredServings} IS NULL OR (${t.enteredServings} > 0 AND ${t.recipeId} IS NOT NULL)`),
    foreignKey({ columns: [t.userId, t.categoryId], foreignColumns: [mealCategory.userId, mealCategory.id] }),
    foreignKey({ columns: [t.userId, t.foodId], foreignColumns: [foodItem.userId, foodItem.id] }),
    foreignKey({ columns: [t.userId, t.recipeId], foreignColumns: [recipe.userId, recipe.id] }),
    index('meal_entry_date_idx').on(t.userId, t.date),
    index('meal_entry_category_idx').on(t.userId, t.categoryId),
    index('meal_entry_food_idx').on(t.userId, t.foodId),
    index('meal_entry_recipe_idx').on(t.userId, t.recipeId),
  ],
);
