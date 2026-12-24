package repositories

import (
	"database/sql"
	"testing"
)

func gdsoExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func gdsoEnsurePlatform(t *testing.T, db *sql.DB, id string) {
	t.Helper()
	gdsoExec(t, db, `INSERT OR IGNORE INTO platforms (id, name, display_name, enabled, created_at) VALUES (?, ?, ?, 1, '2026-01-01T00:00:00.000Z')`, id, id, id)
}

func gdsoEnsureMarket(t *testing.T, db *sql.DB, id string) {
	t.Helper()
	currency := map[string]string{"US": "USD", "GB": "GBP", "DE": "EUR", "JP": "JPY", "SG": "SGD"}[id]
	if currency == "" {
		currency = "USD"
	}
	gdsoExec(t, db, `INSERT OR IGNORE INTO markets (id, country_code, name, currency, language, created_at) VALUES (?, ?, ?, ?, NULL, '2026-01-01T00:00:00.000Z')`, id, id, id, currency)
}

func gdsoEnsureEvidence(t *testing.T, db *sql.DB, id string) {
	t.Helper()
	gdsoExec(t, db, `
		INSERT OR IGNORE INTO evidence (id, source_type, source_id, observed_at, collected_at, evidence_key, created_at)
		VALUES (?, 'marketplace', 'test-source', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?, '2026-01-01T00:00:00.000Z')`,
		id, id)
}

func gdsoEnsureProduct(t *testing.T, db *sql.DB, id, status, decision string) {
	t.Helper()
	gdsoExec(t, db, `
		INSERT OR IGNORE INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at)
		VALUES (?, ?, 'physical', '{}', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
		id, id, status, decision)
}

func gdsoEnsureListing(t *testing.T, db *sql.DB, id, productID, platformID, externalID, title, now string) {
	t.Helper()
	gdsoEnsurePlatform(t, db, platformID)
	var product any
	if productID != "" {
		gdsoEnsureProduct(t, db, productID, "provisional", "undecided")
		product = productID
	}
	gdsoExec(t, db, `
		INSERT OR IGNORE INTO product_listings (id, product_id, platform_id, external_id, url, title, first_seen_at, last_seen_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, product, platformID, externalID, "https://example.test/"+id, title, now, now)
}

func gdsoEnsureNiche(t *testing.T, db *sql.DB, id, now string) {
	t.Helper()
	gdsoExec(t, db, `INSERT OR IGNORE INTO niches (id, name, created_at) VALUES (?, ?, ?)`, id, id, now)
}
