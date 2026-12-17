package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
)

func mustExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func seedProductGraph(t *testing.T, db *sql.DB) {
	t.Helper()
	ctx := context.Background()
	repo := NewProducts(db)
	now := "2026-01-05T00:00:00.000Z"
	for _, p := range []Product{
		{ID: "p1", CanonicalName: "Alpha Mug", Description: strPtr("desc"), ProductType: "physical",
			AttributesJSON: `{"color":"blue"}`, Status: "provisional", Decision: "watch",
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-04T00:00:00.000Z"},
		{ID: "p2", CanonicalName: "Beta Lamp", ProductType: "unknown", AttributesJSON: "{}",
			Status: "confirmed", Decision: "pursue",
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-03T00:00:00.000Z"},
		{ID: "p3", CanonicalName: "Archived Box", ProductType: "unknown", AttributesJSON: "{}",
			Status: "archived", Decision: "reject",
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-02T00:00:00.000Z"},
	} {
		if err := repo.Create(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	if err := NewPlatforms(db).Create(ctx, Platform{ID: "platform-etsy", Name: "etsy", DisplayName: "Etsy", Enabled: true, CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := NewPlatforms(db).Create(ctx, Platform{ID: "platform-amazon", Name: "amazon", DisplayName: "Amazon", Enabled: true, CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `INSERT INTO sellers (id, platform, external_id, name, shop_url, logo_url, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, "s1", "platform-etsy", "ext-s1", "Seller One", "https://shop.example", "https://logo.example/x.png", now, now)
	mustExec(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, market_id, external_id, url, title, description, price, currency,
		seller_id, category, image_urls_json, attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "p1", "platform-etsy", "US", "ext-l1", "https://example/l1", "Alpha Mug Listing", "listing desc",
		19.5, "USD", "s1", "mugs", `["https://img.example/1.jpg"]`, `{"size":"large"}`,
		"2026-01-01T00:00:00.000Z", "2026-01-04T00:00:00.000Z")
	mustExec(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, external_id, url, title, description, price, currency,
		image_urls_json, attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l2", "p1", "platform-amazon", "ext-l2", "https://example/l2", "Alpha Mug Amazon", nil,
		25, "USD", `[]`, `{}`, "2026-01-02T00:00:00.000Z", "2026-01-05T00:00:00.000Z")
	mustExec(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l3", "p2", "platform-etsy", "ext-l3", "https://example/l3", "Beta Lamp Listing",
		`[]`, `{}`, "2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z")
	mustExec(t, db, `INSERT INTO listing_observations (id, listing_id, observed_at, price, currency, review_count, rating, source_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, "o1", "l1", "2026-01-04T00:00:00.000Z", 19.5, "USD", 10, 4.5, "src", now)
	mustExec(t, db, `INSERT INTO listing_observations (id, listing_id, observed_at, price, currency, review_count, rating, source_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, "o2", "l2", "2026-01-05T00:00:00.000Z", 25, "USD", 5, 4.0, "src", now)
	mustExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES (?, ?, ?, ?, ?)`,
		"k1", "ceramic mug", "ceramic mug", "US", now)
	mustExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES (?, ?, ?, ?, ?)`,
		"k2", "lamp", "lamp", nil, now)
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "p1", "k1", "manual", "confirmed", "manual", 0.9, now)
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "p2", "k2", "derived", "proposed", "search_query", now)
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "p3", "k2", "derived", "confirmed", "search_query", now)
	mustExec(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, score, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "opp1", "Mug Opportunity", "[]", "[]", "validated", 0.8, now)
	mustExec(t, db, `INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
		VALUES (?, ?, ?, ?)`, "p1", "opp1", "manual", now)
	mustExec(t, db, `INSERT INTO profit_scenarios (id, name, input_json, result_json, product_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "ps1", "Scenario", "{}", `{"netMargin":0.35}`, "p1", now)
	mustExec(t, db, `INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json)
		VALUES (?, ?, ?, ?, ?)`, "ev1", "listing", "l1", now, `{"k":"v"}`)
	mustExec(t, db, `UPDATE listing_observations SET evidence_id = 'ev1' WHERE id = 'o1'`)
	mustExec(t, db, `INSERT INTO product_matches (id, source_listing_id, target_listing_id, match_type, confidence, matching_method, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "m1", "l1", "l3", "same_product", 0.77, "attribute", now)
}

func TestProductsFilteredListSummaryAndFacets(t *testing.T) {
	db := openTestDB(t)
	seedProductGraph(t, db)
	repo := NewProducts(db)
	ctx := context.Background()

	result, err := repo.ListFiltered(ctx, ProductListQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 2 || len(result.Items) != 2 {
		t.Fatalf("default list total=%d items=%d, want 2/2 (archived hidden)", result.Total, len(result.Items))
	}
	var p1 *ProductListRow
	for i := range result.Items {
		if result.Items[i].ID == "p1" {
			p1 = &result.Items[i]
		}
	}
	if p1 == nil {
		t.Fatal("p1 missing from list")
	}
	if len(p1.Platforms) != 2 || p1.Platforms[0] != "platform-amazon" || p1.Platforms[1] != "platform-etsy" {
		t.Fatalf("platforms = %v", p1.Platforms)
	}
	if p1.ListingCount != 2 {
		t.Fatalf("listingCount = %d, want 2", p1.ListingCount)
	}
	if len(p1.PriceRanges) != 1 || p1.PriceRanges[0].Min != 19.5 || p1.PriceRanges[0].Max != 25 || p1.PriceRanges[0].Count != 2 {
		t.Fatalf("priceRanges = %+v", p1.PriceRanges)
	}
	if p1.ThumbnailURL == nil || *p1.ThumbnailURL != "https://img.example/1.jpg" {
		t.Fatalf("thumbnail = %v", p1.ThumbnailURL)
	}
	if p1.ReviewCount == nil || *p1.ReviewCount != 15 {
		t.Fatalf("reviewCount = %v, want 15", p1.ReviewCount)
	}
	if p1.ReviewCoverage != 1 || p1.RatingCoverage != 1 {
		t.Fatalf("coverage = %v/%v, want 1/1", p1.ReviewCoverage, p1.RatingCoverage)
	}
	if p1.AverageRating == nil || *p1.AverageRating < 4.2 || *p1.AverageRating > 4.4 {
		t.Fatalf("averageRating = %v", p1.AverageRating)
	}
	if p1.OpportunityScore == nil || *p1.OpportunityScore != 0.8 {
		t.Fatalf("opportunityScore = %v", p1.OpportunityScore)
	}
	if p1.ProfitMargin == nil || *p1.ProfitMargin != 0.35 {
		t.Fatalf("profitMargin = %v", p1.ProfitMargin)
	}
	if p1.FirstSeenAt == nil || p1.LastSeenAt == nil || *p1.LastSeenAt != "2026-01-05T00:00:00.000Z" {
		t.Fatalf("seen = %v/%v", p1.FirstSeenAt, p1.LastSeenAt)
	}
	if len(p1.Keywords) != 1 || p1.Keywords[0].KeywordID != "k1" || p1.Keywords[0].Status != "confirmed" {
		t.Fatalf("keywords = %+v", p1.Keywords)
	}

	archived, err := repo.ListFiltered(ctx, ProductListQuery{IncludeArchived: true, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if archived.Total != 3 || len(archived.Items) != 3 {
		t.Fatalf("includeArchived total=%d items=%d, want 3/3", archived.Total, len(archived.Items))
	}

	byQuery, err := repo.ListFiltered(ctx, ProductListQuery{Query: "mug", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byQuery.Total != 1 || byQuery.Items[0].ID != "p1" {
		t.Fatalf("query mug = %+v", byQuery)
	}
	byTitle, err := repo.ListFiltered(ctx, ProductListQuery{Query: "Listing", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byTitle.Total != 2 {
		t.Fatalf("title query total=%d, want 2", byTitle.Total)
	}
	byPlatform, err := repo.ListFiltered(ctx, ProductListQuery{PlatformID: "platform-etsy", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byPlatform.Total != 2 {
		t.Fatalf("platform filter total=%d, want 2", byPlatform.Total)
	}
	byKeyword, err := repo.ListFiltered(ctx, ProductListQuery{KeywordID: "k1", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byKeyword.Total != 1 || byKeyword.Items[0].ID != "p1" {
		t.Fatalf("keyword filter = %+v", byKeyword)
	}
	byStatus, err := repo.ListFiltered(ctx, ProductListQuery{Status: "confirmed", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byStatus.Total != 1 || byStatus.Items[0].ID != "p2" {
		t.Fatalf("status filter = %+v", byStatus)
	}
	byDecision, err := repo.ListFiltered(ctx, ProductListQuery{Decision: "watch", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if byDecision.Total != 1 || byDecision.Items[0].ID != "p1" {
		t.Fatalf("decision filter = %+v", byDecision)
	}
	sorted, err := repo.ListFiltered(ctx, ProductListQuery{Sort: "name", Limit: 1, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if sorted.Total != 2 || len(sorted.Items) != 1 || sorted.Items[0].ID != "p1" {
		t.Fatalf("name sort page = %+v", sorted)
	}
	page2, err := repo.ListFiltered(ctx, ProductListQuery{Sort: "name", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(page2.Items) != 1 || page2.Items[0].ID != "p2" {
		t.Fatalf("name sort page2 = %+v", page2)
	}

	summary, err := repo.Summary(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if summary.ListingCount != 2 || summary.ReviewCount == nil || *summary.ReviewCount != 15 {
		t.Fatalf("summary = %+v", summary)
	}

	facets, err := repo.ListKeywordFacets(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(facets) != 2 {
		t.Fatalf("facets = %+v, want 2 (archived excluded)", facets)
	}
	if facets[0].KeywordID != "k1" || facets[0].ProductCount != 1 || facets[1].KeywordID != "k2" {
		t.Fatalf("facets order/count = %+v", facets)
	}
}

func TestProductsUpdateNullableAndDeleteCleanup(t *testing.T) {
	db := openTestDB(t)
	seedProductGraph(t, db)
	repo := NewProducts(db)
	ctx := context.Background()

	name := "Renamed Mug"
	status := "confirmed"
	decision := "pursue"
	notes := "note"
	updated, err := repo.Update(ctx, "p1", ProductPatch{
		CanonicalName: &name,
		Description:   StringPatch{Set: true, Value: nil},
		Notes:         StringPatch{Set: true, Value: &notes},
		Status:        &status,
		Decision:      &decision,
	}, "2026-02-01T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if updated.CanonicalName != name || updated.Description != nil || updated.Notes == nil || *updated.Notes != "note" {
		t.Fatalf("updated = %+v", updated)
	}
	if updated.Status != "confirmed" || updated.Decision != "pursue" || updated.UpdatedAt != "2026-02-01T00:00:00.000Z" {
		t.Fatalf("fields not updated: %+v", updated)
	}
	if _, err := repo.Update(ctx, "missing", ProductPatch{}, "2026-02-01T00:00:00.000Z"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("update missing err = %v, want sql.ErrNoRows", err)
	}

	// Deleting p1 cleans listings, links, observation-linked evidence refs, tracking, etc.
	mustExec(t, db, `INSERT INTO product_tracking_settings (product_id, cadence, started_at, created_at, updated_at)
		VALUES ('p1', 'manual', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`)
	deleted, err := repo.Delete(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if !deleted {
		t.Fatal("Delete p1 = false")
	}
	deleted, err = repo.Delete(ctx, "p1")
	if err != nil || deleted {
		t.Fatalf("second Delete = %v, %v; want false, nil", deleted, err)
	}
	if _, err := repo.Get(ctx, "p1"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("Get deleted p1 err = %v", err)
	}
	for _, query := range []string{
		`SELECT COUNT(*) FROM platform_listings WHERE product_id = 'p1'`,
		`SELECT COUNT(*) FROM product_keywords WHERE product_id = 'p1'`,
		`SELECT COUNT(*) FROM product_opportunities WHERE product_id = 'p1'`,
		`SELECT COUNT(*) FROM product_tracking_settings WHERE product_id = 'p1'`,
		`SELECT COUNT(*) FROM profit_scenarios WHERE product_id = 'p1'`,
		`SELECT COUNT(*) FROM listing_observations WHERE listing_id IN ('l1','l2')`,
		`SELECT COUNT(*) FROM product_matches WHERE id = 'm1'`,
	} {
		var n int
		if err := db.QueryRow(query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Fatalf("%s = %d, want 0", query, n)
		}
	}
}

func TestProductDetailQueriesAndLinks(t *testing.T) {
	db := openTestDB(t)
	seedProductGraph(t, db)
	repo := NewProducts(db)
	ctx := context.Background()
	now := "2026-02-01T00:00:00.000Z"

	listings, err := repo.ListingsByProduct(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(listings) != 2 {
		t.Fatalf("listings len = %d", len(listings))
	}
	if listings[0].ID != "l2" || listings[1].ID != "l1" {
		t.Fatalf("listing order = %s,%s", listings[0].ID, listings[1].ID)
	}
	if listings[1].Seller == nil || listings[1].Seller.Name == nil || *listings[1].Seller.Name != "Seller One" {
		t.Fatalf("seller summary = %+v", listings[1].Seller)
	}
	if len(listings[1].ImageURLs) != 1 || listings[1].Attributes["size"] != "large" || listings[1].Price == nil || *listings[1].Price != 19.5 {
		t.Fatalf("listing fields = %+v", listings[1])
	}

	keywords, warnings, err := repo.KeywordLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(keywords) != 1 || keywords[0].Term != "ceramic mug" || keywords[0].SourceKind != "manual" || len(warnings) != 0 {
		t.Fatalf("keyword links = %+v warnings=%v", keywords, warnings)
	}
	// A dangling link is skipped with a warning.
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at)
		VALUES ('p1', 'missing-k', 'derived', 'proposed', 'search_query', ?)`, now)
	keywords, warnings, err = repo.KeywordLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(keywords) != 1 || len(warnings) != 1 {
		t.Fatalf("dangling keyword links=%+v warnings=%v", keywords, warnings)
	}

	// Competitor and opportunity links plus missing-target warnings.
	mustExec(t, db, `INSERT INTO product_competitors (product_id, listing_id, origin, status, confidence, created_at)
		VALUES ('p1', 'l3', 'manual', 'proposed', 0.5, ?)`, now)
	mustExec(t, db, `INSERT INTO product_competitors (product_id, listing_id, origin, status, created_at)
		VALUES ('p1', 'missing-l', 'manual', 'proposed', ?)`, now)
	competitors, warnings, err := repo.CompetitorLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(competitors) != 1 || competitors[0].Title != "Beta Lamp Listing" || competitors[0].Platform != "platform-etsy" || len(warnings) != 1 {
		t.Fatalf("competitors = %+v warnings=%v", competitors, warnings)
	}
	mustExec(t, db, `INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
		VALUES ('p1', 'opp-missing', 'manual', ?)`, now)
	opps, warnings, err := repo.OpportunityLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(opps) != 1 || opps[0].Name != "Mug Opportunity" || opps[0].Score == nil || *opps[0].Score != 0.8 || len(warnings) != 1 {
		t.Fatalf("opportunities = %+v warnings=%v", opps, warnings)
	}

	matches, err := repo.PendingMatchesForProduct(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 || matches[0].ID != "m1" {
		t.Fatalf("pending matches = %+v", matches)
	}
	ids, err := repo.EvidenceIDsForProduct(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 1 || ids[0] != "ev1" {
		t.Fatalf("evidence ids = %v", ids)
	}
	evidence, err := repo.EvidenceByIDs(ctx, ids)
	if err != nil {
		t.Fatal(err)
	}
	if len(evidence) != 1 || evidence[0].Metadata["k"] != "v" {
		t.Fatalf("evidence = %+v", evidence)
	}

	// Keyword ensure is idempotent and returns the deterministic id.
	kid1, err := repo.EnsureKeyword(ctx, "  New   Term ", "US", now)
	if err != nil {
		t.Fatal(err)
	}
	kid2, err := repo.EnsureKeyword(ctx, "new term", "US", now)
	if err != nil {
		t.Fatal(err)
	}
	if kid1 != kid2 || len(kid1) == 0 {
		t.Fatalf("keyword ids = %q, %q", kid1, kid2)
	}
	// Manual keyword upsert/confirm/ignore/remove cycle.
	if err := repo.UpsertKeywordLink(ctx, "p1", kid1, "manual", "proposed", "search_query", nil, now); err != nil {
		t.Fatal(err)
	}
	if err := repo.ConfirmKeywordLink(ctx, "p1", kid1, now); err != nil {
		t.Fatal(err)
	}
	links, _, err := repo.KeywordLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	foundConfirmed := false
	for _, l := range links {
		if l.KeywordID == kid1 && l.Status == "confirmed" {
			foundConfirmed = true
		}
	}
	if !foundConfirmed {
		t.Fatalf("keyword link not confirmed: %+v", links)
	}
	if err := repo.IgnoreKeywordLink(ctx, "p1", kid1); err != nil {
		t.Fatal(err)
	}
	if err := repo.RemoveKeywordLink(ctx, "p1", kid1); err != nil {
		t.Fatal(err)
	}

	// Competitor link cycle and opportunity idempotency.
	if err := repo.UpsertCompetitorLink(ctx, "p1", "l3", "manual", "proposed", nil, now); err != nil {
		t.Fatal(err)
	}
	if err := repo.ConfirmCompetitorLink(ctx, "p1", "l3", now); err != nil {
		t.Fatal(err)
	}
	competitors, _, err = repo.CompetitorLinks(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(competitors) != 1 || competitors[0].Status != "confirmed" {
		t.Fatalf("confirmed competitor = %+v", competitors)
	}
	if err := repo.RemoveCompetitorLink(ctx, "p1", "l3"); err != nil {
		t.Fatal(err)
	}
	if err := repo.LinkOpportunity(ctx, "p1", "opp1", "manual", now); err != nil {
		t.Fatal(err)
	}
	if err := repo.UnlinkOpportunity(ctx, "p1", "opp1"); err != nil {
		t.Fatal(err)
	}
}

func TestProductsMergeAndMatchListing(t *testing.T) {
	db := openTestDB(t)
	seedProductGraph(t, db)
	repo := NewProducts(db)
	ctx := context.Background()
	now := "2026-02-02T00:00:00.000Z"

	// p2 has listing l3; p1 has l1,l2. Merge p2 into p1.
	if err := repo.Create(ctx, Product{ID: "p4", CanonicalName: "Source", ProductType: "unknown", AttributesJSON: "{}", Status: "provisional", Decision: "undecided", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := repo.SetListingProduct(ctx, "l3", "p4"); err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at)
		VALUES ('p4', 'k1', 'manual', 'proposed', 'manual', 0.2, ?)`, now)
	if err := repo.Merge(ctx, "p1", []string{"p4"}, now); err != nil {
		t.Fatal(err)
	}
	source, err := repo.Get(ctx, "p4")
	if err != nil {
		t.Fatal(err)
	}
	if source.Status != "archived" || source.MergedIntoID == nil || *source.MergedIntoID != "p1" {
		t.Fatalf("merged source = %+v", source)
	}
	listings, err := repo.ListingsByProduct(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(listings) != 3 {
		t.Fatalf("target listings after merge = %d, want 3", len(listings))
	}
	var targetKeywordStatus string
	if err := db.QueryRow(`SELECT status FROM product_keywords WHERE product_id='p1' AND keyword_id='k1'`).Scan(&targetKeywordStatus); err != nil {
		t.Fatal(err)
	}
	if targetKeywordStatus != "confirmed" {
		t.Fatalf("merged keyword status = %q, want confirmed", targetKeywordStatus)
	}
	var reviewedAt sql.NullString
	if err := db.QueryRow(`SELECT reviewed_at FROM product_matches WHERE id='m1'`).Scan(&reviewedAt); err != nil {
		t.Fatal(err)
	}
	if !reviewedAt.Valid {
		t.Fatal("match touching merged listing was not marked reviewed")
	}

	pairs, err := repo.ListPendingMatchPairs(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(pairs) != 0 {
		t.Fatalf("pending pairs after merge = %+v", pairs)
	}
}

func TestProductsJSONShapeAndPlatformRename(t *testing.T) {
	db := openTestDB(t)
	seedProductGraph(t, db)
	repo := NewProducts(db)
	result, err := repo.ListFiltered(context.Background(), ProductListQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(result.Items[0])
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, key := range []string{`"canonical_name"`, `"listing_count"`} {
		if contains(text, key) {
			t.Fatalf("json unexpectedly contains %s: %s", key, text)
		}
	}

	platforms := NewPlatforms(db)
	updated, err := platforms.UpdateDisplayName(context.Background(), "platform-etsy", "Etsy Craft")
	if err != nil {
		t.Fatal(err)
	}
	if updated.DisplayName != "Etsy Craft" || !updated.Enabled {
		t.Fatalf("renamed platform = %+v", updated)
	}
	if _, err := platforms.UpdateDisplayName(context.Background(), "missing", "X"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("rename missing err = %v, want sql.ErrNoRows", err)
	}
}

func contains(haystack, needle string) bool {
	return len(haystack) >= len(needle) && (func() bool {
		for i := 0; i+len(needle) <= len(haystack); i++ {
			if haystack[i:i+len(needle)] == needle {
				return true
			}
		}
		return false
	})()
}
