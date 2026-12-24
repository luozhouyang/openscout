package services

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func trendsTestOpenDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "openscout.db"))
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

func trendsTestExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func trendsTestService(db *sql.DB) *TrendsService {
	fixed := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	return NewTrendsServiceWithOptions(TrendsServiceOptions{
		DB:  db,
		Now: func() time.Time { return fixed },
	})
}

func trendsTestJSONRequest(t *testing.T, source TrendImportSource, series []any) TrendImportRequest {
	t.Helper()
	encoded, err := json.Marshal(map[string]any{
		"version": 1,
		"series":  series,
	})
	if err != nil {
		t.Fatal(err)
	}
	return TrendImportRequest{Format: "json", Content: string(encoded), Source: source}
}

func trendsTestKeywordSeries(keyword, marketID string, points ...map[string]any) map[string]any {
	rawPoints := make([]any, len(points))
	for i, point := range points {
		rawPoints[i] = point
	}
	series := map[string]any{"kind": "keyword", "keyword": keyword, "points": rawPoints}
	if marketID != "" {
		series["marketId"] = marketID
	}
	return series
}

func trendsTestPeriodSeries(keyword, marketID string, points ...map[string]any) map[string]any {
	rawPoints := make([]any, len(points))
	for i, point := range points {
		rawPoints[i] = point
	}
	series := map[string]any{"kind": "period", "keyword": keyword, "points": rawPoints}
	if marketID != "" {
		series["marketId"] = marketID
	}
	return series
}

func trendsTestPoint(observedAt string, searchVolume int) map[string]any {
	return map[string]any{"observedAt": observedAt, "searchVolume": searchVolume}
}

func trendsTestPeriodPoint(start, end string, value float64) map[string]any {
	return map[string]any{"periodStart": start, "periodEnd": end, "value": value}
}

