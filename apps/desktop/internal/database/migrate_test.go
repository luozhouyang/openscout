package database

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

const testNow = "2026-01-01T00:00:00.000Z"

var expectedBusinessTables = []string{
	// 00001 foundation
	"platforms", "markets", "product_categories", "evidence",
	"tasks", "task_attempts", "task_executions", "task_execution_events", "task_execution_commands",
	// 00002 catalog
	"products", "sellers", "product_listings", "product_listing_observations",
	"seller_observations", "reviews", "review_analysis_jobs", "review_aspect_extractions",
	"review_aspect_mentions", "product_matches", "product_competitors", "product_keywords",
	"product_tracking_settings", "product_listing_evidence", "product_listing_observation_evidence",
	"seller_observation_evidence", "review_evidence",
	// 00003 collection
	"collection_result_batches", "collection_raw_records",
	// 00004 discovery
	"keywords", "niches", "keyword_observations", "trend_observations",
	"keyword_serp_snapshots", "keyword_serp_results", "keyword_metric_estimates",
	"niche_keywords", "niche_listings", "opportunities", "opportunity_scores",
	"opportunity_evidence", "opportunity_dimension_assessments", "product_opportunities",
	"market_watch_targets", "market_watch_events",
	"discovery_runs", "keyword_observation_evidence", "trend_observation_evidence",
	"keyword_serp_snapshot_evidence", "keyword_serp_result_evidence",
	"keyword_metric_estimate_evidence",
	// 00005 sourcing / profit
	"suppliers", "supplier_quotes", "cost_profiles", "fee_profiles", "profit_scenarios",
	"supplier_quote_evidence",
	// 00006 social
	"social_ingest_runs", "social_authors", "social_posts", "social_comments",
	"social_post_metrics", "social_post_listings", "social_signals", "social_trend_points",
	"social_post_evidence", "social_comment_evidence", "social_post_metric_evidence",
	"social_post_listing_evidence", "social_trend_point_evidence",
	// 00007 ops / integrations / audit
	"ops_channel_connections", "ops_order_supplier_links", "integration_connections",
	"integration_response_cache", "audit_events",
}

var expectedFTSVirtualTables = []string{
	"product_listing_fts", "review_fts", "seller_fts", "keyword_fts",
	"niche_fts", "social_post_fts", "social_comment_fts",
}

