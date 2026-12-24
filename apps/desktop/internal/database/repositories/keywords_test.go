package repositories

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestKeywordsRepositoryQueriesAndImportSaves(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	now := "2026-12-06T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsurePlatform(t, db, "amazon")
	gdsoEnsureMarket(t, db, "US")
	for _, id := range []string{"ev-snap", "ev-r1", "ev-obs1", "ev-t1"} {
		gdsoEnsureEvidence(t, db, id)
	}
	for _, stmt := range []string{
		`INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES ('p1', 'Linen Tote', 'physical', '{}', 'confirmed', 'watch', '` + now + `', '` + now + `')`,
		`INSERT INTO product_listings (id, product_id, platform_id, external_id, url, title, first_seen_at, last_seen_at) VALUES ('l1', 'p1', 'etsy', 'e1', 'https://e/1', 'Linen Tote', '` + now + `', '` + now + `')`,
		`INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'Linen Tote', 'linen tote', 'US', '` + now + `')`,
		`INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k2', 'Mug % Special', 'mug % special', 'US', '` + now + `')`,
		`INSERT INTO keyword_serp_snapshots (id, keyword_id, platform_id, market_id, query_text, observed_at, created_at) VALUES ('s1', 'k1', 'etsy', 'US', 'linen tote', '2026-12-05T00:00:00.000Z', '` + now + `')`,
		`INSERT INTO keyword_serp_snapshot_evidence (snapshot_id, evidence_id, field_path, created_at) VALUES ('s1', 'ev-snap', 'serp.snapshot', '` + now + `')`,
		`INSERT INTO keyword_serp_results (id, snapshot_id, position, result_type, listing_id, platform, listing_external_id, title, created_at) VALUES ('r1', 's1', 1, 'organic', 'l1', 'etsy', '123', 'Linen Tote', '` + now + `')`,
		`INSERT INTO keyword_serp_result_evidence (result_id, evidence_id, field_path, created_at) VALUES ('r1', 'ev-r1', 'serp.result', '` + now + `')`,
		`INSERT INTO keyword_observations (id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at) VALUES ('o1', 'k1', '2026-12-02T00:00:00.000Z', 120, 44, 'manual', '` + now + `')`,
		`INSERT INTO keyword_observation_evidence (keyword_observation_id, evidence_id, field_path, created_at) VALUES ('o1', 'ev-obs1', 'keyword.value', '` + now + `')`,
		`INSERT INTO keyword_observations (id, keyword_id, observed_at, trend_index, source_id, created_at) VALUES ('o2', 'k1', '2026-12-03T00:00:00.000Z', 50, 'manual', '` + now + `')`,
		`INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t1', 'k1', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 55, 'manual', '` + now + `')`,
		`INSERT INTO trend_observation_evidence (trend_observation_id, evidence_id, field_path, created_at) VALUES ('t1', 'ev-t1', 'trend.value', '` + now + `')`,
		`INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at) VALUES ('p1', 'k1', 'derived', 'ignored', 'title_extract', 0.8, '` + now + `')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("seed %s: %v", stmt, err)
		}
	}
	repo := NewKeywords(db)
	page, err := repo.ListSummaryPage(ctx, KeywordListQuery{Query: "linen", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != "k1" || page.Items[0].SnapshotCount != 1 ||
		page.Items[0].ResultCount != 1 || page.Items[0].ProductCount != 1 || page.Items[0].BestRank == nil || *page.Items[0].BestRank != 1 {
		t.Fatalf("page = %+v", page)
	}
	// LIKE wildcards in the query are escaped.
	escaped, err := repo.ListSummaryPage(ctx, KeywordListQuery{Query: "%", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if escaped.Total != 1 || escaped.Items[0].ID != "k2" {
		t.Fatalf("escaped query = %+v", escaped)
	}
	keyword, err := repo.FindKeywordByID(ctx, "k1")
	if err != nil || keyword.Term != "Linen Tote" {
		t.Fatalf("keyword = %+v err=%v", keyword, err)
	}
	if _, err := repo.FindKeywordByID(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing keyword error = %v", err)
	}
	latestVolume, err := repo.LatestObservations(ctx, []string{"k1"}, "searchVolume")
	if err != nil || len(latestVolume) != 1 || latestVolume[0].ID != "o1" || latestVolume[0].SearchVolume == nil || *latestVolume[0].SearchVolume != 120 {
		t.Fatalf("latest volume = %+v err=%v", latestVolume, err)
	}
	latestTrend, err := repo.LatestObservations(ctx, []string{"k1"}, "trendIndex")
	if err != nil || len(latestTrend) != 1 || latestTrend[0].ID != "o2" || latestTrend[0].TrendIndex == nil || *latestTrend[0].TrendIndex != 50 {
		t.Fatalf("latest trend = %+v err=%v", latestTrend, err)
	}
	if _, err := repo.LatestObservations(ctx, []string{"k1"}, "bogus"); err == nil {
		t.Fatal("unsupported observation field should fail")
	}
	observations, err := repo.ListObservations(ctx, []string{"k1"}, 10)
	if err != nil || len(observations) != 2 || observations[0].ID != "o2" {
		t.Fatalf("observations = %+v err=%v", observations, err)
	}
	trends, err := repo.ListTrends(ctx, []string{"k1"}, 10)
	if err != nil || len(trends) != 1 || trends[0].ID != "t1" {
		t.Fatalf("trends = %+v err=%v", trends, err)
	}
	snapshots, err := repo.ListSnapshots(ctx, "k1", 10)
	if err != nil || len(snapshots) != 1 || len(snapshots[0].Results) != 1 || snapshots[0].Results[0].ID != "r1" {
		t.Fatalf("snapshots = %+v err=%v", snapshots, err)
	}
	products, err := repo.ListProductsForKeyword(ctx, "k1", 10)
	if err != nil || len(products) != 1 || products[0].ProductID != "p1" || products[0].BestRank != 1 || products[0].LatestRank != 1 {
		t.Fatalf("products = %+v err=%v", products, err)
	}
	observed, err := repo.ListObservedForProduct(ctx, "p1")
	if err != nil || len(observed) != 1 || observed[0].KeywordID != "k1" || observed[0].LatestEvidenceID == nil || *observed[0].LatestEvidenceID != "ev-snap" {
		t.Fatalf("observed = %+v err=%v", observed, err)
	}
	links, err := repo.ListProductKeywordLinks(ctx, "p1")
	if err != nil || len(links) != 1 || links[0].Status != "ignored" {
		t.Fatalf("links = %+v err=%v", links, err)
	}

	obs := "2026-12-01T00:00:00.000Z"
	metric := "search_volume"
	conf := 0.8
	evidence := KeywordEvidenceRecord{
		ID: "ev-kme-1", SourceType: "third_party", SourceID: "manual-export",
		ObservedAt: &obs, CollectedAt: now, FieldPath: &metric,
		Methodology: ptr("manual csv"), Confidence: &conf, MetadataJSON: "{}",
	}
	estimate := KeywordEstimateRecord{
		ID: "kme-1", KeywordID: "k1", Metric: "search_volume", Value: 120,
		ObservedAt: &obs, SourceID: "manual-export", Method: "manual csv",
		Confidence: &conf, EvidenceID: ptr("ev-kme-1"), CreatedAt: now,
	}
	state, err := repo.SaveMetricImportRow(ctx, evidence, estimate)
	if err != nil || state != "inserted" {
		t.Fatalf("insert metric state=%s err=%v", state, err)
	}
	state, err = repo.SaveMetricImportRow(ctx, evidence, estimate)
	if err != nil || state != "unchanged" {
		t.Fatalf("replay metric state=%s err=%v", state, err)
	}
	// Changed value inserts new evidence and updates the existing estimate while preserving createdAt.
	evidence.ID = "ev-kme-2"
	estimate.EvidenceID = ptr("ev-kme-2")
	estimate.Value = 150
	estimate.CreatedAt = "2026-12-07T00:00:00.000Z"
	state, err = repo.SaveMetricImportRow(ctx, evidence, estimate)
	if err != nil || state != "updated" {
		t.Fatalf("update metric state=%s err=%v", state, err)
	}
	estimates, err := repo.ListEstimatesByKeyword(ctx, "k1", 10)
	if err != nil || len(estimates) != 1 || estimates[0].Value != 150 || estimates[0].CreatedAt != now {
		t.Fatalf("estimates = %+v err=%v", estimates, err)
	}
	latestEstimates, err := repo.LatestEstimatesByKeywordIDs(ctx, []string{"k1"})
	if err != nil || len(latestEstimates) != 1 || latestEstimates[0].ID != "kme-1" {
		t.Fatalf("latest estimates = %+v err=%v", latestEstimates, err)
	}
	var evidenceCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM evidence WHERE source_id = 'manual-export'`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if evidenceCount != 2 {
		t.Fatalf("evidence count = %d", evidenceCount)
	}
}

func ptr(v string) *string { return &v }
