CREATE TABLE `niche_listings` (
	`niche_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`niche_id`, `listing_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_niche_listings_niche` ON `niche_listings` (`niche_id`);--> statement-breakpoint
CREATE INDEX `idx_niche_listings_listing` ON `niche_listings` (`listing_id`);--> statement-breakpoint
CREATE TABLE `product_competitors` (
	`product_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`origin` text NOT NULL,
	`status` text DEFAULT 'proposed' NOT NULL,
	`confidence` real,
	`created_at` text NOT NULL,
	`confirmed_at` text,
	PRIMARY KEY(`product_id`, `listing_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_product_competitors_product` ON `product_competitors` (`product_id`);--> statement-breakpoint
CREATE INDEX `idx_product_competitors_listing` ON `product_competitors` (`listing_id`);--> statement-breakpoint
CREATE TABLE `product_keywords` (
	`product_id` text NOT NULL,
	`keyword_id` text NOT NULL,
	`origin` text NOT NULL,
	`status` text DEFAULT 'proposed' NOT NULL,
	`confidence` real,
	`created_at` text NOT NULL,
	`confirmed_at` text,
	PRIMARY KEY(`product_id`, `keyword_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_product_keywords_product` ON `product_keywords` (`product_id`);--> statement-breakpoint
CREATE INDEX `idx_product_keywords_keyword` ON `product_keywords` (`keyword_id`);--> statement-breakpoint
CREATE TABLE `product_opportunities` (
	`product_id` text NOT NULL,
	`opportunity_id` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`product_id`, `opportunity_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_product_opportunities_product` ON `product_opportunities` (`product_id`);--> statement-breakpoint
CREATE INDEX `idx_product_opportunities_opportunity` ON `product_opportunities` (`opportunity_id`);--> statement-breakpoint
ALTER TABLE `products` ADD `status` text DEFAULT 'provisional' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `decision` text DEFAULT 'undecided' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `merged_into_id` text;--> statement-breakpoint
ALTER TABLE `products` ADD `notes` text;--> statement-breakpoint
CREATE INDEX `idx_products_status_decision` ON `products` (`status`,`decision`);--> statement-breakpoint
CREATE INDEX `idx_products_merged_into` ON `products` (`merged_into_id`);--> statement-breakpoint
ALTER TABLE `profit_scenarios` ADD `product_id` text;--> statement-breakpoint
CREATE INDEX `idx_profit_scenarios_product` ON `profit_scenarios` (`product_id`);--> statement-breakpoint
ALTER TABLE `research_reports` ADD `product_ids_json` text DEFAULT '[]' NOT NULL;