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
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_social_authors_platform_external` ON `social_authors` (`platform`,`external_id`);--> statement-breakpoint
CREATE INDEX `idx_social_authors_handle` ON `social_authors` (`platform`,`handle`);--> statement-breakpoint
CREATE INDEX `idx_social_authors_last_seen` ON `social_authors` (`last_seen_at`);--> statement-breakpoint
ALTER TABLE `sellers` ADD `logo_url` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `banner_url` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `description` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `announcement` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `location` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `sellers` ADD `sales_count` integer;--> statement-breakpoint
ALTER TABLE `sellers` ADD `review_count` integer;--> statement-breakpoint
ALTER TABLE `sellers` ADD `rating` real;--> statement-breakpoint
ALTER TABLE `sellers` ADD `follower_count` integer;--> statement-breakpoint
ALTER TABLE `sellers` ADD `listing_count` integer;--> statement-breakpoint
ALTER TABLE `sellers` ADD `joined_year` integer;--> statement-breakpoint
ALTER TABLE `sellers` ADD `profile_updated_at` text;--> statement-breakpoint
CREATE INDEX `idx_sellers_profile_updated` ON `sellers` (`profile_updated_at`);