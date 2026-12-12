ALTER TABLE `social_ingest_runs` ADD `mode` text;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `target_json` text;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `subject_json` text;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `adapter_version` text;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `extension_version` text;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `post_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `comment_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `post_ids_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `social_ingest_runs` ADD `batch_ids_json` text DEFAULT '[]' NOT NULL;
