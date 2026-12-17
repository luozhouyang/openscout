package market

import (
	"errors"
	"math"
	"sort"
)

const (
	DefaultMetricConfidence = 0.5
	MaxObservedConfidence   = 0.9
)

type MetricValue struct {
	Value       float64  `json:"value"`
	Unit        string   `json:"unit"`
	SourceType  string   `json:"sourceType"`
	Methodology string   `json:"methodology,omitempty"`
	Confidence  float64  `json:"confidence"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type BuildMetricValueInput struct {
	Value       float64
	Unit        string
	SourceType  string
	Methodology string
	Confidence  *float64
	EvidenceIDs []string
}

func Clamp01(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	if v < 0 { return 0 }
	if v > 1 { return 1 }
	return v
}

func ConfidenceForSample(sampleSize float64, sufficientSample float64) float64 {
	if math.IsNaN(sampleSize) || math.IsInf(sampleSize, 0) || sampleSize <= 0 {
		return 0
	}
	if sufficientSample <= 0 {
		sufficientSample = 10
	}
	return math.Min(MaxObservedConfidence, 0.3+0.6*math.Min(1, sampleSize/sufficientSample))
}

func DedupeIDs(ids []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func BuildMetricValue(input BuildMetricValueInput) (MetricValue, error) {
	if math.IsNaN(input.Value) || math.IsInf(input.Value, 0) {
		return MetricValue{}, errors.New("metric value must be a finite number")
	}
	confidence := DefaultMetricConfidence
	if input.Confidence != nil {
		confidence = Clamp01(*input.Confidence)
	}
	return MetricValue{
		Value:       input.Value,
		Unit:        input.Unit,
		SourceType:  input.SourceType,
		Methodology: input.Methodology,
		Confidence:  confidence,
		EvidenceIDs: DedupeIDs(input.EvidenceIDs),
	}, nil
}

func Quantile(values []float64, p float64) (float64, bool) {
	sorted := make([]float64, 0, len(values))
	for _, v := range values {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			sorted = append(sorted, v)
		}
	}
	if len(sorted) == 0 {
		return 0, false
	}
	sort.Float64s(sorted)
	position := float64(len(sorted)-1) * Clamp01(p)
	lowerIndex := int(math.Floor(position))
	upperIndex := int(math.Ceil(position))
	lower := sorted[lowerIndex]
	upper := sorted[upperIndex]
	fraction := position - float64(lowerIndex)
	return lower + (upper-lower)*fraction, true
}

func Median(values []float64) (float64, bool) {
	return Quantile(values, 0.5)
}