func assertGooseVersion(t *testing.T, db *sql.DB, want int) {
	t.Helper()
	var got int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version`).Scan(&got); err != nil {
		t.Fatalf("read goose version: %v", err)
	}
	if got != want {
		t.Fatalf("goose version = %d, want %d", got, want)
	}
	var applied int
	if err := db.QueryRow(`SELECT count(*) FROM goose_db_version WHERE version_id > 0`).Scan(&applied); err != nil {
		t.Fatalf("count goose versions: %v", err)
	}
	if applied != want {
		t.Fatalf("applied goose records = %d, want %d", applied, want)
	}
}

func mustExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %q: %v", query, err)
	}
}

func queryCount(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var n int
	if err := db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return n
}

func collectSchemaTables(t *testing.T, db *sql.DB) (business, virtual []string) {
	t.Helper()
	rows, err := db.Query(`SELECT name, COALESCE(sql, '') FROM sqlite_master WHERE type = 'table'`)
	if err != nil {
		t.Fatalf("read sqlite_master: %v", err)
	}
	defer rows.Close()

	ftsNames := make(map[string]bool, len(expectedFTSVirtualTables))
	for _, name := range expectedFTSVirtualTables {
		ftsNames[name] = true
	}
	for rows.Next() {
		var name, ddl string
		if err := rows.Scan(&name, &ddl); err != nil {
			t.Fatalf("scan sqlite_master: %v", err)
		}
		if strings.HasPrefix(name, "sqlite_") || name == gooseVersionTable || name == schemaMetaTable {
			continue
		}
		if strings.HasPrefix(strings.ToUpper(strings.TrimSpace(ddl)), "CREATE VIRTUAL TABLE") {
			virtual = append(virtual, name)
			continue
		}
		shadow := false
		for ftsName := range ftsNames {
			if strings.HasPrefix(name, ftsName+"_") {
				shadow = true
				break
			}
		}
		if shadow {
			continue
		}
		business = append(business, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate sqlite_master: %v", err)
	}
	sort.Strings(business)
	sort.Strings(virtual)
	return business, virtual
}

func assertCleanSchemaTables(t *testing.T, db *sql.DB) {
	t.Helper()
	business, virtual := collectSchemaTables(t, db)

	wantBusiness := append([]string(nil), expectedBusinessTables...)
	sort.Strings(wantBusiness)
	if !slices.Equal(business, wantBusiness) {
		t.Fatalf("business tables mismatch:\n got (%d): %v\nwant (%d): %v", len(business), business, len(wantBusiness), wantBusiness)
	}
	if len(business) != 74 {
		t.Fatalf("business table count = %d, want 74", len(business))
	}

	wantVirtual := append([]string(nil), expectedFTSVirtualTables...)
	sort.Strings(wantVirtual)
	if !slices.Equal(virtual, wantVirtual) {
		t.Fatalf("FTS virtual tables mismatch:\n got (%d): %v\nwant (%d): %v", len(virtual), virtual, len(wantVirtual), wantVirtual)
	}
	if len(virtual) != 7 {
		t.Fatalf("FTS virtual table count = %d, want 7", len(virtual))
	}

	var epoch string
	if err := db.QueryRow(`SELECT value FROM schema_meta WHERE key = 'schema_epoch'`).Scan(&epoch); err != nil {
		t.Fatalf("read schema_epoch: %v", err)
	}
	if epoch != "2" {
		t.Fatalf("schema_epoch = %q, want %q", epoch, "2")
	}
}

func assertForeignKeyCheckClean(t *testing.T, db *sql.DB) {
	t.Helper()
	var fkEnabled int
	if err := db.QueryRow(`PRAGMA foreign_keys`).Scan(&fkEnabled); err != nil {
		t.Fatalf("read foreign_keys pragma: %v", err)
	}
	if fkEnabled != 1 {
		t.Fatalf("foreign_keys = %d, want 1", fkEnabled)
	}
	rows, err := db.Query(`PRAGMA foreign_key_check`)
	if err != nil {
		t.Fatalf("foreign_key_check: %v", err)
	}
	defer rows.Close()
	if rows.Next() {
		var table string
		var rowid sql.NullInt64
		var parent string
		var fkid int
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			t.Fatalf("scan foreign_key_check: %v", err)
		}
		t.Fatalf("foreign_key_check violation: table=%s rowid=%v parent=%s fkid=%d", table, rowid, parent, fkid)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("foreign_key_check rows: %v", err)
	}
}

func openMigratedDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "clean.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate fresh db: %v", err)
	}
	return db
}

func seedPlatformAndMarket(t *testing.T, db *sql.DB) {
	t.Helper()
	mustExec(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('plat-1', 'etsy', 'Etsy', 1, ?)`, testNow)
	mustExec(t, db, `INSERT INTO markets (id, country_code, name, currency, language, created_at) VALUES ('mkt-1', 'US', 'United States', 'USD', 'en', ?)`, testNow)
}

