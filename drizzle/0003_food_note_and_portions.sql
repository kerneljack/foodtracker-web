ALTER TABLE `food_item` ADD `note` text;--> statement-breakpoint
ALTER TABLE `food_item` ADD `portions` text CHECK (`portions` IS NULL OR json_valid(`portions`));
