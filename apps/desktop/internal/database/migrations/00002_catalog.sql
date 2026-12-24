-- Migration 00002: catalog, listings, reviews, matching and catalog evidence links.
-- +goose Up
CREATE TABLE products (
  id TEXT PRIMARY KEY NOT NULL,
  canonical_name TEXT NOT NULL CHECK (length(trim(canonical_name)) > 0),
  description TEXT,
  category_id TEXT REFERENCES product_categories (id) ON DELETE SET NULL,
  product_type TEXT NOT NULL DEFAULT 'unknown'
    CHECK (product_type IN ('physical', 'digital', 'handmade', 'pod', 'unknown')),
  attributes_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'provisional'
    CHECK (status IN ('provisional', 'confirmed', 'archived')),
  decision TEXT NOT NULL DEFAULT 'undecided'
    CHECK (decision IN ('undecided', 'watch', 'pursue', 'reject')),
  merged_into_id TEXT REFERENCES products (id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (merged_into_id IS NULL OR merged_into_id <> id)
);

CREATE INDEX idx_products_updated ON products (updated_at DESC, id ASC);
CREATE INDEX idx_products_status_decision ON products (status, decision);
CREATE INDEX idx_products_category ON products (category_id);
CREATE INDEX idx_products_merged_into ON products (merged_into_id);

CREATE TABLE sellers (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  name TEXT,
  country TEXT,
  shop_url TEXT,
  logo_url TEXT,
  banner_url TEXT,
  description TEXT,
  announcement TEXT,
  location TEXT,
  currency TEXT,
  sales_count INTEGER,
  review_count INTEGER,
  rating REAL,
  follower_count INTEGER,
  listing_count INTEGER,
  joined_year INTEGER,
  profile_updated_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_sellers_platform_external ON sellers (platform_id, external_id);
CREATE INDEX idx_sellers_platform ON sellers (platform_id);
CREATE INDEX idx_sellers_name ON sellers (name);
CREATE INDEX idx_sellers_profile_updated ON sellers (profile_updated_at);

CREATE TABLE product_listings (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT REFERENCES products (id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  market_id TEXT REFERENCES markets (id) ON DELETE SET NULL,
  seller_id TEXT REFERENCES sellers (id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  price REAL,
  currency TEXT,
  category TEXT,
  image_urls_json TEXT NOT NULL DEFAULT '[]',
  attributes_json TEXT NOT NULL DEFAULT '{}',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_product_listings_platform_external ON product_listings (platform_id, external_id);
CREATE INDEX idx_product_listings_product ON product_listings (product_id);
CREATE INDEX idx_product_listings_platform ON product_listings (platform_id);
CREATE INDEX idx_product_listings_market ON product_listings (market_id);
CREATE INDEX idx_product_listings_seller ON product_listings (seller_id);
CREATE INDEX idx_product_listings_last_seen ON product_listings (last_seen_at);

CREATE TABLE product_listing_observations (
  id TEXT PRIMARY KEY NOT NULL,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  price REAL,
  currency TEXT,
  review_count INTEGER,
  rating REAL,
  sales_estimate REAL,
  revenue_estimate REAL,
  rank INTEGER,
  stock_status TEXT,
  rating_distribution_json TEXT,
  source_id TEXT NOT NULL,
  observation_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_product_listing_obs_listing_time
  ON product_listing_observations (listing_id, observed_at);
CREATE INDEX idx_product_listing_obs_observed_at ON product_listing_observations (observed_at);
CREATE INDEX idx_product_listing_obs_source ON product_listing_observations (source_id);

CREATE TABLE seller_observations (
  id TEXT PRIMARY KEY NOT NULL,
  seller_id TEXT NOT NULL REFERENCES sellers (id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  listing_count INTEGER NOT NULL,
  total_review_count INTEGER NOT NULL,
  average_rating REAL NOT NULL,
  source_id TEXT NOT NULL,
  observation_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_seller_observations_seller_time ON seller_observations (seller_id, observed_at);
CREATE INDEX idx_seller_observations_observed_at ON seller_observations (observed_at);
CREATE INDEX idx_seller_observations_source ON seller_observations (source_id);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY NOT NULL,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  rating REAL NOT NULL,
  content TEXT NOT NULL,
  language TEXT,
  country TEXT,
  created_at TEXT NOT NULL,
  collected_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_reviews_listing_external ON reviews (listing_id, external_id);
CREATE INDEX idx_reviews_listing ON reviews (listing_id);
CREATE INDEX idx_reviews_created_at ON reviews (created_at);

CREATE TABLE review_analysis_jobs (
  listing_id TEXT PRIMARY KEY NOT NULL
    REFERENCES product_listings (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',
  total_reviews INTEGER NOT NULL DEFAULT 0,
  analyzed_reviews INTEGER NOT NULL DEFAULT 0,
  pending_llm_reviews INTEGER NOT NULL DEFAULT 0,
  llm_status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_review_analysis_jobs_status ON review_analysis_jobs (status);
CREATE INDEX idx_review_analysis_jobs_task ON review_analysis_jobs (task_id);
CREATE INDEX idx_review_analysis_jobs_updated ON review_analysis_jobs (updated_at);

CREATE TABLE review_aspect_extractions (
  review_id TEXT PRIMARY KEY NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  method TEXT NOT NULL,
  model_id TEXT,
  status TEXT NOT NULL,
  confidence REAL,
  needs_llm INTEGER NOT NULL DEFAULT 0,
  llm_enhanced INTEGER NOT NULL DEFAULT 0,
  llm_attempts INTEGER NOT NULL DEFAULT 0,
  llm_error TEXT,
  analyzed_at TEXT NOT NULL
);

CREATE INDEX idx_review_aspect_extractions_listing ON review_aspect_extractions (listing_id);
CREATE INDEX idx_review_aspect_extractions_needs_llm ON review_aspect_extractions (needs_llm);

CREATE TABLE review_aspect_mentions (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  aspect_id TEXT NOT NULL,
  sentiment TEXT NOT NULL,
  sentiment_score REAL NOT NULL,
  confidence REAL NOT NULL,
  quote TEXT NOT NULL,
  method TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  model_id TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_review_aspect_mentions_review_aspect ON review_aspect_mentions (review_id, aspect_id);
CREATE INDEX idx_review_aspect_mentions_listing ON review_aspect_mentions (listing_id);
CREATE INDEX idx_review_aspect_mentions_aspect ON review_aspect_mentions (aspect_id);

CREATE TABLE product_matches (
  id TEXT PRIMARY KEY NOT NULL,
  source_listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  target_listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  match_type TEXT NOT NULL,
  confidence REAL NOT NULL,
  matching_method TEXT NOT NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  CHECK (source_listing_id <> target_listing_id)
);

CREATE UNIQUE INDEX ux_product_matches_pair ON product_matches (source_listing_id, target_listing_id, match_type);
CREATE INDEX idx_product_matches_source ON product_matches (source_listing_id);
CREATE INDEX idx_product_matches_target ON product_matches (target_listing_id);

CREATE TABLE product_competitors (
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  confidence REAL,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  PRIMARY KEY (product_id, listing_id)
);

CREATE INDEX idx_product_competitors_product ON product_competitors (product_id);
CREATE INDEX idx_product_competitors_listing ON product_competitors (listing_id);

CREATE TABLE product_keywords (
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  keyword_id TEXT NOT NULL REFERENCES keywords (id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  confidence REAL,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  source_kind TEXT NOT NULL DEFAULT 'search_query',
  PRIMARY KEY (product_id, keyword_id)
);

CREATE INDEX idx_product_keywords_product ON product_keywords (product_id);
CREATE INDEX idx_product_keywords_keyword ON product_keywords (keyword_id);

CREATE TABLE product_tracking_settings (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  cadence TEXT NOT NULL DEFAULT 'manual',
  primary_listing_id TEXT REFERENCES product_listings (id) ON DELETE SET NULL,
  started_at TEXT,
  last_refresh_at TEXT,
  next_refresh_at TEXT,
  last_refresh_status TEXT,
  last_refresh_error TEXT,
  last_refresh_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_product_tracking_next_refresh ON product_tracking_settings (next_refresh_at);
CREATE INDEX idx_product_tracking_primary_listing ON product_tracking_settings (primary_listing_id);
CREATE INDEX idx_product_tracking_last_refresh_task ON product_tracking_settings (last_refresh_task_id);

CREATE TABLE product_listing_evidence (
  product_listing_id TEXT NOT NULL REFERENCES product_listings (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  observed_at TEXT,
  role TEXT NOT NULL DEFAULT 'supporting'
    CHECK (role IN ('primary', 'supporting', 'derived')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (product_listing_id, evidence_id, field_path)
);

CREATE INDEX idx_product_listing_evidence_evidence
  ON product_listing_evidence (evidence_id, field_path);

CREATE TABLE product_listing_observation_evidence (
  observation_id TEXT NOT NULL
    REFERENCES product_listing_observations (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (observation_id, evidence_id, field_path)
);

CREATE INDEX idx_product_listing_observation_evidence_evidence
  ON product_listing_observation_evidence (evidence_id, field_path);

CREATE TABLE seller_observation_evidence (
  seller_observation_id TEXT NOT NULL REFERENCES seller_observations (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (seller_observation_id, evidence_id, field_path)
);

CREATE INDEX idx_seller_observation_evidence_evidence
  ON seller_observation_evidence (evidence_id, field_path);

CREATE TABLE review_evidence (
  review_id TEXT NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (review_id, evidence_id, field_path)
);

CREATE INDEX idx_review_evidence_evidence ON review_evidence (evidence_id, field_path);

-- +goose Down
DROP TABLE IF EXISTS review_evidence;
DROP TABLE IF EXISTS seller_observation_evidence;
DROP TABLE IF EXISTS product_listing_observation_evidence;
DROP TABLE IF EXISTS product_listing_evidence;
DROP TABLE IF EXISTS product_tracking_settings;
DROP TABLE IF EXISTS product_keywords;
DROP TABLE IF EXISTS product_competitors;
DROP TABLE IF EXISTS product_matches;
DROP TABLE IF EXISTS review_aspect_mentions;
DROP TABLE IF EXISTS review_aspect_extractions;
DROP TABLE IF EXISTS review_analysis_jobs;
DROP TABLE IF EXISTS reviews;
DROP TABLE IF EXISTS seller_observations;
DROP TABLE IF EXISTS product_listing_observations;
DROP TABLE IF EXISTS product_listings;
DROP TABLE IF EXISTS sellers;
DROP TABLE IF EXISTS products;
