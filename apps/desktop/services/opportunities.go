package services

import (
	"context"
	"database/sql"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/opportunity"
)

const opportunityScoreVersion = opportunity.ScoreVersion

// Opportunity mirrors OpportunitySchema.
type Opportunity struct {
	ID            string   `json:"id"`
	NicheID       *string  `json:"nicheId,omitempty"`
	Name          string   `json:"name"`
	Description   *string  `json:"description,omitempty"`
	TargetMarkets []string `json:"targetMarkets"`
	Platforms     []string `json:"platforms"`
	Status        string   `json:"status"`
	Score         *float64 `json:"score,omitempty"`
	Confidence    *float64 `json:"confidence,omitempty"`
	CreatedAt     string   `json:"createdAt"`
}

// OpportunityScore mirrors OpportunityScoreSchema.
type OpportunityScore struct {
	OpportunityID      string             `json:"opportunityId"`
	TotalScore         *float64           `json:"totalScore,omitempty"`
	Dimensions         map[string]float64 `json:"dimensions"`
	Explanations       map[string]string  `json:"explanations,omitempty"`
	EvidenceConfidence float64            `json:"evidenceConfidence"`
	MissingData        []string           `json:"missingData"`
	ScoreVersion       string             `json:"scoreVersion"`
	Coverage           float64            `json:"coverage"`
	Status             string             `json:"status"`
}

// OpportunityEvidence mirrors OpportunityEvidenceSchema.
type OpportunityEvidence struct {
	OpportunityID string  `json:"opportunityId"`
	EvidenceID    string  `json:"evidenceId"`
	Dimension     string  `json:"dimension"`
	Weight        float64 `json:"weight"`
}

// OpportunityDimensionAssessment mirrors OpportunityDimensionAssessmentSchema.
type OpportunityDimensionAssessment struct {
	OpportunityID string   `json:"opportunityId"`
	ProductID     string   `json:"productId"`
	Dimension     string   `json:"dimension"`
	Score         float64  `json:"score"`
	Confidence    *float64 `json:"confidence,omitempty"`
	EvidenceIDs   []string `json:"evidenceIds"`
	Method        string   `json:"method"`
	AssessedAt    string   `json:"assessedAt"`
	UpdatedAt     string   `json:"updatedAt"`
}

// OpportunityDetail mirrors OpportunityDetailSchema.
type OpportunityDetail struct {
	Opportunity          Opportunity                      `json:"opportunity"`
	Score                *OpportunityScore                `json:"score,omitempty"`
	Evidence             []OpportunityEvidence            `json:"evidence"`
	LinkedProductIDs     []string                         `json:"linkedProductIds"`
	DimensionAssessments []OpportunityDimensionAssessment `json:"dimensionAssessments"`
}

// OpportunitiesListInput mirrors OpportunityListInputSchema.
type OpportunitiesListInput struct {
	NicheID  string   `json:"nicheId,omitempty"`
	Status   string   `json:"status,omitempty"`
	MinScore *float64 `json:"minScore,omitempty"`
	Limit    int      `json:"limit,omitempty"`
	Offset   int      `json:"offset,omitempty"`
}

// OpportunityIDInput mirrors OpportunityIdInputSchema.
type OpportunityIDInput struct {
	ID string `json:"id"`
}

// OpportunitiesServiceOptions configures OpportunitiesService; useful for tests.
type OpportunitiesServiceOptions struct {
	DB       *sql.DB
	Now      func() string
	CreateID func() string
}

// OpportunitiesService exposes opportunity bindings to the frontend.
type OpportunitiesService struct {
	db            *sql.DB
	opportunities *repositories.Opportunities
	now           func() string
	createID      func() string
}

// NewOpportunitiesService creates an OpportunitiesService backed by db.
func NewOpportunitiesService(db *sql.DB) *OpportunitiesService {
	return NewOpportunitiesServiceWithOptions(OpportunitiesServiceOptions{DB: db})
}

// NewOpportunitiesServiceWithOptions creates an OpportunitiesService with
// injectable clock and id generator.
func NewOpportunitiesServiceWithOptions(opts OpportunitiesServiceOptions) *OpportunitiesService {
	now := opts.Now
	if now == nil {
		now = nowISO
	}
	createID := opts.CreateID
	if createID == nil {
		createID = generateServiceUUID
	}
	svc := &OpportunitiesService{
		db:       opts.DB,
		now:      now,
		createID: createID,
	}
	if opts.DB != nil {
		svc.opportunities = repositories.NewOpportunities(opts.DB)
	}
	return svc
}