func TestMigrateFreshDB(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "new.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err := Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	assertGooseVersion(t, db, 8)
	assertCleanSchemaTables(t, db)
	assertForeignKeyCheckClean(t, db)

	// Legacy tables and removed domains must not exist.
	for _, table := range []string{"platform_listings", "listing_observations", "listing_fts", "task_jobs", "research_reports", "agent_sessions", "stored_images"} {
		if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table); n != 0 {
			t.Fatalf("legacy table %s should not exist", table)
		}
	}

	// External-content FTS triggers must stay usable on the production driver.
	seedPlatformAndMarket(t, db)
	mustExec(t, db, `
		INSERT INTO products (id, canonical_name, created_at, updated_at)
		VALUES ('prod-1', 'Canvas Wall Art', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listings (
			id, product_id, platform_id, market_id, external_id, url, title, description,
			image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES (
			'list-1', 'prod-1', 'plat-1', 'mkt-1', 'ext-1', 'https://example.test/l1',
			'Canvas Wall Art', 'canvas poster print', '[]', '{}', ?, ?
		)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at)
		VALUES ('rev-1', 'list-1', 'review-1', 5, 'canvas print quality', ?, ?)`, testNow, testNow)

	var matches int
	if err := db.QueryRow(`SELECT count(*) FROM product_listing_fts WHERE product_listing_fts MATCH 'canvas'`).Scan(&matches); err != nil {
		t.Fatalf("product_listing_fts query: %v", err)
	}
	if matches != 1 {
		t.Fatalf("product_listing_fts matches = %d, want 1", matches)
	}
	if err := db.QueryRow(`SELECT count(*) FROM review_fts WHERE review_fts MATCH 'quality'`).Scan(&matches); err != nil {
		t.Fatalf("review_fts query: %v", err)
	}
	if matches != 1 {
		t.Fatalf("review_fts matches = %d, want 1", matches)
	}

	mustExec(t, db, `UPDATE product_listings SET title = 'Metal Poster', description = 'metal print' WHERE id = 'list-1'`)
	if err := db.QueryRow(`SELECT count(*) FROM product_listing_fts WHERE product_listing_fts MATCH 'canvas'`).Scan(&matches); err != nil {
		t.Fatal(err)
	}
	if matches != 0 {
		t.Fatalf("product_listing_fts stale matches after update = %d, want 0", matches)
	}
	if err := db.QueryRow(`SELECT count(*) FROM product_listing_fts WHERE product_listing_fts MATCH 'metal'`).Scan(&matches); err != nil {
		t.Fatal(err)
	}
	if matches != 1 {
		t.Fatalf("product_listing_fts metal matches = %d, want 1", matches)
	}

	mustExec(t, db, `DELETE FROM product_listings WHERE id = 'list-1'`)
	if err := db.QueryRow(`SELECT count(*) FROM product_listing_fts WHERE product_listing_fts MATCH 'metal'`).Scan(&matches); err != nil {
		t.Fatal(err)
	}
	if matches != 0 {
		t.Fatalf("product_listing_fts stale matches after delete = %d, want 0", matches)
	}
	if err := db.QueryRow(`SELECT count(*) FROM review_fts WHERE review_fts MATCH 'quality'`).Scan(&matches); err != nil {
		t.Fatal(err)
	}
	if matches != 0 {
		t.Fatalf("review_fts stale matches after cascade delete = %d, want 0", matches)
	}

	if err := Migrate(db); err != nil {
		t.Fatalf("migrate must be idempotent: %v", err)
	}
	assertGooseVersion(t, db, 8)
}