func TestTrendsImportJSONIdempotentEvidenceAndSearch(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	svc := trendsTestService(db)
	request := trendsTestJSONRequest(t, TrendImportSource{
		ID: "manual", Type: "user_provided",
		URL:         "https://user:credpw@example.test/path?token=secret#x",
		Methodology: "manual export",
	}, []any{
		trendsTestKeywordSeries("ceramic mug", "us",
			trendsTestPoint("2026-01-01", 120),
			map[string]any{"observedAt": "2026-01-02T00:00:00.000Z", "trendIndex": 55.5},
		),
	})
	result, err := svc.Import(request)
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "ok" || result.SourceID != "manual" || result.SeriesProcessed != 1 || result.KeywordsCreated != 1 {
		t.Fatalf("import result = %+v", result)
	}
	if result.KeywordObservations.Inserted != 2 || result.KeywordObservations.Updated != 0 || result.KeywordObservations.Unchanged != 0 || result.KeywordObservations.Skipped != 0 {
		t.Fatalf("keyword counts = %+v", result.KeywordObservations)
	}
	if result.TrendObservations.Inserted != 0 || len(result.Errors) != 0 || len(result.Warnings) != 0 {
		t.Fatalf("other result fields = %+v", result)
	}
	var keywordID, term, normalized, marketID, createdAt string
	if err := db.QueryRow(`SELECT id, term, normalized_term, market_id, created_at FROM keywords`).Scan(&keywordID, &term, &normalized, &marketID, &createdAt); err != nil {
		t.Fatal(err)
	}
	if term != "ceramic mug" || normalized != "ceramic mug" || marketID != "US" {
		t.Fatalf("keyword row = %s/%s/%s", term, normalized, marketID)
	}
	if !strings.HasPrefix(keywordID, "keyword-") || len(keywordID) != len("keyword-")+32 {
		t.Fatalf("keyword id = %q", keywordID)
	}
	var obsCount, evidenceCount int
	if err := db.QueryRow(`SELECT count(*) FROM keyword_observations`).Scan(&obsCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM evidence`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if obsCount != 2 || evidenceCount != 2 {
		t.Fatalf("obs/evidence = %d/%d", obsCount, evidenceCount)
	}
	var sourceURL, rawValue, metadataJSON, sourceType, methodology string
	if err := db.QueryRow(`SELECT source_url, raw_value, metadata_json, source_type, methodology FROM evidence LIMIT 1`).Scan(&sourceURL, &rawValue, &metadataJSON, &sourceType, &methodology); err != nil {
		t.Fatal(err)
	}
	if sourceURL != "https://example.test/path" {
		t.Fatalf("source_url = %q", sourceURL)
	}
	joinedEvidence := sourceURL + rawValue + metadataJSON
	if strings.Contains(joinedEvidence, "secret") || strings.Contains(joinedEvidence, "cred") {
		t.Fatalf("credential leaked into evidence: %s", joinedEvidence)
	}
	if sourceType != "user_provided" || methodology != "manual export" {
		t.Fatalf("evidence provenance = %s / %q", sourceType, methodology)
	}

	repeat, err := svc.Import(request)
	if err != nil {
		t.Fatal(err)
	}
	if repeat.Status != "ok" || repeat.KeywordsCreated != 0 || repeat.KeywordObservations.Unchanged != 2 || repeat.KeywordObservations.Inserted != 0 {
		t.Fatalf("repeat import = %+v", repeat)
	}
	if err := db.QueryRow(`SELECT count(*) FROM evidence`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if evidenceCount != 2 {
		t.Fatalf("repeat import added evidence: %d", evidenceCount)
	}

	changed := trendsTestJSONRequest(t, TrendImportSource{ID: "manual", Type: "user_provided"}, []any{
		trendsTestKeywordSeries("ceramic mug", "US",
			trendsTestPoint("2026-01-01", 180),
			map[string]any{"observedAt": "2026-01-02T00:00:00.000Z", "trendIndex": 55.5},
		),
	})
	updated, err := svc.Import(changed)
	if err != nil {
		t.Fatal(err)
	}
	if updated.KeywordObservations.Updated != 1 || updated.KeywordObservations.Unchanged != 1 || updated.KeywordsCreated != 0 {
		t.Fatalf("changed import = %+v", updated)
	}
	if err := db.QueryRow(`SELECT count(*) FROM keyword_observations`).Scan(&obsCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM evidence`).Scan(&evidenceCount); err != nil {
		t.Fatal(err)
	}
	if obsCount != 2 || evidenceCount != 3 {
		t.Fatalf("changed obs/evidence = %d/%d, want 2/3", obsCount, evidenceCount)
	}
	var volume int
	if err := db.QueryRow(`SELECT search_volume FROM keyword_observations WHERE observed_at = '2026-01-01T00:00:00.000Z'`).Scan(&volume); err != nil {
		t.Fatal(err)
	}
	if volume != 180 {
		t.Fatalf("updated volume = %d", volume)
	}

	observations, err := svc.ListKeywordObservations(TrendsKeywordObservationsInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(observations) != 2 {
		t.Fatalf("listed observations = %+v", observations)
	}
	if observations[0].ID == "" || !strings.HasPrefix(observations[0].ID, "kwo-") {
		t.Fatalf("observation id = %q", observations[0].ID)
	}
	search, err := svc.SearchKeywords(TrendsKeywordSearchInput{Query: "ceram", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if search.Total != 1 || len(search.Items) != 1 || search.Items[0].ID != keywordID {
		t.Fatalf("search keywords = %+v", search)
	}
	none, err := svc.SearchKeywords(TrendsKeywordSearchInput{Query: "zzz"})
	if err != nil {
		t.Fatal(err)
	}
	if none.Total != 0 || len(none.Items) != 0 {
		t.Fatalf("empty search = %+v", none)
	}
}

func TestTrendsImportCSVPartialAndValidation(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	svc := trendsTestService(db)
	lines := [][]string{
		{"kind", "keyword", "market", "observedAt", "periodStart", "periodEnd", "searchVolume", "trendIndex", "value"},
		{"keyword", "mug", "US", "2026-01-01T00:00:00.000Z", "", "", "120", "", ""},
		{"keyword", "mug", "US", "bad", "", "", "120", "", ""},
		{"period", "mug", "US", "", "2026-01-01", "2026-01-07", "", "", "50"},
		{"period", "mug", "US", "", "2026-01-08", "2026-01-07", "", "", "50"},
		{"keyword", "mug", "US", "2026-01-02T00:00:00.000Z", "", "", "12.5", "", ""},
	}
	rows := make([]string, len(lines))
	for i, fields := range lines {
		rows[i] = strings.Join(fields, ",")
	}
	result, err := svc.Import(TrendImportRequest{
		Format: "csv", Content: strings.Join(rows, "\n"),
		Source: TrendImportSource{ID: "manual", Type: "user_provided"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "partial" || result.SeriesProcessed != 2 {
		t.Fatalf("csv import = %+v", result)
	}
	if result.KeywordObservations.Inserted != 1 || result.TrendObservations.Inserted != 1 {
		t.Fatalf("csv counts = %+v / %+v", result.KeywordObservations, result.TrendObservations)
	}
	if len(result.Errors) != 3 {
		t.Fatalf("csv errors = %+v", result.Errors)
	}
	wantRows := []int{3, 5, 6}
	for i, entry := range result.Errors {
		if entry.Row == nil || *entry.Row != wantRows[i] {
			t.Fatalf("error %d = %+v, want row %d", i, entry, wantRows[i])
		}
	}
	var trendID, fieldPath string
	if err := db.QueryRow(`SELECT t.id, e.field_path FROM trend_observations t JOIN trend_observation_evidence l ON l.trend_observation_id = t.id JOIN evidence e ON e.id = l.evidence_id`).Scan(&trendID, &fieldPath); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(trendID, "tro-") || fieldPath != "trend.value" {
		t.Fatalf("trend id/field = %q/%q", trendID, fieldPath)
	}
	trends, err := svc.ListTrendObservations(TrendsTrendObservationsInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(trends) != 1 || trends[0].Value != 50 || trends[0].PeriodEnd != "2026-01-07T00:00:00.000Z" {
		t.Fatalf("listed trends = %+v", trends)
	}

	invalidCases := []TrendImportRequest{
		{Format: "xml", Content: "x", Source: TrendImportSource{ID: "manual", Type: "user_provided"}},
		{Format: "json", Content: "{", Source: TrendImportSource{ID: "manual", Type: "user_provided"}},
		{Format: "json", Content: `{"version":1,"series":[]}`, Source: TrendImportSource{ID: "manual", Type: "user_provided"}},
		{Format: "csv", Content: "kind,keyword\nkeyword,mug", Source: TrendImportSource{ID: "manual", Type: "user_provided"}},
		{Format: "json", Content: `{"version":1,"series":[]}`, Source: TrendImportSource{ID: "Bad Slug", Type: "user_provided"}},
		{Format: "json", Content: `{"version":1,"series":[]}`, Source: TrendImportSource{ID: "manual", Type: "unknown"}},
		{Format: "json", Content: "", Source: TrendImportSource{ID: "manual", Type: "user_provided"}},
	}
	for i, request := range invalidCases {
		_, err := svc.Import(request)
		if err == nil {
			t.Fatalf("invalid case %d succeeded", i)
		}
		var appErr *apperr.Error
		if !errors.As(err, &appErr) || appErr.Code != apperr.CodeInvalidInput {
			t.Fatalf("invalid case %d error = %v", i, err)
		}
	}
}

func TestTrendsMarketViewConsensusRangeKeywordTrendsAndSeasonalityMixed(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	svc := trendsTestService(db)
	importSource := func(sourceID string, points ...map[string]any) {
		request := trendsTestJSONRequest(t, TrendImportSource{ID: sourceID, Type: "third_party"}, []any{
			trendsTestPeriodSeries("mug", "US", points...),
		})
		result, err := svc.Import(request)
		if err != nil {
			t.Fatal(err)
		}
		if result.Status != "ok" {
			t.Fatalf("import %s = %+v", sourceID, result)
		}
	}
	importSource("src-a",
		trendsTestPeriodPoint("2026-01-01T00:00:00.000Z", "2026-01-07T00:00:00.000Z", 40),
		trendsTestPeriodPoint("2026-02-01T00:00:00.000Z", "2026-02-07T00:00:00.000Z", 80),
	)
	importSource("src-b",
		trendsTestPeriodPoint("2026-01-01T00:00:00.000Z", "2026-01-07T00:00:00.000Z", 40),
		trendsTestPeriodPoint("2026-02-01T00:00:00.000Z", "2026-02-07T00:00:00.000Z", 80),
	)
	view, err := svc.GetMarketView(TrendMarketViewInput{MarketID: "us"})
	if err != nil {
		t.Fatal(err)
	}
	if view.Status != "ok" || view.MarketID != "US" {
		t.Fatalf("view status/market = %s/%s", view.Status, view.MarketID)
	}
	if len(view.Series) != 2 || len(view.Sources) != 2 || len(view.Consensus) != 1 {
		t.Fatalf("view series/sources/consensus = %d/%d/%d", len(view.Series), len(view.Sources), len(view.Consensus))
	}
	if len(view.Warnings) != 0 {
		t.Fatalf("view warnings = %v", view.Warnings)
	}
	if view.Coverage.KeywordCount != 1 || view.Coverage.SeriesCount != 2 || view.Coverage.PointCount != 4 {
		t.Fatalf("view coverage = %+v", view.Coverage)
	}
	if view.Coverage.EarliestAt == nil || *view.Coverage.EarliestAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("earliest = %+v", view.Coverage.EarliestAt)
	}
	if view.Coverage.LatestAt == nil || *view.Coverage.LatestAt != "2026-02-01T00:00:00.000Z" {
		t.Fatalf("latest = %+v", view.Coverage.LatestAt)
	}
	for _, series := range view.Series {
		if series.Keyword != "mug" || series.Unit != "trendIndex" || len(series.Points) != 2 {
			t.Fatalf("series = %+v", series)
		}
		if series.Points[0].EndAt == nil || *series.Points[0].EndAt != "2026-01-07T00:00:00.000Z" {
			t.Fatalf("point endAt = %+v", series.Points[0])
		}
	}
	for _, source := range view.Sources {
		if source.KeywordCount != 1 || source.PointCount != 2 || len(source.Units) != 1 || source.Units[0] != "trendIndex" {
			t.Fatalf("source summary = %+v", source)
		}
	}
	consensus := view.Consensus[0]
	if consensus.Direction != "rising" || consensus.Agreement != "unanimous" || consensus.SourceCount != 2 {
		t.Fatalf("consensus = %+v", consensus)
	}
	if len(consensus.Signals) != 2 || len(consensus.EvidenceIDs) != 4 {
		t.Fatalf("consensus signals/evidence = %+v / %v", consensus.Signals, consensus.EvidenceIDs)
	}
	for _, signal := range consensus.Signals {
		if signal.Direction != "rising" || signal.PointCount != 2 || signal.LatestAt != "2026-02-01T00:00:00.000Z" {
			t.Fatalf("signal = %+v", signal)
		}
		if signal.SourceType == nil || *signal.SourceType != "third_party" {
			t.Fatalf("signal source type = %+v", signal.SourceType)
		}
	}

	ranged, err := svc.GetMarketView(TrendMarketViewInput{MarketID: "US", From: "2026-01-01", To: "2026-01-31"})
	if err != nil {
		t.Fatal(err)
	}
	if ranged.Coverage.PointCount != 2 || len(ranged.Series) != 2 {
		t.Fatalf("ranged coverage = %+v series=%d", ranged.Coverage, len(ranged.Series))
	}
	for _, series := range ranged.Series {
		if len(series.Points) != 1 || series.Points[0].At != "2026-01-01T00:00:00.000Z" {
			t.Fatalf("ranged series points = %+v", series.Points)
		}
	}
	if !strings.Contains(strings.Join(ranged.Warnings, ","), "coverage_mismatch:") {
		t.Fatalf("ranged warnings = %v", ranged.Warnings)
	}
	if ranged.Consensus[0].Agreement != "insufficient_data" || ranged.Consensus[0].Direction != "unknown" {
		t.Fatalf("ranged consensus = %+v", ranged.Consensus[0])
	}

	empty, err := svc.GetMarketView(TrendMarketViewInput{MarketID: "DE"})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Status != "insufficient_data" || len(empty.Series) != 0 || len(empty.Consensus) != 0 {
		t.Fatalf("empty view = %+v", empty)
	}
	joinedWarnings := strings.Join(empty.Warnings, "|")
	if !strings.Contains(joinedWarnings, "no keywords tagged with this market") || !strings.Contains(joinedWarnings, "no persisted keyword trend data; import JSON/CSV first") {
		t.Fatalf("empty warnings = %v", empty.Warnings)
	}

	keywordTrends, err := svc.GetKeywordTrends(TrendsKeywordTrendsInput{Keyword: "mug", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if keywordTrends.Keyword == nil || keywordTrends.Keyword.Term != "mug" {
		t.Fatalf("keyword trends keyword = %+v", keywordTrends.Keyword)
	}
	if len(keywordTrends.TrendPoints) != 4 || len(keywordTrends.Sources) != 2 || len(keywordTrends.Directions) != 2 {
		t.Fatalf("keyword trends = obs:%d trends:%d sources:%d directions:%d",
			len(keywordTrends.Observations), len(keywordTrends.TrendPoints), len(keywordTrends.Sources), len(keywordTrends.Directions))
	}
	if keywordTrends.Consensus.Direction != "rising" || keywordTrends.Consensus.Agreement != "unanimous" {
		t.Fatalf("keyword consensus = %+v", keywordTrends.Consensus)
	}
	unknown, err := svc.GetKeywordTrends(TrendsKeywordTrendsInput{Keyword: "unknown term"})
	if err != nil {
		t.Fatal(err)
	}
	if unknown.Keyword != nil || unknown.Consensus.Direction != "unknown" || unknown.Consensus.Agreement != "insufficient_data" {
		t.Fatalf("unknown keyword trends = %+v", unknown)
	}
	if !strings.Contains(strings.Join(unknown.Consensus.Warnings, ","), "insufficient_directional_sources") {
		t.Fatalf("unknown consensus warnings = %v", unknown.Consensus.Warnings)
	}

	seasonality, err := svc.AnalyzeSeasonality(TrendsSeasonalityInput{Keyword: "mug", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if seasonality.Status != "insufficient_data" || len(seasonality.Warnings) != 1 || seasonality.Warnings[0] != "seasonality unavailable: mixed_sources" {
		t.Fatalf("mixed source seasonality = %+v", seasonality)
	}
}

func TestTrendsDisjointSourceWindowsCoverageMismatch(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	svc := trendsTestService(db)
	for _, item := range []struct {
		source string
		month  int
	}{
		{source: "src-a", month: 1},
		{source: "src-b", month: 3},
	} {
		start1 := fmt.Sprintf("2026-%02d-01T00:00:00.000Z", item.month)
		end1 := fmt.Sprintf("2026-%02d-07T00:00:00.000Z", item.month)
		start2 := fmt.Sprintf("2026-%02d-08T00:00:00.000Z", item.month)
		end2 := fmt.Sprintf("2026-%02d-14T00:00:00.000Z", item.month)
		request := trendsTestJSONRequest(t, TrendImportSource{ID: item.source, Type: "third_party"}, []any{
			trendsTestPeriodSeries("mug", "US",
				trendsTestPeriodPoint(start1, end1, 40),
				trendsTestPeriodPoint(start2, end2, 80),
			),
		})
		if _, err := svc.Import(request); err != nil {
			t.Fatal(err)
		}
	}
	view, err := svc.GetMarketView(TrendMarketViewInput{MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Consensus) != 1 {
		t.Fatalf("consensus = %+v", view.Consensus)
	}
	consensus := view.Consensus[0]
	if consensus.Direction != "unknown" || consensus.Agreement != "insufficient_data" {
		t.Fatalf("disjoint consensus = %+v", consensus)
	}
	if len(consensus.Signals) != 2 {
		t.Fatalf("signals = %+v", consensus.Signals)
	}
	latest := []string{consensus.Signals[0].LatestAt, consensus.Signals[1].LatestAt}
	if latest[0] != "2026-01-08T00:00:00.000Z" || latest[1] != "2026-03-08T00:00:00.000Z" {
		t.Fatalf("signal latestAt = %v", latest)
	}
	for _, signal := range consensus.Signals {
		if signal.Direction != "unknown" || signal.PointCount != 0 {
			t.Fatalf("signal should be empty unknown: %+v", signal)
		}
	}
	if !strings.Contains(strings.Join(consensus.Warnings, ","), "coverage_mismatch:") {
		t.Fatalf("consensus warnings = %v", consensus.Warnings)
	}
	if !strings.Contains(strings.Join(view.Warnings, ","), "coverage_mismatch:") {
		t.Fatalf("view warnings = %v", view.Warnings)
	}
}

func TestTrendsSeasonalityInsufficientAndOK(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	svc := trendsTestService(db)
	source := TrendImportSource{ID: "manual", Type: "user_provided"}
	monthly := make([]map[string]any, 0, 12)
	volumes := []int{100, 200, 100, 80, 100, 60, 50, 70, 90, 110, 95, 40}
	for i, volume := range volumes {
		monthly = append(monthly, trendsTestPoint(fmt.Sprintf("2026-%02d-15T00:00:00.000Z", i+1), volume))
	}
	request := trendsTestJSONRequest(t, source, []any{
		trendsTestKeywordSeries("seasonal", "US", monthly...),
		trendsTestKeywordSeries("mixed", "US",
			trendsTestPoint("2026-01-01T00:00:00.000Z", 100),
			map[string]any{"observedAt": "2026-02-01T00:00:00.000Z", "trendIndex": 50},
		),
		trendsTestKeywordSeries("short", "US", trendsTestPoint("2026-01-01T00:00:00.000Z", 10)),
	})
	if result, err := svc.Import(request); err != nil {
		t.Fatal(err)
	} else if result.Status != "ok" {
		t.Fatalf("seasonality seed import = %+v", result)
	}

	ok, err := svc.AnalyzeSeasonality(TrendsSeasonalityInput{Keyword: "seasonal", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if ok.Status != "ok" || ok.Result == nil {
		t.Fatalf("seasonality = %+v", ok)
	}
	if ok.Result.MonthsObserved != 12 || ok.Result.SampleSize != 12 || ok.Result.PeakMonth != 2 || ok.Result.TroughMonth != 12 {
		t.Fatalf("seasonality summary = %+v", ok.Result)
	}
	if ok.Result.Amplitude == nil || *ok.Result.Amplitude <= 2 {
		t.Fatalf("amplitude = %+v", ok.Result.Amplitude)
	}
	if len(ok.Result.EvidenceIDs) != 12 || len(ok.EvidenceIDs) != 12 {
		t.Fatalf("seasonality evidence = %d/%d", len(ok.Result.EvidenceIDs), len(ok.EvidenceIDs))
	}
	if !strings.Contains(ok.Result.Methodology, "12 observations across 12 months") {
		t.Fatalf("methodology = %q", ok.Result.Methodology)
	}
	if len(ok.Result.MonthlyIndex) != 12 || ok.Result.MonthlyIndex[1].SampleCount != 1 {
		t.Fatalf("monthly index = %+v", ok.Result.MonthlyIndex)
	}
	if ok.Result.Confidence <= 0 || ok.Result.Confidence >= 1 {
		t.Fatalf("confidence = %v", ok.Result.Confidence)
	}

	mixed, err := svc.AnalyzeSeasonality(TrendsSeasonalityInput{Keyword: "mixed", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if mixed.Status != "insufficient_data" || len(mixed.Warnings) != 1 || mixed.Warnings[0] != "seasonality unavailable: mixed_value_kinds" {
		t.Fatalf("mixed kinds seasonality = %+v", mixed)
	}
	short, err := svc.AnalyzeSeasonality(TrendsSeasonalityInput{Keyword: "short", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if short.Status != "insufficient_data" || len(short.Warnings) != 1 || short.Warnings[0] != "seasonality unavailable: insufficient_months" {
		t.Fatalf("short seasonality = %+v", short)
	}
	missing, err := svc.AnalyzeSeasonality(TrendsSeasonalityInput{Keyword: "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if missing.Status != "insufficient_data" || len(missing.Warnings) != 1 || missing.Warnings[0] != "keyword has no persisted observations" {
		t.Fatalf("missing seasonality = %+v", missing)
	}
}

func trendsTestSeedEvidence(t *testing.T, db *sql.DB, id, metadataJSON string) {
	t.Helper()
	trendsTestExec(t, db, `
		INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json, evidence_key, created_at)
		VALUES (?, 'marketplace', 'test-source', '2026-12-01T00:00:00.000Z', ?, ?, '2026-12-01T00:00:00.000Z')`, id, metadataJSON, id)
}

func TestTrendsListingView(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureProduct(t, db, "p1")
	gdsoEnsurePlatform(t, db, "etsy")
	trendsTestExec(t, db, `
		INSERT INTO product_listings (
			id, product_id, platform_id, external_id, url, title, first_seen_at, last_seen_at
		) VALUES
			('l1', 'p1', 'etsy', 'ext-1', 'https://example.test/l1', 'Mug', '2026-12-01T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
			('l2', 'p1', 'etsy', 'ext-2', 'https://example.test/l2', 'Cup', '2026-12-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z'),
			('l3', 'p1', 'etsy', 'ext-3', 'https://example.test/l3', 'Bowl', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z')`)
	trendsTestSeedEvidence(t, db, "ev-1", `{"rankKind":"search_position"}`)
	trendsTestSeedEvidence(t, db, "ev-2", `{"rankKind":"search_position"}`)
	trendsTestSeedEvidence(t, db, "ev-3", `{}`)
	trendsTestSeedEvidence(t, db, "ev-4", `{"rankKind":"bestseller_rank"}`)
	trendsTestSeedEvidence(t, db, "ev-5", `{"rankKind":"bestseller_rank"}`)
	trendsTestExec(t, db, `
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, price, currency, review_count, rating, rank,
			source_id, observation_key, created_at
		) VALUES
			('o1', 'l1', '2026-12-01T00:00:00.000Z', 10, 'USD', 10, 4.5, 3, 'etsy-browser', 'obs-o1', '2026-12-01T00:00:00.000Z'),
			('o2', 'l1', '2026-12-02T00:00:00.000Z', 12, 'USD', 15, 4.6, 2, 'etsy-browser', 'obs-o2', '2026-12-02T00:00:00.000Z'),
			('o3', 'l1', '2026-12-03T00:00:00.000Z', 99, 'USD', 99, 5, 1, 'etsy-browser', 'obs-o3', '2026-12-03T00:00:00.000Z'),
			('o4', 'l2', '2026-12-01T00:00:00.000Z', 20, 'USD', 5, 4.2, 4, 'etsy-browser', 'obs-o4', '2026-12-01T00:00:00.000Z'),
			('o5', 'l3', '2026-12-01T00:00:00.000Z', 9, 'USD', 2, NULL, 3, 'etsy-browser', 'obs-o5', '2026-12-01T00:00:00.000Z'),
			('o6', 'l3', '2026-12-02T00:00:00.000Z', 8, 'EUR', 3, NULL, 2, 'etsy-browser', 'obs-o6', '2026-12-02T00:00:00.000Z')`)
	trendsTestExec(t, db, `
		INSERT INTO product_listing_observation_evidence (observation_id, evidence_id, field_path, created_at) VALUES
			('o1', 'ev-1', 'observation', '2026-12-01T00:00:00.000Z'),
			('o2', 'ev-2', 'observation', '2026-12-02T00:00:00.000Z'),
			('o4', 'ev-3', 'observation', '2026-12-01T00:00:00.000Z'),
			('o5', 'ev-4', 'observation', '2026-12-01T00:00:00.000Z'),
			('o6', 'ev-5', 'observation', '2026-12-02T00:00:00.000Z')`)

	svc := trendsTestService(db)
	view, err := svc.GetListingView(TrendListingViewInput{ListingID: "l1"})
	if err != nil {
		t.Fatal(err)
	}
	if view.Status != "ok" || len(view.Listings) != 1 {
		t.Fatalf("listing view = %+v", view)
	}
	if len(view.Warnings) != 2 || view.Warnings[0] != "local_observations" || view.Warnings[1] != "listing_observation_proxy" {
		t.Fatalf("listing top warnings = %v", view.Warnings)
	}
	l1 := view.Listings[0]
	if l1.Status != "ok" || l1.Listing.ID != "l1" || l1.Listing.PlatformID != "etsy" || l1.Listing.ExternalID != "ext-1" {
		t.Fatalf("l1 = %+v", l1)
	}
	if l1.Listing.Title == nil || *l1.Listing.Title != "Mug" {
		t.Fatalf("l1 title = %+v", l1.Listing.Title)
	}
	if l1.Coverage.ObservationCount != 2 || l1.Coverage.EarliestAt == nil || *l1.Coverage.EarliestAt != "2026-12-01T00:00:00.000Z" || l1.Coverage.LatestAt == nil || *l1.Coverage.LatestAt != "2026-12-02T00:00:00.000Z" {
		t.Fatalf("l1 coverage = %+v", l1.Coverage)
	}
	joinedL1Warnings := strings.Join(l1.Warnings, ",")
	if !strings.Contains(joinedL1Warnings, "observations_without_evidence_excluded") || strings.Contains(joinedL1Warnings, "mixed_currencies") {
		t.Fatalf("l1 warnings = %v", l1.Warnings)
	}
	byMetric := map[string]TrendListingSeries{}
	for _, series := range l1.Series {
		byMetric[series.Metric] = series
	}
	if len(byMetric) != 4 {
		t.Fatalf("metrics = %+v", l1.Series)
	}
	price := byMetric["price"]
	if price.SourceID != "etsy-browser" || price.Unit != "USD" || len(price.Points) != 2 || price.Points[0].Value != 10 || price.Points[1].Value != 12 {
		t.Fatalf("price series = %+v", price)
	}
	if price.Points[0].EvidenceID == nil || *price.Points[0].EvidenceID != "ev-1" || price.Points[0].Currency == nil || *price.Points[0].Currency != "USD" {
		t.Fatalf("price point = %+v", price.Points[0])
	}
	rank := byMetric["rank"]
	if rank.RankKind == nil || *rank.RankKind != "search_position" || rank.Unit != "position" || len(rank.Points) != 2 || rank.Points[0].Value != 3 || rank.Points[1].Value != 2 {
		t.Fatalf("rank series = %+v", rank)
	}
	if byMetric["rating"].Unit != "score" || byMetric["reviewCount"].Unit != "count" {
		t.Fatalf("units = %+v", byMetric)
	}

	ranged, err := svc.GetListingView(TrendListingViewInput{
		ListingID: "l1", From: "2026-12-02T00:00:00.000Z", To: "2026-12-02T23:59:59.999Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	if ranged.Status != "insufficient_data" || ranged.Listings[0].Coverage.ObservationCount != 1 {
		t.Fatalf("ranged listing view = %+v", ranged)
	}
	if !strings.Contains(strings.Join(ranged.Listings[0].Warnings, ","), "needs_at_least_two_observations") {
		t.Fatalf("ranged listing warnings = %v", ranged.Listings[0].Warnings)
	}

	product, err := svc.GetListingView(TrendListingViewInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if product.Status != "ok" || len(product.Listings) != 3 {
		t.Fatalf("product listing views = %+v", product)
	}
	byID := map[string]TrendListingView{}
	for _, item := range product.Listings {
		byID[item.Listing.ID] = item
	}
	if byID["l2"].Status != "insufficient_data" || !strings.Contains(strings.Join(byID["l2"].Warnings, ","), "needs_at_least_two_observations") {
		t.Fatalf("l2 = %+v", byID["l2"])
	}
	if byID["l3"].Status != "ok" || !strings.Contains(strings.Join(byID["l3"].Warnings, ","), "mixed_currencies") {
		t.Fatalf("l3 = %+v", byID["l3"])
	}

	_, err = svc.GetListingView(TrendListingViewInput{ListingID: "missing"})
	appErr := socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	if !strings.Contains(appErr.Message, "LISTING_NOT_FOUND: listing missing does not exist") {
		t.Fatalf("missing listing message = %q", appErr.Message)
	}
	_, err = svc.GetListingView(TrendListingViewInput{})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetListingView(TrendListingViewInput{ListingID: "l1", ProductID: "p1"})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
}

func TestTrendsListSourcesAndSearchNormalization(t *testing.T) {
	db := trendsTestOpenDB(t)
	gdsoEnsureMarket(t, db, "US")
	trendsTestExec(t, db, `
		INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES
			('amazon', 'amazon', 'Amazon', 0, '2026-01-01T00:00:00.000Z'),
			('etsy', 'etsy', 'Etsy', 1, '2026-01-01T00:00:00.000Z'),
			('temu', 'temu', 'Temu', 1, '2026-01-01T00:00:00.000Z')`)
	svc := trendsTestService(db)
	sources, err := svc.ListSources()
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 3 {
		t.Fatalf("sources = %+v", sources)
	}
	if sources[0].ID != "manual" || sources[0].Kind != "import" || sources[0].Label != "Manual import" || len(sources[0].Units) != 2 {
		t.Fatalf("manual source = %+v", sources[0])
	}
	if sources[1].ID != "etsy" || sources[1].Kind != "browser_capture" || sources[1].Status != "waiting_for_browser" {
		t.Fatalf("etsy source = %+v", sources[1])
	}
	if sources[2].ID != "temu" || !sources[2].Capabilities.Search || sources[2].Capabilities.History {
		t.Fatalf("temu source = %+v", sources[2])
	}
	connected := NewTrendsServiceWithOptions(TrendsServiceOptions{
		DB:                 db,
		ExtensionConnected: func() bool { return true },
	})
	connectedSources, err := connected.ListSources()
	if err != nil {
		t.Fatal(err)
	}
	if connectedSources[1].Status != "available" {
		t.Fatalf("connected browser source = %+v", connectedSources[1])
	}

	request := trendsTestJSONRequest(t, TrendImportSource{ID: "custom-src", Type: "third_party"}, []any{
		trendsTestKeywordSeries("mug", "US", trendsTestPoint("2026-01-01T00:00:00.000Z", 120)),
	})
	if _, err := svc.Import(request); err != nil {
		t.Fatal(err)
	}
	afterImport, err := svc.ListSources()
	if err != nil {
		t.Fatal(err)
	}
	foundCustom := false
	foundManual := false
	for _, descriptor := range afterImport {
		if descriptor.ID == "custom-src" {
			foundCustom = true
			if descriptor.Label != "custom-src" || len(descriptor.Units) != 1 || descriptor.Units[0] != "searchVolume" {
				t.Fatalf("custom source = %+v", descriptor)
			}
		}
		if descriptor.ID == "manual" {
			foundManual = true
		}
	}
	if !foundCustom || !foundManual {
		t.Fatalf("sources after import = %+v", afterImport)
	}
	search, err := svc.SearchKeywords(TrendsKeywordSearchInput{Query: "mug", MarketID: "us"})
	if err != nil {
		t.Fatal(err)
	}
	if search.Total != 1 || len(search.Items) != 1 || search.Items[0].Term != "mug" || search.Items[0].MarketID == nil || *search.Items[0].MarketID != "US" {
		t.Fatalf("lowercase market search = %+v", search)
	}
}
