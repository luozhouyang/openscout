-- Migration 00013 converted from Drizzle migration 0012_rare_korath.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `social_authors` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`external_id` text NOT NULL,
	`handle` text,
	`display_name` text,
	`avatar_url` text,
	`bio` text,
	`profile_url` text,
	`follower_count` integer,
	`following_count` integer,
	`post_count` integer,
	`is_verified` integer,
	`joined_at` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_social_authors_platform_external` ON `social_authors` (`platform`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_authors_handle` ON `social_authors` (`platform`,`handle`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_authors_last_seen` ON `social_authors` (`last_seen_at`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `logo_url` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `banner_url` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `description` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `announcement` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `location` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `currency` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `sales_count` integer;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `review_count` integer;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `rating` real;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `follower_count` integer;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `listing_count` integer;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `joined_year` integer;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `sellers` ADD `profile_updated_at` text;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_sellers_profile_updated` ON `sellers` (`profile_updated_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
