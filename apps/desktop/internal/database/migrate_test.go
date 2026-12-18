package database

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read %s: %v", src, err)
	}
	if err := os.WriteFile(dst, data, 0o600); err != nil {
		t.Fatalf("write %s: %v", dst, err)
	}
}

func copyLegacyFixture(t *testing.T) string {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "legacy.db")
	copyFile(t, filepath.Join("testdata", "legacy-openscout.db"), dst)
	return dst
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

func TestMigrateFreshDB(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "new.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}

	for _, table := range []string{"products", "platforms", "platform_listings", "reviews", "task_jobs", "listing_fts", "review_fts"} {
		var n int
		if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("table %s missing", table)
		}
	}
	assertGooseVersion(t, db, 26)

	// FTS5 triggers must stay usable on the production driver.
	if _, err := db.Exec(`
		INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES ('p1', 'etsy', 'Etsy', 1, '2026-01-01T00:00:00.000Z');
		INSERT INTO platform_listings (
			id, platform_id, external_id, url, title, description,
			image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES (
			'l1', 'p1', 'e1', 'https://example.test/l1', 'Canvas Wall Art', 'canvas poster print',
			'[]', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
		);
	`); err != nil {
		t.Fatalf("insert listing: %v", err)
	}
	var matches int
	if err := db.QueryRow(`SELECT count(*) FROM listing_fts WHERE listing_fts MATCH 'canvas'`).Scan(&matches); err != nil {
		t.Fatalf("fts match after insert: %v", err)
	}
	if matches != 1 {
		t.Fatalf("listing_fts matches = %d, want 1", matches)
	}
	if _, err := db.Exec(`UPDATE platform_listings SET title = 'Metal Poster', description = 'metal print' WHERE id = 'l1'`); err != nil {
		t.Fatalf("update listing: %v", err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM listing_fts WHERE listing_fts MATCH 'canvas'`).Scan(&matches); err != nil {
		t.Fatalf("fts match after update: %v", err)
	}
	if matches != 0 {
		t.Fatalf("listing_fts matches after update = %d, want 0", matches)
	}
	if err := db.QueryRow(`SELECT count(*) FROM listing_fts WHERE listing_fts MATCH 'metal'`).Scan(&matches); err != nil {
		t.Fatalf("fts match after update (metal): %v", err)
	}
	if matches != 1 {
		t.Fatalf("listing_fts metal matches = %d, want 1", matches)
	}

	if err := Migrate(db); err != nil {
		t.Fatalf("migrate must be idempotent: %v", err)
	}
	assertGooseVersion(t, db, 26)
}

func TestMigrateLegacyDB(t *testing.T) {
	db, err := Open(copyLegacyFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	// Sanity check the legacy fixture shape.
	var drizzleCount int
	if err := db.QueryRow(`SELECT count(*) FROM __drizzle_migrations`).Scan(&drizzleCount); err != nil {
		t.Fatal(err)
	}
	if drizzleCount != 23 {
		t.Fatalf("fixture __drizzle_migrations = %d, want 23", drizzleCount)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate legacy db: %v", err)
	}

	var products int
	if err := db.QueryRow(`SELECT count(*) FROM products`).Scan(&products); err != nil {
		t.Fatalf("products query failed: %v", err)
	}
	if products != 2 {
		t.Fatalf("legacy products count = %d, want 2", products)
	}

	var name, notes string
	if err := db.QueryRow(`SELECT canonical_name, notes FROM products WHERE id = 'product-1'`).Scan(&name, &notes); err != nil {
		t.Fatalf("legacy product row: %v", err)
	}
	if name != "Canvas Wall Art" || notes != "legacy note" {
		t.Fatalf("legacy product data changed: name=%q notes=%q", name, notes)
	}

	var listings, reviews, jobs int
	if err := db.QueryRow(`SELECT count(*) FROM platform_listings`).Scan(&listings); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM reviews`).Scan(&reviews); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM task_jobs`).Scan(&jobs); err != nil {
		t.Fatal(err)
	}
	if listings != 2 || reviews != 1 || jobs != 1 {
		t.Fatalf("legacy counts listings=%d reviews=%d jobs=%d, want 2/1/1", listings, reviews, jobs)
	}

	var ftsMatches int
	if err := db.QueryRow(`SELECT count(*) FROM listing_fts WHERE listing_fts MATCH 'canvas'`).Scan(&ftsMatches); err != nil {
		t.Fatalf("legacy listing_fts query: %v", err)
	}
	if ftsMatches != 1 {
		t.Fatalf("legacy listing_fts matches = %d, want 1", ftsMatches)
	}
	if err := db.QueryRow(`SELECT count(*) FROM review_fts WHERE review_fts MATCH 'canvas'`).Scan(&ftsMatches); err != nil {
		t.Fatalf("legacy review_fts query: %v", err)
	}
	if ftsMatches != 1 {
		t.Fatalf("legacy review_fts matches = %d, want 1", ftsMatches)
	}

	// Baseline records the legacy schema, then pending migrations apply; goose ends at version 25.
	// reapplying Drizzle migrations.
	assertGooseVersion(t, db, 26)
	if err := Migrate(db); err != nil {
		t.Fatalf("legacy migrate must be idempotent: %v", err)
	}
	assertGooseVersion(t, db, 26)

	if err := db.QueryRow(`SELECT count(*) FROM __drizzle_migrations`).Scan(&drizzleCount); err != nil {
		t.Fatal(err)
	}
	if drizzleCount != 23 {
		t.Fatalf("__drizzle_migrations changed to %d", drizzleCount)
	}
}

func TestMigrateLegacySchemaMismatch(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "bad-legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`
		CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
		INSERT INTO __drizzle_migrations(hash, created_at) VALUES ('h', 1);
		CREATE TABLE products (id text PRIMARY KEY);
	`); err != nil {
		t.Fatal(err)
	}
	err = Migrate(db)
	if err == nil {
		t.Fatal("expected schema mismatch error")
	}
	if !strings.Contains(err.Error(), "legacy schema mismatch") {
		t.Fatalf("unexpected error: %v", err)
	}
	var gooseTable int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='goose_db_version'`).Scan(&gooseTable); err != nil {
		t.Fatal(err)
	}
	if gooseTable != 0 {
		t.Fatalf("goose_db_version should not be created for mismatched legacy db")
	}
}

