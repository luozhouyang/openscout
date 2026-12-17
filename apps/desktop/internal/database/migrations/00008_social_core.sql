-- Migration 00008 converted from Drizzle migration 0007_social_core.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `social_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`platform` text NOT NULL,
	`external_id` text NOT NULL,
	`parent_id` text,
	`author_external_id` text,
	`author_handle` text,
	`author_display_name` text,
	`text` text,
	`language` text,
	`like_count` integer,
	`reply_count` integer,
	`published_at` text,
	`collected_at` text NOT NULL,
	`source_run_id` text,
	`evidence_id` text,
	`deleted_at` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_social_comments_platform_external` ON `social_comments` (`platform`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_comments_post` ON `social_comments` (`post_id`,`published_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_comments_author` ON `social_comments` (`author_external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_ingest_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`access_method` text NOT NULL,
	`provider` text NOT NULL,
	`source_id` text,
	`query` text,
	`platforms_json` text DEFAULT '[]' NOT NULL,
	`window_from` text,
	`window_to` text,
	`status` text NOT NULL,
	`file_path` text,
	`file_hash` text,
	`record_count` integer DEFAULT 0 NOT NULL,
	`imported_count` integer DEFAULT 0 NOT NULL,
	`updated_count` integer DEFAULT 0 NOT NULL,
	`skipped_count` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`cost_json` text DEFAULT '{}' NOT NULL,
	`warnings_json` text DEFAULT '[]' NOT NULL,
	`errors_json` text DEFAULT '[]' NOT NULL,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_ingest_runs_status` ON `social_ingest_runs` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_ingest_runs_created` ON `social_ingest_runs` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_ingest_runs_provider` ON `social_ingest_runs` (`provider`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_ingest_runs_source` ON `social_ingest_runs` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_post_listings` (
	`post_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`mention_type` text NOT NULL,
	`method` text NOT NULL,
	`confidence` real NOT NULL,
	`evidence_id` text,
	`reviewed_at` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`post_id`, `listing_id`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_post_listings_listing` ON `social_post_listings` (`listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_post_metrics` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`observed_at` text NOT NULL,
	`collected_at` text NOT NULL,
	`view_count` integer,
	`like_count` integer,
	`comment_count` integer,
	`share_count` integer,
	`save_count` integer,
	`repost_count` integer,
	`quote_count` integer,
	`score` integer,
	`upvote_ratio` real,
	`source_run_id` text NOT NULL,
	`evidence_id` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_social_post_metrics_post_observed` ON `social_post_metrics` (`post_id`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_post_metrics_observed` ON `social_post_metrics` (`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`external_id` text NOT NULL,
	`kind` text NOT NULL,
	`url` text NOT NULL,
	`title` text,
	`text` text,
	`language` text,
	`author_external_id` text,
	`author_handle` text,
	`author_display_name` text,
	`author_follower_count` integer,
	`last_ingest_run_id` text,
	`published_at` text,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`content_hash` text,
	`auth_state` text,
	`attributes_json` text DEFAULT '{}' NOT NULL,
	`quality_flags_json` text DEFAULT '[]' NOT NULL,
	`evidence_id` text,
	`deleted_at` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_social_posts_platform_external` ON `social_posts` (`platform`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_posts_platform_published` ON `social_posts` (`platform`,`published_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_posts_author` ON `social_posts` (`author_external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_posts_last_seen` ON `social_posts` (`last_seen_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_posts_last_ingest_run` ON `social_posts` (`last_ingest_run_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_signals` (
	`id` text PRIMARY KEY NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text NOT NULL,
	`platform` text DEFAULT '*' NOT NULL,
	`signal_type` text NOT NULL,
	`score` real,
	`confidence` real NOT NULL,
	`sample_size` integer NOT NULL,
	`window_from` text NOT NULL,
	`window_to` text NOT NULL,
	`methodology` text NOT NULL,
	`version` text NOT NULL,
	`computed_at` text NOT NULL,
	`evidence_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_signals_subject` ON `social_signals` (`subject_type`,`subject_id`,`signal_type`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_signals_platform_type` ON `social_signals` (`platform`,`signal_type`,`computed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_signals_confidence` ON `social_signals` (`confidence`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `social_trend_points` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`provider` text NOT NULL,
	`term` text NOT NULL,
	`term_kind` text NOT NULL,
	`region` text DEFAULT '*' NOT NULL,
	`granularity` text DEFAULT 'day' NOT NULL,
	`observed_at` text NOT NULL,
	`rank` integer,
	`value` real,
	`change_pct` real,
	`source_run_id` text,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_social_trend_points_identity` ON `social_trend_points` (`platform`,`provider`,`term`,`term_kind`,`region`,`granularity`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_trend_points_observed` ON `social_trend_points` (`observed_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
