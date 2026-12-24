package services

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

func openProductsServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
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

func mustExecProductsTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func requireProductsAppErrCode(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
}

func seedProductsServiceGraph(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-01-01T00:00:00.000Z"
	products := []repositories.Product{
		{ID: "p1", CanonicalName: "Alpha Mug", Description: strPtrProducts("desc"), ProductType: "physical",
			AttributesJSON: `{"color":"blue"}`, Status: "provisional", Decision: "undecided",
			CreatedAt: now, UpdatedAt: "2026-01-05T00:00:00.000Z"},
		{ID: "p2", CanonicalName: "Beta Lamp", ProductType: "unknown", AttributesJSON: "{}",
			Status: "provisional", Decision: "watch",
			CreatedAt: now, UpdatedAt: "2026-01-04T00:00:00.000Z"},
		{ID: "p3", CanonicalName: "Archived Box", ProductType: "unknown", AttributesJSON: "{}",
			Status: "archived", Decision: "reject",
			CreatedAt: now, UpdatedAt: "2026-01-03T00:00:00.000Z"},
	}
	repo := repositories.NewProducts(db)
	for _, p := range products {
		if err := repo.Create(t.Context(), p); err != nil {
			t.Fatal(err)
		}
	}
	if err := repositories.NewPlatforms(db).Create(t.Context(), repositories.Platform{
		ID: "platform-etsy", Name: "etsy", DisplayName: "Etsy", Enabled: true, CreatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	mustExecProductsTest(t, db, `INSERT INTO markets (id, country_code, name, currency, language, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "US", "US", "United States", "USD", "en", now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, price, currency, image_urls_json,
		attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "p1", "platform-etsy", "ext-l1", "https://example/l1", "Alpha Mug Listing", 20.0, "USD",
		`["https://img.example/1.jpg"]`, `{}`, now, "2026-01-05T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json,
		attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l2", "p2", "platform-etsy", "ext-l2", "https://example/l2", "Beta Lamp Listing", `[]`, `{}`,
		now, "2026-01-04T00:00:00.000Z")
	mustExecProductsTest(t, db, `UPDATE products SET status = 'confirmed' WHERE id = 'p2'`)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (id, listing_id, observed_at, review_count, rating, source_id, observation_key, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, "o1", "l1", now, 12, 4.5, "src", "obs-l1", now)
	mustExecProductsTest(t, db, `INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json, platform, execution_id, batch_id, raw_record_id, collector_version, schema_version, evidence_key, created_at)
		VALUES (?, ?, ?, ?, ?, 'etsy', 'exec-1', 'batch-1', 'raw-1', 'collector-1', '1', ?, ?)`, "ev1", "marketplace", "l1", now, `{"field":"rating"}`, "ev1", now)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observation_evidence (observation_id, evidence_id, field_path, created_at)
		VALUES (?, ?, ?, ?)`, "o1", "ev1", "rating", now)
	mustExecProductsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES (?, ?, ?, ?, ?)`, "k1", "ceramic mug", "ceramic mug", "US", now)
	mustExecProductsTest(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "p1", "k1", "manual", "confirmed", "manual", 0.9, now)
	mustExecProductsTest(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, score, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "opp1", "Mug Opportunity", "[]", "[]", "validated", 0.8, now)
}

func strPtrProducts(s string) *string { return &s }

func TestProductsServiceListJSONShapeAndValidation(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductsServiceGraph(t, db)
	svc := NewProductsService(db)

	result, err := svc.ListProducts(ProductListInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 2 || len(result.Items) != 2 {
		t.Fatalf("list total=%d items=%d, want 2/2", result.Total, len(result.Items))
	}
	if result.Items[0].ID != "p1" {
		t.Fatalf("first product = %s, want p1 (updatedAt newest)", result.Items[0].ID)
	}
	item := result.Items[0]
	if item.ListingCount != 1 || len(item.Platforms) != 1 || item.Platforms[0] != "platform-etsy" {
		t.Fatalf("summary = %+v", item)
	}
	if item.ReviewCount == nil || *item.ReviewCount != 12 || item.ReviewCoverage != 1 {
		t.Fatalf("review fields = %+v", item)
	}
	if len(item.PriceRanges) != 1 || item.PriceRanges[0].Currency != "USD" || item.PriceRanges[0].Min != 20 {
		t.Fatalf("priceRanges = %+v", item.PriceRanges)
	}
	if item.ThumbnailURL == nil || *item.ThumbnailURL != "https://img.example/1.jpg" {
		t.Fatalf("thumbnail = %v", item.ThumbnailURL)
	}
	if len(item.Keywords) != 1 || item.Keywords[0].Term != "ceramic mug" {
		t.Fatalf("keywords = %+v", item.Keywords)
	}

	data, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, key := range []string{
		`"items"`, `"total"`, `"canonicalName"`, `"listingCount"`, `"priceRanges"`,
		`"reviewCount"`, `"reviewCoverage"`, `"thumbnailUrl"`, `"platforms"`,
		`"keywords"`, `"firstSeenAt"`, `"lastSeenAt"`,
	} {
		if !strings.Contains(text, key) {
			t.Fatalf("json missing %s: %s", key, text)
		}
	}
	for _, key := range []string{`"canonical_name"`, `"listing_count"`, `"price_ranges"`} {
		if strings.Contains(text, key) {
			t.Fatalf("json leaked snake_case key %s: %s", key, text)
		}
	}

	archived, err := svc.ListProducts(ProductListInput{IncludeArchived: true, Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if archived.Total != 3 {
		t.Fatalf("includeArchived total = %d, want 3", archived.Total)
	}
	archivedOnly, err := svc.ListProducts(ProductListInput{Status: "archived", IncludeArchived: true, Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if archivedOnly.Total != 1 || archivedOnly.Items[0].ID != "p3" {
		t.Fatalf("archived filter = %+v", archivedOnly)
	}
	filtered, err := svc.ListProducts(ProductListInput{Query: "mug", Decision: "undecided", PlatformID: "platform-etsy", KeywordID: "k1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if filtered.Total != 1 || filtered.Items[0].ID != "p1" {
		t.Fatalf("combined filters = %+v", filtered)
	}

	_, err = svc.ListProducts(ProductListInput{Status: "bogus"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListProducts(ProductListInput{Limit: 101})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListProducts(ProductListInput{Offset: -1})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListProducts(ProductListInput{Sort: "weird"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	facets, err := svc.ListProductKeywordFacets()
	if err != nil {
		t.Fatal(err)
	}
	if len(facets) != 1 || facets[0].KeywordID != "k1" || facets[0].ProductCount != 1 {
		t.Fatalf("facets = %+v", facets)
	}
	aliasFacets, err := svc.ListKeywordFacets()
	if err != nil || len(aliasFacets) != 1 {
		t.Fatalf("alias facets = %+v, %v", aliasFacets, err)
	}
}

func TestProductsServiceGetDetailUpdateNullableAndDelete(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductsServiceGraph(t, db)
	svc := NewProductsService(db)

	var missing ProductIDInput
	_, err := svc.GetProduct(ProductIDInput{ID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.GetProduct(missing)
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	detail, err := svc.GetProduct(ProductIDInput{ID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Product.ID != "p1" || detail.Product.CanonicalName != "Alpha Mug" || detail.Product.Attributes["color"] != "blue" {
		t.Fatalf("detail product = %+v", detail.Product)
	}
	if len(detail.Listings) != 1 || detail.Listings[0].ID != "l1" || detail.Listings[0].PlatformID != "platform-etsy" {
		t.Fatalf("detail listings = %+v", detail.Listings)
	}
	if len(detail.Keywords) != 1 || len(detail.Opportunities) != 0 || len(detail.Competitors) != 0 {
		t.Fatalf("detail links = %+v", detail)
	}
	if detail.Warnings == nil || detail.EvidenceIDs == nil || len(detail.EvidenceIDs) != 1 || detail.EvidenceIDs[0] != "ev1" {
		t.Fatalf("detail evidence/warnings = %v/%v", detail.EvidenceIDs, detail.Warnings)
	}
	if detail.Summary.ID != "p1" || detail.Summary.ListingCount != 1 || detail.Summary.ReviewCount == nil || *detail.Summary.ReviewCount != 12 {
		t.Fatalf("detail summary = %+v", detail.Summary)
	}
	data, err := json.Marshal(detail)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, key := range []string{
		`"product"`, `"listings"`, `"keywords"`, `"competitors"`, `"opportunities"`,
		`"pendingMatches"`, `"summary"`, `"evidenceIds"`, `"warnings"`, `"imageUrls"`, `"firstSeenAt"`,
	} {
		if !strings.Contains(text, key) {
			t.Fatalf("detail json missing %s: %s", key, text)
		}
	}
	if strings.Contains(text, `"attributesJson"`) || strings.Contains(text, `"attributes_json"`) {
		t.Fatalf("detail json leaked attributesJson: %s", text)
	}

	var update ProductUpdateInput
	if err := json.Unmarshal([]byte(`{"id":"p1","canonicalName":"  Renamed Mug  ","description":"new desc","notes":"some notes"}`), &update); err != nil {
		t.Fatal(err)
	}
	rec, err := svc.UpdateProduct(update)
	if err != nil {
		t.Fatal(err)
	}
	if rec.CanonicalName != "Renamed Mug" || rec.Description == nil || *rec.Description != "new desc" || rec.Notes == nil || *rec.Notes != "some notes" {
		t.Fatalf("updated record = %+v", rec)
	}
	if rec.UpdatedAt == "" || rec.CreatedAt == "" {
		t.Fatalf("timestamps = %q/%q", rec.CreatedAt, rec.UpdatedAt)
	}

	var clear ProductUpdateInput
	if err := json.Unmarshal([]byte(`{"id":"p1","description":null,"notes":null,"decision":"watch"}`), &clear); err != nil {
		t.Fatal(err)
	}
	rec, err = svc.UpdateProduct(clear)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Description != nil || rec.Notes != nil {
		t.Fatalf("explicit null did not clear fields: %+v", rec)
	}
	if rec.Decision != "watch" {
		t.Fatalf("decision = %q", rec.Decision)
	}
	var startedAt sql.NullString
	if err := db.QueryRow(`SELECT started_at FROM product_tracking_settings WHERE product_id='p1'`).Scan(&startedAt); err != nil {
		t.Fatal(err)
	}
	if !startedAt.Valid {
		t.Fatal("tracking settings not created for watch decision")
	}
	var leave ProductUpdateInput
	if err := json.Unmarshal([]byte(`{"id":"p1","decision":"reject"}`), &leave); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateProduct(leave); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT started_at FROM product_tracking_settings WHERE product_id='p1'`).Scan(&startedAt); err != nil {
		t.Fatal(err)
	}
	if startedAt.Valid {
		t.Fatal("tracking settings not reset when leaving watch/pursue")
	}

	// Validation errors.
	_, err = svc.UpdateProduct(ProductUpdateInput{ID: "p1", CanonicalName: strPtrProducts("  ")})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateProduct(ProductUpdateInput{ID: "missing", CanonicalName: strPtrProducts("X")})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.UpdateProduct(ProductUpdateInput{ID: "p3", CanonicalName: strPtrProducts("Archived Edit")})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	// Archive p1 fails because it still owns a listing; an empty product can be archived.
	_, err = svc.ArchiveProduct(ProductIDInput{ID: "p1"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	if err := repositories.NewProducts(db).Create(t.Context(), repositories.Product{
		ID: "p-empty", CanonicalName: "Empty Product", ProductType: "unknown", AttributesJSON: "{}",
		Status: "provisional", Decision: "undecided", CreatedAt: "2026-01-01T00:00:00.000Z",
		UpdatedAt: "2026-01-01T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	archived, err := svc.ArchiveProduct(ProductIDInput{ID: "p-empty"})
	if err != nil {
		t.Fatal(err)
	}
	if archived.Status != "archived" {
		t.Fatalf("archived product = %+v", archived)
	}
	archivedAgain, err := svc.ArchiveProduct(ProductIDInput{ID: "p-empty"})
	if err != nil || archivedAgain.Status != "archived" {
		t.Fatalf("archive idempotent = %+v, %v", archivedAgain, err)
	}
	_, err = svc.ArchiveProduct(ProductIDInput{ID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)

	deleted, err := svc.DeleteProduct(ProductIDInput{ID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("DeleteProduct p1 deleted=false")
	}
	deleted, err = svc.DeleteProduct(ProductIDInput{ID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if deleted.Deleted {
		t.Fatal("second DeleteProduct should be idempotent false")
	}
	_, err = svc.DeleteProduct(ProductIDInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestProductsServiceLinksMatchesMergeSplitEvidence(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductsServiceGraph(t, db)
	svc := NewProductsService(db)
	now := "2026-01-06T00:00:00.000Z"
	mustExecProductsTest(t, db, `INSERT INTO product_matches (id, source_listing_id, target_listing_id, match_type, confidence, matching_method, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "m1", "l1", "l2", "same_product", 0.77, "attribute", now)

	// Keywords: add term creates keyword and confirmed link; add existing id proposes; ignore hides it.
	links, err := svc.UpdateProductKeywords(ProductUpdateKeywordsInput{
		ProductID: "p1",
		Add: []ProductKeywordAddInput{
			{Term: "  Travel  Mug ", MarketID: "US"},
			{KeywordID: "k1"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 2 {
		t.Fatalf("links len = %d, want 2: %+v", len(links), links)
	}
	var travelKeywordID string
	for _, l := range links {
		if l.Term == "Travel  Mug" {
			travelKeywordID = l.KeywordID
		}
	}
	if travelKeywordID == "" {
		t.Fatalf("travel keyword not linked: %+v", links)
	}
	if _, err := svc.UpdateProductKeywords(ProductUpdateKeywordsInput{ProductID: "p1", Confirm: []string{"k1"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateProductKeywords(ProductUpdateKeywordsInput{ProductID: "p1", Ignore: []string{travelKeywordID}}); err != nil {
		t.Fatal(err)
	}
	links, err = svc.UpdateProductKeywords(ProductUpdateKeywordsInput{ProductID: "p1", Remove: []string{travelKeywordID}})
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 || links[0].KeywordID != "k1" {
		t.Fatalf("links after ignore/remove = %+v", links)
	}
	_, err = svc.UpdateProductKeywords(ProductUpdateKeywordsInput{ProductID: "p1", Add: []ProductKeywordAddInput{{KeywordID: "missing"}}})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.UpdateProductKeywords(ProductUpdateKeywordsInput{ProductID: "p3", Confirm: []string{"k1"}})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	// Competitors: l2 belongs to p2, so l2 cannot be a competitor of p2 but can for p1.
	comps, err := svc.UpdateProductCompetitors(ProductUpdateCompetitorsInput{ProductID: "p1", Add: []string{"l2"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(comps) != 1 || comps[0].ListingID != "l2" || comps[0].Title != "Beta Lamp Listing" || comps[0].Status != "proposed" {
		t.Fatalf("competitors = %+v", comps)
	}
	_, err = svc.UpdateProductCompetitors(ProductUpdateCompetitorsInput{ProductID: "p2", Add: []string{"l2"}})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateProductCompetitors(ProductUpdateCompetitorsInput{ProductID: "p1", Add: []string{"missing-listing"}})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	comps, err = svc.UpdateProductCompetitors(ProductUpdateCompetitorsInput{ProductID: "p1", Confirm: []string{"l2"}})
	if err != nil || len(comps) != 1 || comps[0].Status != "confirmed" {
		t.Fatalf("confirm competitor = %+v, %v", comps, err)
	}

	// Opportunities: add known opportunity and reject unknown.
	opps, err := svc.UpdateProductOpportunities(ProductUpdateOpportunitiesInput{ProductID: "p1", Add: []string{"opp1"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(opps) != 1 || opps[0].Name != "Mug Opportunity" || opps[0].Origin != "manual" || opps[0].Score == nil || *opps[0].Score != 0.8 {
		t.Fatalf("opportunities = %+v", opps)
	}
	_, err = svc.UpdateProductOpportunities(ProductUpdateOpportunitiesInput{ProductID: "p1", Add: []string{"missing-opp"}})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	opps, err = svc.UpdateProductOpportunities(ProductUpdateOpportunitiesInput{ProductID: "p1", Remove: []string{"opp1"}})
	if err != nil || len(opps) != 0 {
		t.Fatalf("unlink opportunity = %+v, %v", opps, err)
	}

	// Evidence endpoint.
	evidence, err := svc.GetProductEvidence(GetProductEvidenceInput{ProductID: "p1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(evidence) != 1 || evidence[0].ID != "ev1" || evidence[0].Metadata["field"] != "rating" {
		t.Fatalf("evidence = %+v", evidence)
	}
	if evidence[0].Platform == nil || *evidence[0].Platform != "etsy" ||
		evidence[0].ExecutionID == nil || *evidence[0].ExecutionID != "exec-1" ||
		evidence[0].BatchID == nil || *evidence[0].BatchID != "batch-1" ||
		evidence[0].RawRecordID == nil || *evidence[0].RawRecordID != "raw-1" ||
		evidence[0].CollectorVersion == nil || *evidence[0].CollectorVersion != "collector-1" ||
		evidence[0].SchemaVersion == nil || *evidence[0].SchemaVersion != "1" ||
		evidence[0].EvidenceKey != "ev1" || evidence[0].CreatedAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("evidence provenance = %+v", evidence[0])
	}
	_, err = svc.GetProductEvidence(GetProductEvidenceInput{ProductID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)

	// Match queue.
	matches, err := svc.ListProductMatches(ListProductMatchesInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if matches.Total != 1 || len(matches.Groups) != 1 {
		t.Fatalf("matches = %+v", matches)
	}
	group := matches.Groups[0]
	if group.Left.ID != "p1" || group.Right.ID != "p2" || len(group.Matches) != 1 || group.HighestConfidence != 0.77 {
		t.Fatalf("match group = %+v", group)
	}
	matchData, err := json.Marshal(matches)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"groups"`, `"left"`, `"right"`, `"matches"`, `"highestConfidence"`, `"sourceListingId"`, `"matchType"`} {
		if !strings.Contains(string(matchData), key) {
			t.Fatalf("match json missing %s: %s", key, matchData)
		}
	}

	// Resolve match: merge p2 into p1.
	resolve, err := svc.ResolveProductMatch(ResolveProductMatchInput{MatchID: "m1", Action: "merge", TargetProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if !resolve.Merged {
		t.Fatal("ResolveProductMatch merged=false")
	}
	source, err := repositories.NewProducts(db).Get(t.Context(), "p2")
	if err != nil {
		t.Fatal(err)
	}
	if source.Status != "archived" || source.MergedIntoID == nil || *source.MergedIntoID != "p1" {
		t.Fatalf("merged source = %+v", source)
	}
	detail, err := svc.GetProduct(ProductIDInput{ID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Listings) != 2 || len(detail.PendingMatches) != 0 {
		t.Fatalf("detail after merge listings=%d pending=%d", len(detail.Listings), len(detail.PendingMatches))
	}

	// Merge validation: missing target -> NOT_FOUND, blank source -> INVALID_INPUT.
	_, err = svc.MergeProducts(MergeProductsInput{TargetID: "missing", SourceIDs: []string{"p1"}})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.MergeProducts(MergeProductsInput{TargetID: "p1", SourceIDs: []string{"p1"}})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ResolveProductMatch(ResolveProductMatchInput{MatchID: "missing", Action: "reject"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)

	// Split: create a product with two listings and split one off.
	splitRepo := repositories.NewProducts(db)
	if err := splitRepo.Create(t.Context(), repositories.Product{
		ID: "psplit", CanonicalName: "Split Me", ProductType: "unknown", AttributesJSON: "{}",
		Status: "provisional", Decision: "undecided", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	for _, listing := range []struct{ id, title string }{{"ls1", "First Split Listing"}, {"ls2", "Second Split Listing"}} {
		mustExecProductsTest(t, db, `INSERT INTO product_listings (
			id, product_id, platform_id, external_id, url, title, image_urls_json,
			attributes_json, first_seen_at, last_seen_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			listing.id, "psplit", "platform-etsy", "ext-"+listing.id, "https://example/"+listing.id,
			listing.title, `[]`, `{}`, now, now)
	}
	split, err := svc.SplitProduct(SplitProductInput{ProductID: "psplit", ListingID: "ls1"})
	if err != nil {
		t.Fatal(err)
	}
	if split.ID == "psplit" || split.CanonicalName != "First Split Listing" || split.Status != "provisional" {
		t.Fatalf("split product = %+v", split)
	}
	oldListings, err := splitRepo.ListingsByProduct(t.Context(), "psplit")
	if err != nil {
		t.Fatal(err)
	}
	newListings, err := splitRepo.ListingsByProduct(t.Context(), split.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(oldListings) != 1 || oldListings[0].ID != "ls2" || len(newListings) != 1 || newListings[0].ID != "ls1" {
		t.Fatalf("split listings old=%+v new=%+v", oldListings, newListings)
	}
	_, err = svc.SplitProduct(SplitProductInput{ProductID: "psplit", ListingID: "ls1"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestPlatformsServiceOperations(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-01-01T00:00:00.000Z"
	repo := repositories.NewPlatforms(db)
	for _, p := range []repositories.Platform{
		{ID: "platform-etsy", Name: "etsy", DisplayName: "Etsy", Enabled: true, CreatedAt: now},
		{ID: "platform-amazon", Name: "amazon", DisplayName: "Amazon", Enabled: false, CreatedAt: now},
	} {
		if err := repo.Create(t.Context(), p); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewPlatformsService(db)

	list, err := svc.ListPlatforms()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != "platform-amazon" || list[1].ID != "platform-etsy" {
		t.Fatalf("list = %+v", list)
	}
	data, err := json.Marshal(list[0])
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"id":"platform-amazon","name":"amazon","displayName":"Amazon","enabled":false}` {
		t.Fatalf("platform json = %s", data)
	}

	got, err := svc.GetPlatform(PlatformIDInput{ID: "platform-etsy"})
	if err != nil || got.DisplayName != "Etsy" || !got.Enabled {
		t.Fatalf("GetPlatform = %+v, %v", got, err)
	}
	_, err = svc.GetPlatform(PlatformIDInput{ID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.GetPlatform(PlatformIDInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	updated, err := svc.UpdatePlatform(PlatformUpdateInput{ID: "platform-etsy", DisplayName: "  Etsy Handmade  "})
	if err != nil {
		t.Fatal(err)
	}
	if updated.DisplayName != "Etsy Handmade" || !updated.Enabled {
		t.Fatalf("updated = %+v", updated)
	}
	_, err = svc.UpdatePlatform(PlatformUpdateInput{ID: "platform-etsy", DisplayName: "   "})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdatePlatform(PlatformUpdateInput{ID: "missing", DisplayName: "X"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)

	enabled, err := svc.SetPlatformEnabled(PlatformSetEnabledInput{ID: "platform-amazon", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if !enabled.Enabled || enabled.ID != "platform-amazon" {
		t.Fatalf("set enabled = %+v", enabled)
	}
	_, err = svc.SetPlatformEnabled(PlatformSetEnabledInput{ID: "missing", Enabled: true})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.SetPlatformEnabled(PlatformSetEnabledInput{ID: "", Enabled: true})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
}
