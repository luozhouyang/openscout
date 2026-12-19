-- Migration 00030: local response cache for third-party API calls.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE integration_response_cache (
	cache_key TEXT PRIMARY KEY NOT NULL,
	provider_id TEXT NOT NULL,
	connection_id TEXT NOT NULL,
	credential_scope TEXT NOT NULL,
	operation TEXT NOT NULL,
	target TEXT NOT NULL,
	schema_version TEXT NOT NULL DEFAULT '',
	response_json BLOB NOT NULL,
	ttl_class TEXT NOT NULL,
	stored_at TEXT NOT NULL,
	expires_at TEXT,
	cost_usd REAL NOT NULL DEFAULT 0,
	size_bytes INTEGER NOT NULL DEFAULT 0,
	hit_count INTEGER NOT NULL DEFAULT 0,
	last_hit_at TEXT
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_cache_provider ON integration_response_cache (provider_id);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_cache_connection ON integration_response_cache (connection_id);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_cache_credential_scope ON integration_response_cache (credential_scope);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX idx_integration_cache_expires_at ON integration_response_cache (expires_at);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_integration_cache_expires_at;
DROP INDEX IF EXISTS idx_integration_cache_credential_scope;
DROP INDEX IF EXISTS idx_integration_cache_connection;
DROP INDEX IF EXISTS idx_integration_cache_provider;
DROP TABLE IF EXISTS integration_response_cache;
-- +goose StatementEnd
