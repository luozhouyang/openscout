-- Migration 00022 converted from Drizzle migration 0021_collection_task_runtime.
-- +goose Up
-- +goose StatementBegin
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
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_task_events_task_at` ON `research_task_events` (`task_id`,`at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_task_events_type` ON `research_task_events` (`type`);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `collection_result_chunks` ADD `attempt_count` integer DEFAULT 0 NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `collection_result_chunks` ADD `last_error` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_task_steps` ADD `error_code` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_task_steps` ADD `failure_json` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `last_failure_json` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `last_stage` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `last_progress_message` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `last_activity_at` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `next_attempt_at` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `attempt_count` integer DEFAULT 0 NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `lease_owner` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `lease_expires_at` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `research_tasks` ADD `heartbeat_at` text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
