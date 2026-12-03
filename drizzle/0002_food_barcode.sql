ALTER TABLE `food_item` ADD `barcode` text CHECK (`barcode` IS NULL OR (length(`barcode`) IN (8, 12, 13) AND `barcode` NOT GLOB '*[^0-9]*'));--> statement-breakpoint
CREATE INDEX `food_item_barcode_idx` ON `food_item` (`user_id`,`barcode`);
