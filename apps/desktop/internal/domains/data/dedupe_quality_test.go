package data

import (
	"encoding/json"
	"math"
	"slices"
	"testing"
)

func TestListingContentHashCanonicalFieldOrder(t *testing.T) {
	listing := NormalizedListing{
		Platform:   "etsy",
		ExternalID: "p1",
		Title:      "  Botanical Wall Art ",
		URL:        "https://example.com/p",
		Seller:     &ListingSellerRef{ExternalID: "shop-1"},
	}
	got := ListingContentHash(listing)
	want := StableHash("etsy\u0001botanical wall art\u0001https://example.com/p\u0001shop-1")
	if got != want {
		t.Fatalf("ListingContentHash = %q, want %q", got, want)
	}
}

func TestDeduplicateListingsMergesConservatively(t *testing.T) {
	first := normalizedFixture("p1", "First title", []string{"https://img.example.com/a.jpg"})
	first.Attributes = map[string]any{"material": "paper"}
	second := normalizedFixture("p1", "Different title", []string{"https://img.example.com/b.jpg"})
	second.Description = "Second description"
	second.Price = &ListingPrice{Amount: 10, Currency: "USD"}
	second.Attributes = map[string]any{"material": "metal", "color": "green"}

	result := DeduplicateListings([]NormalizedListing{first, second})
	if len(result) != 1 {
		t.Fatalf("len = %d, want 1", len(result))
	}
	got := result[0]
	if got.Title != "First title" {
		t.Errorf("title = %q", got.Title)
	}
	if got.Description != "Second description" {
		t.Errorf("description gap not filled: %q", got.Description)
	}
	if got.Price == nil || *got.Price != (ListingPrice{10, "USD"}) {
		t.Errorf("price gap not filled: %+v", got.Price)
	}
	if len(got.Images) != 2 || got.Images[0] != "https://img.example.com/a.jpg" || got.Images[1] != "https://img.example.com/b.jpg" {
		t.Errorf("images = %#v", got.Images)
	}
	if got.Attributes["material"] != "paper" || got.Attributes["color"] != "green" {
		t.Errorf("attributes = %#v", got.Attributes)
	}
	// The base input must not be mutated by merging.
	if len(first.Images) != 1 || len(first.Attributes) != 1 {
		t.Errorf("base mutated: %#v %#v", first.Images, first.Attributes)
	}
}

func TestDeduplicateListingsSynthesizedAndBlankIds(t *testing.T) {
	raw := AdapterListing{
		Platform:   "etsy",
		ExternalID: " ",
		Title:      "Botanical Wall Art",
		URL:        "https://www.etsy.com/listing/p1",
	}
	a := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	b := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	if got := DeduplicateListings([]NormalizedListing{a, b}); len(got) != 1 {
		t.Fatalf("synthesized dedupe len = %d", len(got))
	}
}

func TestDeduplicateReviews(t *testing.T) {
	reviews := []ReviewLike{
		{ListingID: "l1", ExternalID: "r1", Rating: floatPtr(5), Content: "Great"},
		{ListingID: "l1", ExternalID: " r1 ", Rating: floatPtr(1), Content: "Dupe id"},
		{ListingID: "l1", Rating: nil, Content: "No ext"},
		{ListingID: "l1", Content: "  NO EXT "},
		{ListingID: "l2", Content: "No ext"},
	}
	got := DeduplicateReviews(reviews)
	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %#v", len(got), got)
	}
	if got[0].Content != "Great" || got[1].Content != "No ext" || got[2].ListingID != "l2" {
		t.Fatalf("unexpected order/content: %#v", got)
	}
	rating := 0.0
	if ReviewContentHash(ReviewLike{ListingID: "l1", Rating: &rating}) == ReviewContentHash(ReviewLike{ListingID: "l1"}) {
		t.Fatal("explicit zero rating must hash differently from missing rating")
	}
}

