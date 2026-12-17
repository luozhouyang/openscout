package competition

import (
	"math"
	"testing"
)

func TestSimilarity(t *testing.T) {
	if JaccardSimilarity(map[string]struct{}{}, map[string]struct{}{"a": {}}) != 0 {
		t.Fatal("empty set must score 0")
	}
	if got := JaccardSimilarity(map[string]struct{}{"a": {}, "b": {}}, map[string]struct{}{"b": {}, "c": {}}); math.Abs(got-1.0/3.0) > 1e-9 {
		t.Fatalf("got %v", got)
	}
	if got := ProductSimilarityScore([]string{"blue mug"}); got != 0 {
		t.Fatalf("got %v", got)
	}
	got := ProductSimilarityScore([]string{"blue mug", "blue mug", "red plate"})
	if got <= 0 || got >= 1 {
		t.Fatalf("unexpected: %v", got)
	}
}

func TestHHI(t *testing.T) {
	b, err := ComputeHhiBreakdown([]float64{0.5, 0.3, 0.2})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(b.HHI-(0.25+0.09+0.04)*10000) > 1e-6 || b.Normalized {
		t.Fatalf("unexpected: %+v", b)
	}
	b2, err := ComputeHhiBreakdown([]float64{2, 2})
	if err != nil {
		t.Fatal(err)
	}
	if !b2.Normalized || len(b2.Warnings) != 1 || math.Abs(b2.HHI-5000) > 1e-6 {
		t.Fatalf("unexpected: %+v", b2)
	}
	zero, err := ComputeHhiBreakdown([]float64{0, 0})
	if err != nil {
		t.Fatal(err)
	}
	if zero.HHI != 0 || len(zero.Warnings) != 1 {
		t.Fatalf("unexpected: %+v", zero)
	}
	if _, err := ComputeHhiBreakdown([]float64{-1}); err == nil {
		t.Fatal("expected error")
	}
}

func TestPriceDistribution(t *testing.T) {
	dist := PriceDistributionOf([]float64{10, 20, 30, 40})
	if dist.Count != 4 || *dist.Min != 10 || *dist.Max != 40 {
		t.Fatalf("unexpected: %+v", dist)
	}
	if math.Abs(*dist.P25-17.5) > 1e-9 || math.Abs(*dist.Median-25) > 1e-9 || math.Abs(*dist.P75-32.5) > 1e-9 {
		t.Fatalf("unexpected percentiles: %+v", dist)
	}
	empty := PriceDistributionOf([]float64{-1, math.NaN()})
	if empty.Count != 0 || empty.Min != nil || empty.Median != nil {
		t.Fatalf("unexpected empty: %+v", empty)
	}
}