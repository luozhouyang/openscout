-- Migration 00021 converted from Drizzle migration 0020_flippant_microbe.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `keyword_metric_estimates` (
	`id` text PRIMARY KEY NOT NULL,
	`keyword_id` text NOT NULL,
	`platform_id` text,
	`market_id` text,
	`metric` text NOT NULL,
	`value` real NOT NULL,
	`unit` text,
	`period_start` text,
	`period_end` text,
	`observed_at` text,
	`source_id` text NOT NULL,
	`method` text NOT NULL,
	`confidence` real,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_metric_estimates_keyword_metric_period` ON `keyword_metric_estimates` (`keyword_id`,`metric`,`period_start`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_metric_estimates_source` ON `keyword_metric_estimates` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `keyword_serp_results` (
	`id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`position` integer NOT NULL,
	`page` integer,
	`result_type` text DEFAULT 'unknown' NOT NULL,
	`listing_id` text,
	`platform` text NOT NULL,
	`listing_external_id` text NOT NULL,
	`title` text,
	`url` text,
	`price` real,
	`currency` text,
	`rating` real,
	`review_count` integer,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_serp_results_snapshot_position` ON `keyword_serp_results` (`snapshot_id`,`position`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_serp_results_listing` ON `keyword_serp_results` (`listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_serp_results_platform_external` ON `keyword_serp_results` (`platform`,`listing_external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `keyword_serp_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`keyword_id` text NOT NULL,
	`platform_id` text NOT NULL,
	`market_id` text,
	`query_text` text NOT NULL,
	`observed_at` text NOT NULL,
	`source_task_id` text,
	`page_index` integer,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_serp_snapshots_keyword_platform_time` ON `keyword_serp_snapshots` (`keyword_id`,`platform_id`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_serp_snapshots_task` ON `keyword_serp_snapshots` (`source_task_id`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `product_keywords` ADD `source_kind` text DEFAULT 'search_query' NOT NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