func TestAssessQuality(t *testing.T) {
	t.Run("complete listing data does not imply reliable sales", func(t *testing.T) {
		quality := AssessQuality(QualityAssessmentInput{
			RequiredFields: []string{"title", "price", "url"},
			PresentFields:  []string{"title", "price", "url", "rating", "reviewCount"},
			FieldConfidences: map[string]float64{
				"title": 1, "price": 1, "url": 1, "rating": 0.8, "reviewCount": 0.8,
			},
		})
		if quality.Completeness != 1 {
			t.Fatalf("completeness = %v", quality.Completeness)
		}
		if !(quality.Confidence < 1) {
			t.Fatalf("confidence = %v, want < 1", quality.Confidence)
		}
		if !slices.Contains(quality.Warnings, "sales estimate unavailable") {
			t.Fatalf("warnings = %v", quality.Warnings)
		}
	})

	t.Run("missing required stale data", func(t *testing.T) {
		quality := AssessQuality(QualityAssessmentInput{
			RequiredFields:          []string{"title", "price", "url"},
			PresentFields:           []string{"title", "url"},
			FieldConfidences:        map[string]float64{"title": 1, "url": 1},
			SalesEstimateConfidence: floatPtr(0.6),
			LastUpdatedAt:           stringPtr("2026-06-01T00:00:00.000Z"),
			Now:                     stringPtr("2026-12-07T00:00:00.000Z"),
			SourceType:              "marketplace",
		})
		if math.Abs(quality.Completeness-2.0/3.0) > 1e-9 {
			t.Fatalf("completeness = %v", quality.Completeness)
		}
		if !(quality.Freshness < 0.1) {
			t.Fatalf("freshness = %v", quality.Freshness)
		}
		if quality.SourceReliability != 0.9 {
			t.Fatalf("sourceReliability = %v", quality.SourceReliability)
		}
		for _, want := range []string{"missing required field: price", "data older than 90 days"} {
			if !slices.Contains(quality.Warnings, want) {
				t.Errorf("warnings %v missing %q", quality.Warnings, want)
			}
		}
	})

	t.Run("source reliability map", func(t *testing.T) {
		cases := map[string]float64{
			"official": 1, "marketplace": 0.9, "third_party": 0.7,
			"estimated": 0.5, "inferred": 0.35, "user_provided": 0.8,
		}
		for source, want := range cases {
			quality := AssessQuality(QualityAssessmentInput{
				RequiredFields:          []string{"title"},
				PresentFields:           []string{"title"},
				FieldConfidences:        map[string]float64{"title": 1},
				SalesEstimateConfidence: floatPtr(1),
				SourceType:              source,
			})
			if quality.SourceReliability != want {
				t.Errorf("source %q reliability = %v, want %v", source, quality.SourceReliability, want)
			}
		}
	})

	t.Run("clamps freshness inclusive", func(t *testing.T) {
		quality := AssessQuality(QualityAssessmentInput{
			LastUpdatedAt:           stringPtr("2026-12-07T00:00:00.000Z"),
			Now:                     stringPtr("2026-12-07T00:00:00.000Z"),
			SalesEstimateConfidence: floatPtr(1),
		})
		if quality.Freshness != 1 || quality.Completeness != 1 {
			t.Fatalf("quality = %+v", quality)
		}
	})

	t.Run("never high confidence for empty or blank records", func(t *testing.T) {
		empty := AssessQuality(QualityAssessmentInput{
			SalesEstimateConfidence: floatPtr(1),
		})
		if empty.Confidence != 0 {
			t.Fatalf("empty confidence = %v", empty.Confidence)
		}
		blank := AssessQuality(QualityAssessmentInput{
			RequiredFields:          []string{"title"},
			PresentFields:           []string{"title"},
			BlankFields:             []string{"title"},
			FieldConfidences:        map[string]float64{"title": 1},
			SalesEstimateConfidence: floatPtr(1),
		})
		if blank.Completeness != 0 || blank.Confidence != 0 {
			t.Fatalf("blank quality = %+v", blank)
		}
		if !slices.Contains(blank.Warnings, "blank required field: title") {
			t.Fatalf("blank warnings = %v", blank.Warnings)
		}
		partial := AssessQuality(QualityAssessmentInput{
			RequiredFields:          []string{"title", "price"},
			PresentFields:           []string{"title"},
			FieldConfidences:        map[string]float64{"title": 1},
			SalesEstimateConfidence: floatPtr(1),
		})
		if partial.Completeness != 0.5 || partial.Confidence > 0.5 {
			t.Fatalf("partial quality = %+v", partial)
		}
	})

	t.Run("missing timestamp is not perfectly fresh", func(t *testing.T) {
		quality := AssessQuality(QualityAssessmentInput{
			RequiredFields:          []string{"title"},
			PresentFields:           []string{"title"},
			FieldConfidences:        map[string]float64{"title": 1},
			SalesEstimateConfidence: floatPtr(1),
		})
		if quality.Freshness >= 1 {
			t.Fatalf("freshness = %v", quality.Freshness)
		}
		if !slices.Contains(quality.Warnings, "freshness unknown") {
			t.Fatalf("warnings = %v", quality.Warnings)
		}
	})

	t.Run("invalid timestamp and low-confidence sales warnings", func(t *testing.T) {
		quality := AssessQuality(QualityAssessmentInput{
			RequiredFields:          []string{"title"},
			PresentFields:           []string{"title"},
			LastUpdatedAt:           stringPtr("not-a-date"),
			SalesEstimateConfidence: floatPtr(0.4),
		})
		if quality.Freshness != 0 {
			t.Fatalf("freshness = %v", quality.Freshness)
		}
		if !slices.Contains(quality.Warnings, "invalid freshness timestamp") ||
			!slices.Contains(quality.Warnings, "low-confidence sales estimate") {
			t.Fatalf("warnings = %v", quality.Warnings)
		}
	})
}

func TestDataQualityAndQualityInputJSON(t *testing.T) {
	var input QualityAssessmentInput
	raw := `{"requiredFields":["title"],"presentFields":["title"],"fieldConfidences":{"title":1},"salesEstimateConfidence":1,"lastUpdatedAt":"2026-12-07T00:00:00.000Z","now":"2026-12-07T00:00:00.000Z"}`
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		t.Fatal(err)
	}
	quality := AssessQuality(input)
	encoded, err := json.Marshal(quality)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"completeness", "freshness", "sourceReliability", "confidence", "warnings"} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("quality JSON missing %q: %s", key, encoded)
		}
	}
}

func normalizedFixture(externalID, title string, images []string) NormalizedListing {
	return NormalizedListing{
		Platform:   "etsy",
		ExternalID: externalID,
		Title:      title,
		URL:        "https://www.etsy.com/listing/" + externalID,
		Images:     images,
		Attributes: map[string]any{},
		Source: ListingSource{
			SourceURL:        "https://www.etsy.com/listing/" + externalID,
			CollectedAt:      "2026-12-07T00:00:00.000Z",
			ExtractionMethod: "adapter",
		},
	}
}

func stringPtr(v string) *string { return &v }
