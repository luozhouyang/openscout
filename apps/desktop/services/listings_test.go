package services

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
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

func TestListingsServiceReviewSummaryAndReviews(t *testing.T) {
	db := openListingsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	if _, err := db.Exec(`INSERT INTO platform_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, ?)`,
		"l1", "etsy", "e1", "https://etsy.example/1", "Ceramic mug", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO listing_observations (
		id, listing_id, observed_at, review_count, rating, rating_distribution_json, source_id, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"o1", "l1", now, 13, 4.8, `[{"rating":5,"ratio":0.8,"count":10},{"rating":4,"ratio":0.2}]`, "etsy", now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"r1", "l1", "rev1", 5, "Great mug", "en", "US", now, now, "ev-r1"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, country, created_at, collected_at, evidence_id
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"r2", "l1", "rev2", 4, "Nice glaze", "en", "US", "2026-12-17T00:00:00.000Z", now, "ev-r2"); err != nil {
		t.Fatal(err)
	}

	svc := NewListingsService(db)
	summary, err := svc.GetReviewSummary(ListingReviewSummaryInput{ListingID: " l1 "})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Status != "ok" || summary.CollectedReviewCount != 2 || summary.DeclaredReviewCount == nil ||
		*summary.DeclaredReviewCount != 13 || summary.DeclaredAverageRating == nil ||
		*summary.DeclaredAverageRating != 4.8 || summary.AverageRating == nil || *summary.AverageRating != 4.5 {
		t.Fatalf("listing review summary = %+v", summary)
	}
	if len(summary.DeclaredRatingDistribution) != 2 {
		t.Fatalf("declared distribution = %+v", summary.DeclaredRatingDistribution)
	}
	top := summary.DeclaredRatingDistribution[0]
	if top.Rating != 5 || top.Ratio == nil || *top.Ratio != 0.8 || top.Count == nil || *top.Count != 10 {
		t.Fatalf("top declared bucket = %+v", top)
	}
	four := summary.DeclaredRatingDistribution[1]
	if four.Rating != 4 || four.Ratio == nil || *four.Ratio != 0.2 || four.Count != nil {
		t.Fatalf("four declared bucket = %+v", four)
	}

	page, err := svc.ListReviews(ListingReviewsInput{ListingID: "l1", Limit: 1, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 2 || len(page.Items) != 1 {
		t.Fatalf("listing review page = %+v", page)
	}
	item := page.Items[0]
	if item.ID != "r1" || item.ListingID != "l1" || item.Platform != "etsy" ||
		item.ListingTitle != "Ceramic mug" || item.ListingURL != "https://etsy.example/1" ||
		item.Content != "Great mug" || item.Language == nil || *item.Language != "en" ||
		item.Country == nil || *item.Country != "US" {
		t.Fatalf("listing review item = %+v", item)
	}
	second, err := svc.ListReviews(ListingReviewsInput{ListingID: "l1", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if second.Total != 2 || len(second.Items) != 1 || second.Items[0].ID != "r2" {
		t.Fatalf("second listing review page = %+v", second)
	}

	_, err = svc.GetReviewSummary(ListingReviewSummaryInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetReviewSummary(ListingReviewSummaryInput{ListingID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.ListReviews(ListingReviewsInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListReviews(ListingReviewsInput{ListingID: "l1", Limit: 101})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListReviews(ListingReviewsInput{ListingID: "l1", Offset: -1})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListReviews(ListingReviewsInput{ListingID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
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
