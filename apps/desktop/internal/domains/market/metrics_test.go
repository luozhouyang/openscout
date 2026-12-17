package market

import (
	"math"
	"testing"
)

func TestMetricHelpers(t *testing.T) {
	c := 0.8
	m, err := BuildMetricValue(BuildMetricValueInput{Value: 12, Unit: "USD", SourceType: "observed", Confidence: &c, EvidenceIDs: []string{"e1", "e1", ""}})
	if err != nil || len(m.EvidenceIDs) != 1 || m.Confidence != 0.8 {
		t.Fatalf("unexpected metric: %+v err=%v", m, err)
	}
	if _, err := BuildMetricValue(BuildMetricValueInput{Value: math.NaN()}); err == nil {
		t.Fatal("expected error for NaN")
	}
	if q, ok := Quantile([]float64{1, 2, 3, 4}, 0.5); !ok || q != 2.5 {
		t.Fatalf("quantile got %v ok=%v", q, ok)
	}
	if _, ok := Quantile([]float64{math.NaN()}, 0.5); ok {
		t.Fatal("expected no quantile")
	}
	if got := ConfidenceForSample(0, 10); got != 0 {
		t.Fatalf("got %v", got)
	}
	if got := ConfidenceForSample(10, 10); math.Abs(got-0.9) > 1e-9 {
		t.Fatalf("got %v", got)
	}
}

func TestObservationTrend(t *testing.T) {
	res := ComputeObservationTrend(ObservationTrendInput{Period: struct{Start string `json:"start"`; End string `json:"end"`}{Start: "2026-01-01T00:00:00Z", End: "2026-01-31T00:00:00Z"}})
	if res.Status != "insufficient_data" {
		t.Fatalf("unexpected: %+v", res)
	}
	e1, e2 := "evidence-1", "evidence-2"
	rc1, rc2 := 10.0, 20.0
	res = ComputeObservationTrend(ObservationTrendInput{
		Period: struct{Start string `json:"start"`; End string `json:"end"`}{Start: "2026-01-01T00:00:00Z", End: "2026-01-31T00:00:00Z"},
		Observations: []ObservationTrendPoint{
			{ListingID: "l1", ObservedAt: "2026-01-01T00:00:00Z", ReviewCount: &rc1, EvidenceID: &e1},
			{ListingID: "l1", ObservedAt: "2026-01-11T00:00:00Z", ReviewCount: &rc2, EvidenceID: &e2},
		},
	})
	if res.Status != "ok" || res.ReviewVelocity == nil || math.Abs(res.ReviewVelocity.Value-1) > 1e-9 {
		t.Fatalf("unexpected: %+v", res)
	}
	if res.ReviewGrowthRate == nil || math.Abs(res.ReviewGrowthRate.Value-1) > 1e-9 {
		t.Fatalf("unexpected growth: %+v", res)
	}
}