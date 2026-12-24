package services

import (
	"strings"
	"testing"
)

func TestProductIntelligenceListingOptimizationAndPricing(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsurePlatform(t, db, "amazon")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureListing(t, db, "l1", "p1", "etsy", "ext-l1", "Mug", now)
	gdsoEnsureListing(t, db, "l2", "p2", "amazon", "ext-l2", "Ceramic coffee mug for kitchen", now)
	gdsoExec(t, db, `UPDATE product_listings SET description = 'Small ceramic mug', price = 10, currency = 'USD', market_id = 'US', image_urls_json = '["https://e/1.jpg"]', attributes_json = '{"color":"white"}', category = 'Mugs' WHERE id = 'l1'`)
	gdsoExec(t, db, `UPDATE product_listings SET description = 'A larger ceramic coffee mug for daily use.', price = 20, currency = 'USD', market_id = 'US', image_urls_json = '["https://e/2.jpg"]', attributes_json = '{}' WHERE id = 'l2'`)
	gdsoExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'ceramic coffee mug', 'ceramic coffee mug', 'US', ?)`, now)
	gdsoExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k2', 'ceramic', 'ceramic', 'US', ?)`, now)
	gdsoExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k1', 'manual', 'confirmed', 'manual', ?)`, now)
	gdsoExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k2', 'manual', 'confirmed', 'manual', ?)`, now)
	gdsoExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k3', 'ignored', 'ignored', 'US', ?)`, now)
	gdsoExec(t, db, `INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, created_at) VALUES ('p1', 'k3', 'manual', 'ignored', 'manual', ?)`, now)

	svc := NewProductIntelligenceService(db)
	result, err := svc.AnalyzeListing(ListingOptimizationInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "ok" || result.ListingID == nil || *result.ListingID != "l1" {
		t.Fatalf("optimization result = %+v", result)
	}
	if result.Metrics.TitleLength != len([]rune("Mug")) || result.Metrics.DescriptionLength != len([]rune("Small ceramic mug")) ||
		result.Metrics.ImageCount != 1 || result.Metrics.AttributeCount != 1 ||
		result.Metrics.LinkedKeywordCount != 2 || result.Metrics.CoveredKeywordCount != 1 {
		t.Fatalf("optimization metrics = %+v", result.Metrics)
	}
	if len(result.Metrics.MissingKeywords) != 1 || result.Metrics.MissingKeywords[0] != "ceramic coffee mug" {
		t.Fatalf("missing keywords = %+v", result.Metrics.MissingKeywords)
	}
	if len(result.Issues) < 4 {
		t.Fatalf("expected issues, got %+v", result.Issues)
	}
	foundCoverage := false
	for _, issue := range result.Issues {
		if issue.Code == "keyword_coverage_gap" && strings.Contains(issue.Recommendation, "ceramic coffee mug") {
			foundCoverage = true
		}
	}
	if !foundCoverage {
		t.Fatalf("missing coverage issue: %+v", result.Issues)
	}
	missing, err := svc.AnalyzeListing(ListingOptimizationInput{ProductID: "p1", ListingID: "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if missing.Status != "insufficient_data" || missing.Issues[0].Code != "listing_missing" {
		t.Fatalf("missing listing result = %+v", missing)
	}
	if _, err := svc.AnalyzeListing(ListingOptimizationInput{ProductID: "missing"}); err == nil {
		t.Fatal("expected missing product error")
	}

	pricing, err := svc.GetPricingIntelligence(PricingIntelligenceInput{ProductID: "p1", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if pricing.Status != "ok" || pricing.MarketID == nil || *pricing.MarketID != "US" ||
		pricing.Currency == nil || *pricing.Currency != "USD" {
		t.Fatalf("pricing result = %+v", pricing)
	}
	if pricing.MarketAveragePrice == nil || *pricing.MarketAveragePrice != 15 ||
		pricing.MarketPriceMin == nil || *pricing.MarketPriceMin != 10 ||
		pricing.MarketPriceMax == nil || *pricing.MarketPriceMax != 20 ||
		pricing.Position != "below_market" {
		t.Fatalf("pricing market values = %+v", pricing)
	}
	if len(pricing.OwnPrices) != 1 || len(pricing.Competitors) != 1 || pricing.Competitors[0].ListingID != "l2" {
		t.Fatalf("pricing competitors = %+v, own=%+v", pricing.Competitors, pricing.OwnPrices)
	}
	noMarket, err := svc.GetPricingIntelligence(PricingIntelligenceInput{ProductID: "p1", MarketID: "DE"})
	if err != nil {
		t.Fatal(err)
	}
	if noMarket.Status != "insufficient_data" || noMarket.Position != "unknown" {
		t.Fatalf("missing market pricing = %+v", noMarket)
	}
}
