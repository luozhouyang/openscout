package data

import (
	"encoding/json"
	"math"
	"slices"
	"strings"
	"testing"
)

func TestRunPipelineEndToEndFixture(t *testing.T) {
	fixture := `{
		"chunkId": "chunk-1",
		"sourceId": "etsy",
		"collectedAt": "2026-12-07T00:00:00.000Z",
		"items": [
			{
				"platform": "etsy",
				"externalId": "p1",
				"title": "Botanical Wall Art Print",
				"url": "https://www.etsy.com/listing/p1?utm_source=newsletter",
				"price": 24,
				"currency": "usd",
				"rating": 4.8,
				"reviewCount": 42,
				"images": ["https://img.example.com/a.jpg"],
				"attributes": {"tags": ["botanical", "poster"]},
				"source": {
					"sourceUrl": "https://www.etsy.com/listing/p1",
					"collectedAt": "2026-12-07T00:00:00.000Z",
					"extractionMethod": "dom"
				}
			},
			{
				"platform": "etsy",
				"externalId": "p1",
				"title": "Different title is ignored on merge",
				"url": "https://www.etsy.com/listing/p1",
				"images": ["https://img.example.com/b.jpg"]
			}
		],
		"reviews": [
			{
				"listingExternalId": "p1",
				"externalId": "review-1",
				"rating": 5,
				"content": "Beautiful print",
				"createdAt": "2026-12-06T00:00:00.000Z"
			},
			{
				"listingExternalId": "p1",
				"externalId": "review-1",
				"rating": 5,
				"content": "Duplicate review",
				"createdAt": "2026-12-06T00:00:00.000Z"
			},
			{
				"listingExternalId": "p1",
				"externalId": "review-bad",
				"rating": 6,
				"content": "Invalid rating",
				"createdAt": "2026-12-06T00:00:00.000Z"
			},
			{
				"listingExternalId": "missing",
				"externalId": "review-missing",
				"rating": 4,
				"content": "Orphan",
				"createdAt": "2026-12-06T00:00:00.000Z"
			}
		],
		"sellers": [
			{"platform": "etsy", "externalId": "shop-1", "listingCount": 10},
			{"platform": "etsy", "externalId": "shop-1", "listingCount": 11},
			{"platform": "etsy", "externalId": "broken", "listingCount": -1}
		]
	}`
	var raw PipelineRawInput
	if err := json.Unmarshal([]byte(fixture), &raw); err != nil {
		t.Fatal(err)
	}

	result := RunPipeline(raw, PipelineOptions{})
	if result.Skipped {
		t.Fatal("unexpected skipped result")
	}
	if result.ChunkID != "chunk-1" {
		t.Fatalf("chunkId = %q", result.ChunkID)
	}
	if len(result.Listings) != 1 {
		t.Fatalf("listings = %d, want 1", len(result.Listings))
	}
	listing := result.Listings[0]
	if listing.Title != "Botanical Wall Art Print" {
		t.Errorf("title = %q", listing.Title)
	}
	if listing.URL != "https://www.etsy.com/listing/p1" {
		t.Errorf("url = %q", listing.URL)
	}
	if listing.Price == nil || *listing.Price != (ListingPrice{24, "USD"}) {
		t.Errorf("price = %+v", listing.Price)
	}
	if len(listing.Images) != 2 || listing.Images[1] != "https://img.example.com/b.jpg" {
		t.Errorf("images = %#v", listing.Images)
	}
	if result.Counts.Listings != 1 || result.Counts.Sellers != 1 || result.Counts.Observations != 1 || result.Counts.Reviews != 1 || result.Counts.Matches != 0 {
		t.Errorf("counts = %+v", result.Counts)
	}
	if result.Counts.Evidence != len(result.Evidence) || len(result.Evidence) == 0 {
		t.Errorf("evidence count %d vs len %d", result.Counts.Evidence, len(result.Evidence))
	}

	if len(result.Reviews) != 1 {
		t.Fatalf("reviews = %d, want 1", len(result.Reviews))
	}
	review := result.Reviews[0]
	if review.ExternalID != "review-1" || review.Content != "Beautiful print" || review.Rating != 5 {
		t.Errorf("review = %+v", review)
	}
	if review.ListingID != ListingRecordID(listing) || !strings.HasPrefix(review.ID, "review-") {
		t.Errorf("review ids = %+v", review)
	}

	if len(result.Quality) != 1 {
		t.Fatalf("quality = %d", len(result.Quality))
	}
	quality := result.Quality[0]
	if quality.Platform != "etsy" || quality.ExternalID != "p1" {
		t.Errorf("quality identity = %+v", quality)
	}
	if quality.Quality.Completeness != 1 {
		t.Errorf("completeness = %v", quality.Quality.Completeness)
	}
	if !(quality.Quality.Confidence < 1) || !slices.Contains(quality.Quality.Warnings, "sales estimate unavailable") {
		t.Errorf("quality = %+v", quality.Quality)
	}

	if len(result.Observations) != 1 {
		t.Fatalf("observations = %d", len(result.Observations))
	}
	obs := result.Observations[0]
	if obs.ListingID != ListingRecordID(listing) || obs.Price == nil || *obs.Price != 24 || obs.Currency != "USD" {
		t.Errorf("observation = %+v", obs)
	}
	if obs.Rating == nil || *obs.Rating != 4.8 || obs.ReviewCount == nil || *obs.ReviewCount != 42 {
		t.Errorf("observation metrics = %+v", obs)
	}
	if obs.ObservedAt != "2026-12-07T00:00:00.000Z" || obs.SourceID != "etsy" {
		t.Errorf("observation provenance = %+v", obs)
	}

	var priceEvidence *Evidence
	for i := range result.Evidence {
		entry := &result.Evidence[i]
		if entry.FieldPath == "price" {
			priceEvidence = entry
		}
		if _, exists := entry.Metadata["rankKind"]; exists {
			t.Errorf("unexpected rankKind metadata on %s", entry.FieldPath)
		}
	}
	if priceEvidence == nil {
		t.Fatal("missing price evidence")
	}
	if priceEvidence.RawValue != "24" || priceEvidence.NormalizedValue != "24 USD" {
		t.Errorf("price evidence = %+v", priceEvidence)
	}
	if priceEvidence.SourceURL != "https://www.etsy.com/listing/p1" || priceEvidence.SourceID != "etsy" || priceEvidence.SourceType != "marketplace" {
		t.Errorf("price evidence provenance = %+v", priceEvidence)
	}
	if !slices.Contains(obs.EvidenceIDs, priceEvidence.ID) || !strings.HasPrefix(priceEvidence.ID, "evidence-") {
		t.Errorf("observation evidence links = %v, price evidence id = %q", obs.EvidenceIDs, priceEvidence.ID)
	}

	for _, want := range []string{
		"review skipped: invalid rating (review-bad)",
		"review skipped: listing not found (missing)",
		"seller detail skipped: invalid listingCount (etsy:broken)",
	} {
		if !slices.Contains(result.Warnings, want) {
			t.Errorf("warnings %v missing %q", result.Warnings, want)
		}
	}
}