func (s *OpportunitiesService) requireStore() (*repositories.Opportunities, error) {
	if s == nil || s.db == nil || s.opportunities == nil {
		return nil, apperr.New(apperr.CodeInternal, "database is not configured")
	}
	return s.opportunities, nil
}

func toOpportunityDTO(record repositories.StoredOpportunity) Opportunity {
	targetMarkets := record.TargetMarkets
	if targetMarkets == nil {
		targetMarkets = make([]string, 0)
	}
	platforms := record.Platforms
	if platforms == nil {
		platforms = make([]string, 0)
	}
	return Opportunity{
		ID:            record.ID,
		NicheID:       record.NicheID,
		Name:          record.Name,
		Description:   record.Description,
		TargetMarkets: targetMarkets,
		Platforms:     platforms,
		Status:        record.Status,
		Score:         record.Score,
		Confidence:    record.Confidence,
		CreatedAt:     record.CreatedAt,
	}
}

func opportunitiesClamp01(value float64) float64 {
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

func opportunitiesRound(value float64, digits int) float64 {
	factor := math.Pow(10, float64(digits))
	return math.Round((value+2.220446049250313e-16)*factor) / factor
}

// List returns filtered opportunities ordered by score desc then newest.
func (s *OpportunitiesService) List(input OpportunitiesListInput) ([]Opportunity, error) {
	repo, err := s.requireStore()
	if err != nil {
		return nil, err
	}
	if input.Limit < 0 {
		return nil, invalidInput("limit must be positive")
	}
	if input.Offset < 0 {
		return nil, invalidInput("offset must be non-negative")
	}
	if input.MinScore != nil && (math.IsNaN(*input.MinScore) || math.IsInf(*input.MinScore, 0) || *input.MinScore < 0 || *input.MinScore > 100) {
		return nil, invalidInput("minScore must be between 0 and 100")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	filter := repositories.OpportunityListFilter{
		NicheID:  strings.TrimSpace(input.NicheID),
		Status:   strings.TrimSpace(input.Status),
		MinScore: input.MinScore,
		Limit:    limit,
		Offset:   input.Offset,
	}
	records, err := repo.List(context.Background(), filter)
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]Opportunity, 0, len(records))
	for _, record := range records {
		out = append(out, toOpportunityDTO(record))
	}
	return out, nil
}

// ListOpportunities is an alias for List.
func (s *OpportunitiesService) ListOpportunities(input OpportunitiesListInput) ([]Opportunity, error) {
	return s.List(input)
}

func opportunitiesScoreFromRecords(record repositories.StoredOpportunity, scoreRecords []repositories.OpportunityScoreRow) *OpportunityScore {
	if len(scoreRecords) == 0 {
		return nil
	}
	newest := map[string]repositories.OpportunityScoreRow{}
	for _, row := range scoreRecords {
		current, ok := newest[row.Dimension]
		if !ok || row.CreatedAt >= current.CreatedAt || (row.CreatedAt == current.CreatedAt && row.ID >= current.ID) {
			newest[row.Dimension] = row
		}
	}
	dimensions := map[string]float64{}
	explanations := map[string]string{}
	confidences := make([]float64, 0)
	for _, dimension := range opportunity.Dimensions {
		row, ok := newest[dimension]
		if !ok {
			continue
		}
		dimensions[dimension] = row.Score
		if row.Explanation != nil && *row.Explanation != "" {
			explanations[dimension] = *row.Explanation
		}
		if row.Confidence != nil {
			confidences = append(confidences, opportunitiesClamp01(*row.Confidence))
		}
	}
	missingData := make([]string, 0)
	for _, dimension := range opportunity.Dimensions {
		if _, ok := newest[dimension]; !ok {
			missingData = append(missingData, dimension)
		}
	}
	coverage := float64(len(opportunity.Dimensions)-len(missingData)) / float64(len(opportunity.Dimensions))
	evidenceConfidence := 0.0
	if len(confidences) > 0 {
		sum := 0.0
		for _, value := range confidences {
			sum += value
		}
		evidenceConfidence = sum / float64(len(confidences))
	}
	status := "scored"
	if coverage < opportunity.MinScorableCoverage {
		status = "insufficient_data"
	} else if evidenceConfidence < opportunity.MinConfidentEvidence {
		status = "low_confidence"
	}
	out := &OpportunityScore{
		OpportunityID:      record.ID,
		TotalScore:         record.Score,
		Dimensions:         dimensions,
		EvidenceConfidence: evidenceConfidence,
		MissingData:        missingData,
		ScoreVersion:       opportunityScoreVersion,
		Coverage:           coverage,
		Status:             status,
	}
	if len(explanations) > 0 {
		out.Explanations = explanations
	}
	return out
}

