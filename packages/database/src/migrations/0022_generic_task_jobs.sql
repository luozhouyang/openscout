CREATE TABLE `task_job_events` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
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
CREATE INDEX `idx_task_job_events_job_at` ON `task_job_events` (`job_id`,`at`);--> statement-breakpoint
CREATE INDEX `idx_task_job_events_type` ON `task_job_events` (`type`);--> statement-breakpoint
CREATE TABLE `task_job_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`input_json` text,
	`output_json` text,
	`started_at` text,
	`completed_at` text,
	`error` text,
	`error_code` text,
	`failure_json` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_task_job_steps_job` ON `task_job_steps` (`job_id`);--> statement-breakpoint
CREATE INDEX `idx_task_job_steps_status` ON `task_job_steps` (`status`);--> statement-breakpoint
CREATE TABLE `task_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`progress` real DEFAULT 0 NOT NULL,
	`started_at` text,
	`completed_at` text,
	`last_failure_json` text,
	`last_stage` text,
	`last_progress_message` text,
	`last_activity_at` text,
	`next_attempt_at` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`lease_owner` text,
	`lease_expires_at` text,
	`heartbeat_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_task_jobs_kind` ON `task_jobs` (`kind`);--> statement-breakpoint
CREATE INDEX `idx_task_jobs_status` ON `task_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `idx_task_jobs_created_at` ON `task_jobs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_task_jobs_kind_status` ON `task_jobs` (`kind`,`status`);--> statement-breakpoint
INSERT INTO `task_jobs` (
	`id`,
	`kind`,
	`name`,
	`status`,
	`payload_json`,
	`progress`,
	`started_at`,
	`completed_at`,
	`last_failure_json`,
	`last_stage`,
	`last_progress_message`,
	`last_activity_at`,
	`next_attempt_at`,
	`attempt_count`,
	`lease_owner`,
	`lease_expires_at`,
	`heartbeat_at`,
	`created_at`
)
SELECT
	`id`,
	'research.collection',
	`name`,
	`status`,
	json_object(
		'input', json(`input_json`),
		'platforms', json(`platforms_json`),
		'runId', `run_id`
	),
	`progress`,
	`started_at`,
	`completed_at`,
	`last_failure_json`,
	`last_stage`,
	`last_progress_message`,
	`last_activity_at`,
	`next_attempt_at`,
	`attempt_count`,
	`lease_owner`,
	`lease_expires_at`,
	`heartbeat_at`,
	`created_at`
FROM `research_tasks`;--> statement-breakpoint
INSERT INTO `task_job_steps` (
	`id`,
	`job_id`,
	`name`,
	`status`,
	`input_json`,
	`output_json`,
	`started_at`,
	`completed_at`,
	`error`,
	`error_code`,
	`failure_json`,
	`retry_count`,
	`created_at`
)
SELECT
	`id`,
	`task_id`,
	`name`,
	`status`,
	`input_json`,
	`output_json`,
	`started_at`,
	`completed_at`,
	`error`,
	`error_code`,
	`failure_json`,
	`retry_count`,
	`created_at`
FROM `research_task_steps`;--> statement-breakpoint
INSERT INTO `task_job_events` (
	`id`,
	`job_id`,
	`attempt_id`,
	`at`,
	`level`,
	`type`,
	`code`,
	`message`,
	`stage`,
	`page_index`,
	`url`,
	`data_json`
)
SELECT
	`id`,
	`task_id`,
	`attempt_id`,
	`at`,
	`level`,
	`type`,
	`code`,
	`message`,
	`stage`,
	`page_index`,
	`url`,
	`data_json`
FROM `research_task_events`;--> statement-breakpoint
DROP TABLE `research_task_events`;--> statement-breakpoint
DROP TABLE `research_task_steps`;--> statement-breakpoint
DROP TABLE `research_tasks`;