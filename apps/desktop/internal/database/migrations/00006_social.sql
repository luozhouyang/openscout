-- Migration 00006: social ingestion, authors, posts, comments, metrics and signals.
-- +goose Up
CREATE TABLE social_ingest_runs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  access_method TEXT NOT NULL,
  provider TEXT NOT NULL,
  source_id TEXT,
  query TEXT,
  platforms_json TEXT NOT NULL DEFAULT '[]',
  window_from TEXT,
  window_to TEXT,
  status TEXT NOT NULL,
  file_path TEXT,
  file_hash TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  cost_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  errors_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  mode TEXT,
  target_json TEXT,
  subject_json TEXT,
  adapter_version TEXT,
  extension_version TEXT,
  post_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  post_ids_json TEXT NOT NULL DEFAULT '[]',
  batch_ids_json TEXT NOT NULL DEFAULT '[]',
  window_declared INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_social_ingest_runs_created ON social_ingest_runs (created_at);
CREATE INDEX idx_social_ingest_runs_provider ON social_ingest_runs (provider);
CREATE INDEX idx_social_ingest_runs_source ON social_ingest_runs (source_id);
CREATE INDEX idx_social_ingest_runs_status ON social_ingest_runs (status);

CREATE TABLE social_authors (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  handle TEXT,
  display_name TEXT,
  avatar_url TEXT,
  bio TEXT,
  profile_url TEXT,
  follower_count INTEGER,
  following_count INTEGER,
  post_count INTEGER,
  is_verified INTEGER,
  joined_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_social_authors_platform_external
  ON social_authors (platform_id, external_id);
CREATE INDEX idx_social_authors_handle ON social_authors (platform_id, handle);
CREATE INDEX idx_social_authors_last_seen ON social_authors (last_seen_at);

CREATE TABLE social_posts (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  text TEXT,
  language TEXT,
  author_external_id TEXT,
  author_handle TEXT,
  author_display_name TEXT,
  author_follower_count INTEGER,
  last_ingest_run_id TEXT REFERENCES social_ingest_runs (id) ON DELETE SET NULL,
  published_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  content_hash TEXT,
  auth_state TEXT,
  attributes_json TEXT NOT NULL DEFAULT '{}',
  quality_flags_json TEXT NOT NULL DEFAULT '[]',
  deleted_at TEXT
);

CREATE UNIQUE INDEX ux_social_posts_platform_external ON social_posts (platform_id, external_id);
CREATE INDEX idx_social_posts_platform_published ON social_posts (platform_id, published_at);
CREATE INDEX idx_social_posts_author ON social_posts (author_external_id);
CREATE INDEX idx_social_posts_last_ingest_run ON social_posts (last_ingest_run_id);
CREATE INDEX idx_social_posts_last_seen ON social_posts (last_seen_at);

CREATE TABLE social_comments (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES social_posts (id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  parent_id TEXT,
  author_external_id TEXT,
  author_handle TEXT,
  author_display_name TEXT,
  text TEXT,
  language TEXT,
  like_count INTEGER,
  reply_count INTEGER,
  published_at TEXT,
  collected_at TEXT NOT NULL,
  source_run_id TEXT REFERENCES social_ingest_runs (id) ON DELETE SET NULL,
  deleted_at TEXT
);

CREATE UNIQUE INDEX ux_social_comments_platform_external
  ON social_comments (platform_id, external_id);
CREATE INDEX idx_social_comments_post ON social_comments (post_id, published_at);
CREATE INDEX idx_social_comments_author ON social_comments (author_external_id);
CREATE INDEX idx_social_comments_source_run ON social_comments (source_run_id, published_at);

CREATE TABLE social_post_metrics (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES social_posts (id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  collected_at TEXT NOT NULL,
  view_count INTEGER,
  like_count INTEGER,
  comment_count INTEGER,
  share_count INTEGER,
  save_count INTEGER,
  repost_count INTEGER,
  quote_count INTEGER,
  score INTEGER,
  upvote_ratio REAL,
  source_run_id TEXT REFERENCES social_ingest_runs (id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX ux_social_post_metrics_post_observed
  ON social_post_metrics (post_id, observed_at);
CREATE INDEX idx_social_post_metrics_observed ON social_post_metrics (observed_at);
CREATE INDEX idx_social_post_metrics_source_run ON social_post_metrics (source_run_id);

CREATE TABLE social_post_listings (
  post_id TEXT NOT NULL REFERENCES social_posts (id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  mention_type TEXT NOT NULL,
  method TEXT NOT NULL,
  confidence REAL NOT NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, listing_id)
);

CREATE INDEX idx_social_post_listings_listing ON social_post_listings (listing_id);

CREATE TABLE social_signals (
  id TEXT PRIMARY KEY NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  signal_type TEXT NOT NULL,
  score REAL,
  confidence REAL NOT NULL,
  sample_size INTEGER NOT NULL,
  window_from TEXT NOT NULL,
  window_to TEXT NOT NULL,
  methodology TEXT NOT NULL,
  version TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_social_signals_platform_type
  ON social_signals (platform_id, signal_type, computed_at);
CREATE INDEX idx_social_signals_subject
  ON social_signals (subject_type, subject_id, signal_type);
CREATE INDEX idx_social_signals_confidence ON social_signals (confidence);

CREATE TABLE social_trend_points (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  provider TEXT NOT NULL,
  term TEXT NOT NULL,
  term_kind TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '*',
  granularity TEXT NOT NULL DEFAULT 'day',
  observed_at TEXT NOT NULL,
  rank INTEGER,
  value REAL,
  change_pct REAL,
  source_run_id TEXT REFERENCES social_ingest_runs (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_social_trend_points_identity
  ON social_trend_points (platform_id, provider, term, term_kind, region, granularity, observed_at);
CREATE INDEX idx_social_trend_points_observed ON social_trend_points (observed_at);
CREATE INDEX idx_social_trend_points_source_run ON social_trend_points (source_run_id);

CREATE TABLE social_post_evidence (
  post_id TEXT NOT NULL REFERENCES social_posts (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, evidence_id, field_path)
);

CREATE INDEX idx_social_post_evidence_evidence
  ON social_post_evidence (evidence_id, field_path);

CREATE TABLE social_comment_evidence (
  comment_id TEXT NOT NULL REFERENCES social_comments (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, evidence_id, field_path)
);

CREATE INDEX idx_social_comment_evidence_evidence
  ON social_comment_evidence (evidence_id, field_path);

CREATE TABLE social_post_metric_evidence (
  metric_id TEXT NOT NULL REFERENCES social_post_metrics (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (metric_id, evidence_id, field_path)
);

CREATE INDEX idx_social_post_metric_evidence_evidence
  ON social_post_metric_evidence (evidence_id, field_path);

CREATE TABLE social_post_listing_evidence (
  post_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, listing_id, evidence_id, field_path),
  FOREIGN KEY (post_id, listing_id)
    REFERENCES social_post_listings (post_id, listing_id) ON DELETE CASCADE
);

CREATE INDEX idx_social_post_listing_evidence_evidence
  ON social_post_listing_evidence (evidence_id, field_path);
CREATE INDEX idx_social_post_listing_evidence_listing
  ON social_post_listing_evidence (listing_id);

CREATE TABLE social_trend_point_evidence (
  trend_point_id TEXT NOT NULL REFERENCES social_trend_points (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (trend_point_id, evidence_id, field_path)
);

CREATE INDEX idx_social_trend_point_evidence_evidence
  ON social_trend_point_evidence (evidence_id, field_path);

-- +goose Down
DROP TABLE IF EXISTS social_trend_point_evidence;
DROP TABLE IF EXISTS social_post_listing_evidence;
DROP TABLE IF EXISTS social_post_metric_evidence;
DROP TABLE IF EXISTS social_comment_evidence;
DROP TABLE IF EXISTS social_post_evidence;
DROP TABLE IF EXISTS social_trend_points;
DROP TABLE IF EXISTS social_signals;
DROP TABLE IF EXISTS social_post_listings;
DROP TABLE IF EXISTS social_post_metrics;
DROP TABLE IF EXISTS social_comments;
DROP TABLE IF EXISTS social_posts;
DROP TABLE IF EXISTS social_authors;
DROP TABLE IF EXISTS social_ingest_runs;
