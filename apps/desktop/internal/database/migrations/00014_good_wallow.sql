-- Migration 00014 converted from Drizzle migration 0013_good_wallow.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `niche_listings` (
	`niche_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`niche_id`, `listing_id`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_niche_listings_niche` ON `niche_listings` (`niche_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_niche_listings_listing` ON `niche_listings` (`listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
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
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_competitors_product` ON `product_competitors` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_competitors_listing` ON `product_competitors` (`listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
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
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_keywords_product` ON `product_keywords` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_keywords_keyword` ON `product_keywords` (`keyword_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `product_opportunities` (
	`product_id` text NOT NULL,
	`opportunity_id` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`product_id`, `opportunity_id`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_opportunities_product` ON `product_opportunities` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_opportunities_opportunity` ON `product_opportunities` (`opportunity_id`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `products` ADD `status` text DEFAULT 'provisional' NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `products` ADD `decision` text DEFAULT 'undecided' NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `products` ADD `merged_into_id` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `products` ADD `notes` text;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_products_status_decision` ON `products` (`status`,`decision`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_products_merged_into` ON `products` (`merged_into_id`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `profit_scenarios` ADD `product_id` text;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_profit_scenarios_product` ON `profit_scenarios` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_reports` ADD `product_ids_json` text DEFAULT '[]' NOT NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
