-- Migration 00004 converted from Drizzle migration 0003_oval_sue_storm.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `collection_result_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`page_index` integer DEFAULT 0 NOT NULL,
	`chunk_index` integer DEFAULT 0 NOT NULL,
	`payload` text NOT NULL,
	`hash` text NOT NULL,
	`created_at` text NOT NULL,
	`processed_at` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_collection_result_chunks_task_page_chunk` ON `collection_result_chunks` (`task_id`,`page_index`,`chunk_index`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_collection_result_chunks_task` ON `collection_result_chunks` (`task_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_collection_result_chunks_created_at` ON `collection_result_chunks` (`created_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
