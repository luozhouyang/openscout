package services

import (
	"database/sql"
	"encoding/json"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
)

func openComparisonTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "comparison.db"))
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

func comparisonExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func seedComparisonGraph(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-01-01T00:00:00.000Z"
	comparisonExec(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('etsy', 'etsy', 'Etsy', 1, ?), ('temu', 'temu', 'Temu', 1, ?)`, now, now)
	comparisonExec(t, db, `INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES
		('p1', 'Alpha Mug', 'physical', '{"color":"blue"}', 'provisional', 'undecided', ?, ?),
		('p2', 'Beta Lamp', 'unknown', '{}', 'confirmed', 'watch', ?, ?),
		('p3', 'Gamma Tray', 'unknown', '{}', 'provisional', 'undecided', ?, ?)`,
		now, "2026-01-05T00:00:00.000Z",
		now, "2026-01-04T00:00:00.000Z",
		now, "2026-01-03T00:00:00.000Z")

	comparisonExec(t, db, `INSERT INTO product_listings (id, product_id, platform_id, external_id, url, title, price, currency, image_urls_json, attributes_json, first_seen_at, last_seen_at) VALUES
		('l1', 'p1', 'etsy', 'ext-l1', 'https://example.test/l1', 'Alpha Mug Listing', 20, 'USD', '["https://img.example/1.jpg"]', '{}', ?, ?),
		('l2', 'p2', 'temu', 'ext-l2', 'https://example.test/l2', 'Beta Lamp Listing', 12, 'USD', '[]', '{}', ?, ?)`,
		now, "2026-01-05T00:00:00.000Z",
		now, "2026-01-04T00:00:00.000Z")

	comparisonExec(t, db, `INSERT INTO product_listing_observations (id, listing_id, observed_at, review_count, rating, source_id, observation_key, created_at) VALUES
		('o1', 'l1', '2026-01-04T00:00:00.000Z', 12, 4.5, 'src', 'obs-o1', ?),
		('o2', 'l2', '2026-01-04T00:00:00.000Z', 5, 4.2, 'src', 'obs-o2', ?)`, now, now)

	for _, id := range []string{"ev1", "ev2", "ev3"} {
		comparisonExec(t, db, `INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json, evidence_key, created_at) VALUES (?, 'marketplace', 'src', ?, '{}', ?, ?)`, id, now, id, now)
	}
	comparisonExec(t, db, `INSERT INTO product_listing_observation_evidence (observation_id, evidence_id, field_path, created_at) VALUES ('o1', 'ev1', 'rating', ?)`, now)
	comparisonExec(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at) VALUES ('r1', 'l1', 'ext-r1', 5, 'Great mug', ?, ?)`, now, now)
	comparisonExec(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at) VALUES ('r1', 'ev2', 'content', ?)`, now)
	comparisonExec(t, db, `INSERT INTO product_listing_evidence (product_listing_id, evidence_id, field_path, created_at) VALUES ('l2', 'ev3', 'price', ?)`, now)

	comparisonExec(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, score, created_at) VALUES
		('opp1', 'Mug opportunity', '["US"]', '["etsy"]', 'validated', 76.25, ?),
		('opp2', 'Lamp opportunity', '["US"]', '["temu"]', 'candidate', 62, ?)`, now, now)
	comparisonExec(t, db, `INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at) VALUES
		('p1', 'opp1', 'manual', ?), ('p2', 'opp2', 'manual', ?)`, now, now)
	for _, row := range []struct {
		dimension  string
		score      float64
		confidence float64
	}{
		{"demand", 80, 0.8},
		{"growth", 70, 0.7},
		{"competition", 60, 0.8},
		{"profitability", 90, 0.9},
		{"entryFeasibility", 75, 0.8},
	} {
		comparisonExec(t, db, `INSERT INTO opportunity_dimension_assessments (opportunity_id, product_id, dimension, score, confidence, evidence_ids_json, method, assessed_at, updated_at) VALUES ('opp1', 'p1', ?, ?, ?, '["ev1"]', 'rule', ?, ?)`,
			row.dimension, row.score, row.confidence, now, now)
	}
	for _, row := range []struct {
		dimension string
		score     float64
	}{
		{"demand", 70},
		{"growth", 60},
		{"competition", 50},
		{"profitability", 60},
		{"entryFeasibility", 65},
	} {
		comparisonExec(t, db, `INSERT INTO opportunity_scores (id, opportunity_id, dimension, score, weight, confidence, explanation, evidence_ids_json, created_at) VALUES (?, 'opp2', ?, ?, 1, 0.7, 'rule', '["ev3"]', ?)`,
			"score-"+row.dimension, row.dimension, row.score, now)
	}

	profitSvc := NewProfitService(db)
	saved, err := profitSvc.SaveScenario(ProfitSaveScenarioInput{
		ProductID: "p1",
		Name:      "Base case",
		Input: profit.ProfitCalculationInput{
			SellingPrice: decimal.RequireFromString("30"),
			Quantity:     1,
			Costs: profit.ProductCostProfile{
				PurchaseCost: decimal.RequireFromString("8"),
				Currency:     "USD",
			},
			FeeRule: profit.PlatformFeeRule{
				PlatformID:    "etsy",
				MarketID:      "US",
				EffectiveFrom: "2026-01-01T00:00:00.000Z",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.Result.NetMargin.IsZero() {
		t.Fatalf("saved scenario netMargin = %s", saved.Result.NetMargin)
	}
}

func comparisonItemByID(t *testing.T, result ComparisonResult, id string) ProductComparisonItem {
	t.Helper()
	for _, item := range result.Items {
		if item.Product.ID == id {
			return item
		}
	}
	t.Fatalf("comparison item %q not found in %+v", id, result.Items)
	return ProductComparisonItem{}
}

func comparisonApprox(got, want float64) bool {
	return math.Abs(got-want) < 1e-9
}

func comparisonHasWarning(codes []string, want string) bool {
	for _, code := range codes {
		if code == want {
			return true
		}
	}
	return false
}

func TestComparisonServiceValidation(t *testing.T) {
	db := openComparisonTestDB(t)
	seedComparisonGraph(t, db)
	svc := NewComparisonService(db)

	cases := []ComparisonInput{
		{ProductIDs: nil},
		{ProductIDs: []string{"p1", "p2"}},
		{ProductIDs: []string{"p1", "p2", "p3", "p4", "p5", "p6"}},
		{ProductIDs: []string{"p1", "p2", "p1"}},
		{ProductIDs: []string{"p1", " ", "p2"}},
	}
	for _, input := range cases {
		_, err := svc.Compare(input)
		requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	}

	_, err := svc.Compare(ComparisonInput{ProductIDs: []string{"p1", "p2", "missing"}})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
}

func TestComparisonServiceCompareDeterministicRealData(t *testing.T) {
	db := openComparisonTestDB(t)
	seedComparisonGraph(t, db)
	svc := NewComparisonService(db)

	result, err := svc.Compare(ComparisonInput{ProductIDs: []string{"p3", "p1", "p2"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 3 {
		t.Fatalf("items len = %d, want 3", len(result.Items))
	}
	// Deterministic field-based ordering: scored opportunity first, then evidence.
	if result.Items[0].Product.ID != "p1" || result.Items[1].Product.ID != "p2" || result.Items[2].Product.ID != "p3" {
		t.Fatalf("item order = %s, %s, %s", result.Items[0].Product.ID, result.Items[1].Product.ID, result.Items[2].Product.ID)
	}

	p1 := comparisonItemByID(t, result, "p1")
	if p1.Product.CanonicalName != "Alpha Mug" || p1.Status != "provisional" || p1.Decision != "undecided" {
		t.Fatalf("p1 product fields = %+v", p1)
	}
	if p1.ListingCount != 1 || len(p1.Platforms) != 1 || p1.Platforms[0] != "etsy" {
		t.Fatalf("p1 listing summary = %+v", p1)
	}
	if len(p1.PriceRanges) != 1 || p1.PriceRanges[0].Currency != "USD" || p1.PriceRanges[0].Min != 20 || p1.PriceRanges[0].Max != 20 {
		t.Fatalf("p1 price ranges = %+v", p1.PriceRanges)
	}
	if p1.ReviewCount == nil || *p1.ReviewCount != 12 || p1.ReviewCoverage != 1 {
		t.Fatalf("p1 review fields = %+v", p1)
	}
	if p1.OpportunityID != "opp1" || p1.OpportunityName != "Mug opportunity" {
		t.Fatalf("p1 opportunity link = %+v", p1)
	}
	if p1.OpportunityScore == nil || *p1.OpportunityScore != 76.25 {
		t.Fatalf("p1 opportunity score = %v, want 76.25", p1.OpportunityScore)
	}
	if p1.Coverage == nil || !comparisonApprox(*p1.Coverage, 1) || p1.Confidence == nil || !comparisonApprox(*p1.Confidence, 0.8) {
		t.Fatalf("p1 opportunity coverage/confidence = %v/%v", p1.Coverage, p1.Confidence)
	}
	if p1.OpportunityStatus != "scored" || len(p1.MissingDimensions) != 0 {
		t.Fatalf("p1 status/missing = %q/%v", p1.OpportunityStatus, p1.MissingDimensions)
	}
	if p1.Profit == nil || p1.Profit.ScenarioName != "Base case" || p1.Profit.Currency != "USD" || p1.Profit.NetMargin.IsZero() {
		t.Fatalf("p1 profit = %+v", p1.Profit)
	}
	if p1.EvidenceCount != 2 {
		t.Fatalf("p1 evidenceCount = %d, want 2", p1.EvidenceCount)
	}
	if len(p1.Warnings) != 0 {
		t.Fatalf("p1 warnings = %+v, want none", p1.Warnings)
	}

	p2 := comparisonItemByID(t, result, "p2")
	if p2.OpportunityScore == nil || *p2.OpportunityScore != 62 {
		t.Fatalf("p2 opportunity score = %v, want 62", p2.OpportunityScore)
	}
	if p2.Coverage == nil || !comparisonApprox(*p2.Coverage, 1) || p2.Confidence == nil || !comparisonApprox(*p2.Confidence, 0.7) {
		t.Fatalf("p2 coverage/confidence = %v/%v", p2.Coverage, p2.Confidence)
	}
	if p2.EvidenceCount != 1 || len(p2.PriceRanges) != 1 || p2.PriceRanges[0].Min != 12 {
		t.Fatalf("p2 listing/price/evidence = %+v", p2)
	}
	if p2.Profit != nil {
		t.Fatalf("p2 profit should be optional/absent: %+v", p2.Profit)
	}
	if len(p2.Warnings) != 1 || p2.Warnings[0].Code != "no_profit_scenario" || p2.Warnings[0].ProductID != "p2" {
		t.Fatalf("p2 warnings = %+v", p2.Warnings)
	}

	p3 := comparisonItemByID(t, result, "p3")
	if p3.ListingCount != 0 || len(p3.PriceRanges) != 0 || p3.EvidenceCount != 0 || p3.ReviewCount != nil {
		t.Fatalf("p3 should have empty real counts, got %+v", p3)
	}
	if p3.OpportunityScore != nil || p3.Coverage != nil || p3.Confidence != nil || p3.Profit != nil {
		t.Fatalf("p3 optional metrics must stay absent: %+v", p3)
	}
	if len(p3.MissingDimensions) != 5 {
		t.Fatalf("p3 missingDimensions = %v, want all 5", p3.MissingDimensions)
	}
	var p3Codes []string
	for _, warning := range p3.Warnings {
		p3Codes = append(p3Codes, warning.Code)
	}
	for _, code := range []string{"no_listings", "no_price_data", "no_review_data", "no_opportunity", "no_evidence", "no_profit_scenario"} {
		if !comparisonHasWarning(p3Codes, code) {
			t.Fatalf("p3 warnings = %v, missing %s", p3Codes, code)
		}
	}

	summary := result.Summary
	if summary.ProductCount != 3 || len(summary.ComparedDimensions) == 0 {
		t.Fatalf("summary header = %+v", summary)
	}
	if summary.Scope.ProductCount != 3 || summary.Scope.ListingCount != 2 || summary.Scope.EvidenceCount != 3 || len(summary.Scope.Platforms) != 2 || summary.Scope.Platforms[0] != "etsy" || summary.Scope.Platforms[1] != "temu" {
		t.Fatalf("summary scope = %+v", summary.Scope)
	}
	if len(summary.Insights) != 5 {
		t.Fatalf("summary insights = %+v, want 5", summary.Insights)
	}
	if summary.Insights[0].Kind != "highest_opportunity_score" || summary.Insights[0].ProductID != "p1" || summary.Insights[0].Value != 76.25 {
		t.Fatalf("insight 0 = %+v", summary.Insights[0])
	}
	if summary.Insights[1].Kind != "highest_opportunity_coverage" || summary.Insights[1].ProductID != "p1" || summary.Insights[1].Value != 1 {
		t.Fatalf("insight 1 = %+v", summary.Insights[1])
	}
	if summary.Insights[2].Kind != "most_evidence" || summary.Insights[2].ProductID != "p1" || summary.Insights[2].Value != 2 {
		t.Fatalf("insight 2 = %+v", summary.Insights[2])
	}
	if summary.Insights[3].Kind != "lowest_price" || summary.Insights[3].ProductID != "p2" || summary.Insights[3].Value != 12 || summary.Insights[3].Currency != "USD" {
		t.Fatalf("insight 3 = %+v", summary.Insights[3])
	}
	if summary.Insights[4].Kind != "highest_net_margin" || summary.Insights[4].ProductID != "p1" {
		t.Fatalf("insight 4 = %+v", summary.Insights[4])
	}
	if len(summary.MissingData) != 2 || summary.MissingData[0].ProductID != "p2" || summary.MissingData[1].ProductID != "p3" {
		t.Fatalf("summary missingData = %+v", summary.MissingData)
	}
	if len(summary.MissingData[1].MissingDimensions) != 5 {
		t.Fatalf("p3 summary missing dimensions = %+v", summary.MissingData[1])
	}
	if len(result.Warnings) != 7 {
		t.Fatalf("result warnings len = %d, want 7: %+v", len(result.Warnings), result.Warnings)
	}

	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, key := range []string{
		`"items"`, `"product"`, `"listingCount"`, `"platforms"`, `"priceRanges"`,
		`"opportunityScore"`, `"coverage"`, `"confidence"`, `"missingDimensions"`,
		`"profit"`, `"netMargin"`, `"grossMargin"`, `"evidenceCount"`,
		`"decision"`, `"status"`, `"warnings"`, `"summary"`, `"insights"`,
	} {
		if !strings.Contains(text, key) {
			t.Fatalf("comparison json missing %s: %s", key, text)
		}
	}
	if strings.Contains(text, `"netMargin":"`) || strings.Contains(text, `"grossMargin":"`) {
		t.Fatalf("comparison profit decimals must serialize as JSON numbers: %s", text)
	}
	for _, key := range []string{`"canonical_name"`, `"listing_count"`, `"opportunity_score"`, `"net_margin"`} {
		if strings.Contains(text, key) {
			t.Fatalf("comparison json leaked snake_case key %s: %s", key, text)
		}
	}

	// Existing product decision workflow stays compatible with comparison reads.
	if _, err := NewProductsService(db).UpdateProduct(ProductUpdateInput{ID: "p2", Decision: new("pursue")}); err != nil {
		t.Fatal(err)
	}
	updated, err := svc.Compare(ComparisonInput{ProductIDs: []string{"p1", "p2", "p3"}})
	if err != nil {
		t.Fatal(err)
	}
	if comparisonItemByID(t, updated, "p2").Decision != "pursue" {
		t.Fatalf("updated decision not reflected: %+v", comparisonItemByID(t, updated, "p2"))
	}
}

func TestComparisonServiceMissingDataWarnings(t *testing.T) {
	db := openComparisonTestDB(t)
	seedComparisonGraph(t, db)
	now := "2026-01-01T00:00:00.000Z"
	comparisonExec(t, db, `INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES
		('p4', 'Empty Four', 'unknown', '{}', 'provisional', 'undecided', ?, ?),
		('p5', 'Empty Five', 'unknown', '{}', 'provisional', 'undecided', ?, ?)`, now, now, now, now)
	svc := NewComparisonService(db)

	result, err := svc.Compare(ComparisonInput{ProductIDs: []string{"p3", "p4", "p5"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 3 {
		t.Fatalf("items len = %d, want 3", len(result.Items))
	}
	for _, item := range result.Items {
		if item.ListingCount != 0 || len(item.Platforms) != 0 || len(item.PriceRanges) != 0 || item.EvidenceCount != 0 {
			t.Fatalf("empty product real counts = %+v", item)
		}
		if item.ReviewCount != nil || item.OpportunityScore != nil || item.Coverage != nil || item.Confidence != nil || item.Profit != nil {
			t.Fatalf("empty product fabricated optional metric: %+v", item)
		}
		if len(item.MissingDimensions) != 5 {
			t.Fatalf("empty product missingDimensions = %v", item.MissingDimensions)
		}
		var codes []string
		for _, warning := range item.Warnings {
			codes = append(codes, warning.Code)
		}
		for _, want := range []string{"no_listings", "no_price_data", "no_review_data", "no_opportunity", "no_evidence", "no_profit_scenario"} {
			if !comparisonHasWarning(codes, want) {
				t.Fatalf("warnings %v missing %s", codes, want)
			}
		}
	}
	if len(result.Summary.Insights) != 0 {
		t.Fatalf("insights should be empty without data, got %+v", result.Summary.Insights)
	}
	if len(result.Summary.MissingData) != 3 {
		t.Fatalf("summary missingData = %+v, want 3 entries", result.Summary.MissingData)
	}
}