func TestMigrateRejectsLegacySchema(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mustExec(t, db, `
		CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
		INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('hash', 1);
		CREATE TABLE products (id TEXT PRIMARY KEY, canonical_name TEXT NOT NULL);
		INSERT INTO products (id, canonical_name) VALUES ('prod-old', 'Legacy Product');
		CREATE TABLE platform_listings (id TEXT PRIMARY KEY, platform_id TEXT, external_id TEXT);
		INSERT INTO platform_listings (id, platform_id, external_id) VALUES ('list-old', 'etsy', 'e1');
	`)

	err = Migrate(db)
	if err == nil {
		t.Fatal("expected legacy database to be rejected")
	}
	for _, want := range []string{"legacy", "schema_epoch", "rejected"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q missing %q", err.Error(), want)
		}
	}

	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'`); n != 0 {
		t.Fatal("schema_meta must not be created on rejected legacy db")
	}
	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'goose_db_version'`); n != 0 {
		t.Fatal("goose_db_version must not be created on rejected legacy db")
	}
	if n := queryCount(t, db, `SELECT count(*) FROM products`); n != 1 {
		t.Fatalf("legacy products changed: count=%d, want 1", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM platform_listings`); n != 1 {
		t.Fatalf("legacy platform_listings changed: count=%d, want 1", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM __drizzle_migrations`); n != 1 {
		t.Fatalf("legacy __drizzle_migrations changed: count=%d, want 1", n)
	}
}

func TestMigrateRejectsLegacyGooseVersion(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "old-goose.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Exec(`
		CREATE TABLE goose_db_version (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			version_id INTEGER NOT NULL,
			is_applied INTEGER NOT NULL
		);
		INSERT INTO goose_db_version (version_id, is_applied) VALUES (30, 1);
	`); err != nil {
		t.Fatal(err)
	}

	err = Migrate(db)
	if err == nil {
		t.Fatal("expected goose version > baseline to be rejected")
	}
	if !strings.Contains(err.Error(), "newer than") || !strings.Contains(err.Error(), "schema_epoch") {
		t.Fatalf("unexpected error: %v", err)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'`); n != 0 {
		t.Fatal("schema_meta must not be created on rejected db")
	}
	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'products'`); n != 0 {
		t.Fatal("baseline tables must not be created on rejected db")
	}
}

func TestMigrateRejectsUnknownSchemaEpoch(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "epoch1.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mustExec(t, db, `CREATE TABLE schema_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`)
	mustExec(t, db, `INSERT INTO schema_meta (key, value) VALUES ('schema_epoch', '1')`)

	err = Migrate(db)
	if err == nil {
		t.Fatal("expected unknown schema epoch to be rejected")
	}
	if !strings.Contains(err.Error(), "schema_epoch") || !strings.Contains(err.Error(), `"1"`) {
		t.Fatalf("unexpected error: %v", err)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'products'`); n != 0 {
		t.Fatal("baseline tables must not be created for unsupported epoch")
	}
}

