package opportunity

import (
	"math"
	"testing"
)

func approx(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func TestScoreOpportunity(t *testing.T) {
	input := ScoreInput{
		OpportunityID: " opp-1 ",
		Dimensions: Scores{
			DimensionDemand:        80,
			DimensionGrowth:        60,
			DimensionCompetition:   40,
			DimensionProfitability: 70,
		},
		EvidenceConfidence: 0.8,
		EvidenceIDs:        []string{"ev-1"},
	}
	got, err := ScoreOpportunity(input)
	if err != nil {
		t.Fatal(err)
	}
	if got.OpportunityID != "opp-1" || got.Status != "scored" || got.TotalScore == nil {
		t.Fatalf("unexpected: %+v", got)
	}
	// (80*.25 + 60*.15 + 40*.2 + 70*.25) / 0.85 = 54.5 / 0.85 = 64.1176470588
	if !approx(*got.TotalScore, 64.1176470588) {
		t.Fatalf("unexpected total: %v", *got.TotalScore)
	}
	if len(got.MissingData) != 1 || got.MissingData[0] != DimensionEntryFeasibility {
		t.Fatalf("missing data: %v", got.MissingData)
	}
}

func TestInsufficientCoverageAndMissingNotZero(t *testing.T) {
	got, err := ScoreOpportunity(ScoreInput{
		OpportunityID:      "opp-2",
		Dimensions:         Scores{DimensionDemand: 80},
		EvidenceConfidence: 0.9,
		EvidenceIDs:        []string{"e"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "insufficient_data" {
		t.Fatalf("expected insufficient_data, got %s", got.Status)
	}
	if got.TotalScore == nil || !approx(*got.TotalScore, 80) {
		t.Fatalf("expected partial total score 80, got %+v", got)
	}
	if got.Coverage >= MinScorableCoverage {
		t.Fatalf("bad coverage state: %+v", got)
	}
	if _, ok := got.Dimensions[DimensionGrowth]; ok {
		t.Fatal("missing dimension must not be present")
	}
}

func TestUnevidencedDimensionIsMissing(t *testing.T) {
	got, err := ScoreOpportunity(ScoreInput{
		OpportunityID: "opp-3",
		Dimensions: Scores{
			DimensionDemand:      90,
			DimensionGrowth:      50,
			DimensionCompetition: 50,
			DimensionProfitability: 50,
			DimensionEntryFeasibility: 50,
		},
		EvidenceConfidence: 0.7,
		EvidenceIDs:        []string{"e"},
		DimensionEvidence: map[string][]string{
			DimensionGrowth: {},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, d := range got.MissingData {
		if d == DimensionGrowth {
			found = true
		}
	}
	if !found {
		t.Fatal("dimension with explicit empty evidence must be missing")
	}
	if _, ok := got.Dimensions[DimensionGrowth]; ok {
		t.Fatal("growth must not be in available dimensions")
	}
}

func TestLowConfidence(t *testing.T) {
	got, err := ScoreOpportunity(ScoreInput{
		OpportunityID: "opp-4",
		Dimensions: Scores{
			DimensionDemand: 80, DimensionGrowth: 80, DimensionCompetition: 80,
			DimensionProfitability: 80, DimensionEntryFeasibility: 80,
		},
		EvidenceConfidence: 0.2,
		EvidenceIDs:        []string{"e"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "low_confidence" {
		t.Fatalf("got %s", got.Status)
	}
}

func TestEmptyIDRejected(t *testing.T) {
	if _, err := ScoreOpportunity(ScoreInput{OpportunityID: "  "}); err == nil {
		t.Fatal("expected error")
	}
}