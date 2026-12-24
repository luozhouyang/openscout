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

func openMarketServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "market.db"))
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

func mustExecMarketTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func requireMarketAppErr(t *testing.T, err error, code string) {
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
}

func seedMarketListings(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureMarket(t, db, "DE")
	gdsoEnsureMarket(t, db, "SG")
	gdsoEnsureSeller(t, db, "s1", "etsy")
	gdsoEnsureSeller(t, db, "s2", "etsy")
	gdsoEnsureSeller(t, db, "s3", "etsy")
	mustExecMarketTest(t, db, `INSERT INTO product_listings (id, platform_id, external_id, url, title, price, currency, seller_id, market_id, first_seen_at, last_seen_at) VALUES ('l-us-1', 'etsy', 'ext1', 'https://e/1', 'L1', 10, 'USD', 's1', 'US', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO product_listings (id, platform_id, external_id, url, title, price, currency, seller_id, market_id, first_seen_at, last_seen_at) VALUES ('l-us-2', 'etsy', 'ext2', 'https://e/2', 'L2', 20, 'USD', 's2', 'US', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO product_listings (id, platform_id, external_id, url, title, price, currency, first_seen_at, last_seen_at) VALUES ('l-legacy', 'etsy', 'ext3', 'https://e/3', 'Legacy', NULL, 'USD', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO product_listings (id, platform_id, external_id, url, title, price, currency, seller_id, market_id, first_seen_at, last_seen_at) VALUES ('l-sg', 'etsy', 'ext4', 'https://e/4', 'SG', 40, 'SGD', 's3', 'SG', ?, ?)`, now, now)
}

