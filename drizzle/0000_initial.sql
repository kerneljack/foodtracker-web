CREATE TABLE `food_item` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`carbs_per_100g` real DEFAULT 0 NOT NULL,
	`fat_per_100g` real DEFAULT 0 NOT NULL,
	`protein_per_100g` real DEFAULT 0 NOT NULL,
	`fiber_per_100g` real DEFAULT 0 NOT NULL,
	`is_deleted` integer DEFAULT false NOT NULL,
	`grams_per_cup` real DEFAULT 0 NOT NULL,
	`created_date` integer NOT NULL,
	`updated_date` integer NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "food_item_id_lowercase" CHECK("food_item"."id" = lower("food_item"."id"))
);
--> statement-breakpoint
CREATE TABLE `meal_category` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`is_custom` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_date` integer NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "meal_category_id_lowercase" CHECK("meal_category"."id" = lower("meal_category"."id"))
);
--> statement-breakpoint
CREATE INDEX `meal_category_sort_idx` ON `meal_category` (`user_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `meal_entry` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`date` integer NOT NULL,
	`portion_grams` real DEFAULT 0 NOT NULL,
	`entered_amount` real DEFAULT 0 NOT NULL,
	`entered_unit` text DEFAULT 'g' NOT NULL,
	`notes` text,
	`created_date` integer NOT NULL,
	`updated_date` integer NOT NULL,
	`category_id` text NOT NULL,
	`food_id` text,
	`recipe_id` text,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`,`category_id`) REFERENCES `meal_category`(`user_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`,`food_id`) REFERENCES `food_item`(`user_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`,`recipe_id`) REFERENCES `recipe`(`user_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "meal_entry_id_lowercase" CHECK("meal_entry"."id" = lower("meal_entry"."id")),
	CONSTRAINT "meal_entry_one_target" CHECK(("meal_entry"."food_id" IS NULL) <> ("meal_entry"."recipe_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `meal_entry_date_idx` ON `meal_entry` (`user_id`,`date`);--> statement-breakpoint
CREATE INDEX `meal_entry_category_idx` ON `meal_entry` (`user_id`,`category_id`);--> statement-breakpoint
CREATE INDEX `meal_entry_food_idx` ON `meal_entry` (`user_id`,`food_id`);--> statement-breakpoint
CREATE INDEX `meal_entry_recipe_idx` ON `meal_entry` (`user_id`,`recipe_id`);--> statement-breakpoint
CREATE TABLE `nutrient_fact` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`food_id` text NOT NULL,
	`name` text NOT NULL,
	`value` real DEFAULT 0 NOT NULL,
	`unit` text DEFAULT 'g' NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`,`food_id`) REFERENCES `food_item`(`user_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "nutrient_fact_id_lowercase" CHECK("nutrient_fact"."id" = lower("nutrient_fact"."id"))
);
--> statement-breakpoint
CREATE INDEX `nutrient_fact_food_idx` ON `nutrient_fact` (`user_id`,`food_id`);--> statement-breakpoint
CREATE TABLE `recipe` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`is_deleted` integer DEFAULT false NOT NULL,
	`created_date` integer NOT NULL,
	`updated_date` integer NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "recipe_id_lowercase" CHECK("recipe"."id" = lower("recipe"."id"))
);
--> statement-breakpoint
CREATE TABLE `recipe_ingredient` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`recipe_id` text NOT NULL,
	`food_id` text NOT NULL,
	`portion_grams` real DEFAULT 0 NOT NULL,
	`entered_amount` real DEFAULT 0 NOT NULL,
	`entered_unit` text DEFAULT 'g' NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`,`recipe_id`) REFERENCES `recipe`(`user_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`,`food_id`) REFERENCES `food_item`(`user_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "recipe_ingredient_id_lowercase" CHECK("recipe_ingredient"."id" = lower("recipe_ingredient"."id"))
);
--> statement-breakpoint
CREATE INDEX `recipe_ingredient_recipe_idx` ON `recipe_ingredient` (`user_id`,`recipe_id`);--> statement-breakpoint
CREATE INDEX `recipe_ingredient_food_idx` ON `recipe_ingredient` (`user_id`,`food_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expires_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "users_id_lowercase" CHECK("users"."id" = lower("users"."id")),
	CONSTRAINT "users_username_lowercase" CHECK("users"."username" = lower("users"."username"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);