func TestCatalogDeleteCascadesAndEvidenceRestriction(t *testing.T) {
	db := openMigratedDB(t)
	seedPlatformAndMarket(t, db)
	mustExec(t, db, `INSERT INTO product_categories (id, name, created_at) VALUES ('cat-1', 'Wall Art', ?)`, testNow)
	mustExec(t, db, `INSERT INTO products (id, canonical_name, category_id, created_at, updated_at) VALUES ('prod-1', 'Canvas Wall Art', 'cat-1', ?, ?)`, testNow, testNow)
	mustExec(t, db, `INSERT INTO sellers (id, platform_id, external_id, name, created_at, updated_at) VALUES ('seller-1', 'plat-1', 'shop-1', 'Studio', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listings (
			id, product_id, platform_id, market_id, seller_id, external_id, url, title,
			image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('list-1', 'prod-1', 'plat-1', 'mkt-1', 'seller-1', 'ext-1',
			'https://example.test/l1', 'Canvas Wall Art', '[]', '{}', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, price, source_id, observation_key, created_at
		) VALUES ('obs-1', 'list-1', ?, 19.5, 'etsy', 'obs-key-1', ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO seller_observations (
			id, seller_id, observed_at, listing_count, total_review_count, average_rating,
			source_id, observation_key, created_at
		) VALUES ('sobs-1', 'seller-1', ?, 10, 100, 4.8, 'etsy', 'seller-obs-key-1', ?)`, testNow, testNow)
	mustExec(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at) VALUES ('rev-1', 'list-1', 'r1', 4.5, 'great', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO evidence (id, source_type, source_id, collected_at, evidence_key, created_at)
		VALUES ('ev-1', 'marketplace', 'etsy', ?, 'evidence-key-1', ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listing_evidence (product_listing_id, evidence_id, field_path, observed_at, role, created_at)
		VALUES ('list-1', 'ev-1', 'title', ?, 'primary', ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listing_observation_evidence (observation_id, evidence_id, field_path, created_at)
		VALUES ('obs-1', 'ev-1', 'price', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO seller_observation_evidence (seller_observation_id, evidence_id, field_path, created_at)
		VALUES ('sobs-1', 'ev-1', 'average_rating', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at)
		VALUES ('rev-1', 'ev-1', 'content', ?)`, testNow)

	// Foreign key enforcement is active.
	if _, err := db.Exec(`
		INSERT INTO product_listings (
			id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('bad-list', 'missing-platform', 'e', 'u', 't', '[]', '{}', ?, ?)`, testNow, testNow); err == nil {
		t.Fatal("expected FK violation for unknown platform")
	}
	if _, err := db.Exec(`
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, source_id, observation_key, created_at
		) VALUES ('bad-obs', 'missing-listing', ?, 'etsy', 'bad-key', ?)`, testNow, testNow); err == nil {
		t.Fatal("expected FK violation for unknown listing")
	}
	if _, err := db.Exec(`
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, source_id, observation_key, created_at
		) VALUES ('dup-obs', 'list-1', ?, 'etsy', 'obs-key-1', ?)`, testNow, testNow); err == nil {
		t.Fatal("expected unique observation_key violation")
	}
	if _, err := db.Exec(`
		INSERT INTO product_listing_evidence (product_listing_id, evidence_id, field_path, role, created_at)
		VALUES ('list-1', 'ev-1', 'price', 'bogus', ?)`, testNow); err == nil {
		t.Fatal("expected role CHECK violation")
	}
	if _, err := db.Exec(`INSERT INTO products (id, canonical_name, created_at, updated_at) VALUES ('bad-prod', '   ', ?, ?)`, testNow, testNow); err == nil {
		t.Fatal("expected canonical_name CHECK violation")
	}

	// Evidence referenced by link tables cannot be deleted (RESTRICT).
	if _, err := db.Exec(`DELETE FROM evidence WHERE id = 'ev-1'`); err == nil {
		t.Fatal("expected evidence delete to be restricted while linked")
	}
	// Platform referenced by listings/sellers cannot be deleted (RESTRICT).
	if _, err := db.Exec(`DELETE FROM platforms WHERE id = 'plat-1'`); err == nil {
		t.Fatal("expected platform delete to be restricted while referenced")
	}

	// Seller deletion nulls the listing seller reference and cascades seller observations.
	mustExec(t, db, `DELETE FROM sellers WHERE id = 'seller-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM product_listings WHERE id = 'list-1' AND seller_id IS NULL`); n != 1 {
		t.Fatalf("product_listings.seller_id should be NULL after seller delete, matches=%d", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM seller_observations`); n != 0 {
		t.Fatalf("seller_observations after seller delete = %d, want 0", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM seller_observation_evidence`); n != 0 {
		t.Fatalf("seller_observation_evidence after seller delete = %d, want 0", n)
	}

	// Deleting the product cascades listings, observations, reviews and link rows; evidence survives.
	mustExec(t, db, `DELETE FROM products WHERE id = 'prod-1'`)
	for _, table := range []string{
		"product_listings", "product_listing_observations", "reviews",
		"product_listing_evidence", "product_listing_observation_evidence", "review_evidence",
	} {
		if n := queryCount(t, db, `SELECT count(*) FROM `+table); n != 0 {
			t.Fatalf("%s after product delete = %d, want 0", table, n)
		}
	}
	if n := queryCount(t, db, `SELECT count(*) FROM evidence WHERE id = 'ev-1'`); n != 1 {
		t.Fatalf("evidence should survive entity cascade delete, count=%d", n)
	}
	mustExec(t, db, `DELETE FROM evidence WHERE id = 'ev-1'`)
	assertForeignKeyCheckClean(t, db)
}

func TestTaskCollectionAndSocialFKs(t *testing.T) {
	db := openMigratedDB(t)
	seedPlatformAndMarket(t, db)

	mustExec(t, db, `
		INSERT INTO tasks (id, type, name, status, created_at, updated_at)
		VALUES ('task-1', 'collection', 'Collect', 'queued', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
		VALUES ('attempt-1', 'task-1', 1, 'running', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, status, created_at, updated_at
		) VALUES ('exec-1', 'task-1', 'attempt-1', 'collection', 'etsy', 'running', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO task_execution_events (id, task_id, attempt_id, execution_id, event_type, created_at)
		VALUES ('event-1', 'task-1', 'attempt-1', 'exec-1', 'started', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO task_execution_commands (id, task_id, attempt_id, execution_id, command_type, state, created_at)
		VALUES ('cmd-1', 'task-1', 'attempt-1', 'exec-1', 'cancel', 'pending', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO collection_result_batches (
			id, task_id, attempt_id, execution_id, platform, collector_type,
			chunk_index, schema_version, status, received_at
		) VALUES ('batch-1', 'task-1', 'attempt-1', 'exec-1', 'etsy', 'etsy.search',
			0, 1, 'received', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO collection_raw_records (
			id, batch_id, task_id, attempt_id, execution_id, platform, collector_type,
			record_index, schema_version, raw_data_json, created_at
		) VALUES ('raw-1', 'batch-1', 'task-1', 'attempt-1', 'exec-1', 'etsy', 'etsy.search',
			0, 1, '{"title":"Canvas"}', ?)`, testNow)

	if _, err := db.Exec(`
		INSERT INTO collection_result_batches (
			id, task_id, attempt_id, execution_id, platform, collector_type,
			page_index, chunk_index, schema_version, status, received_at
		) VALUES ('batch-dup', 'task-1', 'attempt-1', 'exec-1', 'etsy', 'etsy.search',
			0, 0, 1, 'received', ?)`, testNow); err == nil {
		t.Fatal("expected unique (execution_id, page_index, chunk_index) violation")
	}

	mustExec(t, db, `DELETE FROM tasks WHERE id = 'task-1'`)
	for _, table := range []string{
		"task_attempts", "task_executions", "task_execution_events",
		"task_execution_commands", "collection_result_batches", "collection_raw_records",
	} {
		if n := queryCount(t, db, `SELECT count(*) FROM `+table); n != 0 {
			t.Fatalf("%s after task delete = %d, want 0", table, n)
		}
	}

	// Social ingest runs preserve scraped data: deleting a run nulls references.
	mustExec(t, db, `
		INSERT INTO social_ingest_runs (id, kind, access_method, provider, status, created_at)
		VALUES ('run-1', 'capture', 'api', 'anyapi', 'completed', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO social_posts (
			id, platform_id, external_id, kind, url, last_ingest_run_id, first_seen_at, last_seen_at
		) VALUES ('post-1', 'plat-1', 'p1', 'post', 'https://example.test/p1', 'run-1', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO social_comments (
			id, post_id, platform_id, external_id, collected_at, source_run_id
		) VALUES ('comment-1', 'post-1', 'plat-1', 'c1', ?, 'run-1')`, testNow)
	mustExec(t, db, `
		INSERT INTO social_post_metrics (
			id, post_id, observed_at, collected_at, source_run_id
		) VALUES ('metric-1', 'post-1', ?, ?, 'run-1')`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO social_trend_points (
			id, platform_id, provider, term, term_kind, observed_at, source_run_id, created_at
		) VALUES ('trend-1', 'plat-1', 'anyapi', 'wall art', 'hashtag', ?, 'run-1', ?)`, testNow, testNow)

	mustExec(t, db, `DELETE FROM social_ingest_runs WHERE id = 'run-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM social_posts WHERE id = 'post-1' AND last_ingest_run_id IS NULL`); n != 1 {
		t.Fatalf("social_posts should keep row with NULL last_ingest_run_id, matches=%d", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM social_comments WHERE id = 'comment-1' AND source_run_id IS NULL`); n != 1 {
		t.Fatalf("social_comments should keep row with NULL source_run_id, matches=%d", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM social_post_metrics WHERE id = 'metric-1' AND source_run_id IS NULL`); n != 1 {
		t.Fatalf("social_post_metrics should keep row with NULL source_run_id, matches=%d", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM social_trend_points WHERE id = 'trend-1' AND source_run_id IS NULL`); n != 1 {
		t.Fatalf("social_trend_points should keep row with NULL source_run_id, matches=%d", n)
	}

	mustExec(t, db, `DELETE FROM social_posts WHERE id = 'post-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM social_comments`); n != 0 {
		t.Fatalf("social_comments after post delete = %d, want 0", n)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM social_post_metrics`); n != 0 {
		t.Fatalf("social_post_metrics after post delete = %d, want 0", n)
	}
	assertForeignKeyCheckClean(t, db)
}

func TestOpsIntegrationsSchemaAndFKs(t *testing.T) {
	db := openMigratedDB(t)
	seedPlatformAndMarket(t, db)

	mustExec(t, db, `
		INSERT INTO ops_channel_connections (id, platform_id, shop_external_id, created_at, updated_at)
		VALUES ('conn-1', 'plat-1', 'shop-1', ?, ?)`, testNow, testNow)
	var authMethod, marketplace, currency string
	var lastVerified sql.NullString
	if err := db.QueryRow(`
		SELECT auth_method, marketplace, currency, last_verified_at
		  FROM ops_channel_connections WHERE id = 'conn-1'`).Scan(&authMethod, &marketplace, &currency, &lastVerified); err != nil {
		t.Fatal(err)
	}
	if authMethod != "oauth2" || marketplace != "" || currency != "USD" || lastVerified.Valid {
		t.Fatalf("connection defaults mismatch: auth=%q marketplace=%q currency=%q lastVerified=%v", authMethod, marketplace, currency, lastVerified)
	}
	if _, err := db.Exec(`
		INSERT INTO ops_channel_connections (id, platform_id, shop_external_id, created_at, updated_at)
		VALUES ('conn-dup', 'plat-1', 'shop-1', ?, ?)`, testNow, testNow); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique violation for (platform_id, shop_external_id, marketplace), got %v", err)
	}
	mustExec(t, db, `
		INSERT INTO ops_channel_connections (id, platform_id, shop_external_id, marketplace, created_at, updated_at)
		VALUES ('conn-2', 'plat-1', 'shop-1', 'UK', ?, ?)`, testNow, testNow)

	mustExec(t, db, `INSERT INTO suppliers (id, name, created_at) VALUES ('sup-1', 'Supplier', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at)
		VALUES ('conn-1', 'ext-1', 'sup-1', ?)`, testNow)
	var purchaseStatus, linkCurrency, note string
	var purchaseCost sql.NullInt64
	if err := db.QueryRow(`
		SELECT purchase_status, purchase_cost_minor, currency, note
		  FROM ops_order_supplier_links
		 WHERE connection_id = 'conn-1' AND external_order_id = 'ext-1'`).Scan(&purchaseStatus, &purchaseCost, &linkCurrency, &note); err != nil {
		t.Fatal(err)
	}
	if purchaseStatus != "pending" || purchaseCost.Valid || linkCurrency != "USD" || note != "" {
		t.Fatalf("supplier link defaults mismatch: status=%q cost=%v currency=%q note=%q", purchaseStatus, purchaseCost, linkCurrency, note)
	}
	if _, err := db.Exec(`
		INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at)
		VALUES ('conn-1', 'ext-1', 'sup-1', ?)`, testNow); err == nil {
		t.Fatal("expected composite primary key violation for supplier link")
	}
	mustExec(t, db, `
		INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at)
		VALUES ('conn-1', 'ext-2', 'sup-1', ?)`, testNow)
	mustExec(t, db, `
		INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at)
		VALUES ('conn-2', 'ext-3', 'sup-1', ?)`, testNow)

	// Connection delete cascades supplier links.
	mustExec(t, db, `DELETE FROM ops_channel_connections WHERE id = 'conn-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM ops_order_supplier_links WHERE connection_id = 'conn-1'`); n != 0 {
		t.Fatalf("supplier links after connection delete = %d, want 0", n)
	}
	// Supplier delete cascades remaining links.
	mustExec(t, db, `DELETE FROM suppliers WHERE id = 'sup-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM ops_order_supplier_links`); n != 0 {
		t.Fatalf("supplier links after supplier delete = %d, want 0", n)
	}

	// Integration connection deletes cascade response cache entries.
	mustExec(t, db, `
		INSERT INTO integration_connections (id, provider_id, label, created_at, updated_at)
		VALUES ('int-1', 'anyapi', 'AnyAPI', ?, ?)`, testNow, testNow)
	var enabled, cacheEnabled int
	if err := db.QueryRow(`SELECT enabled, cache_enabled FROM integration_connections WHERE id = 'int-1'`).Scan(&enabled, &cacheEnabled); err != nil {
		t.Fatal(err)
	}
	if enabled != 1 || cacheEnabled != 1 {
		t.Fatalf("integration defaults enabled=%d cacheEnabled=%d, want 1/1", enabled, cacheEnabled)
	}
	mustExec(t, db, `
		INSERT INTO integration_response_cache
			(cache_key, provider_id, connection_id, credential_scope, operation, target,
			 response_json, ttl_class, stored_at, expires_at, cost_usd, size_bytes)
		VALUES ('key-1', 'anyapi', 'int-1', 'scope-1', 'schema', 'tiktok.profile',
			'{"output":{}}', 'reference', ?, NULL, 0, 12)`, testNow)
	if n := queryCount(t, db, `SELECT count(*) FROM integration_response_cache`); n != 1 {
		t.Fatalf("cache entries = %d, want 1", n)
	}
	mustExec(t, db, `DELETE FROM integration_connections WHERE id = 'int-1'`)
	if n := queryCount(t, db, `SELECT count(*) FROM integration_response_cache`); n != 0 {
		t.Fatalf("cache entries after connection delete = %d, want 0", n)
	}
	assertForeignKeyCheckClean(t, db)
}

func TestMigrateDownRevertsBaseline(t *testing.T) {
	db := openMigratedDB(t)
	seedPlatformAndMarket(t, db)
	mustExec(t, db, `INSERT INTO products (id, canonical_name, created_at, updated_at) VALUES ('prod-1', 'Canvas Wall Art', ?, ?)`, testNow, testNow)
	mustExec(t, db, `
		INSERT INTO product_listings (
			id, product_id, platform_id, market_id, external_id, url, title,
			image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('list-1', 'prod-1', 'plat-1', 'mkt-1', 'ext-1', 'https://example.test/l1',
			'Canvas Wall Art', '[]', '{}', ?, ?)`, testNow, testNow)
	mustExec(t, db, `INSERT INTO keywords (id, term, normalized_term, created_at) VALUES ('kw-1', 'wall art', 'wall art', ?)`, testNow)
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, created_at) VALUES ('prod-1', 'kw-1', 'search', ?)`, testNow)
	mustExec(t, db, `INSERT INTO tasks (id, type, name, status, created_at, updated_at) VALUES ('task-1', 'collection', 'Collect', 'queued', ?, ?)`, testNow, testNow)
	mustExec(t, db, `INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at) VALUES ('attempt-1', 'task-1', 1, 'running', ?)`, testNow)
	mustExec(t, db, `INSERT INTO task_executions (id, task_id, attempt_id, execution_type, platform, status, created_at, updated_at) VALUES ('exec-1', 'task-1', 'attempt-1', 'collection', 'etsy', 'running', ?, ?)`, testNow, testNow)
	mustExec(t, db, `INSERT INTO collection_result_batches (id, task_id, attempt_id, execution_id, platform, collector_type, chunk_index, schema_version, status, received_at) VALUES ('batch-1', 'task-1', 'attempt-1', 'exec-1', 'etsy', 'etsy.search', 0, 1, 'received', ?)`, testNow)

	subFS, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(
		goose.DialectSQLite3,
		db,
		subFS,
		goose.WithDisableGlobalRegistry(true),
		goose.WithLogger(goose.NopLogger()),
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(context.Background(), 0); err != nil {
		t.Fatalf("down migrations: %v", err)
	}

	business, virtual := collectSchemaTables(t, db)
	if len(business) != 0 || len(virtual) != 0 {
		t.Fatalf("tables remain after down: business=%v virtual=%v", business, virtual)
	}
	if n := queryCount(t, db, `SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'`); n != 0 {
		t.Fatal("schema_meta remains after down")
	}
	var maxVersion int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version`).Scan(&maxVersion); err != nil {
		t.Fatal(err)
	}
	if maxVersion != 0 {
		t.Fatalf("goose version after down = %d, want 0", maxVersion)
	}

	// Re-applying the baseline after a full rollback must succeed again.
	if err := Migrate(db); err != nil {
		t.Fatalf("re-migrate after down: %v", err)
	}
	assertGooseVersion(t, db, 8)
	assertCleanSchemaTables(t, db)
}
