package discovery

import (
	"reflect"
	"testing"
)

func TestClusterListingsDeterministic(t *testing.T) {
	minSize := 2
	clusters := ClusterListings([]ClusterableListing{
		{ID: "l1", Title: "Ceramic Mug Blue"},
		{ID: "l2", Title: "Blue Ceramic Mug"},
		{ID: "l3", Title: "Garden Hose"},
	}, ClusterListingsOptions{MinClusterSize: &minSize})
	if len(clusters) != 1 {
		t.Fatalf("expected 1 cluster, got %d: %+v", len(clusters), clusters)
	}
	cluster := clusters[0]
	if cluster.Label != "ceramic mug blue" {
		t.Fatalf("label = %q", cluster.Label)
	}
	if !reflect.DeepEqual(cluster.ListingIDs, []string{"l1", "l2"}) {
		t.Fatalf("listing ids = %v", cluster.ListingIDs)
	}
	if !reflect.DeepEqual(cluster.Keywords, []string{"blue", "ceramic", "mug"}) {
		t.Fatalf("keywords = %v", cluster.Keywords)
	}
	if cluster.ID != "cluster:ceramic-mug-blue" {
		t.Fatalf("id = %q", cluster.ID)
	}
}

func TestClassifyTrend(t *testing.T) {
	if got := ClassifyTrend(nil); got != "unknown" {
		t.Fatalf("empty = %q", got)
	}
	rising := ClassifyTrend([]TrendPoint{
		{ObservedAt: "2026-01-01T00:00:00Z", Value: 10},
		{ObservedAt: "2026-01-31T00:00:00Z", Value: 20},
	})
	if rising != "rising" {
		t.Fatalf("rising = %q", rising)
	}
	stable := ClassifyTrend([]TrendPoint{
		{ObservedAt: "2026-01-01T00:00:00Z", Value: 10},
		{ObservedAt: "2026-01-31T00:00:00Z", Value: 10},
	})
	if stable != "stable" {
		t.Fatalf("stable = %q", stable)
	}
	declining := ClassifyTrend([]TrendPoint{
		{ObservedAt: "2026-01-01T00:00:00Z", Value: 20},
		{ObservedAt: "2026-01-31T00:00:00Z", Value: 10},
	})
	if declining != "declining" {
		t.Fatalf("declining = %q", declining)
	}
	sameTime := ClassifyTrend([]TrendPoint{
		{ObservedAt: "2026-01-01T00:00:00Z", Value: 10},
		{ObservedAt: "2026-01-01T00:00:00Z", Value: 20},
	})
	if sameTime != "unknown" {
		t.Fatalf("same time = %q", sameTime)
	}
}

func TestDiscoverProductOpportunities(t *testing.T) {
	minSize := 2
	results := DiscoverProductOpportunities(DiscoveryInput{
		Listings: []DiscoveryListing{
			{ID: "l1", Title: "Ceramic Mug Blue", Keyword: "ceramic mug", EvidenceID: "e1"},
			{ID: "l2", Title: "Blue Ceramic Mug", EvidenceID: "e2"},
			{ID: "l1", Title: "Duplicate ignored", EvidenceID: "e-dup"},
		},
		Reviews: []DiscoveryReview{
			{ID: "r1", ListingID: "l1", Rating: ptrFloat(4.5), Content: "great mug", EvidenceID: "rv1"},
			{ID: "r2", ListingID: "l2", EvidenceID: " "},
		},
		KeywordObservations: []KeywordObservation{
			{Keyword: "ceramic mug", ObservedAt: "2026-01-10T00:00:00Z", Value: 50, EvidenceID: "k1"},
			{Keyword: "ceramic mug", ObservedAt: "2026-01-11T00:00:00Z", Value: 60},
		},
		TrendObservations: []DiscoveryTrendObservation{
			{Keyword: "ceramic mug", ObservedAt: "2026-01-01T00:00:00Z", Value: 10, EvidenceID: "t1"},
			{Keyword: "ceramic mug", ObservedAt: "2026-01-31T00:00:00Z", Value: 20, EvidenceID: "t2"},
		},
		Options: DiscoveryOptions{MinClusterSize: &minSize},
	})
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d: %+v", len(results), results)
	}
	result := results[0]
	if result.NicheName != "ceramic mug blue" {
		t.Fatalf("name = %q", result.NicheName)
	}
	if result.TrendDirection != "rising" {
		t.Fatalf("direction = %q", result.TrendDirection)
	}
	if !reflect.DeepEqual(result.ListingIDs, []string{"l1", "l2"}) {
		t.Fatalf("listing ids = %v", result.ListingIDs)
	}
	wantKeywords := []string{"ceramic mug", "blue", "ceramic", "mug"}
	if !reflect.DeepEqual(result.Keywords, wantKeywords) {
		t.Fatalf("keywords = %v want %v", result.Keywords, wantKeywords)
	}
	if len(result.DemandSignals) != 6 {
		t.Fatalf("demand signals = %+v", result.DemandSignals)
	}
	fields := map[string]string{}
	for _, signal := range result.DemandSignals {
		fields[signal.EvidenceID] = signal.FieldPath
	}
	if fields["e1"] != "listing.title" || fields["rv1"] != "review.content" ||
		fields["k1"] != "keyword.value" || fields["t2"] != "trend.value" {
		t.Fatalf("unexpected demand signal fields: %+v", fields)
	}
	if result.Confidence <= 0 || result.Confidence > 1 {
		t.Fatalf("confidence = %v", result.Confidence)
	}
	if result.OpportunityHypothesis == "" {
		t.Fatal("expected hypothesis")
	}
}

func TestDiscoverSkipsUnbackedClusters(t *testing.T) {
	minSize := 2
	results := DiscoverProductOpportunities(DiscoveryInput{
		Listings: []DiscoveryListing{
			{ID: "l1", Title: "Ceramic Mug Blue"},
			{ID: "l2", Title: "Blue Ceramic Mug"},
		},
		Options: DiscoveryOptions{MinClusterSize: &minSize},
	})
	if len(results) != 0 {
		t.Fatalf("expected no results without evidence, got %+v", results)
	}
}

func ptrFloat(v float64) *float64 { return &v }
