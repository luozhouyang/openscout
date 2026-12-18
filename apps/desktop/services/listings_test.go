package services

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

func openListingsServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "listings.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestListingsServicePlatformOptionsUsesPersistedListings(t *testing.T) {
	db := openListingsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	if _, err := db.Exec(`INSERT INTO platform_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, ?)`,
		"l1", "etsy", "e1", "https://etsy.example/1", "Ceramic mug", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO platform_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, ?)`,
		"l2", "amazon", "a1", "https://amazon.example/1", "Travel mug", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO platform_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, ?)`,
		"l3", "etsy", "e2", "https://etsy.example/2", "Blue mug", now, now); err != nil {
		t.Fatal(err)
	}

	svc := NewListingsService(db)
	options, err := svc.ListPlatforms()
	if err != nil {
		t.Fatal(err)
	}
	if len(options) != 2 {
		t.Fatalf("options = %+v, want 2", options)
	}
	if options[0].ID != "amazon" || options[0].DisplayName != "Amazon" || options[0].Count != 1 {
		t.Fatalf("unexpected amazon option: %+v", options[0])
	}
	if options[1].ID != "etsy" || options[1].DisplayName != "Etsy" || options[1].Count != 2 {
		t.Fatalf("unexpected etsy option: %+v", options[1])
	}
}

func TestListingsServiceDeleteRemovesListingsAndDependents(t *testing.T) {
	db := openListingsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	for _, id := range []string{"l1", "l2"} {
		if _, err := db.Exec(`INSERT INTO platform_listings (
			id, platform_id, external_id, url, title, image_urls_json, attributes_json,
			first_seen_at, last_seen_at
		) VALUES (?, 'etsy', ?, ?, ?, '[]', '{}', ?, ?)`,
			id, "ext-"+id, "https://etsy.example/"+id, "Mug "+id, now, now); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO listing_observations (
		id, listing_id, observed_at, source_id, created_at
	) VALUES ('obs1', 'l1', ?, 'etsy', ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO reviews (
		id, listing_id, external_id, rating, content, created_at, collected_at
	) VALUES ('r1', 'l1', 'rev1', 5, 'Great', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO product_matches (
		id, source_listing_id, target_listing_id, match_type, confidence, matching_method, created_at
	) VALUES ('m1', 'l1', 'l2', 'same', 0.9, 'manual', ?)`, now); err != nil {
		t.Fatal(err)
	}

	svc := NewListingsService(db)
	result, err := svc.Delete(ListingsDeleteInput{IDs: []string{" l1 ", "l1", "missing"}})
	if err != nil {
		t.Fatal(err)
	}
	if result.Deleted != 1 {
		t.Fatalf("deleted = %d, want 1", result.Deleted)
	}
	checks := map[string]int{
		"platform_listings WHERE id='l1'":                                        0,
		"platform_listings WHERE id='l2'":                                        1,
		"listing_observations WHERE listing_id='l1'":                             0,
		"reviews WHERE listing_id='l1'":                                          0,
		"product_matches WHERE source_listing_id='l1' OR target_listing_id='l1'": 0,
	}
	for query, want := range checks {
		var got int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + query).Scan(&got); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		if got != want {
			t.Fatalf("%s = %d, want %d", query, got, want)
		}
	}
	if _, err := repositories.NewListings(db).ListAll(t.Context()); err != nil {
		t.Fatal(err)
	}
}
