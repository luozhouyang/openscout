-- Migration 00004: keywords, discovery, opportunities and discovery evidence links.
-- +goose Up
CREATE TABLE keywords (
  id TEXT PRIMARY KEY NOT NULL,
  term TEXT NOT NULL,
  normalized_term TEXT NOT NULL,
  market_id TEXT REFERENCES markets (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_keywords_normalized_market ON keywords (normalized_term, market_id);
CREATE INDEX idx_keywords_market ON keywords (market_id);

CREATE TABLE niches (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  market_id TEXT REFERENCES markets (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_niches_market ON niches (market_id);

CREATE TABLE keyword_observations (
  id TEXT PRIMARY KEY NOT NULL,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  search_volume INTEGER,
  trend_index REAL,
  source_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_keyword_observations_keyword_time ON keyword_observations (keyword_id, observed_at);
CREATE INDEX idx_keyword_observations_source ON keyword_observations (source_id);

CREATE TABLE trend_observations (
  id TEXT PRIMARY KEY NOT NULL,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  value REAL NOT NULL,
  source_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_trend_observations_keyword_period ON trend_observations (keyword_id, period_start);
CREATE INDEX idx_trend_observations_source ON trend_observations (source_id);

CREATE TABLE keyword_serp_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  market_id TEXT REFERENCES markets (id) ON DELETE SET NULL,
  query_text TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  source_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  page_index INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_keyword_serp_snapshots_keyword_platform_time
  ON keyword_serp_snapshots (keyword_id, platform_id, observed_at);
CREATE INDEX idx_keyword_serp_snapshots_task ON keyword_serp_snapshots (source_task_id);
CREATE INDEX idx_keyword_serp_snapshots_platform ON keyword_serp_snapshots (platform_id);
CREATE INDEX idx_keyword_serp_snapshots_market ON keyword_serp_snapshots (market_id);

CREATE TABLE keyword_serp_results (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL REFERENCES keyword_serp_snapshots (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  page INTEGER,
  result_type TEXT NOT NULL DEFAULT 'unknown',
  listing_id TEXT REFERENCES product_listings (id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  listing_external_id TEXT NOT NULL,
  title TEXT,
  url TEXT,
  price REAL,
  currency TEXT,
  rating REAL,
  review_count INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_keyword_serp_results_snapshot_position ON keyword_serp_results (snapshot_id, position);
CREATE INDEX idx_keyword_serp_results_listing ON keyword_serp_results (listing_id);
CREATE INDEX idx_keyword_serp_results_platform_external
  ON keyword_serp_results (platform, listing_external_id);

CREATE TABLE keyword_metric_estimates (
  id TEXT PRIMARY KEY NOT NULL,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  platform_id TEXT REFERENCES platforms (id) ON DELETE SET NULL,
  market_id TEXT REFERENCES markets (id) ON DELETE SET NULL,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT,
  period_start TEXT,
  period_end TEXT,
  observed_at TEXT,
  source_id TEXT NOT NULL,
  method TEXT NOT NULL,
  confidence REAL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_keyword_metric_estimates_keyword_metric_period
  ON keyword_metric_estimates (keyword_id, metric, period_start);
CREATE INDEX idx_keyword_metric_estimates_source ON keyword_metric_estimates (source_id);
CREATE INDEX idx_keyword_metric_estimates_platform ON keyword_metric_estimates (platform_id);
CREATE INDEX idx_keyword_metric_estimates_market ON keyword_metric_estimates (market_id);

CREATE TABLE niche_keywords (
  niche_id TEXT NOT NULL REFERENCES niches (id) ON DELETE CASCADE,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  weight REAL NOT NULL DEFAULT 1 CHECK (weight > 0),
  PRIMARY KEY (niche_id, keyword_id)
);

CREATE INDEX idx_niche_keywords_keyword ON niche_keywords (keyword_id);

CREATE TABLE niche_listings (
  niche_id TEXT NOT NULL REFERENCES niches (id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (niche_id, listing_id)
);

CREATE INDEX idx_niche_listings_niche ON niche_listings (niche_id);
CREATE INDEX idx_niche_listings_listing ON niche_listings (listing_id);

CREATE TABLE opportunities (
  id TEXT PRIMARY KEY NOT NULL,
  niche_id TEXT REFERENCES niches (id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  target_markets_json TEXT NOT NULL DEFAULT '[]',
  platforms_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  score REAL,
  confidence REAL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_opportunities_created_at ON opportunities (created_at);
CREATE INDEX idx_opportunities_niche ON opportunities (niche_id);
CREATE INDEX idx_opportunities_score ON opportunities (score);
CREATE INDEX idx_opportunities_status ON opportunities (status);

CREATE TABLE opportunity_scores (
  id TEXT PRIMARY KEY NOT NULL,
  opportunity_id TEXT NOT NULL REFERENCES opportunities (id) ON DELETE CASCADE,
  dimension TEXT NOT NULL,
  score REAL NOT NULL,
  weight REAL NOT NULL DEFAULT 1,
  confidence REAL,
  explanation TEXT,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_opportunity_scores_opportunity_dimension_time
  ON opportunity_scores (opportunity_id, dimension, created_at);
CREATE INDEX idx_opportunity_scores_dimension ON opportunity_scores (dimension);
CREATE INDEX idx_opportunity_scores_score ON opportunity_scores (score);

CREATE TABLE opportunity_evidence (
  opportunity_id TEXT NOT NULL REFERENCES opportunities (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
  dimension TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (opportunity_id, evidence_id, dimension)
);

CREATE INDEX idx_opportunity_evidence_dimension ON opportunity_evidence (dimension);
CREATE INDEX idx_opportunity_evidence_evidence ON opportunity_evidence (evidence_id);

CREATE TABLE opportunity_dimension_assessments (
  opportunity_id TEXT NOT NULL REFERENCES opportunities (id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  dimension TEXT NOT NULL,
  score REAL NOT NULL,
  confidence REAL,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  method TEXT NOT NULL,
  assessed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (opportunity_id, product_id, dimension)
);

CREATE INDEX idx_opp_dim_assessments_product
  ON opportunity_dimension_assessments (product_id, dimension);

CREATE TABLE product_opportunities (
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  opportunity_id TEXT NOT NULL REFERENCES opportunities (id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (product_id, opportunity_id)
);

CREATE INDEX idx_product_opportunities_product ON product_opportunities (product_id);
CREATE INDEX idx_product_opportunities_opportunity ON product_opportunities (opportunity_id);

CREATE TABLE discovery_runs (
  id TEXT PRIMARY KEY NOT NULL,
  discovered_at TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  warnings_json TEXT NOT NULL,
  niche_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_discovery_runs_discovered_at ON discovery_runs (discovered_at);

CREATE TABLE keyword_observation_evidence (
  keyword_observation_id TEXT NOT NULL REFERENCES keyword_observations (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (keyword_observation_id, evidence_id, field_path)
);

CREATE INDEX idx_keyword_observation_evidence_evidence
  ON keyword_observation_evidence (evidence_id, field_path);

CREATE TABLE trend_observation_evidence (
  trend_observation_id TEXT NOT NULL REFERENCES trend_observations (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (trend_observation_id, evidence_id, field_path)
);

CREATE INDEX idx_trend_observation_evidence_evidence
  ON trend_observation_evidence (evidence_id, field_path);

CREATE TABLE keyword_serp_snapshot_evidence (
  snapshot_id TEXT NOT NULL REFERENCES keyword_serp_snapshots (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, evidence_id, field_path)
);

CREATE INDEX idx_keyword_serp_snapshot_evidence_evidence
  ON keyword_serp_snapshot_evidence (evidence_id, field_path);

CREATE TABLE keyword_serp_result_evidence (
  result_id TEXT NOT NULL REFERENCES keyword_serp_results (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (result_id, evidence_id, field_path)
);

CREATE INDEX idx_keyword_serp_result_evidence_evidence
  ON keyword_serp_result_evidence (evidence_id, field_path);

CREATE TABLE keyword_metric_estimate_evidence (
  estimate_id TEXT NOT NULL REFERENCES keyword_metric_estimates (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (estimate_id, evidence_id, field_path)
);

CREATE INDEX idx_keyword_metric_estimate_evidence_evidence
  ON keyword_metric_estimate_evidence (evidence_id, field_path);

CREATE TABLE market_watch_targets (
  id TEXT PRIMARY KEY NOT NULL,
  target_type TEXT NOT NULL
    CHECK (target_type IN ('product', 'listing', 'keyword', 'niche', 'seller')),
  target_id TEXT NOT NULL,
  label TEXT NOT NULL,
  cadence TEXT NOT NULL DEFAULT 'manual'
    CHECK (cadence IN ('manual', 'daily', 'weekly')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused')),
  last_checked_at TEXT,
  next_check_at TEXT,
  last_check_status TEXT,
  last_error TEXT,
  last_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (target_type, target_id)
);

CREATE INDEX idx_market_watch_targets_due
  ON market_watch_targets (status, cadence, next_check_at);
CREATE INDEX idx_market_watch_targets_target
  ON market_watch_targets (target_type, target_id);

CREATE TABLE market_watch_events (
  id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL
    REFERENCES market_watch_targets (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  field TEXT,
  previous_value TEXT,
  current_value TEXT,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_market_watch_events_target_time
  ON market_watch_events (target_id, created_at DESC, id ASC);
CREATE INDEX idx_market_watch_events_created_at
  ON market_watch_events (created_at DESC, id ASC);

-- +goose Down
DROP TABLE IF EXISTS market_watch_events;
DROP TABLE IF EXISTS market_watch_targets;
DROP TABLE IF EXISTS keyword_metric_estimate_evidence;
DROP TABLE IF EXISTS keyword_serp_result_evidence;
DROP TABLE IF EXISTS keyword_serp_snapshot_evidence;
DROP TABLE IF EXISTS trend_observation_evidence;
DROP TABLE IF EXISTS keyword_observation_evidence;
DROP TABLE IF EXISTS discovery_runs;
DROP TABLE IF EXISTS product_opportunities;
DROP TABLE IF EXISTS opportunity_dimension_assessments;
DROP TABLE IF EXISTS opportunity_evidence;
DROP TABLE IF EXISTS opportunity_scores;
DROP TABLE IF EXISTS opportunities;
DROP TABLE IF EXISTS niche_listings;
DROP TABLE IF EXISTS niche_keywords;
DROP TABLE IF EXISTS keyword_metric_estimates;
DROP TABLE IF EXISTS keyword_serp_results;
DROP TABLE IF EXISTS keyword_serp_snapshots;
DROP TABLE IF EXISTS trend_observations;
DROP TABLE IF EXISTS keyword_observations;
DROP TABLE IF EXISTS niches;
DROP TABLE IF EXISTS keywords;
