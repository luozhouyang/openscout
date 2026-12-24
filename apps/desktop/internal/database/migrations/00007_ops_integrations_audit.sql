-- Migration 00007: operations connections, integrations and audit log.
-- +goose Up
CREATE TABLE ops_channel_connections (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  shop_external_id TEXT NOT NULL,
  shop_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'disconnected',
  scopes_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  token_secret_ref TEXT,
  last_synced_at TEXT,
  last_error TEXT,
  auth_method TEXT NOT NULL DEFAULT 'oauth2',
  marketplace TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_ops_channel_connections_platform_shop_marketplace
  ON ops_channel_connections (platform_id, shop_external_id, marketplace);
CREATE INDEX idx_ops_channel_connections_platform ON ops_channel_connections (platform_id);

CREATE TABLE ops_order_supplier_links (
  connection_id TEXT NOT NULL
    REFERENCES ops_channel_connections (id) ON DELETE CASCADE,
  external_order_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
  purchase_status TEXT NOT NULL DEFAULT 'pending',
  purchase_cost_minor INTEGER,
  currency TEXT NOT NULL DEFAULT 'USD',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, external_order_id)
);

CREATE INDEX idx_ops_order_supplier_links_supplier
  ON ops_order_supplier_links (supplier_id);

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

CREATE INDEX idx_integration_connections_created
  ON integration_connections (created_at, id);
CREATE INDEX idx_integration_connections_provider
  ON integration_connections (provider_id);

CREATE TABLE integration_response_cache (
  cache_key TEXT PRIMARY KEY NOT NULL,
  provider_id TEXT NOT NULL,
  connection_id TEXT NOT NULL
    REFERENCES integration_connections (id) ON DELETE CASCADE,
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

CREATE INDEX idx_integration_cache_connection ON integration_response_cache (connection_id);
CREATE INDEX idx_integration_cache_credential_scope ON integration_response_cache (credential_scope);
CREATE INDEX idx_integration_cache_expires_at ON integration_response_cache (expires_at);
CREATE INDEX idx_integration_cache_provider ON integration_response_cache (provider_id);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  workspace TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_events_aggregate
  ON audit_events (aggregate_type, aggregate_id, created_at);

-- +goose Down
DROP TABLE IF EXISTS audit_events;
DROP TABLE IF EXISTS integration_response_cache;
DROP TABLE IF EXISTS integration_connections;
DROP TABLE IF EXISTS ops_order_supplier_links;
DROP TABLE IF EXISTS ops_channel_connections;
