-- Migration 00010 converted from Drizzle migration 0009_social_capture_metadata.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `mode` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `target_json` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `subject_json` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `adapter_version` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `extension_version` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `post_count` integer DEFAULT 0 NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `comment_count` integer DEFAULT 0 NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `post_ids_json` text DEFAULT '[]' NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `social_ingest_runs` ADD `batch_ids_json` text DEFAULT '[]' NOT NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