func TestRunPipelineSynthesizesDistinctIdsRerunsAndStableEvidence(t *testing.T) {
	raw := PipelineRawInput{
		SourceID: "etsy",
		Items: []AdapterListing{
			{
				Platform:    "etsy",
				ExternalID:  "  ",
				Title:       "  Botanical   Wall Art ",
				URL:         "https://www.etsy.com/listing/p1?utm_source=x",
				Price:       StringPrice("Free shipping"),
				Currency:    "usd",
				Rating:      floatPtr(4.8),
				ReviewCount: intPtr(42),
				Images:      []string{"https://img.example.com/a.jpg"},
				Attributes:  map[string]any{"tags": []string{"botanical", "poster"}},
				Source: &AdapterSource{
					SourceURL:        "https://www.etsy.com/listing/p1",
					CollectedAt:      "2026-12-07T00:00:00.000Z",
					ExtractionMethod: "dom",
				},
			},
			{
				Platform:   "etsy",
				ExternalID: "",
				Title:      "Geometric Wall Art",
				URL:        "https://www.etsy.com/listing/other",
				Price:      NumberPrice(24),
				Currency:   "usd",
				Source: &AdapterSource{
					SourceURL:   "https://www.etsy.com/listing/other",
					CollectedAt: "2026-12-07T00:00:00.000Z",
				},
			},
		},
	}
	options := PipelineOptions{Now: "2026-12-07T00:00:00.000Z"}
	result := RunPipeline(raw, options)
	if len(result.Listings) != 2 {
		t.Fatalf("listings = %d, want 2", len(result.Listings))
	}
	extIDs := make(map[string]bool)
	for _, listing := range result.Listings {
		if !strings.HasPrefix(listing.ExternalID, "synth-") {
			t.Errorf("externalId = %q, want synth-*", listing.ExternalID)
		}
		if extIDs[listing.ExternalID] {
			t.Errorf("duplicate external id %q", listing.ExternalID)
		}
		extIDs[listing.ExternalID] = true
	}
	if result.Counts.Observations != 2 {
		t.Fatalf("observations = %d, want 2", result.Counts.Observations)
	}
	if result.Observations[0].ID == result.Observations[1].ID {
		t.Fatalf("observation ids collided: %q", result.Observations[0].ID)
	}
	if result.Observations[0].Price != nil {
		t.Errorf("Free shipping produced price %v", *result.Observations[0].Price)
	}
	if math.Abs(result.Quality[0].Quality.Completeness-2.0/3.0) > 1e-9 {
		t.Errorf("missing-price completeness = %v, want 2/3", result.Quality[0].Quality.Completeness)
	}

	// Raw evidence follows the synthesized identity and preserves raw title text.
	firstExternalID := result.Listings[0].ExternalID
	var rawTitle *Evidence
	for i := range result.Evidence {
		entry := &result.Evidence[i]
		if entry.FieldPath == "title" && entry.Metadata["externalId"] == firstExternalID {
			rawTitle = entry
		}
	}
	if rawTitle == nil || rawTitle.RawValue != "  Botanical   Wall Art " {
		t.Fatalf("raw title evidence = %+v", rawTitle)
	}

	// Replaying the same chunk is deterministic for ids.
	second := RunPipeline(raw, options)
	firstEvidenceIDs := make([]string, len(result.Evidence))
	for i, entry := range result.Evidence {
		firstEvidenceIDs[i] = entry.ID
	}
	secondEvidenceIDs := make([]string, len(second.Evidence))
	for i, entry := range second.Evidence {
		secondEvidenceIDs[i] = entry.ID
	}
	if !slices.Equal(firstEvidenceIDs, secondEvidenceIDs) {
		t.Fatalf("evidence ids differ across runs")
	}
	if second.Listings[0].ExternalID != result.Listings[0].ExternalID {
		t.Fatalf("synthetic ids differ across runs")
	}
}

