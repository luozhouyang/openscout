package services

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openKeywordsServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "keywords.db"))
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

func mustExecKeywordsTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func requireKeywordsAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, code, err)
	}
	return appErr
}

func seedKeywordsGraph(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsurePlatform(t, db, "amazon")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureMarket(t, db, "DE")
	for _, id := range []string{"ev-snap", "ev-r1", "ev-obs1", "ev-e1", "ev-t1"} {
		gdsoEnsureEvidence(t, db, id)
	}
	mustExecKeywordsTest(t, db, `INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES ('p1', 'Linen Tote Product', 'physical', '{}', 'confirmed', 'watch', ?, ?)`, now, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_listings (id, product_id, platform_id, external_id, url, title, first_seen_at, last_seen_at) VALUES ('l1', 'p1', 'etsy', 'ext-l1', 'https://e/l1', 'Linen Tote', ?, ?)`, now, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'linen tote', 'linen tote', 'US', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k2', 'mug', 'mug', 'US', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k3', 'tasse', 'tasse', 'DE', ?)`, now)

	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshots (id, keyword_id, platform_id, market_id, query_text, observed_at, page_index, created_at) VALUES ('s1', 'k1', 'etsy', 'US', 'linen tote query', '2026-12-05T00:00:00.000Z', 0, ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshot_evidence (snapshot_id, evidence_id, field_path, created_at) VALUES ('s1', 'ev-snap', 'serp.snapshot', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshots (id, keyword_id, platform_id, market_id, query_text, observed_at, created_at) VALUES ('s2', 'k1', 'amazon', 'US', 'linen tote query 2', '2026-12-01T00:00:00.000Z', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_results (id, snapshot_id, position, result_type, listing_id, platform, listing_external_id, title, price, currency, rating, review_count, created_at) VALUES ('r1', 's1', 1, 'organic', 'l1', 'etsy', '123', 'Organic tote', 30, 'USD', 4.8, 120, ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_result_evidence (result_id, evidence_id, field_path, created_at) VALUES ('r1', 'ev-r1', 'serp.result', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_results (id, snapshot_id, position, result_type, platform, listing_external_id, title, price, currency, created_at) VALUES ('r2', 's1', 2, 'sponsored', 'etsy', 'listing-2', 'Sponsored tote', 25, 'USD', ?)`, now)

	mustExecKeywordsTest(t, db, `INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at) VALUES ('obs1', 'k1', '2026-12-02T00:00:00.000Z', 120, 44, 'manual', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_observation_evidence (keyword_observation_id, evidence_id, field_path, created_at) VALUES ('obs1', 'ev-obs1', 'keyword.value', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at) VALUES ('obs2', 'k1', '2026-12-04T00:00:00.000Z', 130, NULL, 'manual', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_metric_estimates (id, keyword_id, platform_id, market_id, metric, value, unit, period_start, period_end, observed_at, source_id, method, confidence, created_at) VALUES ('e1', 'k1', 'etsy', 'US', 'search_volume', 150, 'searches', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', '2026-12-06T00:00:00.000Z', 'imported', 'manual_import', 0.8, '2026-12-06T00:00:00.000Z')`)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_metric_estimate_evidence (estimate_id, evidence_id, field_path, created_at) VALUES ('e1', 'ev-e1', 'keyword.metric', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_metric_estimates (id, keyword_id, metric, value, observed_at, source_id, method, created_at) VALUES ('e2', 'k1', 'difficulty', 0.7, '2026-12-03T00:00:00.000Z', 'imported', 'manual_import', '2026-12-03T00:00:00.000Z')`)
	mustExecKeywordsTest(t, db, `INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t1', 'k1', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 88.5, 'trends-source', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO trend_observation_evidence (trend_observation_id, evidence_id, field_path, created_at) VALUES ('t1', 'ev-t1', 'trend.value', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t2', 'k1', '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z', 70, 'trends-source', ?)`, now)
}

func TestKeywordsServiceListAndGet(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	seedKeywordsGraph(t, db)
	svc := NewKeywordsService(db)

	result, err := svc.List(KeywordsListInput{Query: "linen"})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 1 || len(result.Items) != 1 {
		t.Fatalf("list result = %+v", result)
	}
	item := result.Items[0]
	if item.ID != "k1" || item.Term != "linen tote" || item.MarketID == nil || *item.MarketID != "US" {
		t.Fatalf("summary identity = %+v", item)
	}
	if item.SnapshotCount != 2 || item.ResultCount != 2 || item.ProductCount != 1 {
		t.Fatalf("summary counts = %+v", item)
	}
	if item.LatestObservedAt == nil || *item.LatestObservedAt != "2026-12-05T00:00:00.000Z" {
		t.Fatalf("latestObservedAt = %v", item.LatestObservedAt)
	}
	if strings.Join(item.Platforms, ",") != "amazon,etsy" {
		t.Fatalf("platforms = %v", item.Platforms)
	}
	if item.BestRank == nil || *item.BestRank != 1 {
		t.Fatalf("bestRank = %v", item.BestRank)
	}
	if item.LatestSearchVolume == nil || *item.LatestSearchVolume != 150 {
		t.Fatalf("latestSearchVolume = %v", item.LatestSearchVolume)
	}
	if item.LatestTrendIndex == nil || math.Abs(*item.LatestTrendIndex-44) > 1e-9 {
		t.Fatalf("latestTrendIndex = %v", item.LatestTrendIndex)
	}
	if item.LatestMetricAt == nil || *item.LatestMetricAt != "2026-12-06T00:00:00.000Z" {
		t.Fatalf("latestMetricAt = %v", item.LatestMetricAt)
	}

	all, err := svc.List(KeywordsListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if all.Total != 3 || len(all.Items) != 3 {
		t.Fatalf("all keywords = %+v", all)
	}
	var mug KeywordSummary
	for _, candidate := range all.Items {
		if candidate.ID == "k2" {
			mug = candidate
		}
	}
	if mug.ID == "" || mug.SnapshotCount != 0 || mug.ResultCount != 0 || mug.ProductCount != 0 ||
		mug.LatestObservedAt != nil || mug.LatestSearchVolume != nil || mug.LatestTrendIndex != nil || mug.LatestMetricAt != nil {
		t.Fatalf("unobserved keyword must have absent metrics: %+v", mug)
	}
	mugRaw, _ := json.Marshal(mug)
	for _, absent := range []string{`"latestObservedAt"`, `"latestSearchVolume"`, `"latestTrendIndex"`, `"latestMetricAt"`} {
		if strings.Contains(string(mugRaw), absent) {
			t.Fatalf("unobserved keyword JSON should omit %s: %s", absent, mugRaw)
		}
	}
	if !strings.Contains(string(mugRaw), `"platforms":[]`) {
		t.Fatalf("platforms should serialize as empty array: %s", mugRaw)
	}

	itemRaw, _ := json.Marshal(item)
	for _, key := range []string{
		`"normalizedTerm":"linen tote"`, `"marketId":"US"`, `"snapshotCount":2`, `"resultCount":2`,
		`"productCount":1`, `"latestObservedAt"`, `"platforms"`, `"bestRank":1`,
		`"latestSearchVolume":150`, `"latestTrendIndex":44`, `"latestMetricAt"`,
	} {
		if !strings.Contains(string(itemRaw), key) {
			t.Fatalf("summary JSON missing %s: %s", key, itemRaw)
		}
	}

	byMarket, err := svc.List(KeywordsListInput{MarketID: "DE"})
	if err != nil {
		t.Fatal(err)
	}
	if byMarket.Total != 1 || byMarket.Items[0].ID != "k3" {
		t.Fatalf("market filter = %+v", byMarket)
	}
	byPlatform, err := svc.List(KeywordsListInput{PlatformID: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	if byPlatform.Total != 1 || byPlatform.Items[0].ID != "k1" {
		t.Fatalf("platform filter = %+v", byPlatform)
	}
	none, err := svc.List(KeywordsListInput{PlatformID: "temu"})
	if err != nil {
		t.Fatal(err)
	}
	if none.Total != 0 || len(none.Items) != 0 || none.Items == nil {
		t.Fatalf("empty platform filter = %+v", none)
	}
	_, err = svc.List(KeywordsListInput{Limit: 101})
	requireKeywordsAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.List(KeywordsListInput{Offset: -1})
	requireKeywordsAppErr(t, err, apperr.CodeInvalidInput)

	detail, err := svc.Get(KeywordIDInput{ID: "k1"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Keyword.ID != "k1" || detail.Keyword.Term != "linen tote" {
		t.Fatalf("detail keyword = %+v", detail.Keyword)
	}
	if len(detail.Snapshots) != 2 || detail.Snapshots[0].ID != "s1" || detail.Snapshots[1].ID != "s2" {
		t.Fatalf("snapshots = %+v", detail.Snapshots)
	}
	if detail.Snapshots[0].EvidenceID == nil || *detail.Snapshots[0].EvidenceID != "ev-snap" {
		t.Fatalf("snapshot evidence = %+v", detail.Snapshots[0])
	}
	if len(detail.Snapshots[0].Results) != 2 || detail.Snapshots[0].Results[0].ID != "r1" || detail.Snapshots[0].Results[1].ID != "r2" {
		t.Fatalf("snapshot results = %+v", detail.Snapshots[0].Results)
	}
	if detail.Snapshots[0].Results[0].ListingID == nil || *detail.Snapshots[0].Results[0].ListingID != "l1" ||
		detail.Snapshots[0].Results[0].Price == nil || *detail.Snapshots[0].Results[0].Price != 30 ||
		detail.Snapshots[0].Results[0].ReviewCount == nil || *detail.Snapshots[0].Results[0].ReviewCount != 120 {
		t.Fatalf("result fields = %+v", detail.Snapshots[0].Results[0])
	}
	if detail.Snapshots[0].Results[1].ListingID != nil {
		t.Fatalf("remote result listingId should be absent: %+v", detail.Snapshots[0].Results[1])
	}
	if len(detail.Products) != 1 || detail.Products[0].ProductID != "p1" || detail.Products[0].BestRank != 1 ||
		detail.Products[0].LatestRank != 1 || detail.Products[0].Appearances != 1 || detail.Products[0].SponsoredAppearances != 0 ||
		strings.Join(detail.Products[0].Platforms, ",") != "etsy" {
		t.Fatalf("products = %+v", detail.Products)
	}
	if len(detail.Observations) != 2 || detail.Observations[0].ID != "obs2" || detail.Observations[1].ID != "obs1" {
		t.Fatalf("observations = %+v", detail.Observations)
	}
	if detail.Observations[0].SearchVolume == nil || *detail.Observations[0].SearchVolume != 130 || detail.Observations[0].TrendIndex != nil {
		t.Fatalf("observation fields = %+v", detail.Observations[0])
	}
	if len(detail.TrendPoints) != 2 || detail.TrendPoints[0].ID != "t1" || detail.TrendPoints[0].Value != 88.5 {
		t.Fatalf("trendPoints = %+v", detail.TrendPoints)
	}
	if len(detail.Estimates) != 2 || detail.Estimates[0].ID != "e1" || detail.Estimates[0].Value != 150 || detail.Estimates[1].ID != "e2" {
		t.Fatalf("estimates = %+v", detail.Estimates)
	}
	detailRaw, _ := json.Marshal(detail)
	for _, key := range []string{
		`"keyword"`, `"snapshots"`, `"listingExternalId":"123"`, `"resultType":"organic"`,
		`"products"`, `"bestRank":1`, `"latestRank":1`, `"sponsoredAppearances":0`, `"lastSeenAt"`,
		`"observations"`, `"searchVolume":120`, `"sourceId":"manual"`, `"trendPoints"`,
		`"periodStart"`, `"estimates"`, `"metric":"search_volume"`, `"method":"manual_import"`,
		`"evidenceId":"ev-e1"`, `"confidence":0.8`,
	} {
		if !strings.Contains(string(detailRaw), key) {
			t.Fatalf("detail JSON missing %s: %s", key, detailRaw)
		}
	}

	_, err = svc.Get(KeywordIDInput{ID: "missing"})
	requireKeywordsAppErr(t, err, apperr.CodeNotFound)
	_, err = svc.Get(KeywordIDInput{ID: " "})
	requireKeywordsAppErr(t, err, apperr.CodeInvalidInput)
}

func TestKeywordsServiceGetProductKeywordsAndExtraction(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureEvidence(t, db, "ev-snap-obs")
	gdsoEnsureEvidence(t, db, "ev-res-obs")
	mustExecKeywordsTest(t, db, `INSERT INTO product_categories (id, name, created_at) VALUES ('cat-home', 'Home', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO products (id, canonical_name, description, category_id, product_type, attributes_json, status, decision, created_at, updated_at) VALUES ('p1', 'Ceramic Coffee Mug', 'Handmade ceramic mug for coffee', 'cat-home', 'physical', '{}', 'confirmed', 'undecided', ?, ?)`, now, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_listings (id, product_id, platform_id, external_id, url, title, description, category, market_id, first_seen_at, last_seen_at) VALUES ('l1', 'p1', 'etsy', 'ext-l1', 'https://e/l1', 'Ceramic Coffee Mug', 'Handmade ceramic mug for coffee', 'Home & Kitchen > Mugs', 'US', ?, ?)`, now, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-conf', 'ceramic coffee mug', 'ceramic coffee mug', 'US', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at) VALUES ('p1', 'k-conf', 'manual', 'confirmed', 'manual', 0.9, ?, ?)`, now, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-obs', 'coffee mug', 'coffee mug', 'US', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshots (id, keyword_id, platform_id, market_id, query_text, observed_at, created_at) VALUES ('s-obs', 'k-obs', 'etsy', 'US', 'coffee mug', '2026-12-05T00:00:00.000Z', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshot_evidence (snapshot_id, evidence_id, field_path, created_at) VALUES ('s-obs', 'ev-snap-obs', 'serp.snapshot', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_results (id, snapshot_id, position, result_type, listing_id, platform, listing_external_id, created_at) VALUES ('r-obs', 's-obs', 2, 'organic', 'l1', 'etsy', '999', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_result_evidence (result_id, evidence_id, field_path, created_at) VALUES ('r-obs', 'ev-res-obs', 'serp.result', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at) VALUES ('obs-conf', 'k-conf', '2026-12-02T00:00:00.000Z', 120, 44, 'manual', ?)`, now)

	svc := NewKeywordsServiceWithOptions(KeywordsServiceOptions{DB: db, Now: func() string { return "2026-12-10T00:00:00.000Z" }})
	result, err := svc.ExtractProductKeywords(ProductKeywordsInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	byKeyword := map[string]ProductKeywordInsight{}
	for _, insight := range result.Keywords {
		byKeyword[insight.KeywordID] = insight
	}
	confirmed, ok := byKeyword["k-conf"]
	if !ok || confirmed.Status != "confirmed" || confirmed.Origin != "manual" || confirmed.SourceKind != "manual" {
		t.Fatalf("confirmed link was modified: %+v", confirmed)
	}
	if confirmed.LatestSearchVolume == nil || *confirmed.LatestSearchVolume != 120 || confirmed.LatestTrendIndex == nil || *confirmed.LatestTrendIndex != 44 {
		t.Fatalf("confirmed insight metrics = %+v", confirmed)
	}
	derivedCount := 0
	for _, insight := range result.Keywords {
		if insight.Origin == "derived" && insight.Status == "proposed" && insight.SourceKind != "" && insight.Confidence != nil && *insight.Confidence > 0 {
			derivedCount++
		}
	}
	if derivedCount == 0 {
		t.Fatalf("expected derived keyword links, got %+v", result.Keywords)
	}
	if len(result.Observed) != 1 {
		t.Fatalf("observed = %+v", result.Observed)
	}
	observed := result.Observed[0]
	if observed.KeywordID != "k-obs" || observed.Term != "coffee mug" || observed.BestRank != 2 || observed.LatestRank != 2 ||
		observed.Appearances != 1 || observed.SponsoredAppearances != 0 || observed.LastSeenAt != "2026-12-05T00:00:00.000Z" ||
		strings.Join(observed.Platforms, ",") != "etsy" || observed.LatestEvidenceID == nil || *observed.LatestEvidenceID != "ev-snap-obs" {
		t.Fatalf("observed keyword = %+v", observed)
	}

	// Replaying extraction must not duplicate links.
	var linkCountBefore int
	if err := db.QueryRow(`SELECT COUNT(*) FROM product_keywords WHERE product_id = 'p1'`).Scan(&linkCountBefore); err != nil {
		t.Fatal(err)
	}
	second, err := svc.ExtractProductKeywords(ProductKeywordsInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	var linkCountAfter int
	if err := db.QueryRow(`SELECT COUNT(*) FROM product_keywords WHERE product_id = 'p1'`).Scan(&linkCountAfter); err != nil {
		t.Fatal(err)
	}
	if linkCountAfter != linkCountBefore || len(second.Keywords) != len(result.Keywords) {
		t.Fatalf("duplicate extraction: before=%d after=%d", linkCountBefore, linkCountAfter)
	}

	raw, _ := json.Marshal(result)
	for _, key := range []string{
		`"productId":"p1"`, `"keywords"`, `"keywordId"`, `"sourceKind"`, `"origin":"derived"`,
		`"status":"proposed"`, `"confidence"`, `"latestSearchVolume":120`, `"observed"`,
		`"bestRank":2`, `"latestRank":2`, `"sponsoredAppearances":0`, `"latestEvidenceId":"ev-snap-obs"`,
	} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("product keywords JSON missing %s: %s", key, raw)
		}
	}

	got, err := svc.GetProductKeywords(ProductKeywordsInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.ProductID != "p1" || len(got.Keywords) != len(result.Keywords) {
		t.Fatalf("get product keywords = %+v", got)
	}
	_, err = svc.GetProductKeywords(ProductKeywordsInput{ProductID: "missing"})
	appErr := requireKeywordsAppErr(t, err, apperr.CodeNotFound)
	if !strings.Contains(appErr.Message, "PRODUCT_NOT_FOUND") {
		t.Fatalf("missing product message = %q", appErr.Message)
	}
	_, err = svc.GetProductKeywords(ProductKeywordsInput{ProductID: ""})
	requireKeywordsAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.ExtractProductKeywords(ProductKeywordsInput{ProductID: "missing"})
	requireKeywordsAppErr(t, err, apperr.CodeNotFound)
}

func TestKeywordsServiceImportMetricsJSONCSVAndIdempotence(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsurePlatform(t, db, "amazon")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureMarket(t, db, "DE")
	svc := NewKeywordsServiceWithOptions(KeywordsServiceOptions{DB: db, Now: func() string { return "2026-12-06T00:00:00.000Z" }})

	jsonContent := `[
		{"term":"Linen Tote","metric":"search_volume","value":120,"market":"US","platform":"etsy","unit":"searches","periodStart":"2026-11-01","periodEnd":"2026-11-30","observedAt":"2026-12-01T00:00:00.000Z","confidence":0.8},
		{"term":"Linen Tote","metric":"competition","value":0.35,"market":"US"}
	]`
	req := KeywordMetricImportRequest{
		Format:  "json",
		Content: jsonContent,
		Source:  KeywordMetricImportSource{ID: "manual-export", Method: "manual csv", URL: "https://example.com/export"},
	}
	result, err := svc.ImportMetrics(req)
	if err != nil {
		t.Fatal(err)
	}
	if result.Inserted != 2 || result.Updated != 0 || result.Unchanged != 0 || result.Skipped != 0 || len(result.Warnings) != 0 {
		t.Fatalf("import result = %+v", result)
	}
	var keywordID, storedTerm, storedNormalized string
	if err := db.QueryRow(`SELECT id, term, normalized_term FROM keywords WHERE normalized_term = 'linen tote' AND market_id = 'US'`).Scan(&keywordID, &storedTerm, &storedNormalized); err != nil {
		t.Fatal(err)
	}
	if storedTerm != "Linen Tote" || storedNormalized != "linen tote" {
		t.Fatalf("stored keyword = %q/%q", storedTerm, storedNormalized)
	}
	detail, err := svc.Get(KeywordIDInput{ID: keywordID})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Estimates) != 2 {
		t.Fatalf("estimates = %+v", detail.Estimates)
	}
	var volume, competition *KeywordMetricEstimate
	for i := range detail.Estimates {
		switch detail.Estimates[i].Metric {
		case "search_volume":
			volume = &detail.Estimates[i]
		case "competition":
			competition = &detail.Estimates[i]
		}
	}
	if volume == nil || competition == nil {
		t.Fatalf("missing estimate kinds: %+v", detail.Estimates)
	}
	if volume.KeywordID != keywordID || volume.MarketID == nil || *volume.MarketID != "US" ||
		volume.PlatformID == nil || *volume.PlatformID != "etsy" || volume.Value != 120 ||
		volume.Unit == nil || *volume.Unit != "searches" ||
		volume.PeriodStart == nil || *volume.PeriodStart != "2026-11-01T00:00:00.000Z" ||
		volume.PeriodEnd == nil || *volume.PeriodEnd != "2026-11-30T00:00:00.000Z" ||
		volume.ObservedAt == nil || *volume.ObservedAt != "2026-12-01T00:00:00.000Z" ||
		volume.SourceID != "manual-export" || volume.Method != "manual csv" ||
		volume.Confidence == nil || *volume.Confidence != 0.8 ||
		volume.EvidenceID == nil || *volume.EvidenceID == "" || volume.CreatedAt != "2026-12-06T00:00:00.000Z" {
		t.Fatalf("volume estimate = %+v", volume)
	}
	if competition.Value != 0.35 || competition.Confidence != nil || competition.Unit != nil ||
		competition.PlatformID != nil || competition.ObservedAt != nil || competition.EvidenceID == nil {
		t.Fatalf("competition estimate = %+v", competition)
	}
	var (
		sourceType, sourceID, sourceURL, methodology, fieldPath, collectedAt, rawValue, normalizedValue string
		confidence                                                                                      float64
		observedAt                                                                                      sql.NullString
	)
	if err := db.QueryRow(`SELECT source_type, source_id, source_url, observed_at, collected_at, field_path, raw_value, normalized_value, methodology, confidence FROM evidence WHERE id = ?`, *volume.EvidenceID).
		Scan(&sourceType, &sourceID, &sourceURL, &observedAt, &collectedAt, &fieldPath, &rawValue, &normalizedValue, &methodology, &confidence); err != nil {
		t.Fatal(err)
	}
	if sourceType != "third_party" || sourceID != "manual-export" || sourceURL != "https://example.com/export" ||
		!observedAt.Valid || observedAt.String != "2026-12-01T00:00:00.000Z" || collectedAt != "2026-12-06T00:00:00.000Z" ||
		fieldPath != "keyword.metric.search_volume" || methodology != "manual csv" || math.Abs(confidence-0.8) > 1e-9 {
		t.Fatalf("evidence row = %s %s %s %v %s %s %s %s %s %v", sourceType, sourceID, sourceURL, observedAt, collectedAt, fieldPath, rawValue, normalizedValue, methodology, confidence)
	}
	if !strings.Contains(rawValue, `"term":"Linen Tote"`) || !strings.Contains(rawValue, `"market":"US"`) {
		t.Fatalf("evidence raw value = %s", rawValue)
	}
	estRaw, _ := json.Marshal(competition)
	if strings.Contains(string(estRaw), `"confidence"`) || strings.Contains(string(estRaw), `"unit"`) ||
		strings.Contains(string(estRaw), `"platformId"`) || strings.Contains(string(estRaw), `"observedAt"`) {
		t.Fatalf("absent optional estimate fields leaked: %s", estRaw)
	}

	// Replaying the exact request is idempotent.
	laterSvc := NewKeywordsServiceWithOptions(KeywordsServiceOptions{DB: db, Now: func() string { return "2026-12-07T00:00:00.000Z" }})
	replay, err := laterSvc.ImportMetrics(req)
	if err != nil {
		t.Fatal(err)
	}
	if replay.Inserted != 0 || replay.Updated != 0 || replay.Unchanged != 2 || replay.Skipped != 0 {
		t.Fatalf("replay result = %+v", replay)
	}
	var evidenceCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM evidence WHERE source_id = 'manual-export'`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if evidenceCount != 2 {
		t.Fatalf("evidence count after replay = %d", evidenceCount)
	}

	// Changed value updates the estimate in place and preserves createdAt.
	changedReq := req
	changedReq.Content = `[{"term":"linen tote","metric":"search_volume","value":150,"market":"US","platform":"etsy","unit":"searches","periodStart":"2026-11-01","periodEnd":"2026-11-30","observedAt":"2026-12-01T00:00:00.000Z","confidence":0.8}]`
	changed, err := laterSvc.ImportMetrics(changedReq)
	if err != nil {
		t.Fatal(err)
	}
	if changed.Inserted != 0 || changed.Updated != 1 || changed.Unchanged != 0 || changed.Skipped != 0 {
		t.Fatalf("changed result = %+v", changed)
	}
	detail, err = laterSvc.Get(KeywordIDInput{ID: keywordID})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Estimates) != 2 {
		t.Fatalf("estimates after update = %+v", detail.Estimates)
	}
	for _, estimate := range detail.Estimates {
		if estimate.Metric == "search_volume" {
			if estimate.Value != 150 || estimate.CreatedAt != "2026-12-06T00:00:00.000Z" {
				t.Fatalf("updated estimate = %+v", estimate)
			}
		}
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM evidence WHERE source_id = 'manual-export'`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if evidenceCount != 3 {
		t.Fatalf("changed evidence count = %d, want 3", evidenceCount)
	}
	replayChanged, err := laterSvc.ImportMetrics(changedReq)
	if err != nil {
		t.Fatal(err)
	}
	if replayChanged.Unchanged != 1 || replayChanged.Updated != 0 || replayChanged.Inserted != 0 {
		t.Fatalf("changed replay = %+v", replayChanged)
	}

	// CSV with quoted fields, escaped quotes, CRLF and trailing blank lines.
	csvContent := strings.Join([]string{
		"term,metric,value,market,platform,unit,periodStart,periodEnd,observedAt,confidence",
		`"Linen, Tote",search_volume,120,US,etsy,searches,2026-11-01,2026-11-30,2026-12-01T00:00:00.000Z,0.8`,
		`"He said ""hi"" mug",trend_index,55.5,US,,index,,,,0.5`,
		"",
		"",
	}, "\r\n")
	csvResult, err := svc.ImportMetrics(KeywordMetricImportRequest{
		Format:  "csv",
		Content: csvContent,
		Source:  KeywordMetricImportSource{ID: "manual-csv", Method: "csv upload"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if csvResult.Inserted != 2 || csvResult.Updated != 0 || csvResult.Unchanged != 0 || csvResult.Skipped != 0 {
		t.Fatalf("csv result = %+v", csvResult)
	}
	for _, term := range []string{"Linen, Tote", `He said "hi" mug`} {
		var count int
		if err := db.QueryRow(`SELECT COUNT(*) FROM keywords WHERE term = ?`, term).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 1 {
			t.Fatalf("CSV keyword %q not stored", term)
		}
	}

	// Invalid rows are skipped with warnings and never default to zero.
	invalidRows := `[
		{"term":"","metric":"search_volume","value":10},
		{"term":"mug","metric":"bogus","value":10},
		{"term":"mug","metric":"search_volume","value":-1},
		{"term":"mug","metric":"search_volume"},
		{"term":"mug","metric":"search_volume","value":10,"confidence":1.5},
		{"term":"mug","metric":"search_volume","value":10,"observedAt":"not-a-date"},
		{"term":"valid mug","metric":"search_volume","value":0,"market":"US","unit":"  "}
	]`
	skipResult, err := svc.ImportMetrics(KeywordMetricImportRequest{
		Format:  "json",
		Content: invalidRows,
		Source:  KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if skipResult.Inserted != 1 || skipResult.Skipped != 6 || len(skipResult.Warnings) != 6 {
		t.Fatalf("skip result = %+v", skipResult)
	}
	for _, warning := range skipResult.Warnings {
		if !strings.HasPrefix(warning, "Row ") {
			t.Fatalf("warning format = %q", warning)
		}
	}
	var mugCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM keywords WHERE normalized_term = 'mug'`).Scan(&mugCount); err != nil {
		t.Fatal(err)
	}
	if mugCount != 0 {
		t.Fatalf("invalid rows must not create keywords, got %d mug rows", mugCount)
	}
	var validID string
	if err := db.QueryRow(`SELECT id FROM keywords WHERE normalized_term = 'valid mug'`).Scan(&validID); err != nil {
		t.Fatal(err)
	}
	validDetail, err := svc.Get(KeywordIDInput{ID: validID})
	if err != nil {
		t.Fatal(err)
	}
	if len(validDetail.Estimates) != 1 || validDetail.Estimates[0].Value != 0 || validDetail.Estimates[0].Unit != nil {
		t.Fatalf("valid zero estimate = %+v", validDetail.Estimates)
	}

	// Identity is scoped by market and platform.
	scoped, err := svc.ImportMetrics(KeywordMetricImportRequest{
		Format:  "csv",
		Content: "term,metric,value,market,platform\nmug,search_volume,100,US,etsy\nmug,search_volume,110,US,amazon\nmug,search_volume,90,DE,etsy",
		Source:  KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if scoped.Inserted != 3 || scoped.Skipped != 0 {
		t.Fatalf("scoped import = %+v", scoped)
	}
	var usID, deID string
	if err := db.QueryRow(`SELECT id FROM keywords WHERE normalized_term = 'mug' AND market_id = 'US'`).Scan(&usID); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT id FROM keywords WHERE normalized_term = 'mug' AND market_id = 'DE'`).Scan(&deID); err != nil {
		t.Fatal(err)
	}
	if usID == deID {
		t.Fatalf("market keyword scopes collided: %s", usID)
	}
	var usEstimates int
	if err := db.QueryRow(`SELECT COUNT(*) FROM keyword_metric_estimates WHERE keyword_id = ?`, usID).Scan(&usEstimates); err != nil {
		t.Fatal(err)
	}
	if usEstimates != 2 {
		t.Fatalf("US mug estimates = %d, want 2", usEstimates)
	}

	// Malformed inputs and invalid sources fail as INVALID_INPUT.
	invalidRequests := []KeywordMetricImportRequest{
		{Format: "json", Content: "{", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"}},
		{Format: "csv", Content: "metric,value\nsearch_volume,10", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"}},
		{Format: "csv", Content: "term,metric,value\n\"unclosed,search_volume,10", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"}},
		{Format: "json", Content: "[]", Source: KeywordMetricImportSource{ID: "Bad Source", Method: "manual csv"}},
		{Format: "xml", Content: "<rows/>", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"}},
		{Format: "json", Content: "", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv"}},
		{Format: "json", Content: "[]", Source: KeywordMetricImportSource{ID: "manual-export", Method: "manual csv", URL: "not a url"}},
	}
	for index, request := range invalidRequests {
		_, err := svc.ImportMetrics(request)
		if err == nil {
			t.Fatalf("invalid request %d unexpectedly succeeded", index)
		}
		appErr := requireKeywordsAppErr(t, err, apperr.CodeInvalidInput)
		if appErr.Message == "" {
			t.Fatalf("invalid request %d has empty message", index)
		}
	}
}

func TestKeywordsServiceIntelligence(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	seedKeywordsGraph(t, db)
	now := "2026-12-01T00:00:00.000Z"
	mustExecKeywordsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k4', 'linen bag', 'linen bag', 'US', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k1', 'manual', 'confirmed', 'manual', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k2', 'manual', 'confirmed', 'manual', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k4', 'manual', 'confirmed', 'manual', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_snapshots (id, keyword_id, platform_id, market_id, query_text, observed_at, created_at) VALUES ('s4', 'k4', 'etsy', 'US', 'linen bag query', '2026-12-05T00:00:00.000Z', ?)`, now)
	mustExecKeywordsTest(t, db, `INSERT INTO keyword_serp_results (id, snapshot_id, position, result_type, listing_id, platform, listing_external_id, title, created_at) VALUES ('r4', 's4', 1, 'organic', 'l1', 'etsy', '123', 'Linen bag', ?)`, now)

	svc := NewKeywordsService(db)
	detail, err := svc.Get(KeywordIDInput{ID: "k1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.RelatedKeywords) != 2 {
		t.Fatalf("related keywords = %+v", detail.RelatedKeywords)
	}
	if detail.RelatedKeywords[0].KeywordID != "k4" ||
		detail.RelatedKeywords[0].SharedProducts != 1 ||
		detail.RelatedKeywords[0].SharedListings != 1 {
		t.Fatalf("top related = %+v", detail.RelatedKeywords[0])
	}
	if detail.RelatedKeywords[1].KeywordID != "k2" || detail.RelatedKeywords[1].SharedListings != 0 {
		t.Fatalf("second related = %+v", detail.RelatedKeywords[1])
	}
	if len(detail.Clusters) != 1 || detail.Clusters[0].Label != "linen" || len(detail.Clusters[0].Terms) != 2 {
		t.Fatalf("clusters = %+v", detail.Clusters)
	}
	if detail.Intent == nil || detail.Intent.Method != "token_heuristic_v1" || detail.Intent.Value != "unknown" {
		t.Fatalf("intent = %+v", detail.Intent)
	}
	if detail.TrendSummary == nil || detail.TrendSummary.Direction != "rising" ||
		detail.TrendSummary.Method != "trend_observations" || detail.TrendSummary.PointCount != 2 {
		t.Fatalf("trend summary = %+v", detail.TrendSummary)
	}
	if detail.TrendSummary.LatestValue == nil || *detail.TrendSummary.LatestValue != 88.5 ||
		detail.TrendSummary.PreviousValue == nil || *detail.TrendSummary.PreviousValue != 70 ||
		detail.TrendSummary.Delta == nil || math.Abs(*detail.TrendSummary.Delta-18.5) > 1e-9 {
		t.Fatalf("trend values = %+v", detail.TrendSummary)
	}

	raw, _ := json.Marshal(detail)
	for _, key := range []string{
		`"relatedKeywords"`, `"keywordId":"k4"`, `"sharedProducts":1`, `"sharedListings":1`,
		`"clusters"`, `"method":"token_overlap_v1"`, `"intent"`, `"trendSummary"`, `"direction":"rising"`,
	} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("intelligence JSON missing %s: %s", key, raw)
		}
	}

	if got := keywordIntentForTerm("cheap ceramic coffee mug"); got.Value != "transactional" {
		t.Fatalf("transactional intent = %+v", got)
	}
	if got := keywordIntentForTerm("best ceramic coffee mug review"); got.Value != "commercial" {
		t.Fatalf("commercial intent = %+v", got)
	}
	if got := keywordIntentForTerm("how to make ceramic mug"); got.Value != "informational" {
		t.Fatalf("informational intent = %+v", got)
	}
}
