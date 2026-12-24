-- Migration 00001: clean-slate baseline foundation.
-- Creates schema metadata, platform/market registries, product categories,
-- the unified evidence table, and the unified task/execution model.
-- +goose Up
CREATE TABLE schema_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

INSERT INTO schema_meta (key, value) VALUES ('schema_epoch', '2');

CREATE TABLE platforms (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX platforms_name_unique ON platforms (name);

CREATE TABLE markets (
  id TEXT PRIMARY KEY NOT NULL,
  country_code TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  language TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_markets_country ON markets (country_code);

CREATE TABLE product_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES product_categories (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_product_categories_parent ON product_categories (parent_id);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN (
    'official', 'marketplace', 'third_party', 'user_provided', 'estimated', 'inferred'
  )),
  source_id TEXT,
  source_url TEXT,
  observed_at TEXT,
  collected_at TEXT NOT NULL,
  field_path TEXT,
  raw_value TEXT,
  normalized_value TEXT,
  methodology TEXT,
  confidence REAL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  platform TEXT,
  execution_id TEXT,
  batch_id TEXT,
  raw_record_id TEXT,
  collector_version TEXT,
  schema_version TEXT,
  evidence_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_evidence_reference_time ON evidence (source_type, source_id, observed_at);
CREATE INDEX idx_evidence_observed_at ON evidence (observed_at);
CREATE INDEX idx_evidence_collected_at ON evidence (collected_at);
CREATE INDEX idx_evidence_execution ON evidence (execution_id);
CREATE INDEX idx_evidence_batch ON evidence (batch_id);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  legacy_task_id TEXT,
  type TEXT NOT NULL,
  legacy_kind TEXT,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  input_json TEXT NOT NULL DEFAULT '{}',
  config_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL DEFAULT '{}',
  progress REAL NOT NULL DEFAULT 0,
  last_stage TEXT,
  last_progress_message TEXT,
  last_failure_json TEXT,
  error_code TEXT,
  error_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at TEXT,
  heartbeat_at TEXT,
  next_attempt_at TEXT,
  last_activity_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT
);

CREATE INDEX idx_tasks_status_created ON tasks (status, created_at);
CREATE INDEX idx_tasks_type_status ON tasks (type, status);
CREATE UNIQUE INDEX idx_tasks_legacy_task_id ON tasks (legacy_task_id) WHERE legacy_task_id IS NOT NULL;

CREATE TABLE task_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  status TEXT NOT NULL,
  river_job_id INTEGER,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  UNIQUE (task_id, attempt_number)
);

CREATE INDEX idx_task_attempts_task ON task_attempts (task_id, attempt_number);
CREATE INDEX idx_task_attempts_river_job ON task_attempts (river_job_id) WHERE river_job_id IS NOT NULL;

CREATE TABLE task_executions (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES task_attempts (id) ON DELETE CASCADE,
  execution_type TEXT NOT NULL,
  platform TEXT NOT NULL,
  collector_type TEXT,
  status TEXT NOT NULL,
  executor_id TEXT,
  session_id TEXT,
  tab_id INTEGER,
  checkpoint_version INTEGER NOT NULL DEFAULT 0,
  checkpoint_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  last_heartbeat_at TEXT
);

CREATE INDEX idx_task_executions_task ON task_executions (task_id, attempt_id);
CREATE INDEX idx_task_executions_attempt ON task_executions (attempt_id);
CREATE INDEX idx_task_executions_status ON task_executions (status, last_heartbeat_at);

CREATE TABLE task_execution_events (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES task_attempts (id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES task_executions (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_task_execution_events_el ON task_execution_events (execution_id, created_at);
CREATE INDEX idx_task_execution_events_task ON task_execution_events (task_id, created_at);
CREATE INDEX idx_task_execution_events_attempt ON task_execution_events (attempt_id, created_at);
CREATE INDEX idx_task_execution_events_type ON task_execution_events (event_type);

CREATE TABLE task_execution_commands (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES task_attempts (id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES task_executions (id) ON DELETE CASCADE,
  command_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  acked_at TEXT,
  expires_at TEXT
);

CREATE INDEX idx_task_execution_commands_execution ON task_execution_commands (execution_id, created_at);
CREATE INDEX idx_task_execution_commands_task ON task_execution_commands (task_id, created_at);
CREATE INDEX idx_task_execution_commands_attempt ON task_execution_commands (attempt_id);
CREATE INDEX idx_task_execution_commands_state ON task_execution_commands (state, created_at);

-- +goose Down
DROP TABLE IF EXISTS task_execution_commands;
DROP TABLE IF EXISTS task_execution_events;
DROP TABLE IF EXISTS task_executions;
DROP TABLE IF EXISTS task_attempts;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS evidence;
DROP TABLE IF EXISTS product_categories;
DROP TABLE IF EXISTS markets;
DROP TABLE IF EXISTS platforms;
DROP TABLE IF EXISTS schema_meta;
