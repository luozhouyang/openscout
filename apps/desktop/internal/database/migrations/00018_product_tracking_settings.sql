-- Migration 00018 converted from Drizzle migration 0017_product_tracking_settings.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `product_tracking_settings` (
	`product_id` text PRIMARY KEY NOT NULL,
	`cadence` text DEFAULT 'manual' NOT NULL,
	`primary_listing_id` text,
	`started_at` text,
	`last_refresh_at` text,
	`next_refresh_at` text,
	`last_refresh_status` text,
	`last_refresh_error` text,
	`last_refresh_task_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_tracking_next_refresh` ON `product_tracking_settings` (`next_refresh_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
