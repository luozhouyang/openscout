package data

import (
	"math"
	"strings"
	"time"
)

// DataQuality is the per-record quality summary. Completeness only answers
// whether required fields are present; confidence is computed independently so
// complete metadata never implies reliable sales estimates.
type DataQuality struct {
	Completeness      float64  `json:"completeness"`
	Freshness         float64  `json:"freshness"`
	SourceReliability float64  `json:"sourceReliability"`
	Confidence        float64  `json:"confidence"`
	Warnings          []string `json:"warnings"`
}

// QualityAssessmentInput carries the evidence needed to score a record.
type QualityAssessmentInput struct {
	RequiredFields          []string           `json:"requiredFields"`
	PresentFields           []string           `json:"presentFields"`
	BlankFields             []string           `json:"blankFields,omitempty"`
	FieldConfidences        map[string]float64 `json:"fieldConfidences,omitempty"`
	SalesEstimateConfidence *float64           `json:"salesEstimateConfidence,omitempty"`
	LastUpdatedAt           *string            `json:"lastUpdatedAt,omitempty"`
	Now                     *string            `json:"now,omitempty"`
	SourceType              string             `json:"sourceType,omitempty"`
}

var sourceReliability = map[string]float64{
	"official":      1,
	"marketplace":   0.9,
	"third_party":   0.7,
	"user_provided": 0.8,
	"estimated":     0.5,
	"inferred":      0.35,
}

const (
	unknownSourceReliability = 0.5
	unknownFreshness         = 0.5
	freshnessWindowDays      = 90.0
)

func clamp01(value float64) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
}

func parseTimestamp(value string) (time.Time, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, false
	}
	layouts := []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"}
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

func computeFreshness(input QualityAssessmentInput, warnings *[]string) float64 {
	if input.LastUpdatedAt == nil {
		*warnings = append(*warnings, "freshness unknown")
		return unknownFreshness
	}
	updated, ok := parseTimestamp(*input.LastUpdatedAt)
	if !ok {
		*warnings = append(*warnings, "invalid freshness timestamp")
		return 0
	}
	now := time.Now().UTC()
	if input.Now != nil {
		parsed, valid := parseTimestamp(*input.Now)
		if !valid {
			return 0
		}
		now = parsed
	}
	ageDays := now.Sub(updated).Hours() / 24
	if ageDays > freshnessWindowDays {
		*warnings = append(*warnings, "data older than 90 days")
	}
	return clamp01(1 - ageDays/freshnessWindowDays)
}

func computeFieldScore(presentFields []string, confidences map[string]float64) float64 {
	if len(presentFields) == 0 {
		return 0
	}
	total := 0.0
	for _, field := range presentFields {
		confidence, ok := confidences[field]
		if !ok {
			confidence = 0.5
		}
		total += clamp01(confidence)
	}
	return total / float64(len(presentFields))
}

// AssessQuality evaluates completeness, freshness, source reliability and
// overall confidence, returning warnings for missing/blank required fields,
// unknown or stale timestamps, unavailable sales estimates, and low-confidence
// estimates.
func AssessQuality(input QualityAssessmentInput) DataQuality {
	warnings := make([]string, 0)
	required := input.RequiredFields
	blank := make(map[string]bool, len(input.BlankFields))
	for _, field := range input.BlankFields {
		blank[field] = true
	}
	usableSet := make(map[string]bool, len(input.PresentFields))
	usableFields := make([]string, 0, len(input.PresentFields))
	for _, field := range input.PresentFields {
		if blank[field] || strings.TrimSpace(field) == "" {
			continue
		}
		if !usableSet[field] {
			usableSet[field] = true
			usableFields = append(usableFields, field)
		}
	}
	for _, field := range required {
		if blank[field] {
			warnings = append(warnings, "blank required field: "+field)
		} else if !usableSet[field] {
			warnings = append(warnings, "missing required field: "+field)
		}
	}
	presentRequired := 0
	for _, field := range required {
		if usableSet[field] {
			presentRequired++
		}
	}
	completeness := 1.0
	if len(required) > 0 {
		completeness = clamp01(float64(presentRequired) / float64(len(required)))
	}
	freshness := computeFreshness(input, &warnings)
	reliability := unknownSourceReliability
	if input.SourceType != "" {
		if value, ok := sourceReliability[input.SourceType]; ok {
			reliability = value
		}
	}
	fieldConfidences := input.FieldConfidences
	if fieldConfidences == nil {
		fieldConfidences = map[string]float64{}
	}
	fieldScore := computeFieldScore(usableFields, fieldConfidences)
	var confidence float64
	if input.SalesEstimateConfidence == nil {
		warnings = append(warnings, "sales estimate unavailable")
		confidence = fieldScore * 0.65
	} else {
		salesConfidence := *input.SalesEstimateConfidence
		if salesConfidence < 0.5 {
			warnings = append(warnings, "low-confidence sales estimate")
		}
		confidence = fieldScore * (0.65 + 0.35*clamp01(salesConfidence))
	}
	if len(required) > 0 {
		confidence *= completeness
	}
	return DataQuality{
		Completeness:      completeness,
		Freshness:         freshness,
		SourceReliability: reliability,
		Confidence:        clamp01(confidence),
		Warnings:          warnings,
	}
}
