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
	assertGooseVersion(t, db, 30)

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
	assertGooseVersion(t, db, 30)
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

	// Baseline records the legacy schema, then pending migrations apply; goose ends at version 30.
	// reapplying Drizzle migrations.
	assertGooseVersion(t, db, 30)
	if err := Migrate(db); err != nil {
		t.Fatalf("legacy migrate must be idempotent: %v", err)
	}
	assertGooseVersion(t, db, 30)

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
	assertGooseVersion(t, db, 30)

	// Local mirror tables removed by the API-first cleanup migration.
	removed := []string{
		"ops_sync_cursors",
		"ops_products",
		"orders",
		"order_items",
		"shipping_quote_requests",
		"shipping_quotes",
		"shipments",
		"ops_ad_metrics_daily",
		"order_supplier_links",
	}
	for _, table := range removed {
		var count int
		if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name = ?", table).Scan(&count); err != nil {
			t.Fatalf("check removed table %s: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("expected mirror table %s to be removed", table)
		}
	}

	retained := []string{
		"ops_channel_connections",
		"ops_order_supplier_links",
		"suppliers",
		"audit_events",
	}
	for _, table := range retained {
		var count int
		if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name = ?", table).Scan(&count); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if count != 1 {
			t.Fatalf("expected table %s to exist", table)
		}
	}

	// Connection table keeps its existing columns and gains auth_method,
	// marketplace, currency and last_verified_at.
	connectionColumns := map[string]struct {
		notNull bool
		dflt    string
	}{
		"auth_method":      {notNull: true, dflt: "'oauth2'"},
		"marketplace":      {notNull: true, dflt: "''"},
		"currency":         {notNull: true, dflt: "'USD'"},
		"last_verified_at": {notNull: false},
	}
	for name, want := range connectionColumns {
		var (
			notNull  int
			dflt     sql.NullString
			columnID int
		)
		err := db.QueryRow("SELECT cid, \"notnull\", dflt_value FROM pragma_table_info('ops_channel_connections') WHERE name = ?", name).
			Scan(&columnID, &notNull, &dflt)
		if err != nil {
			t.Fatalf("connection column %s missing: %v", name, err)
		}
		if (notNull == 1) != want.notNull {
			t.Fatalf("connection column %s notnull = %d, want %v", name, notNull, want.notNull)
		}
		if want.dflt != "" && (!dflt.Valid || dflt.String != want.dflt) {
			t.Fatalf("connection column %s default = %+v, want %s", name, dflt, want.dflt)
		}
	}

	// Old unique index is gone; unique index now includes marketplace.
	var oldIndex int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='index' AND name='idx_ops_channel_connections_platform_shop'").Scan(&oldIndex); err != nil {
		t.Fatal(err)
	}
	if oldIndex != 0 {
		t.Fatal("legacy idx_ops_channel_connections_platform_shop should be removed")
	}
	var newIndex int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='index' AND tbl_name='ops_channel_connections' AND sql LIKE '%marketplace%' AND sql LIKE 'CREATE UNIQUE INDEX%'").Scan(&newIndex); err != nil {
		t.Fatal(err)
	}
	if newIndex != 1 {
		t.Fatalf("expected unique index on (platform, shop_external_id, marketplace), found %d", newIndex)
	}

	now := "2026-01-01T00:00:00Z"
	if _, err := db.Exec("INSERT INTO ops_channel_connections (id, platform, shop_external_id, created_at, updated_at) VALUES ('c1', 'etsy', 'shop-1', ?, ?)", now, now); err != nil {
		t.Fatal(err)
	}
	var authMethod, marketplace, currency string
	var lastVerifiedAt sql.NullString
	if err := db.QueryRow("SELECT auth_method, marketplace, currency, last_verified_at FROM ops_channel_connections WHERE id='c1'").Scan(&authMethod, &marketplace, &currency, &lastVerifiedAt); err != nil {
		t.Fatal(err)
	}
	if authMethod != "oauth2" || marketplace != "" || currency != "USD" || lastVerifiedAt.Valid {
		t.Fatalf("connection defaults mismatch: auth=%q marketplace=%q currency=%q lastVerified=%v", authMethod, marketplace, currency, lastVerifiedAt)
	}
	if _, err := db.Exec("INSERT INTO ops_channel_connections (id, platform, shop_external_id, created_at, updated_at) VALUES ('c2', 'etsy', 'shop-1', ?, ?)", now, now); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") {
		t.Fatalf("expected unique constraint on (platform, shop_external_id, marketplace), got %v", err)
	}
	if _, err := db.Exec("INSERT INTO ops_channel_connections (id, platform, shop_external_id, marketplace, created_at, updated_at) VALUES ('c3', 'etsy', 'shop-1', 'UK', ?, ?)", now, now); err != nil {
		t.Fatalf("same shop in another marketplace should be allowed: %v", err)
	}

	// Overlay table keys supplier links by connection + external order.
	if _, err := db.Exec("INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at) VALUES ('c1', 'ext-1', 's1', ?)", now); err != nil {
		t.Fatal(err)
	}
	var (
		status  string
		cost    sql.NullInt64
		linkCur string
		note    string
	)
	if err := db.QueryRow("SELECT purchase_status, purchase_cost_minor, currency, note FROM ops_order_supplier_links WHERE connection_id='c1' AND external_order_id='ext-1'").Scan(&status, &cost, &linkCur, &note); err != nil {
		t.Fatal(err)
	}
	if status != "pending" || cost.Valid || linkCur != "USD" || note != "" {
		t.Fatalf("order supplier link defaults mismatch: status=%q cost=%v currency=%q note=%q", status, cost, linkCur, note)
	}
	if _, err := db.Exec("INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at) VALUES ('c1', 'ext-1', 's2', ?)", now); err == nil || !strings.Contains(strings.ToLower(err.Error()), "unique") && !strings.Contains(strings.ToLower(err.Error()), "constraint") {
		t.Fatalf("expected primary key constraint on (connection_id, external_order_id), got %v", err)
	}
	if _, err := db.Exec("INSERT INTO ops_order_supplier_links (connection_id, external_order_id, supplier_id, updated_at) VALUES ('c1', 'ext-2', 's1', ?)", now); err != nil {
		t.Fatalf("different external order under same connection should insert: %v", err)
	}
}

