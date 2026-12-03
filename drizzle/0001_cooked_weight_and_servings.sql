ALTER TABLE `recipe` ADD `cooked_weight_grams` real CHECK (`cooked_weight_grams` IS NULL OR `cooked_weight_grams` > 0);--> statement-breakpoint
ALTER TABLE `recipe` ADD `servings` real CHECK (`servings` IS NULL OR `servings` > 0);--> statement-breakpoint
ALTER TABLE `meal_entry` ADD `entered_servings` real CHECK (`entered_servings` IS NULL OR (`entered_servings` > 0 AND `recipe_id` IS NOT NULL));