func (s *OpportunitiesService) buildDetail(ctx context.Context, repo *repositories.Opportunities, record repositories.StoredOpportunity) (OpportunityDetail, error) {
	scoreRows, err := repo.ListLatestScores(ctx, record.ID)
	if err != nil {
		return OpportunityDetail{}, internalError(err)
	}
	evidenceRows, err := repo.ListEvidence(ctx, record.ID)
	if err != nil {
		return OpportunityDetail{}, internalError(err)
	}
	linkedIDs, err := repo.ListLinkedProductIDs(ctx, record.ID)
	if err != nil {
		return OpportunityDetail{}, internalError(err)
	}
	assessmentRows, err := repo.ListDimensionAssessments(ctx, record.ID)
	if err != nil {
		return OpportunityDetail{}, internalError(err)
	}

	evidence := make([]OpportunityEvidence, 0, len(evidenceRows))
	for _, row := range evidenceRows {
		evidence = append(evidence, OpportunityEvidence{
			OpportunityID: row.OpportunityID,
			EvidenceID:    row.EvidenceID,
			Dimension:     row.Dimension,
			Weight:        opportunitiesClamp01(row.Weight),
		})
	}
	sort.SliceStable(evidence, func(i, j int) bool {
		if evidence[i].Dimension != evidence[j].Dimension {
			return evidence[i].Dimension < evidence[j].Dimension
		}
		return evidence[i].EvidenceID < evidence[j].EvidenceID
	})

	assessments := make([]OpportunityDimensionAssessment, 0, len(assessmentRows))
	for _, row := range assessmentRows {
		evidenceIDs := row.EvidenceIDs
		if evidenceIDs == nil {
			evidenceIDs = make([]string, 0)
		}
		assessments = append(assessments, OpportunityDimensionAssessment{
			OpportunityID: row.OpportunityID,
			ProductID:     row.ProductID,
			Dimension:     row.Dimension,
			Score:         row.Score,
			Confidence:    row.Confidence,
			EvidenceIDs:   evidenceIDs,
			Method:        row.Method,
			AssessedAt:    row.AssessedAt,
			UpdatedAt:     row.UpdatedAt,
		})
	}
	if linkedIDs == nil {
		linkedIDs = make([]string, 0)
	}
	return OpportunityDetail{
		Opportunity:          toOpportunityDTO(record),
		Score:                opportunitiesScoreFromRecords(record, scoreRows),
		Evidence:             evidence,
		LinkedProductIDs:     linkedIDs,
		DimensionAssessments: assessments,
	}, nil
}

