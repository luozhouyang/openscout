-- Migration 00015 converted from Drizzle migration 0014_discovery_runs.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `discovery_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`discovered_at` text NOT NULL,
	`scope_json` text NOT NULL,
	`stats_json` text NOT NULL,
	`warnings_json` text NOT NULL,
	`niche_ids_json` text NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_discovery_runs_discovered_at` ON `discovery_runs` (`discovered_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