func TestMigrateOpsWorkspaceSchema(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate ops db: %v", err)
	}
	assertGooseVersion(t, db, 26)

	tables := []string{
		"ops_channel_connections",
		"ops_sync_cursors",
		"ops_products",
		"orders",
		"order_items",
		"order_supplier_links",
		"shipping_quote_requests",
		"shipping_quotes",
		"shipments",
		"ops_ad_metrics_daily",
		"audit_events",
		"suppliers",
	}
	for _, table := range tables {
		var count int
		if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name = ?", table).Scan(&count); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if count != 1 {
			t.Fatalf("expected ops table %s to exist", table)
		}
	}

	now := "2026-01-01T00:00:00Z"
	if _, err := db.Exec("INSERT INTO ops_channel_connections (id, platform, shop_external_id, created_at, updated_at) VALUES ('c1', 'etsy', 'shop-1', ?, ?)", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO ops_channel_connections (id, platform, shop_external_id, created_at, updated_at) VALUES ('c2', 'etsy', 'shop-1', ?, ?)", now, now); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique constraint on (platform, shop_external_id), got %v", err)
	}

	prodSQL := "INSERT INTO ops_products (id, connection_id, external_listing_id, title, synced_at, created_at, updated_at) VALUES (?, 'c1', 'listing-1', 'Title', ?, ?, ?)"
	if _, err := db.Exec(prodSQL, "p1", now, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(prodSQL, "p2", now, now, now); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique constraint on (connection_id, external_listing_id), got %v", err)
	}

	shipSQL := "INSERT INTO shipments (id, order_id, idempotency_key, created_at, updated_at) VALUES (?, 'o1', ?, ?, ?)"
	if _, err := db.Exec(shipSQL, "s1", "key-1", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(shipSQL, "s2", "key-2", now, now); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique constraint on shipments.order_id, got %v", err)
	}

	metricSQL := "INSERT INTO ops_ad_metrics_daily (id, connection_id, campaign_id, date) VALUES (?, 'c1', 'camp-1', '2026-01-01')"
	if _, err := db.Exec(metricSQL, "m1"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(metricSQL, "m2"); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique constraint on ad metrics, got %v", err)
	}
}
