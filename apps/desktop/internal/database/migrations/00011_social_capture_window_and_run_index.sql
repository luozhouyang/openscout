-- Migration 00011 converted from Drizzle migration 0010_social_capture_window_and_run_index.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `window_declared` integer DEFAULT 0 NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_social_comments_source_run` ON `social_comments` (`source_run_id`,`published_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
