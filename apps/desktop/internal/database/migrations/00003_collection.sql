-- Migration 00003: collection result batches and raw records.
-- +goose Up
CREATE TABLE collection_result_batches (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES task_attempts (id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES task_executions (id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  collector_type TEXT NOT NULL,
  action TEXT,
  page_index INTEGER NOT NULL DEFAULT 0,
  chunk_index INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  payload_bytes INTEGER NOT NULL DEFAULT 0,
  page_url TEXT,
  extracted_at TEXT,
  collected_at TEXT,
  auth_state TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  is_final INTEGER NOT NULL DEFAULT 0 CHECK (is_final IN (0, 1)),
  next_checkpoint_json TEXT,
  next_checkpoint_version INTEGER,
  payload_json TEXT,
  payload_hash TEXT,
  status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  error_code TEXT,
  error_message TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  acked_at TEXT,
  raw_payload_purged_at TEXT,
  UNIQUE (execution_id, page_index, chunk_index)
);

CREATE INDEX idx_collection_result_batches_status_retry
  ON collection_result_batches (status, next_retry_at);
CREATE INDEX idx_collection_result_batches_lease
  ON collection_result_batches (lease_expires_at);
CREATE INDEX idx_collection_result_batches_task
  ON collection_result_batches (task_id, received_at);
CREATE INDEX idx_collection_result_batches_attempt
  ON collection_result_batches (attempt_id);
CREATE INDEX idx_collection_result_batches_execution
  ON collection_result_batches (execution_id);

CREATE TABLE collection_raw_records (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES collection_result_batches (id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES task_attempts (id) ON DELETE CASCADE,
  execution_id TEXT NOT NULL REFERENCES task_executions (id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  collector_type TEXT NOT NULL,
  action TEXT,
  record_index INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  raw_data_json TEXT NOT NULL,
  content_hash TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (batch_id, record_index)
);

CREATE INDEX idx_collection_raw_records_task
  ON collection_raw_records (task_id, created_at);
CREATE INDEX idx_collection_raw_records_attempt
  ON collection_raw_records (attempt_id);
CREATE INDEX idx_collection_raw_records_execution
  ON collection_raw_records (execution_id);
CREATE INDEX idx_collection_raw_records_content_hash
  ON collection_raw_records (content_hash);

-- +goose Down
DROP TABLE IF EXISTS collection_raw_records;
DROP TABLE IF EXISTS collection_result_batches;
