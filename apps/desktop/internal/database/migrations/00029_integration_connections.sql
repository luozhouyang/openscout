-- Migration 00029: third-party API provider connections.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE integration_connections (
	id TEXT PRIMARY KEY NOT NULL,
	provider_id TEXT NOT NULL,
	label TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	cache_enabled INTEGER NOT NULL DEFAULT 1 CHECK (cache_enabled IN (0, 1)),
	config_json TEXT NOT NULL DEFAULT '{}',
	last_tested_at TEXT,
	last_test_ok INTEGER,
	last_latency_ms INTEGER,
	last_error TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_connections_provider ON integration_connections (provider_id);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_connections_created ON integration_connections (created_at, id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_integration_connections_created;
DROP INDEX IF EXISTS idx_integration_connections_provider;
DROP TABLE IF EXISTS integration_connections;
-- +goose StatementEnd
