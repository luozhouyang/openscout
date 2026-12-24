-- Migration 00005: suppliers, sourcing, cost and fee profiles.
-- +goose Up
CREATE TABLE suppliers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  platform TEXT,
  url TEXT,
  country TEXT,
  contact TEXT,
  minimum_order_quantity INTEGER,
  lead_time_days INTEGER,
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  verified_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_suppliers_name ON suppliers (name);
CREATE INDEX idx_suppliers_platform ON suppliers (platform);
CREATE INDEX idx_suppliers_verification ON suppliers (verification_status);

CREATE TABLE supplier_quotes (
  id TEXT PRIMARY KEY NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products (id) ON DELETE CASCADE,
  unit_price REAL NOT NULL,
  currency TEXT NOT NULL,
  minimum_order_quantity INTEGER NOT NULL,
  lead_time_days INTEGER,
  source_url TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_supplier_quotes_supplier ON supplier_quotes (supplier_id);
CREATE INDEX idx_supplier_quotes_product ON supplier_quotes (product_id);
CREATE INDEX idx_supplier_quotes_unit_price ON supplier_quotes (unit_price);

CREATE TABLE cost_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT REFERENCES products (id) ON DELETE CASCADE,
  purchase_cost REAL NOT NULL DEFAULT 0,
  production_cost REAL NOT NULL DEFAULT 0,
  packaging_cost REAL NOT NULL DEFAULT 0,
  inbound_shipping REAL NOT NULL DEFAULT 0,
  outbound_shipping REAL NOT NULL DEFAULT 0,
  platform_fees REAL NOT NULL DEFAULT 0,
  payment_fees REAL NOT NULL DEFAULT 0,
  advertising_cost REAL NOT NULL DEFAULT 0,
  refund_allowance REAL NOT NULL DEFAULT 0,
  tax_cost REAL NOT NULL DEFAULT 0,
  other_costs REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_cost_profiles_product ON cost_profiles (product_id);

CREATE TABLE fee_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL REFERENCES platforms (id) ON DELETE RESTRICT,
  market_id TEXT NOT NULL REFERENCES markets (id) ON DELETE RESTRICT,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  transaction_fee_rate REAL,
  payment_fee_rate REAL,
  fixed_payment_fee REAL,
  listing_fee REAL,
  referral_fee_rate REAL,
  advertising_fee_model TEXT,
  source_url TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_fee_profiles_effective_from ON fee_profiles (effective_from);
CREATE INDEX idx_fee_profiles_platform_market ON fee_profiles (platform_id, market_id);
CREATE INDEX idx_fee_profiles_platform ON fee_profiles (platform_id);
CREATE INDEX idx_fee_profiles_market ON fee_profiles (market_id);

CREATE TABLE profit_scenarios (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  input_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  product_id TEXT REFERENCES products (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_profit_scenarios_product ON profit_scenarios (product_id);
CREATE INDEX idx_profit_scenarios_created_at ON profit_scenarios (created_at);

CREATE TABLE supplier_quote_evidence (
  supplier_quote_id TEXT NOT NULL REFERENCES supplier_quotes (id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence (id) ON DELETE RESTRICT,
  field_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (supplier_quote_id, evidence_id, field_path)
);

CREATE INDEX idx_supplier_quote_evidence_evidence
  ON supplier_quote_evidence (evidence_id, field_path);

-- +goose Down
DROP TABLE IF EXISTS supplier_quote_evidence;
DROP TABLE IF EXISTS profit_scenarios;
DROP TABLE IF EXISTS fee_profiles;
DROP TABLE IF EXISTS cost_profiles;
DROP TABLE IF EXISTS supplier_quotes;
DROP TABLE IF EXISTS suppliers;