func TestIntegrationTablesMigrate(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "integrations.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	now := "2026-12-18T00:00:00Z"
	if _, err := db.Exec(`INSERT INTO integration_connections
		(id, provider_id, label, created_at, updated_at)
		VALUES ('int_1', 'anyapi', 'AnyAPI', ?, ?)`, now, now); err != nil {
		t.Fatalf("insert integration connection: %v", err)
	}
	var enabled, cacheEnabled int
	if err := db.QueryRow(`SELECT enabled, cache_enabled FROM integration_connections WHERE id='int_1'`).Scan(&enabled, &cacheEnabled); err != nil {
		t.Fatal(err)
	}
	if enabled != 1 || cacheEnabled != 1 {
		t.Fatalf("defaults enabled=%d cacheEnabled=%d, want 1/1", enabled, cacheEnabled)
	}
	if _, err := db.Exec(`INSERT INTO integration_response_cache
		(cache_key, provider_id, connection_id, credential_scope, operation, target,
		 response_json, ttl_class, stored_at, expires_at, cost_usd, size_bytes)
		VALUES ('key-1', 'anyapi', 'int_1', 'scope-1', 'schema', 'tiktok.profile',
		 '{"output":{}}', 'reference', ?, NULL, 0, 12)`, now); err != nil {
		t.Fatalf("insert cache entry: %v", err)
	}
	var expires sql.NullString
	if err := db.QueryRow(`SELECT expires_at FROM integration_response_cache WHERE cache_key='key-1'`).Scan(&expires); err != nil {
		t.Fatal(err)
	}
	if expires.Valid {
		t.Fatalf("expected nullable expires_at, got %q", expires.String)
	}
}
