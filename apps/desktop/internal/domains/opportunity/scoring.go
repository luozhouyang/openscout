package opportunity

import "math"

const (
	DimensionDemand           = "demand"
	DimensionGrowth           = "growth"
	DimensionCompetition      = "competition"
	DimensionProfitability    = "profitability"
	DimensionEntryFeasibility = "entryFeasibility"

	ScoreVersion         = "opportunity-v1"
	MinScorableCoverage  = 0.6
	MinConfidentEvidence = 0.5
	OutputPrecision      = 10
)

var Dimensions = []string{
	DimensionDemand,
	DimensionGrowth,
	DimensionCompetition,
	DimensionProfitability,
	DimensionEntryFeasibility,
}

var Weights = map[string]float64{
	DimensionDemand:           0.25,
	DimensionGrowth:           0.15,
	DimensionCompetition:      0.2,
	DimensionProfitability:    0.25,
	DimensionEntryFeasibility: 0.15,
}

// Scores is partial by design; absent keys mean missing, never 0.
type Scores map[string]float64

type ScoreInput struct {
	OpportunityID      string              `json:"opportunityId"`
	Dimensions         Scores              `json:"dimensions"`
	EvidenceConfidence float64             `json:"evidenceConfidence"`
	EvidenceIDs        []string            `json:"evidenceIds,omitempty"`
	DimensionEvidence  map[string][]string `json:"dimensionEvidence,omitempty"`
}

type Score struct {
	OpportunityID      string         `json:"opportunityId"`
	TotalScore         *float64       `json:"totalScore,omitempty"`
	Dimensions         Scores         `json:"dimensions"`
	EvidenceConfidence float64        `json:"evidenceConfidence"`
	Coverage           float64        `json:"coverage"`
	MissingData        []string       `json:"missingData"`
	Status             string         `json:"status"`
	ScoreVersion       string         `json:"scoreVersion"`
}

type MissingDataResult struct {
	AvailableDimensions    []string
	MissingDimensions      []string
	UnevidencedDimensions  []string
	AvailableWeight        float64
	TotalWeight            float64
	Coverage               float64
	AvailableScores        Scores
	WeightedScore          float64
	TotalScore             *float64
}

func normalizeScore(value float64) (float64, bool) {
	if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 100 {
		return 0, false
	}
	return value, true
}

func clampConfidence(value float64) float64 {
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

func roundTo(value float64, digits int) float64 {
	factor := math.Pow(10, float64(digits))
	return math.Round((value+2.220446049250313e-16)*factor) / factor
}

func hasEvidence(ids []string) bool {
	for _, id := range ids {
		if len(trimSpace(id)) > 0 {
			return true
		}
	}
	return false
}

func trimSpace(s string) string {
	start, end := 0, len(s)
	for start < end && (s[start] == ' ' || s[start] == '\t' || s[start] == '\n' || s[start] == '\r') {
		start++
	}
	for end > start && (s[end-1] == ' ' || s[end-1] == '\t' || s[end-1] == '\n' || s[end-1] == '\r') {
		end--
	}
	return s[start:end]
}

func HandleMissingDimensions(scores Scores, evidenceIDs []string, dimensionEvidence map[string][]string) MissingDataResult {
	result := MissingDataResult{
		AvailableScores: Scores{},
	}
	for _, dim := range Dimensions {
		raw, present := scores[dim]
		if !present {
			result.MissingDimensions = append(result.MissingDimensions, dim)
			continue
		}
		value, ok := normalizeScore(raw)
		if !ok {
			result.MissingDimensions = append(result.MissingDimensions, dim)
			continue
		}
		evidence, hasPerDim := dimensionEvidence[dim]
		if hasPerDim {
			// explicit empty list overrides score-level evidence
		} else {
			evidence = evidenceIDs
		}
		if !hasEvidence(evidence) {
			result.MissingDimensions = append(result.MissingDimensions, dim)
			result.UnevidencedDimensions = append(result.UnevidencedDimensions, dim)
			continue
		}
		weight := Weights[dim]
		result.AvailableDimensions = append(result.AvailableDimensions, dim)
		result.AvailableScores[dim] = value
		result.AvailableWeight += weight
		result.WeightedScore += value * weight
	}
	result.TotalWeight = 0
	for _, dim := range Dimensions {
		result.TotalWeight += Weights[dim]
	}
	if result.TotalWeight > 0 {
		result.Coverage = roundTo(result.AvailableWeight/result.TotalWeight, OutputPrecision)
	}
	if result.AvailableWeight > 0 {
		total := roundTo(result.WeightedScore/result.AvailableWeight, OutputPrecision)
		result.TotalScore = &total
	}
	return result
}

func ScoreOpportunity(input ScoreInput) (Score, error) {
	id := trimSpace(input.OpportunityID)
	if id == "" {
		return Score{}, &ValidationError{Field: "opportunityId", Message: "opportunityId must be a non-empty string"}
	}
	missing := HandleMissingDimensions(input.Dimensions, input.EvidenceIDs, input.DimensionEvidence)
	confidence := clampConfidence(input.EvidenceConfidence)
	meetsCoverage := missing.TotalWeight > 0 && missing.AvailableWeight >= MinScorableCoverage*missing.TotalWeight
	status := "insufficient_data"
	if meetsCoverage {
		if confidence < MinConfidentEvidence {
			status = "low_confidence"
		} else {
			status = "scored"
		}
	}
	return Score{
		OpportunityID:      id,
		TotalScore:         missing.TotalScore,
		Dimensions:         missing.AvailableScores,
		EvidenceConfidence: confidence,
		Coverage:           missing.Coverage,
		MissingData:        nonNil(missing.MissingDimensions),
		Status:             status,
		ScoreVersion:       ScoreVersion,
	}, nil
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

type ValidationError struct {
	Field   string
	Message string
}

func (e *ValidationError) Error() string { return e.Message }