// Get returns the persisted opportunity detail projection.
func (s *OpportunitiesService) Get(input OpportunityIDInput) (OpportunityDetail, error) {
	repo, err := s.requireStore()
	if err != nil {
		return OpportunityDetail{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpportunityDetail{}, invalidInput("opportunity id is required")
	}
	ctx := context.Background()
	record, err := repo.Get(ctx, id)
	if err != nil {
		return OpportunityDetail{}, wrapRepoError(err, "opportunity not found", map[string]any{"id": id})
	}
	return s.buildDetail(ctx, repo, *record)
}

// GetOpportunity is an alias for Get.
func (s *OpportunitiesService) GetOpportunity(input OpportunityIDInput) (OpportunityDetail, error) {
	return s.Get(input)
}

// RecomputeScore recomputes an opportunity's score snapshot from its
// persisted per-product dimension assessments and returns the updated detail.
func (s *OpportunitiesService) RecomputeScore(input OpportunityIDInput) (OpportunityDetail, error) {
	repo, err := s.requireStore()
	if err != nil {
		return OpportunityDetail{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpportunityDetail{}, invalidInput("opportunity id is required")
	}
	ctx := context.Background()
	if _, err := repo.Get(ctx, id); err != nil {
		return OpportunityDetail{}, wrapRepoError(err, "opportunity not found", map[string]any{"id": id})
	}
	if err := s.recomputeSnapshot(ctx, repo, id); err != nil {
		return OpportunityDetail{}, err
	}
	updated, err := repo.Get(ctx, id)
	if err != nil {
		return OpportunityDetail{}, wrapRepoError(err, "opportunity not found", map[string]any{"id": id})
	}
	return s.buildDetail(ctx, repo, *updated)
}

// RecomputeOpportunityScore is an alias for RecomputeScore.
func (s *OpportunitiesService) RecomputeOpportunityScore(input OpportunityIDInput) (OpportunityDetail, error) {
	return s.RecomputeScore(input)
}

type opportunityDimensionScore struct {
	score       float64
	evidenceIDs []string
	method      string
}

func opportunitiesUniqueStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0)
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func (s *OpportunitiesService) recomputeSnapshot(ctx context.Context, repo *repositories.Opportunities, opportunityID string) error {
	rows, err := repo.ListDimensionAssessments(ctx, opportunityID)
	if err != nil {
		return internalError(err)
	}
	grouped := map[string][]repositories.OpportunityDimensionAssessmentRow{}
	for _, row := range rows {
		grouped[row.Dimension] = append(grouped[row.Dimension], row)
	}

	dimensions := map[string]opportunityDimensionScore{}
	dimensionEvidence := map[string][]string{}
	dimensionConfidences := make([]float64, 0)
	for _, dimension := range opportunity.Dimensions {
		entries := grouped[dimension]
		if len(entries) == 0 {
			continue
		}
		valid := make([]repositories.OpportunityDimensionAssessmentRow, 0, len(entries))
		for _, entry := range entries {
			if math.IsNaN(entry.Score) || math.IsInf(entry.Score, 0) || entry.Score < 0 || entry.Score > 100 {
				continue
			}
			if len(opportunitiesUniqueStrings(entry.EvidenceIDs)) == 0 {
				continue
			}
			valid = append(valid, entry)
		}
		if len(valid) == 0 {
			continue
		}
		sum := 0.0
		for _, entry := range valid {
			sum += entry.Score
		}
		score := opportunitiesRound(sum/float64(len(valid)), 1)
		evidenceIDs := make([]string, 0)
		for _, entry := range valid {
			evidenceIDs = append(evidenceIDs, entry.EvidenceIDs...)
		}
		evidenceIDs = opportunitiesUniqueStrings(evidenceIDs)
		if len(evidenceIDs) == 0 {
			continue
		}
		confidenceSum := 0.0
		for _, entry := range valid {
			if entry.Confidence == nil {
				confidenceSum += 0.5
			} else {
				confidenceSum += opportunitiesClamp01(*entry.Confidence)
			}
		}
		dimensionConfidences = append(dimensionConfidences, confidenceSum/float64(len(valid)))
		methods := make([]string, 0, len(valid))
		for _, entry := range valid {
			methods = append(methods, entry.Method)
		}
		methods = opportunitiesUniqueStrings(methods)
		dimensions[dimension] = opportunityDimensionScore{
			score:       score,
			evidenceIDs: evidenceIDs,
			method:      strings.Join(methods, "+"),
		}
		dimensionEvidence[dimension] = evidenceIDs
	}

	averageConfidence := 0.0
	if len(dimensionConfidences) > 0 {
		sum := 0.0
		for _, value := range dimensionConfidences {
			sum += value
		}
		averageConfidence = opportunitiesRound(sum/float64(len(dimensionConfidences)), 4)
	}

	scores := make(opportunity.Scores, len(dimensions))
	for dimension, entry := range dimensions {
		scores[dimension] = entry.score
	}
	scored, err := opportunity.ScoreOpportunity(opportunity.ScoreInput{
		OpportunityID:      opportunityID,
		Dimensions:         scores,
		EvidenceConfidence: averageConfidence,
		DimensionEvidence:  dimensionEvidence,
	})
	if err != nil {
		return internalError(err)
	}
	// Below minimum coverage the opportunity stays unrated: no total score.
	status := scored.Status
	totalScore := scored.TotalScore
	if status == "insufficient_data" {
		totalScore = nil
	}
	var scorePtr *float64
	if totalScore != nil {
		value := *totalScore
		scorePtr = &value
	}

	drafts := make([]repositories.OpportunityScoreDraftRow, 0)
	for _, dimension := range opportunity.Dimensions {
		entry, ok := dimensions[dimension]
		if !ok {
			continue
		}
		scoreValue, ok := scored.Dimensions[dimension]
		if !ok {
			continue
		}
		explanation := ""
		if entry.method != "" {
			explanation = "method=" + entry.method + "; "
		}
		explanation += "coverage=" + strconv.FormatFloat(scored.Coverage, 'f', -1, 64) + "; status=" + status
		confidenceValue := averageConfidence
		explanationValue := explanation
		drafts = append(drafts, repositories.OpportunityScoreDraftRow{
			ID:          s.createID(),
			Dimension:   dimension,
			Score:       scoreValue,
			Weight:      opportunity.Weights[dimension],
			Confidence:  &confidenceValue,
			Explanation: &explanationValue,
			EvidenceIDs: entry.evidenceIDs,
		})
	}
	if _, err := repo.ReplaceScoreSnapshot(ctx, opportunityID, scorePtr, drafts, s.now()); err != nil {
		return internalError(err)
	}
	return nil
}
