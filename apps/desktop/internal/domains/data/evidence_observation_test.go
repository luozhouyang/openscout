package data

import (
	"math"
	"slices"
	"strings"
	"testing"
)

func TestGenerateEvidenceAuthStateAndRankKindMetadata(t *testing.T) {
	raw := AdapterListing{
		Platform:   "etsy",
		ExternalID: "p1",
		Title:      "Botanical Wall Art Print",
		URL:        "https://www.etsy.com/listing/p1",
		Price:      NumberPrice(24),
		Currency:   "USD",
		Source: &AdapterSource{
			SourceURL:        "https://www.etsy.com/listing/p1",
			CollectedAt:      "2026-12-07T00:00:00.000Z",
			ExtractionMethod: "dom",
			AuthState:        "authenticated",
		},
	}
	listing := NormalizeListing(raw, NormalizeOptions{})
	evidence := GenerateEvidence(EvidenceGenerationInput{
		Listing:  listing,
		Raw:      &raw,
		Metadata: map[string]any{"origin": "fixture", "rankKind": "search_position"},
	})
	if len(evidence) == 0 {
		t.Fatal("no evidence generated")
	}
	for _, entry := range evidence {
		if entry.Metadata["authState"] != "authenticated" || entry.Metadata["origin"] != "fixture" || entry.Metadata["rankKind"] != "search_position" {
			t.Errorf("metadata = %+v", entry.Metadata)
		}
	}
	foundPrice := false
	for _, entry := range evidence {
		if entry.FieldPath == "price" {
			foundPrice = true
			if entry.RawValue != "24" || entry.NormalizedValue != "24 USD" || !strings.Contains(entry.Methodology, "price") {
				t.Errorf("price evidence = %+v", entry)
			}
			if entry.SourceURL != "https://www.etsy.com/listing/p1" || entry.Confidence != 0.8 {
				t.Errorf("price provenance = %+v", entry)
			}
		}
	}
	if !foundPrice {
		t.Fatal("missing price evidence")
	}
}

