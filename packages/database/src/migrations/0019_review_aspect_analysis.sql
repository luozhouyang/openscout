CREATE TABLE `review_analysis_jobs` (
	`listing_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`total_reviews` integer DEFAULT 0 NOT NULL,
	`analyzed_reviews` integer DEFAULT 0 NOT NULL,
	`pending_llm_reviews` integer DEFAULT 0 NOT NULL,
	`llm_status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`dirty` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_review_analysis_jobs_status` ON `review_analysis_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `idx_review_analysis_jobs_updated` ON `review_analysis_jobs` (`updated_at`);--> statement-breakpoint
CREATE TABLE `review_aspect_extractions` (
	`review_id` text PRIMARY KEY NOT NULL,
	`listing_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`extractor_version` text NOT NULL,
	`method` text NOT NULL,
	`model_id` text,
	`status` text NOT NULL,
	`confidence` real,
	`needs_llm` integer DEFAULT 0 NOT NULL,
	`llm_enhanced` integer DEFAULT 0 NOT NULL,
	`llm_attempts` integer DEFAULT 0 NOT NULL,
	`llm_error` text,
	`analyzed_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_review_aspect_extractions_listing` ON `review_aspect_extractions` (`listing_id`);--> statement-breakpoint
CREATE INDEX `idx_review_aspect_extractions_needs_llm` ON `review_aspect_extractions` (`needs_llm`);--> statement-breakpoint
CREATE TABLE `review_aspect_mentions` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`aspect_id` text NOT NULL,
	`sentiment` text NOT NULL,
	`sentiment_score` real NOT NULL,
	`confidence` real NOT NULL,
	`quote` text NOT NULL,
	`method` text NOT NULL,
	`extractor_version` text NOT NULL,
	`model_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_review_aspect_mentions_review_aspect` ON `review_aspect_mentions` (`review_id`,`aspect_id`);--> statement-breakpoint
CREATE INDEX `idx_review_aspect_mentions_listing` ON `review_aspect_mentions` (`listing_id`);--> statement-breakpoint
CREATE INDEX `idx_review_aspect_mentions_aspect` ON `review_aspect_mentions` (`aspect_id`);