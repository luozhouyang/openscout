package market

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

type ObservationTrendPoint struct {
	ListingID  string   `json:"listingId"`
	ObservedAt string   `json:"observedAt"`
	ReviewCount *float64 `json:"reviewCount,omitempty"`
	EvidenceID *string  `json:"evidenceId,omitempty"`
}

type ObservationTrendInput struct {
	Period       struct {
		Start string `json:"start"`
		End   string `json:"end"`
	} `json:"period"`
	Observations []ObservationTrendPoint `json:"observations"`
}

type ObservationTrendMetric struct {
	Value       float64  `json:"value"`
	Confidence  float64  `json:"confidence"`
	EvidenceIDs []string `json:"evidenceIds"`
	Method      string   `json:"method"`
}

type ObservationTrendResult struct {
	Status           string                  `json:"status"`
	ObservationPoints int                    `json:"observationPoints"`
	ReviewVelocity   *ObservationTrendMetric `json:"reviewVelocity,omitempty"`
	ReviewGrowthRate *ObservationTrendMetric `json:"reviewGrowthRate,omitempty"`
	Warnings         []string                `json:"warnings"`
	EvidenceIDs      []string                `json:"evidenceIds"`
}

const dayMS = 24 * 60 * 60 * 1000
const observationTrendMethod = "listing_observation_proxy"

func parseJSDate(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "" { return 0, false }
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return float64(t.UnixMilli()), true
		}
	}
	return 0, false
}

func uniqueTrimmed(values []string) []string {
	seen := map[string]struct{}{}
	out := []string{}
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v == "" { continue }
		if _, ok := seen[v]; ok { continue }
		seen[v] = struct{}{}
		out = append(out, v)
	}
	return out
}

func ComputeObservationTrend(input ObservationTrendInput) ObservationTrendResult {
	start, okStart := parseJSDate(input.Period.Start)
	end, okEnd := parseJSDate(input.Period.End)
	warnings := []string{}
	if !okStart || !okEnd {
		warnings = append(warnings, "invalid period bounds")
		return ObservationTrendResult{Status: "insufficient_data", Warnings: warnings, EvidenceIDs: []string{}}
	}
	inPeriod := make([]ObservationTrendPoint, 0, len(input.Observations))
	timestampSet := map[float64]struct{}{}
	for _, point := range input.Observations {
		ts, ok := parseJSDate(point.ObservedAt)
		if !ok { continue }
		if ts < start || ts > end { continue }
		inPeriod = append(inPeriod, point)
		timestampSet[ts] = struct{}{}
	}
	observationPoints := len(timestampSet)
	if observationPoints < 2 {
		warnings = append(warnings, "at least two distinct observation timestamps are required for observed growth")
		return ObservationTrendResult{Status: "insufficient_data", ObservationPoints: observationPoints, Warnings: warnings, EvidenceIDs: []string{}}
	}
	byListing := map[string][]ObservationTrendPoint{}
	for _, p := range inPeriod {
		byListing[p.ListingID] = append(byListing[p.ListingID], p)
	}
	firstSum, lastSum := []float64{}, []float64{}
	firstEv, lastEv := []string{}, []string{}
	allTimes := []float64{}
	listingsWithReviewPoints, listingsWithEvidencePairs, noEvidenceCount := 0, 0, 0
	for _, points := range byListing {
		rated := make([]ObservationTrendPoint, 0, len(points))
		for _, p := range points {
			if p.ReviewCount != nil && !math.IsNaN(*p.ReviewCount) && !math.IsInf(*p.ReviewCount, 0) && *p.ReviewCount >= 0 {
				rated = append(rated, p)
			}
		}
		if len(rated) == 0 { continue }
		listingsWithReviewPoints++
		sort.SliceStable(rated, func(i, j int) bool {
			ti, _ := parseJSDate(rated[i].ObservedAt)
			tj, _ := parseJSDate(rated[j].ObservedAt)
			return ti < tj
		})
		first := rated[0]
		last := rated[len(rated)-1]
		firstTime, _ := parseJSDate(first.ObservedAt)
		lastTime, _ := parseJSDate(last.ObservedAt)
		if firstTime == lastTime { continue }
		if first.EvidenceID == nil || last.EvidenceID == nil {
			noEvidenceCount++
			continue
		}
		listingsWithEvidencePairs++
		firstSum = append(firstSum, *first.ReviewCount)
		lastSum = append(lastSum, *last.ReviewCount)
		firstEv = append(firstEv, *first.EvidenceID)
		lastEv = append(lastEv, *last.EvidenceID)
		allTimes = append(allTimes, firstTime, lastTime)
	}
	if noEvidenceCount > 0 {
		warnings = append(warnings, fmt.Sprintf("%d listing(s) were skipped because their observation pair lacks evidence", noEvidenceCount))
	}
	if listingsWithEvidencePairs == 0 || len(firstSum) == 0 {
		warnings = append(warnings, "no listing has two evidence-backed review-count observations in the period")
		return ObservationTrendResult{Status: "insufficient_data", ObservationPoints: observationPoints, Warnings: warnings, EvidenceIDs: []string{}}
	}
	minTime, maxTime := allTimes[0], allTimes[0]
	for _, t := range allTimes[1:] {
		if t < minTime { minTime = t }
		if t > maxTime { maxTime = t }
	}
	days := (maxTime - minTime) / dayMS
	if days <= 0 {
		warnings = append(warnings, "observation span must be positive")
		return ObservationTrendResult{Status: "insufficient_data", ObservationPoints: observationPoints, Warnings: warnings, EvidenceIDs: []string{}}
	}
	totalFirst, totalLast := 0.0, 0.0
	for i := range firstSum {
		totalFirst += firstSum[i]
		totalLast += lastSum[i]
	}
	delta := totalLast - totalFirst
	confidence := math.Min(1, float64(listingsWithEvidencePairs)/math.Max(1, float64(listingsWithReviewPoints)))
	evidenceIDs := uniqueTrimmed(append(append([]string{}, firstEv...), lastEv...))
	reviewVelocity := &ObservationTrendMetric{Value: delta / days, Confidence: confidence, EvidenceIDs: evidenceIDs, Method: observationTrendMethod}
	var reviewGrowthRate *ObservationTrendMetric
	if totalFirst > 0 {
		reviewGrowthRate = &ObservationTrendMetric{Value: delta / totalFirst, Confidence: confidence, EvidenceIDs: evidenceIDs, Method: observationTrendMethod}
	} else {
		warnings = append(warnings, "review growth rate is unavailable because the baseline review count is zero")
	}
	status := "ok"
	if reviewGrowthRate == nil { status = "partial" }
	return ObservationTrendResult{
		Status: status, ObservationPoints: observationPoints,
		ReviewVelocity: reviewVelocity, ReviewGrowthRate: reviewGrowthRate,
		Warnings: warnings, EvidenceIDs: evidenceIDs,
	}
}