func TestGenerateEvidenceOmitsAuthStateAndHandlesRawFallback(t *testing.T) {
	listing := NormalizeListing(AdapterListing{
		Platform:   "etsy",
		ExternalID: "p1",
		Title:      "Wall art",
		URL:        "https://www.etsy.com/listing/p1",
		Price:      ObjectPrice(12, "USD"),
	}, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	evidence := GenerateEvidence(EvidenceGenerationInput{Listing: listing})
	if len(evidence) == 0 {
		t.Fatal("no evidence generated")
	}
	for _, entry := range evidence {
		if _, ok := entry.Metadata["authState"]; ok {
			t.Errorf("unexpected authState metadata on %s", entry.FieldPath)
		}
		if _, ok := entry.Metadata["rankKind"]; ok {
			t.Errorf("unexpected rankKind metadata on %s", entry.FieldPath)
		}
	}
	var price *Evidence
	for i := range evidence {
		if evidence[i].FieldPath == "price" {
			price = &evidence[i]
		}
	}
	if price == nil {
		t.Fatal("missing price evidence")
	}
	// With no raw adapter payload, rawValue falls back to the normalized value.
	if price.RawValue != "12 USD" || price.NormalizedValue != "12 USD" {
		t.Errorf("price evidence fallback = %+v", price)
	}
	if !strings.HasPrefix(price.ID, "evidence-") || len(price.ID) != len("evidence-")+32 {
		t.Errorf("evidence id shape = %q", price.ID)
	}
}

func TestTryBuildListingObservation(t *testing.T) {
	observed := "2026-12-07T00:00:00.987Z"
	result := TryBuildListingObservation(ListingObservationInput{
		ListingID:     "l1",
		ObservedAt:    observed,
		Price:         floatPtr(-1),
		Currency:      "usd",
		ReviewCount:   intPtr(3),
		Rating:        floatPtr(4.5),
		SalesEstimate: floatPtr(math.NaN()),
		Rank:          intPtr(0),
		StockStatus:   stringPtr("   "),
		SourceID:      "etsy",
	})
	if result.Observation == nil {
		t.Fatal("expected non-fatal issues to still build observation")
	}
	obs := result.Observation
	if obs.ObservedAt != "2026-12-07T00:00:00.000Z" {
		t.Errorf("observedAt = %q", obs.ObservedAt)
	}
	if obs.Price != nil || obs.SalesEstimate != nil || obs.Rank != nil || obs.StockStatus != "" {
		t.Errorf("invalid fields were materialized: %+v", obs)
	}
	if obs.Currency != "USD" || obs.ReviewCount == nil || *obs.ReviewCount != 3 || obs.Rating == nil || *obs.Rating != 4.5 {
		t.Errorf("valid fields lost: %+v", obs)
	}
	if !strings.HasPrefix(obs.ID, "listing-observation-") || len(obs.ID) != len("listing-observation-")+32 {
		t.Errorf("derived observation id = %q", obs.ID)
	}
	fields := make([]string, 0, len(result.Issues))
	for _, issue := range result.Issues {
		if issue.Fatal {
			t.Errorf("unexpected fatal issue: %+v", issue)
		}
		fields = append(fields, issue.Field)
	}
	for _, want := range []string{"price", "salesEstimate", "rank", "stockStatus"} {
		if !slices.Contains(fields, want) {
			t.Errorf("issues %v missing %q", fields, want)
		}
	}

	fatal := TryBuildListingObservation(ListingObservationInput{
		ListingID:  "   ",
		ObservedAt: "not-a-timestamp",
		SourceID:   "",
	})
	if fatal.Observation != nil {
		t.Fatalf("expected nil observation on fatal issues, got %+v", fatal.Observation)
	}
	if len(fatal.Issues) == 0 {
		t.Fatal("expected fatal issues")
	}
	foundFatal := false
	for _, issue := range fatal.Issues {
		if issue.Fatal {
			foundFatal = true
		}
	}
	if !foundFatal {
		t.Fatal("expected at least one fatal issue")
	}
}

func TestTryBuildListingObservationPreservesExplicitZeroAndEmptyObservation(t *testing.T) {
	zero := 0.0
	result := TryBuildListingObservation(ListingObservationInput{
		ListingID:  " l1 ",
		ObservedAt: "2026-12-07T00:00:00Z",
		Price:      &zero,
		Rating:     &zero,
		SourceID:   " etsy ",
	})
	if result.Observation == nil {
		t.Fatal("expected observation")
	}
	obs := result.Observation
	if obs.ListingID != "l1" || obs.SourceID != "etsy" {
		t.Errorf("identity trimmed = %+v", obs)
	}
	if obs.Price == nil || *obs.Price != 0 || obs.Rating == nil || *obs.Rating != 0 {
		t.Errorf("explicit zeros lost: %+v", obs)
	}
	if obs.ReviewCount != nil || obs.Rank != nil {
		t.Errorf("missing metrics materialized: %+v", obs)
	}
}

func TestTryBuildSellerObservationAndTruncateToSecond(t *testing.T) {
	result := TryBuildSellerObservation(SellerObservationInput{
		SellerID:         "s1",
		ObservedAt:       "2026-12-07T00:00:00.500Z",
		ListingCount:     2,
		TotalReviewCount: 10,
		AverageRating:    4.6,
		SourceID:         "etsy",
	})
	if result.Observation == nil {
		t.Fatal("expected seller observation")
	}
	if result.Observation.ObservedAt != "2026-12-07T00:00:00.000Z" || result.Observation.AverageRating != 4.6 {
		t.Errorf("seller observation = %+v", result.Observation)
	}
	if !strings.HasPrefix(result.Observation.ID, "seller-observation-") {
		t.Errorf("seller observation id = %q", result.Observation.ID)
	}
	bad := TryBuildSellerObservation(SellerObservationInput{
		SellerID:         "s1",
		ObservedAt:       "2026-12-07T00:00:00Z",
		ListingCount:     2,
		TotalReviewCount: 10,
		AverageRating:    6,
		SourceID:         "etsy",
	})
	if bad.Observation != nil || len(bad.Issues) == 0 {
		t.Fatalf("invalid seller observation = %+v", bad)
	}
	if got := TruncateToSecond("2026-12-07T00:00:00+02:00"); got != "2026-12-06T22:00:00.000Z" {
		t.Errorf("TruncateToSecond offset = %q", got)
	}
	if got := TruncateToSecond("bad"); got != "" {
		t.Errorf("TruncateToSecond invalid = %q", got)
	}
}
