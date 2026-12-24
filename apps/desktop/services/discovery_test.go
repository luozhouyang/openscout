package services

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openDiscoveryServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "discovery.db"))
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

func mustExecDiscoveryTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func assertDiscoveryErrCode(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if appErr.Code != want {
		t.Fatalf("code = %s want %s (message=%s)", appErr.Code, want, appErr.Message)
	}
}

func seedDiscoveryFixture(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-01-01T00:00:00.000Z"
	mustExecDiscoveryTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('etsy', 'etsy', 'Etsy', 1, ?)`, now)
	mustExecDiscoveryTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('temu', 'temu', 'Temu', 1, ?)`, now)
	mustExecDiscoveryTest(t, db, `INSERT INTO markets (id, country_code, name, currency, language, created_at) VALUES ('US', 'US', 'United States', 'USD', 'en', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO sellers (id, platform_id, external_id, name, shop_url, logo_url, metadata_json, created_at, updated_at)
		VALUES ('s1', 'etsy', 'ext-s1', 'Mug Shop', 'https://shop.example/s1', 'https://img.example/s1.png', '{"tier":"gold"}', ?, ?)`, now, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at)
		VALUES ('p1', 'Ceramic Mug', 'physical', '{}', 'provisional', 'undecided', ?, ?)`, now, now)
	for _, id := range []string{"e1", "e2", "e3", "e4", "e5", "e6"} {
		mustExecDiscoveryTest(t, db, `
			INSERT INTO evidence (id, source_type, source_id, source_url, observed_at, collected_at, field_path, raw_value, normalized_value, methodology, confidence, metadata_json, platform, execution_id, batch_id, raw_record_id, collector_version, schema_version, evidence_key, created_at)
			VALUES (?, 'marketplace', 'src-1', 'https://example.test/item', ?, ?, 'listing.title', 'raw', 'normalized', 'observed', 0.8, '{"k":"v"}', 'etsy', 'exec-1', 'batch-1', 'raw-1', 'collector-1', '1', ?, ?)`,
			id, now, now, id, now)
	}

	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listings
		  (id, product_id, platform_id, market_id, external_id, url, title, description, price, currency,
		   seller_id, category, image_urls_json, attributes_json, first_seen_at, last_seen_at)
		VALUES ('l1', 'p1', 'etsy', 'US', 'ext-l1', 'https://etsy.example/l1', 'Ceramic Mug Blue', 'desc',
		        12.5, 'USD', 's1', 'home', '["https://img.example/l1.png"]', '{"color":"blue"}',
		        ?, '2026-01-03T00:00:00.000Z')`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listings
		  (id, product_id, platform_id, market_id, external_id, url, title, price, currency, seller_id,
		   image_urls_json, attributes_json, first_seen_at, last_seen_at)
		VALUES ('l2', NULL, 'etsy', 'US', 'ext-l2', 'https://etsy.example/l2', 'Blue Ceramic Mug',
		        13.0, 'USD', 's1', '[]', '{}', ?, '2026-01-02T00:00:00.000Z')`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listings
		  (id, product_id, platform_id, market_id, external_id, url, title, price, currency,
		   image_urls_json, attributes_json, first_seen_at, last_seen_at)
		VALUES ('l3', NULL, 'temu', 'US', 'ext-l3', 'https://temu.example/l3', 'Garden Hose',
		        20.0, 'USD', '[]', '{}', ?, '2026-01-01T12:00:00.000Z')`, now)

	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listing_observations (id, listing_id, observed_at, review_count, source_id, observation_key, created_at)
		VALUES ('o1', 'l1', '2026-01-02T00:00:00.000Z', 10, 'ext', 'obs-o1', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listing_observations (id, listing_id, observed_at, review_count, source_id, observation_key, created_at)
		VALUES ('o2', 'l2', '2026-01-02T00:00:00.000Z', 5, 'ext', 'obs-o2', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO product_listing_observation_evidence (observation_id, evidence_id, field_path, created_at)
		VALUES ('o1', 'e1', 'observation.reviewCount', ?), ('o2', 'e2', 'observation.reviewCount', ?)`, now, now)

	mustExecDiscoveryTest(t, db, `
		INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at)
		VALUES ('r1', 'l1', 'ext-r1', 4.5, 'great mug', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at)
		VALUES ('r1', 'e3', 'review.content', ?)`, now)

	mustExecDiscoveryTest(t, db, `
		INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES ('kw1', 'ceramic mug', 'ceramic mug', 'US', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, source_id, created_at)
		VALUES ('ko1', 'kw1', '2026-01-01T00:00:00.000Z', 100, 'ext', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO keyword_observation_evidence (keyword_observation_id, evidence_id, field_path, created_at)
		VALUES ('ko1', 'e4', 'keyword.value', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, source_id, created_at)
		VALUES ('ko2', 'kw1', '2026-01-10T00:00:00.000Z', 150, 'ext', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO keyword_observation_evidence (keyword_observation_id, evidence_id, field_path, created_at)
		VALUES ('ko2', 'e4', 'keyword.value', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at)
		VALUES ('to1', 'kw1', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 10, 'ext', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO trend_observation_evidence (trend_observation_id, evidence_id, field_path, created_at)
		VALUES ('to1', 'e5', 'trend.value', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at)
		VALUES ('to2', 'kw1', '2026-01-31T00:00:00.000Z', '2026-02-01T00:00:00.000Z', 20, 'ext', ?)`, now)
	mustExecDiscoveryTest(t, db, `
		INSERT INTO trend_observation_evidence (trend_observation_id, evidence_id, field_path, created_at)
		VALUES ('to2', 'e6', 'trend.value', ?)`, now)
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestListingsServiceList(t *testing.T) {
	db := openDiscoveryServiceTestDB(t)
	seedDiscoveryFixture(t, db)
	svc := NewListingsService(db)

	result, err := svc.List(ListingsListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 3 || len(result.Items) != 3 {
		t.Fatalf("unexpected page: total=%d items=%d", result.Total, len(result.Items))
	}
	if result.Items[0].ID != "l1" || result.Items[0].Title != "Ceramic Mug Blue" {
		t.Fatalf("expected newest listing first, got %+v", result.Items[0])
	}
	if result.Items[0].Seller == nil || result.Items[0].Seller.ID != "s1" || result.Items[0].Seller.Name == nil || *result.Items[0].Seller.Name != "Mug Shop" {
		t.Fatalf("unexpected seller summary: %+v", result.Items[0].Seller)
	}
	if len(result.Items[0].ImageURLs) != 1 || result.Items[0].Attributes["color"] != "blue" {
		t.Fatalf("unexpected decoded fields: %+v", result.Items[0])
	}
	if result.Items[2].ID != "l3" || result.Items[2].Seller != nil {
		t.Fatalf("unexpected last item: %+v", result.Items[2])
	}

	filtered, err := svc.List(ListingsListInput{Platform: "etsy", Query: "mug", Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if filtered.Total != 2 || len(filtered.Items) != 1 || filtered.Items[0].ID != "l1" {
		t.Fatalf("unexpected filtered page: %+v", filtered)
	}

	wildcard, err := svc.List(ListingsListInput{Query: "%"})
	if err != nil {
		t.Fatal(err)
	}
	if wildcard.Total != 0 {
		t.Fatalf("expected escaped wildcard query to match nothing, got %d", wildcard.Total)
	}

	if _, err := svc.List(ListingsListInput{Limit: -1}); err == nil {
		t.Fatal("expected negative limit validation error")
	} else {
		var appErr *apperr.Error
		if !errors.As(err, &appErr) || appErr.Code != apperr.CodeInvalidInput {
			t.Fatalf("unexpected error: %v", err)
		}
	}

	payload, err := json.Marshal(result.Items[0])
	if err != nil {
		t.Fatal(err)
	}
	text := string(payload)
	for _, key := range []string{`"id":"l1"`, `"platformId":"etsy"`, `"imageUrls"`, `"firstSeenAt"`, `"seller"`, `"marketId":"US"`} {
		if !strings.Contains(text, key) {
			t.Fatalf("missing JSON key %s in %s", key, text)
		}
	}
}

func TestSellersServiceGet(t *testing.T) {
	db := openDiscoveryServiceTestDB(t)
	seedDiscoveryFixture(t, db)
	svc := NewSellersService(db)

	seller, err := svc.Get(SellerIDInput{SellerID: "s1"})
	if err != nil {
		t.Fatal(err)
	}
	if seller.ID != "s1" || seller.PlatformID != "etsy" || seller.ExternalID != "ext-s1" {
		t.Fatalf("unexpected seller: %+v", seller)
	}
	if seller.Name == nil || *seller.Name != "Mug Shop" || seller.LogoURL == nil {
		t.Fatalf("unexpected seller profile: %+v", seller)
	}
	if seller.Metadata["tier"] != "gold" {
		t.Fatalf("unexpected metadata: %+v", seller.Metadata)
	}
	if seller.Stats == nil || seller.Stats.ListingCount != 2 || seller.Stats.TotalReviewCount != 1 ||
		seller.Stats.AverageRating == nil || *seller.Stats.AverageRating != 4.5 {
		t.Fatalf("unexpected stats: %+v", seller.Stats)
	}
	payload, err := json.Marshal(seller)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(payload), "createdAt") || !strings.Contains(string(payload), `"stats"`) {
		t.Fatalf("unexpected seller JSON: %s", payload)
	}

	_, err = svc.Get(SellerIDInput{SellerID: "missing"})
	assertDiscoveryErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.Get(SellerIDInput{SellerID: " "})
	assertDiscoveryErrCode(t, err, apperr.CodeInvalidInput)
}

func TestEvidenceServiceGet(t *testing.T) {
	db := openDiscoveryServiceTestDB(t)
	seedDiscoveryFixture(t, db)
	svc := NewEvidenceService(db)

	evidence, err := svc.Get(EvidenceGetInput{EvidenceID: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	if evidence.ID != "e1" || evidence.SourceType != "marketplace" || evidence.SourceID == nil ||
		*evidence.SourceID != "src-1" || evidence.Confidence == nil || *evidence.Confidence != 0.8 {
		t.Fatalf("unexpected evidence: %+v", evidence)
	}
	if evidence.Metadata["k"] != "v" {
		t.Fatalf("unexpected metadata: %+v", evidence.Metadata)
	}
	if evidence.Platform == nil || *evidence.Platform != "etsy" ||
		evidence.ExecutionID == nil || *evidence.ExecutionID != "exec-1" ||
		evidence.BatchID == nil || *evidence.BatchID != "batch-1" ||
		evidence.RawRecordID == nil || *evidence.RawRecordID != "raw-1" ||
		evidence.CollectorVersion == nil || *evidence.CollectorVersion != "collector-1" ||
		evidence.SchemaVersion == nil || *evidence.SchemaVersion != "1" ||
		evidence.EvidenceKey != "e1" || evidence.CreatedAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("unexpected provenance: %+v", evidence)
	}
	payload, err := json.Marshal(evidence)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"sourceType"`, `"collectedAt"`, `"normalizedValue"`, `"metadata"`, `"platform"`, `"executionId"`, `"batchId"`, `"rawRecordId"`, `"collectorVersion"`, `"schemaVersion"`, `"evidenceKey"`, `"createdAt"`} {
		if !strings.Contains(string(payload), key) {
			t.Fatalf("missing key %s in %s", key, payload)
		}
	}

	_, err = svc.Get(EvidenceGetInput{EvidenceID: "missing"})
	assertDiscoveryErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.Get(EvidenceGetInput{EvidenceID: ""})
	assertDiscoveryErrCode(t, err, apperr.CodeInvalidInput)
}

func TestDiscoveryServiceRunAndReadBack(t *testing.T) {
	db := openDiscoveryServiceTestDB(t)
	seedDiscoveryFixture(t, db)

	counter := 0
	svc := NewDiscoveryServiceWithOptions(DiscoveryServiceOptions{
		DB: db,
		Now: func() time.Time {
			return time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
		},
		NewID: func() string {
			counter++
			return "run-" + string(rune('0'+counter))
		},
	})

	lastBefore, err := svc.GetLastRun()
	if err != nil {
		t.Fatal(err)
	}
	if lastBefore != nil {
		t.Fatalf("expected nil last run, got %+v", lastBefore)
	}

	minCluster := 2
	similarity := 0.35
	result, err := svc.DiscoverNiches(DiscoverNichesInput{
		PlatformID:          "etsy",
		MarketID:            "us",
		MinClusterSize:      &minCluster,
		SimilarityThreshold: &similarity,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.RunID != "run-1" || result.DiscoveredAt != "2026-02-01T12:00:00.000Z" {
		t.Fatalf("unexpected run identity: %+v", result)
	}
	if result.Scope.PlatformID != "etsy" || result.Scope.MarketID != "us" || result.Scope.ListingCount != 2 ||
		result.Scope.EvidenceCoverage != 1 || !result.Scope.LocalCorpusOnly {
		t.Fatalf("unexpected scope: %+v", result.Scope)
	}
	if result.Stats.ListingsScanned != 2 || result.Stats.ListingsWithEvidence != 2 ||
		result.Stats.Clusters != 1 || result.Stats.ProductLinksAdded != 1 {
		t.Fatalf("unexpected stats: %+v", result.Stats)
	}
	if !containsString(result.Warnings, "local_corpus_only") || !containsString(result.Warnings, "listings_without_product") {
		t.Fatalf("unexpected warnings: %v", result.Warnings)
	}
	for _, forbidden := range []string{"no_matching_listings", "no_clusters_formed", "reviews_unavailable", "n_listings_without_evidence", "keyword_and_trend_observations_missing", "market_scope_unresolved", "market_scope_required_for_trends"} {
		if containsString(result.Warnings, forbidden) {
			t.Fatalf("unexpected warning %s in %v", forbidden, result.Warnings)
		}
	}
	if len(result.Niches) != 1 {
		t.Fatalf("expected 1 niche, got %d: %+v", len(result.Niches), result.Niches)
	}
	niche := result.Niches[0]
	if niche.Name != "ceramic mug blue" || niche.TrendDirection != "rising" {
		t.Fatalf("unexpected niche: %+v", niche)
	}
	if !strings.HasPrefix(niche.ID, "niche-") || !strings.HasPrefix(niche.OpportunityID, "opportunity-") {
		t.Fatalf("unexpected deterministic ids: %+v", niche)
	}
	if niche.Description == nil || !strings.Contains(*niche.Description, "rising") {
		t.Fatalf("unexpected description: %v", niche.Description)
	}
	if niche.ScoreStatus != "insufficient_data" || len(niche.MissingData) != 5 || niche.OpportunityScore != nil {
		t.Fatalf("unexpected scoring fields: %+v", niche)
	}
	if len(niche.ListingIDs) != 2 || len(niche.ProductIDs) != 1 || niche.ProductIDs[0] != "p1" {
		t.Fatalf("unexpected memberships: %+v", niche)
	}
	if len(niche.EvidenceIDs) != 6 || !containsString(niche.EvidenceIDs, "e1") || !containsString(niche.EvidenceIDs, "e6") {
		t.Fatalf("unexpected evidence ids: %v", niche.EvidenceIDs)
	}
	for _, keyword := range []string{"ceramic mug", "blue", "ceramic", "mug"} {
		if !containsString(niche.Keywords, keyword) {
			t.Fatalf("missing keyword %q in %v", keyword, niche.Keywords)
		}
	}

	var nicheName, oppNicheID, targetMarkets, platforms, status string
	var oppName string
	var score sql.NullFloat64
	var confidence sql.NullFloat64
	if err := db.QueryRow("SELECT name FROM niches WHERE id = ?", niche.ID).Scan(&nicheName); err != nil {
		t.Fatal(err)
	}
	if nicheName != "ceramic mug blue" {
		t.Fatalf("persisted niche name = %q", nicheName)
	}
	if err := db.QueryRow(
		"SELECT niche_id, name, target_markets_json, platforms_json, status, score, confidence FROM opportunities WHERE id = ?",
		niche.OpportunityID,
	).Scan(&oppNicheID, &oppName, &targetMarkets, &platforms, &status, &score, &confidence); err != nil {
		t.Fatal(err)
	}
	if oppNicheID != niche.ID || oppName != niche.Name || targetMarkets != `["US"]` || platforms != `["etsy"]` || status != "candidate" || score.Valid || !confidence.Valid {
		t.Fatalf("unexpected opportunity row: niche=%s markets=%s platforms=%s status=%s score=%v conf=%v", oppNicheID, targetMarkets, platforms, status, score, confidence)
	}
	var evidenceLinks int
	if err := db.QueryRow("SELECT COUNT(*) FROM opportunity_evidence WHERE opportunity_id = ? AND dimension = 'demand'", niche.OpportunityID).Scan(&evidenceLinks); err != nil {
		t.Fatal(err)
	}
	if evidenceLinks != 6 {
		t.Fatalf("evidence links = %d", evidenceLinks)
	}
	var origin string
	if err := db.QueryRow("SELECT origin FROM product_opportunities WHERE product_id = 'p1' AND opportunity_id = ?", niche.OpportunityID).Scan(&origin); err != nil {
		t.Fatal(err)
	}
	if origin != "derived" {
		t.Fatalf("origin = %q", origin)
	}

	niches, err := svc.GetNiches()
	if err != nil {
		t.Fatal(err)
	}
	if len(niches) != 1 {
		t.Fatalf("expected 1 persisted niche, got %d", len(niches))
	}
	summary := niches[0]
	if summary.ID != niche.ID || summary.Name != niche.Name || summary.ProductCount != 1 ||
		summary.ListingCount != 2 || summary.KeywordCount != len(niche.Keywords) || summary.OpportunityCount != 1 ||
		summary.Confidence == nil || summary.MarketID == nil || *summary.MarketID != "US" {
		t.Fatalf("unexpected niche summary: %+v", summary)
	}

	last, err := svc.GetLastRun()
	if err != nil {
		t.Fatal(err)
	}
	if last == nil || last.RunID != "run-1" || last.DiscoveredAt != result.DiscoveredAt ||
		last.Scope.ListingCount != 2 || last.Scope.PlatformID != "etsy" || last.Scope.MarketID != "us" ||
		len(last.NicheIDs) != 1 || last.NicheIDs[0] != niche.ID || !containsString(last.Warnings, "local_corpus_only") {
		t.Fatalf("unexpected last run: %+v", last)
	}

	second, err := svc.DiscoverNiches(DiscoverNichesInput{
		PlatformID:          "etsy",
		MarketID:            "us",
		MinClusterSize:      &minCluster,
		SimilarityThreshold: &similarity,
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.RunID != "run-2" || second.Stats.ProductLinksAdded != 0 {
		t.Fatalf("unexpected second run: %+v", second)
	}
	if len(second.Niches) != 1 || second.Niches[0].ID != niche.ID || second.Niches[0].OpportunityID != niche.OpportunityID {
		t.Fatalf("expected deterministic ids to match: %+v", second.Niches)
	}
	var nicheCount, linkCount, evidenceCount, productLinkCount int
	_ = db.QueryRow("SELECT COUNT(*) FROM niches").Scan(&nicheCount)
	_ = db.QueryRow("SELECT COUNT(*) FROM opportunity_evidence").Scan(&evidenceCount)
	_ = db.QueryRow("SELECT COUNT(*) FROM product_opportunities").Scan(&productLinkCount)
	_ = db.QueryRow("SELECT COUNT(*) FROM niche_keywords").Scan(&linkCount)
	if nicheCount != 1 || evidenceCount != 6 || productLinkCount != 1 {
		t.Fatalf("duplicate persistence detected: niches=%d evidence=%d productLinks=%d", nicheCount, evidenceCount, productLinkCount)
	}
	if linkCount != len(niche.Keywords) {
		t.Fatalf("niche keyword links = %d", linkCount)
	}

	empty, err := svc.DiscoverNiches(DiscoverNichesInput{Query: "no-such-thing"})
	if err != nil {
		t.Fatal(err)
	}
	if len(empty.Niches) != 0 || !containsString(empty.Warnings, "no_matching_listings") || empty.Stats.ListingsScanned != 0 {
		t.Fatalf("unexpected empty run: %+v", empty)
	}
	last, err = svc.GetLastRun()
	if err != nil {
		t.Fatal(err)
	}
	if last == nil || last.RunID != "run-3" || last.Scope.ListingCount != 0 {
		t.Fatalf("unexpected latest run after empty discovery: %+v", last)
	}

	bad := 1
	_, err = svc.DiscoverNiches(DiscoverNichesInput{MinClusterSize: &bad})
	assertDiscoveryErrCode(t, err, apperr.CodeInvalidInput)
}
