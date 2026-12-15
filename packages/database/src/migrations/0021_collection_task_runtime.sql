CREATE TABLE `research_task_events` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`attempt_id` text,
	`at` text NOT NULL,
	`level` text NOT NULL,
	`type` text NOT NULL,
	`code` text,
	`message` text,
	`stage` text,
	`page_index` integer,
	`url` text,
	`data_json` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_research_task_events_task_at` ON `research_task_events` (`task_id`,`at`);--> statement-breakpoint
CREATE INDEX `idx_research_task_events_type` ON `research_task_events` (`type`);--> statement-breakpoint
ALTER TABLE `collection_result_chunks` ADD `attempt_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `collection_result_chunks` ADD `last_error` text;--> statement-breakpoint
ALTER TABLE `research_task_steps` ADD `error_code` text;--> statement-breakpoint
ALTER TABLE `research_task_steps` ADD `failure_json` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `last_failure_json` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `last_stage` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `last_progress_message` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `last_activity_at` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `next_attempt_at` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `attempt_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `lease_owner` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `lease_expires_at` text;--> statement-breakpoint
ALTER TABLE `research_tasks` ADD `heartbeat_at` text;