func TestRunPipelineRatingOnlyObservationAndRankMetadata(t *testing.T) {
	ratingOnly := PipelineRawInput{
		ChunkID:  "chunk-rating-only",
		SourceID: "etsy",
		Items: []AdapterListing{{
			Platform:   "etsy",
			ExternalID: "rating-only",
			Title:      "Rated listing without price",
			URL:        "https://www.etsy.com/listing/rating-only",
			Rating:     floatPtr(4.6),
			Source: &AdapterSource{
				SourceURL:        "https://www.etsy.com/listing/rating-only",
				CollectedAt:      "2026-12-07T00:00:00.000Z",
				ExtractionMethod: "dom",
			},
		}},
	}
	result := RunPipeline(ratingOnly, PipelineOptions{SourceType: "marketplace"})
	if result.Counts.Observations != 1 || len(result.Observations) != 1 {
		t.Fatalf("observations = %+v", result.Observations)
	}
	obs := result.Observations[0]
	if obs.Price != nil || obs.Currency != "" {
		t.Errorf("missing price must stay nil: %+v", obs)
	}
	if obs.Rating == nil || *obs.Rating != 4.6 {
		t.Errorf("rating = %v", obs.Rating)
	}
	var ratingEvidenceID string
	for _, entry := range result.Evidence {
		if entry.FieldPath == "rating" {
			ratingEvidenceID = entry.ID
		}
		if _, exists := entry.Metadata["rankKind"]; exists {
			t.Errorf("unexpected rankKind metadata")
		}
	}
	if ratingEvidenceID == "" || !slices.Contains(obs.EvidenceIDs, ratingEvidenceID) {
		t.Errorf("rating-only evidence links = %v, want %q", obs.EvidenceIDs, ratingEvidenceID)
	}

	ranked := PipelineRawInput{
		SourceID: "etsy",
		Items: []AdapterListing{{
			Platform:         "etsy",
			ExternalID:       "search-ranked",
			Title:            "Ranked search listing",
			URL:              "https://www.etsy.com/listing/search-ranked",
			Price:            NumberPrice(24),
			Currency:         "usd",
			SearchPosition:   intPtr(2),
			SearchResultType: "organic",
			RankKind:         "search_position",
			Source: &AdapterSource{
				SourceURL:   "https://www.etsy.com/listing/search-ranked",
				CollectedAt: "2026-12-07T00:00:00.000Z",
			},
		}},
	}
	rankedResult := RunPipeline(ranked, PipelineOptions{})
	if len(rankedResult.Observations) != 1 || rankedResult.Observations[0].Rank == nil || *rankedResult.Observations[0].Rank != 2 {
		t.Fatalf("ranked observation = %+v", rankedResult.Observations)
	}
	if rankedResult.Evidence[0].Metadata["rankKind"] != "search_position" {
		t.Errorf("rankKind metadata = %+v", rankedResult.Evidence[0].Metadata)
	}
	for _, entry := range rankedResult.Evidence {
		if entry.Metadata["rankKind"] != "search_position" {
			t.Errorf("evidence %s missing rankKind metadata", entry.FieldPath)
		}
	}
}