func TestMarketServiceOverviewAndCompetition(t *testing.T) {
	db := openMarketServiceTestDB(t)
	seedMarketListings(t, db)
	now := "2026-12-01T00:00:00.000Z"
	mustExecMarketTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-us', 'mug', 'mug', 'US', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-us-2', 'cup', 'cup', 'US', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-de', 'tasse', 'tasse', 'DE', ?)`, now)

	svc := NewMarketService(db)
	overview, err := svc.GetOverview(MarketOverviewInput{MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if overview.Market.ID != "US" || overview.Market.CountryCode != "US" || overview.Market.Currency != "USD" || overview.Market.Language == nil || *overview.Market.Language != "en" {
		t.Fatalf("market = %+v", overview.Market)
	}
	if !overview.Available || overview.ListingCount != 3 || overview.SellerCount != 2 || overview.KeywordCount != 2 {
		t.Fatalf("overview counts = %+v", overview)
	}
	if overview.AveragePrice == nil || math.Abs(*overview.AveragePrice-15) > 1e-9 {
		t.Fatalf("averagePrice = %v", overview.AveragePrice)
	}
	if math.Abs(overview.Confidence-2.0/3.0) > 1e-9 {
		t.Fatalf("confidence = %v", overview.Confidence)
	}
	if overview.Scope == nil || overview.Scope.Kind != "market" || overview.Scope.MarketID != "US" {
		t.Fatalf("scope = %+v", overview.Scope)
	}
	if _, ok := overview.MetricDefinitions["market.averagePrice"]; !ok {
		t.Fatalf("missing metric definitions: %+v", overview.MetricDefinitions)
	}
	warnings := map[string]MarketWarning{}
	for _, warning := range overview.Warnings {
		warnings[warning.Code] = warning
	}
	for _, code := range []string{
		"localCorpus", "overview.legacyCurrencyFallback", "overview.listingsWithoutPrice",
		"overview.listingsWithoutSeller", "keywordCountSemantics", "overview.confidenceIsPriceCoverage",
	} {
		if _, ok := warnings[code]; !ok {
			t.Fatalf("missing warning %q in %+v", code, overview.Warnings)
		}
	}
	if warnings["overview.legacyCurrencyFallback"].Params["count"] != 1 {
		t.Fatalf("legacy warning params = %+v", warnings["overview.legacyCurrencyFallback"].Params)
	}

	raw, err := json.Marshal(overview)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"market"`, `"countryCode":"US"`, `"available":true`, `"listingCount":3`, `"sellerCount":2`, `"keywordCount":2`, `"averagePrice":15`, `"confidence"`, `"warnings"`, `"scope"`, `"marketId":"US"`, `"metricDefinitions"`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("overview JSON missing %s: %s", key, raw)
		}
	}

	competition, err := svc.GetCompetition(MarketCompetitionInput{MarketID: "US", NicheID: "n1"})
	if err != nil {
		t.Fatal(err)
	}
	if competition.CompetitorCount != 2 || math.Abs(competition.SellerConcentration-0.5) > 1e-9 {
		t.Fatalf("competition = %+v", competition)
	}
	if competition.AveragePrice == nil || math.Abs(*competition.AveragePrice-15) > 1e-9 {
		t.Fatalf("competition averagePrice = %v", competition.AveragePrice)
	}
	if competition.PriceRange == nil || competition.PriceRange.Minimum != 10 || competition.PriceRange.Maximum != 20 {
		t.Fatalf("priceRange = %+v", competition.PriceRange)
	}
	if math.Abs(competition.Confidence-2.0/3.0) > 1e-9 {
		t.Fatalf("competition confidence = %v", competition.Confidence)
	}
	compCodes := map[string]bool{}
	for _, warning := range competition.Warnings {
		compCodes[warning.Code] = true
	}
	for _, code := range []string{
		"competition.legacyCurrencyFallback", "competition.listingsWithoutSeller",
		"competition.nicheNotStored", "competition.concentrationIsShare", "localCorpus",
	} {
		if !compCodes[code] {
			t.Fatalf("missing competition warning %q in %+v", code, competition.Warnings)
		}
	}
	compRaw, _ := json.Marshal(competition)
	for _, key := range []string{`"competitorCount":2`, `"sellerConcentration":0.5`, `"averagePrice":15`, `"priceRange"`, `"minimum":10`, `"maximum":20`, `"scope"`} {
		if !strings.Contains(string(compRaw), key) {
			t.Fatalf("competition JSON missing %s: %s", key, compRaw)
		}
	}
}

func TestMarketServiceOverviewUnavailableAndInvalidMarket(t *testing.T) {
	db := openMarketServiceTestDB(t)
	svc := NewMarketService(db)
	overview, err := svc.GetOverview(MarketOverviewInput{MarketID: "DE"})
	if err != nil {
		t.Fatal(err)
	}
	if overview.Available || overview.ListingCount != 0 || overview.AveragePrice != nil {
		t.Fatalf("unexpected unavailable overview: %+v", overview)
	}
	// 0 usable prices / 0 listings keeps confidence 0 and omits averagePrice.
	if overview.Confidence != 0 {
		t.Fatalf("confidence = %v", overview.Confidence)
	}
	raw, _ := json.Marshal(overview)
	if strings.Contains(string(raw), `"averagePrice"`) {
		t.Fatalf("averagePrice must be omitted when unmeasured: %s", raw)
	}
	foundNoListings := false
	for _, warning := range overview.Warnings {
		if warning.Code == "overview.noListings" {
			foundNoListings = true
		}
	}
	if !foundNoListings {
		t.Fatalf("missing overview.noListings warning: %+v", overview.Warnings)
	}

	_, err = svc.GetOverview(MarketOverviewInput{MarketID: "ZZ"})
	requireMarketAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetCompetition(MarketCompetitionInput{MarketID: "ZZ"})
	requireMarketAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetCustomer(MarketCustomerInput{MarketID: "ZZ"})
	requireMarketAppErr(t, err, apperr.CodeInvalidInput)
}

func TestMarketServiceTrendsScopedByMarket(t *testing.T) {
	db := openMarketServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureMarket(t, db, "DE")
	mustExecMarketTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-us', 'mug', 'mug', 'US', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k-de', 'tasse', 'tasse', 'DE', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t1', 'k-us', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 50, 'manual', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t2', 'k-us', '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z', 40, 'manual', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t3', 'k-de', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 70, 'manual', ?)`, now)

	svc := NewMarketService(db)
	trends, err := svc.GetTrends(MarketTrendsInput{MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if len(trends) != 2 || trends[0].ID != "t1" || trends[1].ID != "t2" {
		t.Fatalf("trends = %+v", trends)
	}
	// Explicit keyword filter may only narrow the market's own keywords.
	trends, err = svc.GetTrends(MarketTrendsInput{MarketID: "US", KeywordIDs: []string{"k-us", "k-de"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(trends) != 2 {
		t.Fatalf("filtered trends = %+v", trends)
	}
	trends, err = svc.GetTrends(MarketTrendsInput{MarketID: "US", KeywordIDs: []string{"k-de"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(trends) != 0 {
		t.Fatalf("cross-market keyword should return empty, got %+v", trends)
	}
	limit := 1
	trends, err = svc.GetTrends(MarketTrendsInput{MarketID: "US", Limit: &limit})
	if err != nil {
		t.Fatal(err)
	}
	if len(trends) != 1 || trends[0].ID != "t1" {
		t.Fatalf("limited trends = %+v", trends)
	}
	unknown, err := svc.GetTrends(MarketTrendsInput{MarketID: "ZZ"})
	if err != nil {
		t.Fatal(err)
	}
	if len(unknown) != 0 {
		t.Fatalf("unknown market trends = %+v", unknown)
	}
	raw, _ := json.Marshal(trends[0])
	for _, key := range []string{`"keywordId":"k-us"`, `"periodStart"`, `"periodEnd"`, `"value":50`, `"sourceId":"manual"`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("trend JSON missing %s: %s", key, raw)
		}
	}
}

func TestMarketServiceCustomerAnalysis(t *testing.T) {
	db := openMarketServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	svc := NewMarketService(db)

	empty, err := svc.GetCustomer(MarketCustomerInput{MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if len(empty.Segments) != 0 || len(empty.PainPoints) != 0 || len(empty.Motivations) != 0 || len(empty.CountryDistribution) != 0 || empty.Confidence != 0 {
		t.Fatalf("empty customer analysis = %+v", empty)
	}
	emptyCodes := map[string]bool{}
	for _, w := range empty.Warnings {
		emptyCodes[w.Code] = true
	}
	if !emptyCodes["customer.noReviews"] || !emptyCodes["customer.reviewerDistribution"] {
		t.Fatalf("empty warnings = %+v", empty.Warnings)
	}

	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureListing(t, db, "l1", "", "etsy", "ext-l1", "L1", now)
	gdsoEnsureListing(t, db, "l2", "", "etsy", "ext-l2", "L2", now)
	for _, id := range []string{"ev1", "ev2", "ev3", "ev4"} {
		gdsoEnsureEvidence(t, db, id)
	}
	mustExecMarketTest(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r1', 'l1', 'e1', 5, 'love it', 'United States', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at) VALUES ('r1', 'ev1', 'review', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r2', 'l1', 'e2', 4, 'good', 'US', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at) VALUES ('r2', 'ev2', 'review', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r3', 'l2', 'e3', 3, 'ok', 'uk', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at) VALUES ('r3', 'ev3', 'review', ?)`, now)
	mustExecMarketTest(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r4', 'l2', 'e4', 2, 'meh', 'unknown', ?, ?)`, now, now)
	mustExecMarketTest(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at) VALUES ('r4', 'ev4', 'review', ?)`, now)

	analysis, err := svc.GetCustomer(MarketCustomerInput{MarketID: "US", NicheID: "n1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(analysis.CountryDistribution) != 2 {
		t.Fatalf("country distribution = %+v", analysis.CountryDistribution)
	}
	if analysis.CountryDistribution[0].Country != "US" || analysis.CountryDistribution[0].Count != 2 ||
		len(analysis.CountryDistribution[0].EvidenceIDs) != 2 ||
		analysis.CountryDistribution[1].Country != "GB" || analysis.CountryDistribution[1].Count != 1 {
		t.Fatalf("country distribution ordering/content = %+v", analysis.CountryDistribution)
	}
	if len(analysis.Segments) != 0 || len(analysis.PainPoints) != 0 || len(analysis.Motivations) != 0 {
		t.Fatalf("segments should stay empty without theme extraction: %+v", analysis)
	}
	codes := map[string]bool{}
	for _, w := range analysis.Warnings {
		codes[w.Code] = true
	}
	for _, code := range []string{"customer.reviewsNotMarketScoped", "customer.reviewerDistribution", "customer.noThemes", "customer.nicheNotStored"} {
		if !codes[code] {
			t.Fatalf("missing customer warning %q in %+v", code, analysis.Warnings)
		}
	}
	if codes["customer.countryDistributionUnavailable"] {
		t.Fatalf("unexpected countryDistributionUnavailable: %+v", analysis.Warnings)
	}
	raw, _ := json.Marshal(analysis)
	for _, key := range []string{`"segments":[]`, `"painPoints":[]`, `"motivations":[]`, `"countryDistribution"`, `"country":"US"`, `"evidenceIds"`, `"confidence":0`, `"warnings"`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("customer JSON missing %s: %s", key, raw)
		}
	}
}
