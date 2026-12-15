ALTER TABLE `platform_listings` ADD `market_id` text;--> statement-breakpoint
CREATE INDEX `idx_platform_listings_market` ON `platform_listings` (`market_id`);
