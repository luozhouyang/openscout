package discovery

import (
	"math"
	"sort"
	"time"
)

// TrendPoint is one timestamped observation in a trend series.
type TrendPoint struct {
	ObservedAt string
	Value      float64
}

const (
	relativeSlopeThreshold = 0.05
	millisecondsPerMonth   = 30.4375 * 24 * 60 * 60 * 1000
)

var timestampLayouts = []string{
	time.RFC3339Nano,
	time.RFC3339,
	"2006-01-02T15:04:05.000Z",
	"2006-01-02T15:04:05Z",
	"2006-01-02 15:04:05",
	"2006-01-02",
}

func parseTimestamp(raw string) (int64, bool) {
	trimmed := raw
	if len(trimmed) == 0 {
		return 0, false
	}
	for _, layout := range timestampLayouts {
		if t, err := time.Parse(layout, trimmed); err == nil {
			return t.UnixMilli(), true
		}
	}
	return 0, false
}

func validTimestamp(raw string) bool {
	_, ok := parseTimestamp(raw)
	return ok
}

func finite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

// ClassifyTrend classifies a series using a least-squares slope relative to
// the mean value.
func ClassifyTrend(observations []TrendPoint) string {
	type point struct {
		timestamp float64
		value     float64
	}
	points := make([]point, 0, len(observations))
	for _, observation := range observations {
		if !finite(observation.Value) {
			continue
		}
		ms, ok := parseTimestamp(observation.ObservedAt)
		if !ok {
			continue
		}
		points = append(points, point{timestamp: float64(ms), value: observation.Value})
	}
	if len(points) < 2 {
		return "unknown"
	}
	sort.SliceStable(points, func(i, j int) bool {
		return points[i].timestamp < points[j].timestamp
	})
	first := points[0].timestamp
	n := float64(len(points))
	var meanPosition, meanValue float64
	positions := make([]float64, len(points))
	for i, p := range points {
		positions[i] = (p.timestamp - first) / millisecondsPerMonth
		meanPosition += positions[i]
		meanValue += p.value
	}
	meanPosition /= n
	meanValue /= n
	var covariance, variance float64
	for i, p := range points {
		positionDelta := positions[i] - meanPosition
		valueDelta := p.value - meanValue
		covariance += positionDelta * valueDelta
		variance += positionDelta * positionDelta
	}
	if variance == 0 {
		return "unknown"
	}
	slope := covariance / variance
	if meanValue == 0 {
		if slope == 0 {
			return "stable"
		}
		return "unknown"
	}
	relativeSlope := slope / meanValue
	if relativeSlope > relativeSlopeThreshold {
		return "rising"
	}
	if relativeSlope < -relativeSlopeThreshold {
		return "declining"
	}
	return "stable"
}