func TestRunPipelineSellerOnlyAndDefaultChunkID(t *testing.T) {
	sellerOnly := PipelineRawInput{
		Sellers: []SellerDetail{
			{ID: "etsy:seller:FernAndInkStudio", Platform: "etsy", ExternalID: "FernAndInkStudio", ListingCount: intPtr(128)},
			{Platform: "etsy", ExternalID: "FernAndInkStudio", ListingCount: intPtr(129)},
		},
	}
	result := RunPipeline(sellerOnly, PipelineOptions{})
	if result.Counts.Listings != 0 || result.Counts.Sellers != 1 || len(result.Warnings) != 0 {
		t.Fatalf("seller-only result counts=%+v warnings=%v", result.Counts, result.Warnings)
	}
	if result.ChunkID == "" {
		t.Fatal("expected derived chunk id")
	}
	malformed := PipelineRawInput{
		Sellers: []SellerDetail{
			{Platform: "etsy", ExternalID: "BrokenShop", ListingCount: intPtr(-1)},
			{Platform: "etsy", ExternalID: "", Name: "No id"},
		},
	}
	bad := RunPipeline(malformed, PipelineOptions{})
	if bad.Counts.Sellers != 0 || bad.Counts.Listings != 0 {
		t.Fatalf("malformed counts = %+v", bad.Counts)
	}
	for _, want := range []string{
		"seller detail skipped: invalid listingCount (etsy:BrokenShop)",
		"seller detail skipped: missing externalId (etsy:unknown)",
	} {
		if !slices.Contains(bad.Warnings, want) {
			t.Errorf("warnings %v missing %q", bad.Warnings, want)
		}
	}
}

func TestRunPipelineJSONShapeOmitsMissingMetrics(t *testing.T) {
	result := RunPipeline(PipelineRawInput{
		Items: []AdapterListing{{
			Platform:   "etsy",
			ExternalID: "no-metrics",
			Title:      "No metrics",
			URL:        "https://www.etsy.com/listing/no-metrics",
		}},
	}, PipelineOptions{Now: "2026-12-07T00:00:00.000Z"})
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"chunkId", "skipped", "listings", "reviews", "evidence", "observations", "quality", "matches", "warnings", "counts"} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("result JSON missing %q", key)
		}
	}
	listingJSON, _ := json.Marshal(result.Listings[0])
	if strings.Contains(string(listingJSON), `"price"`) {
		t.Errorf("missing price was materialized: %s", listingJSON)
	}
	observationJSON, _ := json.Marshal(result.Observations[0])
	for _, field := range []string{`"price"`, `"rating"`, `"reviewCount"`, `"rank"`} {
		if strings.Contains(string(observationJSON), field) {
			t.Errorf("missing metric %s was materialized: %s", field, observationJSON)
		}
	}
}
