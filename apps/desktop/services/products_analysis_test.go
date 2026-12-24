package services

import (
	"database/sql"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func paPtrString(v string) *string { return &v }

func seedProductAnalysisFixture(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-01-01T00:00:00.000Z"
	mustExecProductsTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES (?, ?, ?, 1, ?)`, "etsy", "etsy", "Etsy", now)
	mustExecProductsTest(t, db, `INSERT INTO markets (id, country_code, name, currency, language, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "US", "US", "United States", "USD", "en", now)
	mustExecProductsTest(t, db, `INSERT INTO sellers (id, platform_id, external_id, name, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "s-own", "etsy", "own-shop", "Own Shop", now, now)
	mustExecProductsTest(t, db, `INSERT INTO sellers (id, platform_id, external_id, name, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "s-rival", "etsy", "rival-shop", "Rival Shop", now, now)
	// Products
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, description, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"p1", "Linen Tote", "A washable linen tote", "physical", `{}`, "confirmed", "watch", now, "2026-01-05T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, description, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"p2", "Rival Tote", nil, "unknown", `{}`, "confirmed", "watch", now, "2026-01-04T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"p3", "Empty Product", "unknown", `{}`, "provisional", "undecided", now, "2026-01-03T00:00:00.000Z")

	// Listings
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, market_id, external_id, url, title, description,
		price, currency, seller_id, category, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "p1", "etsy", "US", "own-1", "https://e.test/l1", "Linen tote bag", "Soft linen bag",
		20.0, "USD", "s-own", "bags", `[]`, `{"material":"linen"}`,
		"2026-10-01T00:00:00.000Z", "2026-10-12T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, market_id, external_id, url, title, description,
		price, currency, seller_id, category, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l2", "p2", "etsy", "US", "rival-1", "https://e.test/l2", "Rival linen tote", nil,
		25.0, "USD", "s-rival", "bags", `[]`, `{"material":"cotton"}`,
		"2026-10-02T00:00:00.000Z", "2026-10-12T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, market_id, external_id, url, title, description,
		price, currency, seller_id, category, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l4", "p2", "etsy", "US", "rival-2", "https://e.test/l4", "Linen tote bag deluxe", nil,
		30.0, "USD", "s-rival", "bags", `[]`, `{}`,
		"2026-10-03T00:00:00.000Z", "2026-10-12T00:00:00.000Z")

	// Keywords
	mustExecProductsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES (?, ?, ?, ?, ?)`, "k1", "Linen Tote", "linen tote", "US", now)
	mustExecProductsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES (?, ?, ?, ?, ?)`, "k2", "tote bag", "tote bag", "US", now)
	mustExecProductsTest(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES (?, ?, ?, ?, ?)`, "k3", "ceramic mug", "ceramic mug", "US", now)
	mustExecProductsTest(t, db, `INSERT INTO product_keywords (
		product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"p1", "k1", "manual", "confirmed", "manual", 0.9, now, now)

	// Competitors: l2 confirmed, l1 is own listing and must be ignored.
	mustExecProductsTest(t, db, `INSERT INTO product_competitors (
		product_id, listing_id, origin, status, confidence, created_at, confirmed_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`, "p1", "l2", "manual", "confirmed", nil, now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_competitors (
		product_id, listing_id, origin, status, confidence, created_at, confirmed_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`, "p1", "l1", "manual", "confirmed", nil, now, now)

	// Niche + opportunities for promotion inheritance.
	mustExecProductsTest(t, db, `INSERT INTO niches (id, name, market_id, description, created_at)
		VALUES (?, ?, ?, ?, ?)`, "n1", "Tote niche", "US", "Niche desc", now)
	mustExecProductsTest(t, db, `INSERT INTO niche_keywords (niche_id, keyword_id, weight) VALUES (?, ?, ?)`,
		"n1", "k1", 1.0)
	mustExecProductsTest(t, db, `INSERT INTO niche_listings (niche_id, listing_id, created_at) VALUES (?, ?, ?)`,
		"n1", "l2", now)
	mustExecProductsTest(t, db, `INSERT INTO opportunities (
		id, niche_id, name, description, target_markets_json, platforms_json, status, score, confidence, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"opp1", "n1", "Tote Opportunity", "Opportunity desc", `[]`, `[]`, "validated", 0.8, nil, now)
	mustExecProductsTest(t, db, `INSERT INTO opportunities (
		id, niche_id, name, description, target_markets_json, platforms_json, status, score, confidence, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"opp2", nil, "No niche idea", nil, `[]`, `[]`, "validated", 0.6, nil, now)

	// Listing observations
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (
		id, listing_id, observed_at, price, currency, review_count, rating, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"o1", "l1", "2026-10-01T00:00:00.000Z", 20.0, "USD", 100, 4.5, "fixture", "obs-o1", now)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (
		id, listing_id, observed_at, price, currency, review_count, rating, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"o2", "l1", "2026-10-11T00:00:00.000Z", 20.0, "USD", 150, 4.5, "fixture", "obs-o2", now)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (
		id, listing_id, observed_at, price, currency, review_count, rating, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"o3", "l2", "2026-10-05T00:00:00.000Z", 25.0, "USD", 40, 4.0, "fixture", "obs-o3", now)

	// Keyword observations + trends
	mustExecProductsTest(t, db, `INSERT INTO keyword_observations (
		id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"ko1", "k1", "2026-10-01T00:00:00.000Z", 1200, 52.0, "fixture", now)
	mustExecProductsTest(t, db, `INSERT INTO keyword_observations (
		id, keyword_id, observed_at, search_volume, trend_index, source_id, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"ko2", "k1", "2026-10-15T00:00:00.000Z", 1500, 60.0, "fixture", now)
	mustExecProductsTest(t, db, `INSERT INTO trend_observations (
		id, keyword_id, period_start, period_end, value, source_id, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"t1", "k1", "2026-09-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z", 60.0, "fixture", now)

	// Reviews: own (r1, r2) and competitor (r3)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, country, created_at, collected_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"r1", "l1", "e1", 5.0, "Soft linen tote bag", "en", "United States",
		"2026-10-12T00:00:00.000Z", "2026-10-12T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, country, created_at, collected_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"r2", "l1", "e2", 4.0, "Soft linen fabric", "en", "美国",
		"2026-10-11T00:00:00.000Z", "2026-10-11T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, country, created_at, collected_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"r3", "l2", "e3", 1.0, "Flimsy straps and torn linen", "en", "DE",
		"2026-10-12T00:00:00.000Z", "2026-10-12T00:00:00.000Z")

	// Persisted aspect mentions + analysis job
	mustExecProductsTest(t, db, `INSERT INTO review_aspect_mentions (
		id, review_id, listing_id, aspect_id, sentiment, sentiment_score, confidence, quote,
		method, extractor_version, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"m1", "r1", "l1", "shipping", "positive", 0.8, 0.7, "Fast shipping", "rule", "rule-v1",
		"2026-10-15T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO review_aspect_mentions (
		id, review_id, listing_id, aspect_id, sentiment, sentiment_score, confidence, quote,
		method, extractor_version, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"m2", "r2", "l1", "shipping", "negative", -0.8, 0.7, "Slow shipping", "rule", "rule-v1",
		"2026-10-15T00:00:00.000Z")
	lang := "en"
	for _, seed := range []struct {
		reviewID string
		rating   float64
		content  string
	}{
		{"r1", 5.0, "Soft linen tote bag"},
		{"r2", 4.0, "Soft linen fabric"},
	} {
		hash := reviewAspectContentHash(seed.content, seed.rating, &lang)
		mustExecProductsTest(t, db, `INSERT INTO review_aspect_extractions (
			review_id, listing_id, content_hash, extractor_version, method, model_id,
			status, confidence, needs_llm, llm_enhanced, llm_attempts, llm_error, analyzed_at
		) VALUES (?, 'l1', ?, 'rule-v1', 'rule', NULL, 'done', 0.7, 0, 0, 0, NULL, ?)`,
			seed.reviewID, hash, "2026-10-15T00:00:00.000Z")
	}
	mustExecProductsTest(t, db, `INSERT INTO review_analysis_jobs (
		listing_id, status, total_reviews, analyzed_reviews, pending_llm_reviews,
		llm_status, attempts, dirty, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "done", 2, 2, 0, "not_needed", 1, 0, "2026-10-15T00:00:00.000Z")

	// Supplier + quote for entry strategy
	mustExecProductsTest(t, db, `INSERT INTO suppliers (
		id, name, verification_status, metadata_json, created_at
	) VALUES (?, ?, ?, ?, ?)`, "s1", "Factory A", "verified", `{}`, now)
	mustExecProductsTest(t, db, `INSERT INTO supplier_quotes (
		id, supplier_id, product_id, unit_price, currency, minimum_order_quantity,
		lead_time_days, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"q1", "s1", "p1", 8.0, "USD", 100, 15, now)

	// Evidence rows referenced by the fixture.
	for _, evidenceID := range []string{
		"ev-o1", "ev-o2", "ev-l2", "ev-k1", "ev-k2", "ev-t1", "ev-r1", "ev-r2", "ev-r3", "ev-quote",
	} {
		mustExecProductsTest(t, db, `INSERT OR IGNORE INTO evidence (
			id, source_type, source_id, collected_at, metadata_json, evidence_key, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)`, evidenceID, "marketplace", "fixture", now, `{}`, evidenceID, now)
	}
	for _, link := range []struct{ table, idColumn, entityID, evidenceID string }{
		{"product_listing_observation_evidence", "observation_id", "o1", "ev-o1"},
		{"product_listing_observation_evidence", "observation_id", "o2", "ev-o2"},
		{"product_listing_observation_evidence", "observation_id", "o3", "ev-l2"},
		{"keyword_observation_evidence", "keyword_observation_id", "ko1", "ev-k1"},
		{"keyword_observation_evidence", "keyword_observation_id", "ko2", "ev-k2"},
		{"trend_observation_evidence", "trend_observation_id", "t1", "ev-t1"},
		{"review_evidence", "review_id", "r1", "ev-r1"},
		{"review_evidence", "review_id", "r2", "ev-r2"},
		{"review_evidence", "review_id", "r3", "ev-r3"},
		{"supplier_quote_evidence", "supplier_quote_id", "q1", "ev-quote"},
	} {
		mustExecProductsTest(t, db, `INSERT INTO `+link.table+` (`+link.idColumn+`, evidence_id, field_path, created_at)
			VALUES (?, ?, 'value', ?)`, link.entityID, link.evidenceID, now)
	}
}

func paApprox(t *testing.T, got, want float64, label string) {
	t.Helper()
	if math.Abs(got-want) > 1e-6 {
		t.Fatalf("%s = %v, want %v", label, got, want)
	}
}

func TestProductsServiceAnalysisPromoteAndSuggestions(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductAnalysisFixture(t, db)
	svc := NewProductsService(db)

	// Promote opportunity with niche inheritance and idempotent replay.
	promoted, err := svc.PromoteOpportunity(PromoteOpportunityInput{OpportunityID: "opp1"})
	if err != nil {
		t.Fatal(err)
	}
	if promoted.CanonicalName != "Tote Opportunity" || promoted.Status != "provisional" {
		t.Fatalf("promoted = %+v", promoted)
	}
	if promoted.Description == nil || *promoted.Description != "Opportunity desc" {
		t.Fatalf("promoted description = %v", promoted.Description)
	}
	detail, err := svc.GetProduct(ProductIDInput{ID: promoted.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Keywords) != 1 || detail.Keywords[0].KeywordID != "k1" ||
		detail.Keywords[0].Origin != "inherited" || detail.Keywords[0].Status != "confirmed" {
		t.Fatalf("promoted keywords = %+v", detail.Keywords)
	}
	if len(detail.Competitors) != 1 || detail.Competitors[0].ListingID != "l2" ||
		detail.Competitors[0].Origin != "inherited" || detail.Competitors[0].Status != "confirmed" {
		t.Fatalf("promoted competitors = %+v", detail.Competitors)
	}
	if len(detail.Opportunities) != 1 || detail.Opportunities[0].OpportunityID != "opp1" ||
		detail.Opportunities[0].Origin != "promoted" {
		t.Fatalf("promoted opportunities = %+v", detail.Opportunities)
	}
	replayed, err := svc.PromoteOpportunity(PromoteOpportunityInput{OpportunityID: "opp1"})
	if err != nil {
		t.Fatal(err)
	}
	if replayed.ID != promoted.ID {
		t.Fatalf("replay id = %s, want %s", replayed.ID, promoted.ID)
	}
	replayedDetail, err := svc.GetProduct(ProductIDInput{ID: replayed.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(replayedDetail.Keywords) != 1 || len(replayedDetail.Competitors) != 1 {
		t.Fatalf("replay duplicated links: %+v", replayedDetail)
	}
	// Opportunity without a niche still works and invents no links.
	plain, err := svc.PromoteOpportunity(PromoteOpportunityInput{OpportunityID: "opp2"})
	if err != nil {
		t.Fatal(err)
	}
	plainDetail, err := svc.GetProduct(ProductIDInput{ID: plain.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(plainDetail.Keywords) != 0 || len(plainDetail.Competitors) != 0 || len(plainDetail.Opportunities) != 1 {
		t.Fatalf("plain promoted detail = %+v", plainDetail)
	}
	if _, err := svc.PromoteOpportunity(PromoteOpportunityInput{OpportunityID: "missing"}); err == nil {
		t.Fatal("expected missing opportunity error")
	} else {
		requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	}
	_, err = svc.PromoteOpportunity(PromoteOpportunityInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	// Keyword suggestions: k2 matches the title; k1 already linked; k3 unrelated.
	suggestions, err := svc.SuggestKeywords(SuggestKeywordsInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(suggestions) != 1 || suggestions[0].ID != "k2" || suggestions[0].Label != "tote bag" {
		t.Fatalf("keyword suggestions = %+v", suggestions)
	}
	if suggestions[0].Confidence == nil {
		t.Fatal("keyword suggestion confidence is nil")
	}
	paApprox(t, *suggestions[0].Confidence, 1, "keyword confidence")
	raw, err := json.Marshal(suggestions[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"confidence"`) || strings.Contains(string(raw), "confidence_") {
		t.Fatalf("suggestion json = %s", raw)
	}
	_, err = svc.SuggestKeywords(SuggestKeywordsInput{ProductID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.SuggestKeywords(SuggestKeywordsInput{})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)

	// Competitor suggestions: l4 matches own tokens, l2 linked, l1 own excluded.
	competitorSuggestions, err := svc.SuggestCompetitors(SuggestCompetitorsInput{ProductID: "p1", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if len(competitorSuggestions) != 1 || competitorSuggestions[0].ID != "l4" ||
		competitorSuggestions[0].Label != "Linen tote bag deluxe" {
		t.Fatalf("competitor suggestions = %+v", competitorSuggestions)
	}
	if competitorSuggestions[0].Confidence == nil {
		t.Fatal("competitor suggestion confidence is nil")
	}
	paApprox(t, *competitorSuggestions[0].Confidence, 0.75, "competitor confidence")
	_, err = svc.SuggestCompetitors(SuggestCompetitorsInput{ProductID: "p1"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SuggestCompetitors(SuggestCompetitorsInput{ProductID: "missing", MarketID: "US"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
}

func TestProductsServiceAnalysisBackfillKeywords(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-10-01T00:00:00.000Z"
	mustExecProductsTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES (?, ?, ?, 1, ?)`, "etsy", "etsy", "Etsy", now)
	mustExecProductsTest(t, db, `INSERT INTO markets (id, country_code, name, currency, language, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, "US", "US", "United States", "USD", "en", now)
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"p1", "Ceramic Mug", "unknown", `{}`, "provisional", "undecided", now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "p1", "etsy", "own-1", "https://e.test/l1", "Ceramic mug blue", `[]`, `{}`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l2", nil, "etsy", "new-ext", "https://e.test/l2", "Ceramic mug green", `[]`, `{}`, now, now)
	payloadJSON := `{"input":{"goal":"ceramic mug","platforms":["etsy"],"mode":"search","marketId":"US"},"platforms":["etsy"]}`
	mustExecProductsTest(t, db, `INSERT INTO tasks (id, type, name, status, payload_json, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "search-1", "collection", "mug", "completed", payloadJSON, now, now)
	mustExecProductsTest(t, db, `INSERT INTO tasks (id, type, name, status, payload_json, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "quick:abc", "collection", "quick", "completed", payloadJSON, now, now)
	reviewTaskPayload := `{"input":{"goal":"mug","platforms":["etsy"],"mode":"reviews"},"platforms":["etsy"]}`
	mustExecProductsTest(t, db, `INSERT INTO tasks (id, type, name, status, payload_json, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "review-1", "collection", "reviews", "completed", reviewTaskPayload, now, now)
	mustExecProductsTest(t, db, `INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
		VALUES (?, ?, ?, ?, ?)`, "a1", "search-1", 1, "completed", now)
	mustExecProductsTest(t, db, `INSERT INTO task_executions (
		id, task_id, attempt_id, execution_type, platform, status, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, "x1", "search-1", "a1", "collection", "etsy", "completed", now, now)
	mustExecProductsTest(t, db, `INSERT INTO collection_result_batches (
		id, task_id, attempt_id, execution_id, platform, collector_type, action,
		page_index, chunk_index, schema_version, record_count, payload_bytes,
		page_url, extracted_at, collected_at, warnings_json, status, received_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"b1", "search-1", "a1", "x1", "etsy", "browser", "search", 0, 0, 1, 2, 200,
		"https://e.test/search", "2026-10-14T10:00:00.000Z", now, `[]`, "processed", now)
	mustExecProductsTest(t, db, `INSERT INTO collection_result_batches (
		id, task_id, attempt_id, execution_id, platform, collector_type, action,
		page_index, chunk_index, schema_version, record_count, payload_bytes,
		page_url, extracted_at, collected_at, warnings_json, status, received_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
		"b2", "search-1", "a1", "x1", "etsy", "browser", "search", 0, 1, 1, 0, 0,
		"2026-10-14T10:00:00.000Z", now, `[]`, "processed", now)
	for i, externalID := range []string{"own-1", "new-ext"} {
		mustExecProductsTest(t, db, `INSERT INTO collection_raw_records (
			id, batch_id, task_id, attempt_id, execution_id, platform, collector_type, action,
			record_index, schema_version, raw_data_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			"raw-"+externalID, "b1", "search-1", "a1", "x1", "etsy", "browser", "search",
			i, 1, `{"externalId":"`+externalID+`"}`, now)
	}
	svc := NewProductsService(db)

	dry, err := svc.BackfillKeywords(BackfillKeywordsInput{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if dry.TasksScanned != 1 || dry.TasksWithChunks != 1 || dry.ListingsScanned != 2 {
		t.Fatalf("dry result = %+v", dry)
	}
	if dry.KeywordsCreated != 1 || dry.LinksCreated != 1 || dry.LinksConfirmed != 1 || dry.LinksProposed != 0 {
		t.Fatalf("dry counts = %+v", dry)
	}
	if len(dry.Warnings) != 1 || dry.Warnings[0] != "invalid_chunk_payload" {
		t.Fatalf("dry warnings = %+v", dry.Warnings)
	}
	var keywordCount, linkCount, productCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM keywords`).Scan(&keywordCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM product_keywords`).Scan(&linkCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM products`).Scan(&productCount); err != nil {
		t.Fatal(err)
	}
	if keywordCount != 0 || linkCount != 0 || productCount != 1 {
		t.Fatalf("dry run wrote rows: keywords=%d links=%d products=%d", keywordCount, linkCount, productCount)
	}

	actual, err := svc.BackfillKeywords(BackfillKeywordsInput{})
	if err != nil {
		t.Fatal(err)
	}
	if actual.KeywordsCreated != 1 || actual.LinksCreated != 2 || actual.LinksConfirmed != 2 || actual.LinksProposed != 0 {
		t.Fatalf("actual counts = %+v", actual)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM keywords WHERE normalized_term = 'ceramic mug' AND market_id = 'US'`).Scan(&keywordCount); err != nil {
		t.Fatal(err)
	}
	if keywordCount != 1 {
		t.Fatalf("keywordCount = %d, want 1", keywordCount)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM product_keywords WHERE status = 'confirmed' AND origin = 'derived' AND source_kind = 'search_query'`).Scan(&linkCount); err != nil {
		t.Fatal(err)
	}
	if linkCount != 2 {
		t.Fatalf("linkCount = %d, want 2", linkCount)
	}
	var newProductID string
	if err := db.QueryRow(`SELECT product_id FROM product_listings WHERE id = 'l2'`).Scan(&newProductID); err != nil {
		t.Fatal(err)
	}
	if newProductID == "" || newProductID == "p1" {
		t.Fatalf("new product id = %q", newProductID)
	}
	var newName, newStatus string
	if err := db.QueryRow(`SELECT canonical_name, status FROM products WHERE id = ?`, newProductID).Scan(&newName, &newStatus); err != nil {
		t.Fatal(err)
	}
	if newName != "Ceramic mug green" || newStatus != "provisional" {
		t.Fatalf("new product = %q/%q", newName, newStatus)
	}

	replay, err := svc.BackfillKeywords(BackfillKeywordsInput{})
	if err != nil {
		t.Fatal(err)
	}
	if replay.KeywordsCreated != 0 || replay.LinksCreated != 0 || replay.LinksConfirmed != 0 || replay.LinksProposed != 0 {
		t.Fatalf("replay counts = %+v", replay)
	}
}

func TestProductsServiceAnalysisDemandCompetitionCustomer(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductAnalysisFixture(t, db)
	svc := NewProductsService(db)
	period := ProductPeriod{Start: "2026-10-01T00:00:00.000Z", End: "2026-10-31T23:59:59.999Z"}

	demand, err := svc.GetDemandAnalysis(GetDemandAnalysisInput{ProductID: "p1", MarketID: "US", Period: period})
	if err != nil {
		t.Fatal(err)
	}
	if demand.Status != "partial" {
		t.Fatalf("demand status = %s, warnings=%+v", demand.Status, demand.Warnings)
	}
	if demand.SearchDemand == nil || demand.SearchDemand.Value != 1500 || demand.SearchDemand.Unit != "searches" {
		t.Fatalf("searchDemand = %+v", demand.SearchDemand)
	}
	if demand.ListingCount == nil || demand.ListingCount.Value != 1 {
		t.Fatalf("listingCount = %+v", demand.ListingCount)
	}
	if demand.ReviewCount == nil || demand.ReviewCount.Value != 150 {
		t.Fatalf("reviewCount = %+v", demand.ReviewCount)
	}
	if demand.MedianPrice == nil || demand.MedianPrice.Value != 20 {
		t.Fatalf("medianPrice = %+v", demand.MedianPrice)
	}
	if demand.GrowthRate == nil {
		t.Fatal("growthRate is nil")
	}
	paApprox(t, demand.GrowthRate.Value, 0.25, "growth rate")
	if demand.PriceDistribution == nil || demand.PriceDistribution.Currency != "USD" ||
		demand.PriceDistribution.SampleSize != 1 || demand.PriceDistribution.Median != 20 {
		t.Fatalf("priceDistribution = %+v", demand.PriceDistribution)
	}
	if len(demand.TrendPoints) != 1 || demand.TrendPoints[0].KeywordID != "k1" ||
		demand.TrendPoints[0].Value != 60 || !paContains(demand.TrendPoints[0].EvidenceIDs, "ev-t1") {
		t.Fatalf("trendPoints = %+v", demand.TrendPoints)
	}
	if demand.ObservedTrend == nil || demand.ObservedTrend.Status != "ok" ||
		demand.ObservedTrend.ObservationPoints != 2 || demand.ObservedTrend.ReviewVelocity == nil {
		t.Fatalf("observedTrend = %+v", demand.ObservedTrend)
	}
	paApprox(t, demand.ObservedTrend.ReviewVelocity.Value, 5, "review velocity")
	paApprox(t, demand.ObservedTrend.ReviewGrowthRate.Value, 0.5, "observed growth")
	for _, want := range []string{"ev-o1", "ev-o2", "ev-k1", "ev-k2", "ev-t1"} {
		if !paContains(demand.EvidenceIDs, want) {
			t.Fatalf("demand evidence missing %s: %+v", want, demand.EvidenceIDs)
		}
	}
	if demand.Scope == nil || demand.Scope.Kind != "product" || demand.Scope.ProductID != "p1" || demand.Scope.MarketID != "US" {
		t.Fatalf("demand scope = %+v", demand.Scope)
	}
	if demand.MetricDefinitions["product.priceDistribution"].Basis != "listing_price" {
		t.Fatalf("metric definitions = %+v", demand.MetricDefinitions)
	}
	if !paContains(demand.Warnings, "seasonality requires at least 12 months of observations") {
		t.Fatalf("demand warnings = %+v", demand.Warnings)
	}
	rawDemand, err := json.Marshal(demand)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"searchDemand"`, `"trendPoints"`, `"observedTrend"`, `"marketId":"US"`} {
		if !strings.Contains(string(rawDemand), key) {
			t.Fatalf("demand json missing %s: %s", key, rawDemand)
		}
	}

	// Without confirmed keywords the result stays insufficient_data with warnings.
	noKeywords, err := svc.GetDemandAnalysis(GetDemandAnalysisInput{ProductID: "p2", MarketID: "US", Period: period})
	if err != nil {
		t.Fatal(err)
	}
	if noKeywords.Status != "insufficient_data" || noKeywords.SearchDemand != nil {
		t.Fatalf("no-keyword demand = %+v", noKeywords)
	}
	if !paContains(noKeywords.Warnings, "product.keywordsMissing") {
		t.Fatalf("no-keyword warnings = %+v", noKeywords.Warnings)
	}
	if noKeywords.ObservedTrend == nil || noKeywords.ObservedTrend.Status != "insufficient_data" {
		t.Fatalf("no-keyword observedTrend = %+v", noKeywords.ObservedTrend)
	}
	if len(noKeywords.TrendPoints) != 0 {
		t.Fatalf("no-keyword trendPoints = %+v", noKeywords.TrendPoints)
	}
	if noKeywords.Scope == nil || noKeywords.Scope.Kind != "product" {
		t.Fatalf("no-keyword scope = %+v", noKeywords.Scope)
	}

	competition, err := svc.GetCompetitionAnalysis(GetCompetitionAnalysisInput{ProductID: "p1", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if competition.Status != "ok" || competition.CompetitorSource != "manual" ||
		competition.CompetitorCount != 1 || competition.SellerCount == nil || *competition.SellerCount != 1 {
		t.Fatalf("competition = %+v", competition)
	}
	if competition.ConcentrationBasis != "review_concentration" || competition.ConcentrationHHI == nil ||
		*competition.ConcentrationHHI != 10000 || competition.TopShare == nil || *competition.TopShare != 1 ||
		competition.ReviewVolumeBasis != "declared_review_count" {
		t.Fatalf("competition concentration = %+v", competition)
	}
	if len(competition.TopProducts) != 1 || competition.TopProducts[0] != "l2" ||
		len(competition.TopSellers) != 1 || competition.TopSellers[0] != "etsy:s-rival" {
		t.Fatalf("competition top lists = %+v", competition)
	}
	if competition.PriceDistribution == nil || competition.PriceDistribution.Currency != "USD" ||
		competition.PriceDistribution.SampleSize != 1 || competition.PriceDistribution.Median != 25 {
		t.Fatalf("competition priceDistribution = %+v", competition.PriceDistribution)
	}
	if competition.ProductSimilarity == nil || *competition.ProductSimilarity != 0 {
		t.Fatalf("competition similarity = %v", competition.ProductSimilarity)
	}
	if competition.Scope == nil || competition.Scope.Kind != "product" ||
		competition.MetricDefinitions["product.reviewConcentration"].Basis != "review_concentration" {
		t.Fatalf("competition scope/metrics = %+v", competition)
	}
	noCompetition, err := svc.GetCompetitionAnalysis(GetCompetitionAnalysisInput{ProductID: "p2", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if noCompetition.Status != "insufficient_data" || noCompetition.CompetitorSource != "none" ||
		noCompetition.CompetitorCount != 0 || len(noCompetition.TopProducts) != 0 ||
		!paContains(noCompetition.Warnings, "product.competitorsMissing") {
		t.Fatalf("no-competitor analysis = %+v", noCompetition)
	}

	customerAnalysis, err := svc.GetCustomerAnalysis(GetCustomerAnalysisInput{ProductID: "p1", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if customerAnalysis.Status != "partial" || customerAnalysis.EvidenceSource != "own_reviews" {
		t.Fatalf("customer analysis = %+v", customerAnalysis)
	}
	if len(customerAnalysis.Segments) != 1 || customerAnalysis.Segments[0].Name != "Customers in US" {
		t.Fatalf("customer segments = %+v", customerAnalysis.Segments)
	}
	if len(customerAnalysis.CountryDistribution) != 1 ||
		customerAnalysis.CountryDistribution[0].Country != "US" ||
		customerAnalysis.CountryDistribution[0].Count != 2 ||
		len(customerAnalysis.CountryDistribution[0].EvidenceIDs) != 2 {
		t.Fatalf("country distribution = %+v", customerAnalysis.CountryDistribution)
	}
	if !paContains(customerAnalysis.Warnings, "product.priceSignalsMissing") {
		t.Fatalf("customer warnings = %+v", customerAnalysis.Warnings)
	}
	if paContains(customerAnalysis.Warnings, "product.customerCompetitorCohort") {
		t.Fatalf("unexpected competitor cohort warning: %+v", customerAnalysis.Warnings)
	}
	for _, want := range []string{"ev-r1", "ev-r2"} {
		if !paContains(customerAnalysis.EvidenceIDs, want) {
			t.Fatalf("customer evidence missing %s: %+v", want, customerAnalysis.EvidenceIDs)
		}
	}
	if paContains(customerAnalysis.EvidenceIDs, "ev-r3") {
		t.Fatalf("customer evidence leaked competitor review: %+v", customerAnalysis.EvidenceIDs)
	}
	// Competitor cohort fallback uses competitor reviews only as explicit cohort.
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"pfallback", "Fallback Product", "unknown", `{}`, "provisional", "undecided",
		"2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
	mustExecProductsTest(t, db, `INSERT INTO product_competitors (
		product_id, listing_id, origin, status, confidence, created_at, confirmed_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`, "pfallback", "l2", "manual", "confirmed", nil,
		"2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
	fallback, err := svc.GetCustomerAnalysis(GetCustomerAnalysisInput{ProductID: "pfallback", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if fallback.EvidenceSource != "competitor_reviews" || fallback.Status != "partial" {
		t.Fatalf("fallback customer = %+v", fallback)
	}
	if !paContains(fallback.Warnings, "product.customerCompetitorCohort") {
		t.Fatalf("fallback warnings = %+v", fallback.Warnings)
	}
	if len(fallback.CountryDistribution) != 1 || fallback.CountryDistribution[0].Country != "DE" {
		t.Fatalf("fallback countries = %+v", fallback.CountryDistribution)
	}
	if len(fallback.EvidenceIDs) == 0 || fallback.EvidenceIDs[0] != "ev-r3" {
		t.Fatalf("fallback evidence = %+v", fallback.EvidenceIDs)
	}

	// Validation and apperr wrapping.
	_, err = svc.GetDemandAnalysis(GetDemandAnalysisInput{ProductID: "missing", MarketID: "US", Period: period})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.GetDemandAnalysis(GetDemandAnalysisInput{ProductID: "p1", MarketID: "ZZ", Period: period})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetDemandAnalysis(GetDemandAnalysisInput{ProductID: "p1", MarketID: "US"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetCompetitionAnalysis(GetCompetitionAnalysisInput{ProductID: "missing", MarketID: "US"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.GetCustomerAnalysis(GetCustomerAnalysisInput{ProductID: "missing", MarketID: "US"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
}

func paContains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestProductsServiceAnalysisEntryStrategy(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductAnalysisFixture(t, db)
	svc := NewProductsService(db)
	svc.now = func() string { return "2026-10-20T00:00:00.000Z" }

	result, err := svc.GetEntryStrategy(GetEntryStrategyInput{ProductID: "p1", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "available" || result.Strategy == nil {
		t.Fatalf("entry strategy = %+v", result)
	}
	if result.ProductID != "p1" || result.MarketID != "US" || result.Strategy.OpportunityID != "p1" {
		t.Fatalf("strategy identity = %+v / %+v", result, result.Strategy)
	}
	if result.Strategy.PricingStrategy.Currency != "USD" || result.Strategy.PricingStrategy.TargetPrice != 25 ||
		result.Strategy.PricingStrategy.MinimumPrice == nil || *result.Strategy.PricingStrategy.MinimumPrice != 25 ||
		result.Strategy.PricingStrategy.MaximumPrice == nil || *result.Strategy.PricingStrategy.MaximumPrice != 25 {
		t.Fatalf("pricing strategy = %+v", result.Strategy.PricingStrategy)
	}
	if !paContains(result.Strategy.PricingStrategy.EvidenceIDs, "ev-l2") {
		t.Fatalf("pricing evidence = %+v", result.Strategy.PricingStrategy.EvidenceIDs)
	}
	if len(result.Strategy.SourcingRecommendations) != 1 ||
		result.Strategy.SourcingRecommendations[0].SupplierID != "s1" ||
		result.Strategy.SourcingRecommendations[0].QuoteID != "q1" ||
		!paContains(result.Strategy.SourcingRecommendations[0].EvidenceIDs, "ev-quote") {
		t.Fatalf("sourcing recommendations = %+v", result.Strategy.SourcingRecommendations)
	}
	if !paContains(result.Missing, "marketing_plan") {
		t.Fatalf("missing = %+v", result.Missing)
	}
	if len(result.Strategy.ListingStrategy.Keywords) != 1 || result.Strategy.ListingStrategy.Keywords[0] != "Linen Tote" {
		t.Fatalf("listing keywords = %+v", result.Strategy.ListingStrategy.Keywords)
	}
	if len(result.Strategy.ActionPlan) == 0 || len(result.Strategy.Risks) == 0 {
		t.Fatalf("strategy action/risks = %+v", result.Strategy)
	}
	hasDataGap, hasCompetitionRisk := false, false
	for _, risk := range result.Strategy.Risks {
		if risk.Category == "data_gap" {
			hasDataGap = true
		}
		if risk.Category == "competition" {
			hasCompetitionRisk = true
		}
	}
	if !hasDataGap || !hasCompetitionRisk {
		t.Fatalf("risks = %+v", result.Strategy.Risks)
	}
	for _, want := range []string{"ev-l2", "ev-quote", "ev-r1", "ev-r2"} {
		if !paContains(result.EvidenceIDs, want) {
			t.Fatalf("entry strategy evidence missing %s: %+v", want, result.EvidenceIDs)
		}
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"productId":"p1"`, `"marketId":"US"`, `"pricingStrategy"`, `"sourcingRecommendations"`, `"listingStrategy"`, `"actionPlan"`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("entry strategy json missing %s: %s", key, raw)
		}
	}

	// Product without confirmed keywords yields no price distribution -> conditional.
	conditional, err := svc.GetEntryStrategy(GetEntryStrategyInput{ProductID: "p2", MarketID: "US"})
	if err != nil {
		t.Fatal(err)
	}
	if conditional.Status != "conditional" || conditional.Strategy != nil || !paContains(conditional.Missing, "price_distribution") {
		t.Fatalf("conditional entry strategy = %+v", conditional)
	}
	_, err = svc.GetEntryStrategy(GetEntryStrategyInput{ProductID: "missing", MarketID: "US"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
	_, err = svc.GetEntryStrategy(GetEntryStrategyInput{ProductID: "p1", MarketID: "ZZ"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestProductsServiceAnalysisReviewSummaryAndList(t *testing.T) {
	db := openProductsServiceTestDB(t)
	seedProductAnalysisFixture(t, db)
	mustExecProductsTest(t, db, `UPDATE product_listing_observations
		SET rating_distribution_json = ?
		WHERE id = 'o2'`,
		`[{"rating":5,"ratio":0.7,"count":100},{"rating":4,"ratio":0.3,"count":50}]`)
	svc := NewProductsService(db)

	summary, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Status != "ok" || summary.CollectedReviewCount != 2 {
		t.Fatalf("review summary = %+v", summary)
	}
	if summary.DeclaredReviewCount == nil || *summary.DeclaredReviewCount != 150 {
		t.Fatalf("declaredReviewCount = %v", summary.DeclaredReviewCount)
	}
	if summary.ReviewCoverage != 1 {
		t.Fatalf("reviewCoverage = %v", summary.ReviewCoverage)
	}
	if summary.DeclaredAverageRating == nil || *summary.DeclaredAverageRating != 4.5 {
		t.Fatalf("declaredAverageRating = %v", summary.DeclaredAverageRating)
	}
	if summary.AverageRating == nil || *summary.AverageRating != 4.5 {
		t.Fatalf("averageRating = %v", summary.AverageRating)
	}
	if len(summary.RatingDistribution) != 5 || summary.RatingDistribution[0].Rating != 5 ||
		summary.RatingDistribution[0].Count != 1 || summary.RatingDistribution[0].Ratio != 0.5 ||
		summary.RatingDistribution[1].Rating != 4 || summary.RatingDistribution[1].Count != 1 {
		t.Fatalf("rating distribution = %+v", summary.RatingDistribution)
	}
	if len(summary.DeclaredRatingDistribution) != 2 ||
		summary.DeclaredRatingDistribution[0].Rating != 5 ||
		summary.DeclaredRatingDistribution[0].Ratio == nil ||
		*summary.DeclaredRatingDistribution[0].Ratio != 0.7 ||
		summary.DeclaredRatingDistribution[0].Count == nil ||
		*summary.DeclaredRatingDistribution[0].Count != 100 ||
		summary.DeclaredRatingDistribution[1].Rating != 4 ||
		summary.DeclaredRatingDistribution[1].Ratio == nil ||
		*summary.DeclaredRatingDistribution[1].Ratio != 0.3 {
		t.Fatalf("declared rating distribution = %+v", summary.DeclaredRatingDistribution)
	}
	if len(summary.Themes) != 1 || summary.Themes[0].Name != "soft linen" ||
		summary.Themes[0].Sentiment != "positive" || summary.Themes[0].Count != 2 {
		t.Fatalf("themes = %+v", summary.Themes)
	}
	if len(summary.Aspects) != 1 || summary.Aspects[0].AspectID != "shipping" ||
		summary.Aspects[0].ReviewCount != 2 || summary.Aspects[0].PositiveScore != 50 ||
		summary.Aspects[0].NegativeScore != 50 || summary.Aspects[0].NetScore != 0 ||
		len(summary.Aspects[0].Quotes) != 2 {
		t.Fatalf("aspects = %+v", summary.Aspects)
	}
	if summary.Analysis.Status != "done" || summary.Analysis.Method != "rule" ||
		summary.Analysis.TotalReviews != 2 || summary.Analysis.LlmStatus != "not_needed" {
		t.Fatalf("analysis state = %+v", summary.Analysis)
	}
	for _, want := range []string{"ev-r1", "ev-r2"} {
		if !paContains(summary.EvidenceIDs, want) {
			t.Fatalf("review summary evidence missing %s: %+v", want, summary.EvidenceIDs)
		}
	}
	rawSummary, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"collectedReviewCount"`, `"ratingDistribution"`, `"declaredRatingDistribution"`, `"declaredAverageRating"`, `"evidenceIds"`} {
		if !strings.Contains(string(rawSummary), key) {
			t.Fatalf("review summary json missing %s: %s", key, rawSummary)
		}
	}

	// Listing-scoped summary validates listing ownership.
	scoped, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "p1", ListingID: "l1"})
	if err != nil {
		t.Fatal(err)
	}
	if scoped.CollectedReviewCount != 2 {
		t.Fatalf("scoped summary = %+v", scoped)
	}
	_, err = svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "p1", ListingID: "l2"})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)

	// Declared rating only (no review rows) is partial, not fabricated.
	declaredNow := "2026-10-01T00:00:00.000Z"
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"pdecl", "Declared Product", "unknown", `{}`, "confirmed", "watch", declaredNow, declaredNow)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"ldecl", "pdecl", "etsy", "decl-1", "https://e.test/ldecl", "Declared Listing", `[]`, `{}`, declaredNow, declaredNow)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (
		id, listing_id, observed_at, review_count, rating, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"odecl", "ldecl", declaredNow, 40, 4.0, "fixture", "obs-decl", declaredNow)
	declaredOnly, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "pdecl"})
	if err != nil {
		t.Fatal(err)
	}
	if declaredOnly.Status != "partial" || declaredOnly.CollectedReviewCount != 0 ||
		declaredOnly.AverageRating != nil || declaredOnly.DeclaredReviewCount == nil ||
		*declaredOnly.DeclaredReviewCount != 40 || declaredOnly.DeclaredAverageRating == nil ||
		*declaredOnly.DeclaredAverageRating != 4 {
		t.Fatalf("declared-only summary = %+v", declaredOnly)
	}
	if !paContains(declaredOnly.Warnings, "product.reviewsMissing") || len(declaredOnly.Aspects) != 0 {
		t.Fatalf("declared-only warnings/aspects = %+v", declaredOnly)
	}
	if declaredOnly.Analysis.Status != "idle" || declaredOnly.Analysis.Method != "rule" {
		t.Fatalf("declared-only analysis = %+v", declaredOnly.Analysis)
	}
	// A declared histogram alone is still a usable signal, without fabricating ratings/counts.
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"pdist", "Distribution Product", "unknown", `{}`, "confirmed", "watch", declaredNow, declaredNow)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"ldist", "pdist", "etsy", "dist-1", "https://e.test/ldist", "Distribution Listing", `[]`, `{}`, declaredNow, declaredNow)
	mustExecProductsTest(t, db, `INSERT INTO product_listing_observations (
		id, listing_id, observed_at, rating_distribution_json, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"odist", "ldist", declaredNow, `[{"rating":5,"ratio":0.9},{"rating":1,"ratio":0.1}]`, "fixture", "obs-dist", declaredNow)
	distOnly, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "pdist"})
	if err != nil {
		t.Fatal(err)
	}
	if distOnly.Status != "partial" || distOnly.DeclaredAverageRating != nil ||
		distOnly.DeclaredReviewCount != nil || len(distOnly.DeclaredRatingDistribution) != 2 ||
		distOnly.DeclaredRatingDistribution[0].Rating != 5 ||
		distOnly.DeclaredRatingDistribution[0].Ratio == nil ||
		*distOnly.DeclaredRatingDistribution[0].Ratio != 0.9 {
		t.Fatalf("distribution-only summary = %+v", distOnly)
	}
	// Empty product stays insufficient_data with zeroed distribution.
	empty, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "p3"})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Status != "insufficient_data" || len(empty.RatingDistribution) != 5 ||
		empty.RatingDistribution[0].Count != 0 || !paContains(empty.Warnings, "product.reviewsMissing") {
		t.Fatalf("empty summary = %+v", empty)
	}

	// Review list page with listing context and pagination validation.
	page, err := svc.GetReviews(GetReviewsInput{ProductID: "p1", Limit: 1, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 2 || len(page.Items) != 1 {
		t.Fatalf("reviews page = %+v", page)
	}
	item := page.Items[0]
	if item.ID != "r1" || item.ListingID != "l1" || item.PlatformID != "etsy" ||
		item.ListingTitle != "Linen tote bag" || item.ListingURL != "https://e.test/l1" ||
		item.Content != "Soft linen tote bag" || item.CreatedAt == "" {
		t.Fatalf("review item = %+v", item)
	}
	secondPage, err := svc.GetReviews(GetReviewsInput{ProductID: "p1", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if secondPage.Total != 2 || len(secondPage.Items) != 1 || secondPage.Items[0].ID != "r2" {
		t.Fatalf("second reviews page = %+v", secondPage)
	}
	emptyPage, err := svc.GetReviews(GetReviewsInput{ProductID: "p3"})
	if err != nil {
		t.Fatal(err)
	}
	if emptyPage.Total != 0 || len(emptyPage.Items) != 0 {
		t.Fatalf("empty reviews page = %+v", emptyPage)
	}
	_, err = svc.GetReviews(GetReviewsInput{ProductID: "p1", Limit: 101})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetReviews(GetReviewsInput{ProductID: "p1", Offset: -1})
	requireProductsAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetReviews(GetReviewsInput{ProductID: "missing"})
	requireProductsAppErrCode(t, err, apperr.CodeNotFound)
}

func TestProductsServiceAnalysisReviewUngroundedWarning(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-10-01T00:00:00.000Z"
	mustExecProductsTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES (?, ?, ?, 1, ?)`, "etsy", "etsy", "Etsy", now)
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		"p1", "Test Product", "unknown", `{}`, "provisional", "undecided", now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		"l1", "p1", "etsy", "e1", "https://e.test/l1", "Test Listing", `[]`, `{}`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, created_at, collected_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"r1", "l1", "ext1", 5.0, "Soft linen", now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, created_at, collected_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		"r2", "l1", "ext2", 4.0, "No evidence", now, now)
	mustExecProductsTest(t, db, `INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json, evidence_key, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, "ev-r1", "marketplace", "l1", now, `{}`, "ev-r1", now)
	mustExecProductsTest(t, db, `INSERT INTO review_evidence (review_id, evidence_id, field_path, created_at)
		VALUES (?, ?, ?, ?)`, "r1", "ev-r1", "content", now)
	svc := NewProductsService(db)
	summary, err := svc.GetReviewSummary(GetReviewSummaryInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Status != "partial" || summary.CollectedReviewCount != 2 ||
		!paContains(summary.Warnings, "product.reviewsWithoutEvidence") {
		t.Fatalf("ungrounded summary = %+v", summary)
	}
	if summary.AverageRating == nil || *summary.AverageRating != 4.5 {
		t.Fatalf("averageRating = %v", summary.AverageRating)
	}
	if len(summary.EvidenceIDs) != 1 || summary.EvidenceIDs[0] != "ev-r1" {
		t.Fatalf("evidenceIds = %+v", summary.EvidenceIDs)
	}
	if len(summary.Themes) != 0 {
		t.Fatalf("themes should stay empty for single grounded review: %+v", summary.Themes)
	}
}
