package services

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/keywords"
)

// Keyword mirrors KeywordSchema.
type Keyword struct {
	ID             string  `json:"id"`
	Term           string  `json:"term"`
	NormalizedTerm string  `json:"normalizedTerm"`
	MarketID       *string `json:"marketId,omitempty"`
}

// KeywordObservation mirrors KeywordObservationSchema.
type KeywordObservation struct {
	ID           string   `json:"id"`
	KeywordID    string   `json:"keywordId"`
	ObservedAt   string   `json:"observedAt"`
	SearchVolume *int     `json:"searchVolume,omitempty"`
	TrendIndex   *float64 `json:"trendIndex,omitempty"`
	SourceID     string   `json:"sourceId"`
	EvidenceID   *string  `json:"evidenceId,omitempty"`
}

// KeywordMetricEstimate mirrors KeywordMetricEstimateSchema.
type KeywordMetricEstimate struct {
	ID          string   `json:"id"`
	KeywordID   string   `json:"keywordId"`
	PlatformID  *string  `json:"platformId,omitempty"`
	MarketID    *string  `json:"marketId,omitempty"`
	Metric      string   `json:"metric"`
	Value       float64  `json:"value"`
	Unit        *string  `json:"unit,omitempty"`
	PeriodStart *string  `json:"periodStart,omitempty"`
	PeriodEnd   *string  `json:"periodEnd,omitempty"`
	ObservedAt  *string  `json:"observedAt,omitempty"`
	SourceID    string   `json:"sourceId"`
	Method      string   `json:"method"`
	Confidence  *float64 `json:"confidence,omitempty"`
	EvidenceID  *string  `json:"evidenceId,omitempty"`
	CreatedAt   string   `json:"createdAt"`
}

// KeywordSerpResult mirrors KeywordSerpResultSchema.
type KeywordSerpResult struct {
	ID                string   `json:"id"`
	SnapshotID        string   `json:"snapshotId"`
	Position          int      `json:"position"`
	Page              *int     `json:"page,omitempty"`
	ResultType        string   `json:"resultType"`
	ListingID         *string  `json:"listingId,omitempty"`
	Platform          string   `json:"platform"`
	ListingExternalID string   `json:"listingExternalId"`
	Title             *string  `json:"title,omitempty"`
	URL               *string  `json:"url,omitempty"`
	Price             *float64 `json:"price,omitempty"`
	Currency          *string  `json:"currency,omitempty"`
	Rating            *float64 `json:"rating,omitempty"`
	ReviewCount       *int     `json:"reviewCount,omitempty"`
	EvidenceID        *string  `json:"evidenceId,omitempty"`
}

// KeywordSerpSnapshot mirrors KeywordSerpSnapshotSchema.
type KeywordSerpSnapshot struct {
	ID           string              `json:"id"`
	KeywordID    string              `json:"keywordId"`
	PlatformID   string              `json:"platformId"`
	MarketID     *string             `json:"marketId,omitempty"`
	QueryText    string              `json:"queryText"`
	ObservedAt   string              `json:"observedAt"`
	SourceTaskID *string             `json:"sourceTaskId,omitempty"`
	PageIndex    *int                `json:"pageIndex,omitempty"`
	EvidenceID   *string             `json:"evidenceId,omitempty"`
	CreatedAt    string              `json:"createdAt"`
	Results      []KeywordSerpResult `json:"results"`
}

// KeywordSummary mirrors KeywordSummarySchema.
type KeywordSummary struct {
	ID                 string   `json:"id"`
	Term               string   `json:"term"`
	NormalizedTerm     string   `json:"normalizedTerm"`
	MarketID           *string  `json:"marketId,omitempty"`
	SnapshotCount      int      `json:"snapshotCount"`
	ResultCount        int      `json:"resultCount"`
	ProductCount       int      `json:"productCount"`
	LatestObservedAt   *string  `json:"latestObservedAt,omitempty"`
	Platforms          []string `json:"platforms"`
	BestRank           *int     `json:"bestRank,omitempty"`
	LatestSearchVolume *int     `json:"latestSearchVolume,omitempty"`
	LatestTrendIndex   *float64 `json:"latestTrendIndex,omitempty"`
	LatestMetricAt     *string  `json:"latestMetricAt,omitempty"`
}

// KeywordListResult mirrors KeywordListResultSchema.
type KeywordListResult struct {
	Items []KeywordSummary `json:"items"`
	Total int              `json:"total"`
}

// KeywordProductRank mirrors KeywordProductRankSchema.
type KeywordProductRank struct {
	ProductID            string   `json:"productId"`
	ProductName          string   `json:"productName"`
	BestRank             int      `json:"bestRank"`
	LatestRank           int      `json:"latestRank"`
	Appearances          int      `json:"appearances"`
	SponsoredAppearances int      `json:"sponsoredAppearances"`
	LastSeenAt           string   `json:"lastSeenAt"`
	Platforms            []string `json:"platforms"`
}

// KeywordRelatedTerm mirrors KeywordRelatedTermSchema.
type KeywordRelatedTerm struct {
	KeywordID      string  `json:"keywordId"`
	Term           string  `json:"term"`
	MarketID       *string `json:"marketId,omitempty"`
	SharedProducts int     `json:"sharedProducts"`
	SharedListings int     `json:"sharedListings"`
}

// KeywordCluster mirrors KeywordClusterSchema.
type KeywordCluster struct {
	Label  string   `json:"label"`
	Terms  []string `json:"terms"`
	Method string   `json:"method"`
}

// KeywordIntent mirrors KeywordIntentSchema.
type KeywordIntent struct {
	Value        string   `json:"value"`
	Method       string   `json:"method"`
	MatchedTerms []string `json:"matchedTerms"`
}

// KeywordTrendSummary mirrors KeywordTrendSummarySchema.
type KeywordTrendSummary struct {
	Direction     string   `json:"direction"`
	Method        string   `json:"method"`
	PointCount    int      `json:"pointCount"`
	LatestValue   *float64 `json:"latestValue,omitempty"`
	PreviousValue *float64 `json:"previousValue,omitempty"`
	Delta         *float64 `json:"delta,omitempty"`
}

// KeywordDetail mirrors KeywordDetailSchema.
type KeywordDetail struct {
	Keyword         Keyword                 `json:"keyword"`
	Snapshots       []KeywordSerpSnapshot   `json:"snapshots"`
	Products        []KeywordProductRank    `json:"products"`
	Observations    []KeywordObservation    `json:"observations"`
	TrendPoints     []TrendObservation      `json:"trendPoints"`
	Estimates       []KeywordMetricEstimate `json:"estimates"`
	RelatedKeywords []KeywordRelatedTerm    `json:"relatedKeywords"`
	Clusters        []KeywordCluster        `json:"clusters"`
	Intent          *KeywordIntent          `json:"intent,omitempty"`
	TrendSummary    *KeywordTrendSummary    `json:"trendSummary,omitempty"`
}

// ProductKeywordInsight mirrors ProductKeywordInsightSchema.
type ProductKeywordInsight struct {
	KeywordID          string                 `json:"keywordId"`
	Term               string                 `json:"term"`
	MarketID           *string                `json:"marketId,omitempty"`
	Origin             string                 `json:"origin,omitempty"`
	Status             string                 `json:"status,omitempty"`
	SourceKind         string                 `json:"sourceKind"`
	Confidence         *float64               `json:"confidence,omitempty"`
	LatestSearchVolume *int                   `json:"latestSearchVolume,omitempty"`
	LatestTrendIndex   *float64               `json:"latestTrendIndex,omitempty"`
	LatestMetricAt     *string                `json:"latestMetricAt,omitempty"`
	LatestEstimate     *KeywordMetricEstimate `json:"latestEstimate,omitempty"`
}

// ProductObservedKeyword mirrors ProductObservedKeywordSchema.
type ProductObservedKeyword struct {
	KeywordID            string   `json:"keywordId"`
	Term                 string   `json:"term"`
	MarketID             *string  `json:"marketId,omitempty"`
	BestRank             int      `json:"bestRank"`
	LatestRank           int      `json:"latestRank"`
	Appearances          int      `json:"appearances"`
	SponsoredAppearances int      `json:"sponsoredAppearances"`
	LastSeenAt           string   `json:"lastSeenAt"`
	Platforms            []string `json:"platforms"`
	LatestEvidenceID     *string  `json:"latestEvidenceId,omitempty"`
}

// ProductKeywordsResult mirrors ProductKeywordsResultSchema.
type ProductKeywordsResult struct {
	ProductID string                   `json:"productId"`
	Keywords  []ProductKeywordInsight  `json:"keywords"`
	Observed  []ProductObservedKeyword `json:"observed"`
}

// KeywordsListInput mirrors KeywordListInputSchema.
type KeywordsListInput struct {
	Query      string `json:"query,omitempty"`
	MarketID   string `json:"marketId,omitempty"`
	PlatformID string `json:"platformId,omitempty"`
	Limit      int    `json:"limit,omitempty"`
	Offset     int    `json:"offset,omitempty"`
}

// KeywordIDInput mirrors KeywordIdInputSchema.
type KeywordIDInput struct {
	ID string `json:"id"`
}

// ProductKeywordsInput mirrors ProductKeywordsInputSchema.
type ProductKeywordsInput struct {
	ProductID string `json:"productId"`
}

// KeywordMetricImportSource mirrors KeywordMetricImportSourceSchema.
type KeywordMetricImportSource struct {
	ID     string `json:"id"`
	Method string `json:"method"`
	URL    string `json:"url,omitempty"`
}

// KeywordMetricImportRequest mirrors KeywordMetricImportRequestSchema.
type KeywordMetricImportRequest struct {
	Format  string                    `json:"format"`
	Content string                    `json:"content"`
	Source  KeywordMetricImportSource `json:"source"`
}

// KeywordMetricImportResult mirrors KeywordMetricImportResultSchema.
type KeywordMetricImportResult struct {
	Inserted  int      `json:"inserted"`
	Updated   int      `json:"updated"`
	Unchanged int      `json:"unchanged"`
	Skipped   int      `json:"skipped"`
	Warnings  []string `json:"warnings"`
}

// KeywordsServiceOptions configures KeywordsService; useful for tests.
type KeywordsServiceOptions struct {
	DB  *sql.DB
	Now func() string
}

// KeywordsService exposes keyword research bindings to the frontend.
type KeywordsService struct {
	db       *sql.DB
	keywords *repositories.Keywords
	products *repositories.Products
	now      func() string
}

// NewKeywordsService creates a KeywordsService backed by db.
func NewKeywordsService(db *sql.DB) *KeywordsService {
	return NewKeywordsServiceWithOptions(KeywordsServiceOptions{DB: db})
}

// NewKeywordsServiceWithOptions creates a KeywordsService with an injectable clock.
func NewKeywordsServiceWithOptions(opts KeywordsServiceOptions) *KeywordsService {
	now := opts.Now
	if now == nil {
		now = nowISO
	}
	svc := &KeywordsService{db: opts.DB, now: now}
	if opts.DB != nil {
		svc.keywords = repositories.NewKeywords(opts.DB)
		svc.products = repositories.NewProducts(opts.DB)
	}
	return svc
}

func (s *KeywordsService) requireStore() (*repositories.Keywords, *repositories.Products, error) {
	if s == nil || s.db == nil || s.keywords == nil || s.products == nil {
		return nil, nil, apperr.New(apperr.CodeInternal, "database is not configured")
	}
	return s.keywords, s.products, nil
}

func keywordFromRecord(record repositories.KeywordRecord) Keyword {
	return Keyword{
		ID:             record.ID,
		Term:           record.Term,
		NormalizedTerm: record.NormalizedTerm,
		MarketID:       record.MarketID,
	}
}

func observationFromRecord(record repositories.KeywordObservationRecord) KeywordObservation {
	return KeywordObservation{
		ID:           record.ID,
		KeywordID:    record.KeywordID,
		ObservedAt:   record.ObservedAt,
		SearchVolume: record.SearchVolume,
		TrendIndex:   record.TrendIndex,
		SourceID:     record.SourceID,
		EvidenceID:   record.EvidenceID,
	}
}

func trendFromRecord(record repositories.TrendObservationRecord) TrendObservation {
	return TrendObservation{
		ID:          record.ID,
		KeywordID:   record.KeywordID,
		PeriodStart: record.PeriodStart,
		PeriodEnd:   record.PeriodEnd,
		Value:       record.Value,
		SourceID:    record.SourceID,
		EvidenceID:  record.EvidenceID,
	}
}

func estimateFromRecord(record repositories.KeywordEstimateRecord) KeywordMetricEstimate {
	return KeywordMetricEstimate{
		ID:          record.ID,
		KeywordID:   record.KeywordID,
		PlatformID:  record.PlatformID,
		MarketID:    record.MarketID,
		Metric:      record.Metric,
		Value:       record.Value,
		Unit:        record.Unit,
		PeriodStart: record.PeriodStart,
		PeriodEnd:   record.PeriodEnd,
		ObservedAt:  record.ObservedAt,
		SourceID:    record.SourceID,
		Method:      record.Method,
		Confidence:  record.Confidence,
		EvidenceID:  record.EvidenceID,
		CreatedAt:   record.CreatedAt,
	}
}

func snapshotsFromRecords(records []repositories.KeywordSerpSnapshotRecord) []KeywordSerpSnapshot {
	out := make([]KeywordSerpSnapshot, 0, len(records))
	for _, record := range records {
		results := make([]KeywordSerpResult, 0, len(record.Results))
		for _, result := range record.Results {
			results = append(results, KeywordSerpResult{
				ID:                result.ID,
				SnapshotID:        result.SnapshotID,
				Position:          result.Position,
				Page:              result.Page,
				ResultType:        result.ResultType,
				ListingID:         result.ListingID,
				Platform:          result.Platform,
				ListingExternalID: result.ListingExternalID,
				Title:             result.Title,
				URL:               result.URL,
				Price:             result.Price,
				Currency:          result.Currency,
				Rating:            result.Rating,
				ReviewCount:       result.ReviewCount,
				EvidenceID:        result.EvidenceID,
			})
		}
		out = append(out, KeywordSerpSnapshot{
			ID:           record.ID,
			KeywordID:    record.KeywordID,
			PlatformID:   record.PlatformID,
			MarketID:     record.MarketID,
			QueryText:    record.QueryText,
			ObservedAt:   record.ObservedAt,
			SourceTaskID: record.SourceTaskID,
			PageIndex:    record.PageIndex,
			EvidenceID:   record.EvidenceID,
			CreatedAt:    record.CreatedAt,
			Results:      results,
		})
	}
	return out
}

func productRanksFromRecords(records []repositories.KeywordProductRankRecord) []KeywordProductRank {
	out := make([]KeywordProductRank, 0, len(records))
	for _, record := range records {
		platforms := record.Platforms
		if platforms == nil {
			platforms = make([]string, 0)
		}
		out = append(out, KeywordProductRank{
			ProductID:            record.ProductID,
			ProductName:          record.ProductName,
			BestRank:             record.BestRank,
			LatestRank:           record.LatestRank,
			Appearances:          record.Appearances,
			SponsoredAppearances: record.SponsoredAppearances,
			LastSeenAt:           record.LastSeenAt,
			Platforms:            platforms,
		})
	}
	return out
}

func keywordParseTimestamp(value string) float64 {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return math.Inf(-1)
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.000Z",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return float64(parsed.UnixMilli())
		}
	}
	return math.Inf(-1)
}

func nullableKeywordArg(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullableKeywordFloatArg(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}

func keywordEstimateTimestamp(estimate KeywordMetricEstimate) string {
	if estimate.ObservedAt != nil {
		return *estimate.ObservedAt
	}
	return estimate.CreatedAt
}

func keywordEstimateComesBefore(left, right KeywordMetricEstimate) bool {
	leftTS := keywordParseTimestamp(keywordEstimateTimestamp(left))
	rightTS := keywordParseTimestamp(keywordEstimateTimestamp(right))
	if leftTS != rightTS {
		return leftTS > rightTS
	}
	leftCreated := keywordParseTimestamp(left.CreatedAt)
	rightCreated := keywordParseTimestamp(right.CreatedAt)
	if leftCreated != rightCreated {
		return leftCreated > rightCreated
	}
	return left.ID > right.ID
}

func keywordLatestEstimateFor(estimates []KeywordMetricEstimate, metric string) *KeywordMetricEstimate {
	filtered := make([]KeywordMetricEstimate, 0)
	for _, estimate := range estimates {
		if estimate.Metric == metric {
			filtered = append(filtered, estimate)
		}
	}
	if len(filtered) == 0 {
		return nil
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		return keywordEstimateComesBefore(filtered[i], filtered[j])
	})
	result := filtered[0]
	return &result
}

func keywordLatestMetricTimestamp(values []string) *string {
	var latest *string
	latestValue := math.Inf(-1)
	for _, value := range values {
		parsed := keywordParseTimestamp(value)
		if parsed > latestValue {
			copied := value
			latest = &copied
			latestValue = parsed
		}
	}
	return latest
}

type keywordMetricEnrichment struct {
	LatestSearchVolume *int
	LatestTrendIndex   *float64
	LatestMetricAt     *string
	LatestEstimate     *KeywordMetricEstimate
}

func (s *KeywordsService) loadMetricEnrichment(ctx context.Context, repo *repositories.Keywords, ids []string) (map[string]keywordMetricEnrichment, error) {
	unique := make([]string, 0, len(ids))
	seen := map[string]struct{}{}
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		unique = append(unique, trimmed)
	}
	out := map[string]keywordMetricEnrichment{}
	if len(unique) == 0 {
		return out, nil
	}
	volumeObservations, err := repo.LatestObservations(ctx, unique, "searchVolume")
	if err != nil {
		return nil, err
	}
	trendObservations, err := repo.LatestObservations(ctx, unique, "trendIndex")
	if err != nil {
		return nil, err
	}
	allEstimates, err := repo.LatestEstimatesByKeywordIDs(ctx, unique)
	if err != nil {
		return nil, err
	}
	volumeByID := map[string]KeywordObservation{}
	for _, record := range volumeObservations {
		volumeByID[record.KeywordID] = observationFromRecord(record)
	}
	trendByID := map[string]KeywordObservation{}
	for _, record := range trendObservations {
		trendByID[record.KeywordID] = observationFromRecord(record)
	}
	estimatesByID := map[string][]KeywordMetricEstimate{}
	for _, record := range allEstimates {
		estimatesByID[record.KeywordID] = append(estimatesByID[record.KeywordID], estimateFromRecord(record))
	}

	for _, keywordID := range unique {
		volumeObservation, hasVolumeObservation := volumeByID[keywordID]
		trendObservation, hasTrendObservation := trendByID[keywordID]
		estimates := estimatesByID[keywordID]
		volumeEstimate := keywordLatestEstimateFor(estimates, "search_volume")
		trendEstimate := keywordLatestEstimateFor(estimates, "trend_index")

		var latestSearchVolume *int
		if hasVolumeObservation {
			latestSearchVolume = volumeObservation.SearchVolume
		}
		if volumeEstimate != nil &&
			(latestSearchVolume == nil || keywordParseTimestamp(keywordEstimateTimestamp(*volumeEstimate)) > keywordParseTimestamp(volumeObservation.ObservedAt)) {
			if volumeEstimate.Value >= 0 && math.Trunc(volumeEstimate.Value) == volumeEstimate.Value && volumeEstimate.Value <= 1e15 {
				value := int(volumeEstimate.Value)
				latestSearchVolume = &value
			}
		}

		var latestTrendIndex *float64
		if hasTrendObservation {
			latestTrendIndex = trendObservation.TrendIndex
		}
		if trendEstimate != nil &&
			(latestTrendIndex == nil || keywordParseTimestamp(keywordEstimateTimestamp(*trendEstimate)) > keywordParseTimestamp(trendObservation.ObservedAt)) {
			value := trendEstimate.Value
			latestTrendIndex = &value
		}

		timestamps := make([]string, 0)
		if hasVolumeObservation {
			timestamps = append(timestamps, volumeObservation.ObservedAt)
		}
		if hasTrendObservation {
			timestamps = append(timestamps, trendObservation.ObservedAt)
		}
		for _, estimate := range estimates {
			timestamps = append(timestamps, keywordEstimateTimestamp(estimate))
		}
		latestMetricAt := keywordLatestMetricTimestamp(timestamps)
		var latestEstimate *KeywordMetricEstimate
		if len(estimates) > 0 {
			sorted := append([]KeywordMetricEstimate(nil), estimates...)
			sort.SliceStable(sorted, func(i, j int) bool {
				return keywordEstimateComesBefore(sorted[i], sorted[j])
			})
			value := sorted[0]
			latestEstimate = &value
		}
		out[keywordID] = keywordMetricEnrichment{
			LatestSearchVolume: latestSearchVolume,
			LatestTrendIndex:   latestTrendIndex,
			LatestMetricAt:     latestMetricAt,
			LatestEstimate:     latestEstimate,
		}
	}
	return out, nil
}

// List returns a paginated keyword library with metric enrichment.
func (s *KeywordsService) List(input KeywordsListInput) (KeywordListResult, error) {
	repo, _, err := s.requireStore()
	if err != nil {
		return KeywordListResult{}, err
	}
	query := strings.TrimSpace(input.Query)
	if len(query) > 200 {
		return KeywordListResult{}, invalidInput("query must be at most 200 characters")
	}
	if input.Limit < 0 {
		return KeywordListResult{}, invalidInput("limit must be positive")
	}
	if input.Limit > 100 {
		return KeywordListResult{}, invalidInput("limit must be at most 100")
	}
	if input.Offset < 0 {
		return KeywordListResult{}, invalidInput("offset must be non-negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	page, err := repo.ListSummaryPage(context.Background(), repositories.KeywordListQuery{
		Query:      query,
		MarketID:   strings.TrimSpace(input.MarketID),
		PlatformID: strings.TrimSpace(input.PlatformID),
		Limit:      limit,
		Offset:     input.Offset,
	})
	if err != nil {
		return KeywordListResult{}, internalError(err)
	}
	ids := make([]string, 0, len(page.Items))
	for _, item := range page.Items {
		ids = append(ids, item.ID)
	}
	enrichment, err := s.loadMetricEnrichment(context.Background(), repo, ids)
	if err != nil {
		return KeywordListResult{}, internalError(err)
	}
	items := make([]KeywordSummary, 0, len(page.Items))
	for _, item := range page.Items {
		platforms := item.Platforms
		if platforms == nil {
			platforms = make([]string, 0)
		}
		summary := KeywordSummary{
			ID:               item.ID,
			Term:             item.Term,
			NormalizedTerm:   item.NormalizedTerm,
			MarketID:         item.MarketID,
			SnapshotCount:    item.SnapshotCount,
			ResultCount:      item.ResultCount,
			ProductCount:     item.ProductCount,
			LatestObservedAt: item.LatestObservedAt,
			Platforms:        platforms,
			BestRank:         item.BestRank,
		}
		if metrics, ok := enrichment[item.ID]; ok {
			summary.LatestSearchVolume = metrics.LatestSearchVolume
			summary.LatestTrendIndex = metrics.LatestTrendIndex
			summary.LatestMetricAt = metrics.LatestMetricAt
		}
		items = append(items, summary)
	}
	return KeywordListResult{Items: items, Total: page.Total}, nil
}

// ListKeywords is an alias for List.
func (s *KeywordsService) ListKeywords(input KeywordsListInput) (KeywordListResult, error) {
	return s.List(input)
}

// Get returns the keyword detail projection.
func (s *KeywordsService) Get(input KeywordIDInput) (KeywordDetail, error) {
	repo, _, err := s.requireStore()
	if err != nil {
		return KeywordDetail{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return KeywordDetail{}, invalidInput("keyword id is required")
	}
	ctx := context.Background()
	record, err := repo.FindKeywordByID(ctx, id)
	if err != nil {
		return KeywordDetail{}, wrapRepoError(err, "keyword not found", map[string]any{"id": id})
	}
	snapshots, err := repo.ListSnapshots(ctx, id, 20)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	products, err := repo.ListProductsForKeyword(ctx, id, 50)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	observations, err := repo.ListObservations(ctx, []string{id}, 100)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	trends, err := repo.ListTrends(ctx, []string{id}, 100)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	estimates, err := repo.ListEstimatesByKeyword(ctx, id, 100)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	cooccurrences, err := repo.ListCooccurrenceForKeyword(ctx, id, 20)
	if err != nil {
		return KeywordDetail{}, internalError(err)
	}
	observationDTOs := make([]KeywordObservation, 0, len(observations))
	for _, observation := range observations {
		observationDTOs = append(observationDTOs, observationFromRecord(observation))
	}
	trendDTOs := make([]TrendObservation, 0, len(trends))
	for _, trend := range trends {
		trendDTOs = append(trendDTOs, trendFromRecord(trend))
	}
	estimateDTOs := make([]KeywordMetricEstimate, 0, len(estimates))
	for _, estimate := range estimates {
		estimateDTOs = append(estimateDTOs, estimateFromRecord(estimate))
	}
	related := make([]KeywordRelatedTerm, 0, len(cooccurrences))
	for _, item := range cooccurrences {
		related = append(related, KeywordRelatedTerm{
			KeywordID:      item.KeywordID,
			Term:           item.Term,
			MarketID:       item.MarketID,
			SharedProducts: item.SharedProducts,
			SharedListings: item.SharedListings,
		})
	}
	intent := keywordIntentForTerm(record.Term)
	trendSummary := keywordTrendSummaryFor(observationDTOs, trendDTOs)
	return KeywordDetail{
		Keyword:         keywordFromRecord(*record),
		Snapshots:       snapshotsFromRecords(snapshots),
		Products:        productRanksFromRecords(products),
		Observations:    observationDTOs,
		TrendPoints:     trendDTOs,
		Estimates:       estimateDTOs,
		RelatedKeywords: related,
		Clusters:        keywordClustersFor(related, record.Term),
		Intent:          &intent,
		TrendSummary:    &trendSummary,
	}, nil
}

var keywordIntentHeuristics = []struct {
	value string
	terms []string
}{
	{
		value: "transactional",
		terms: []string{"buy", "cheap", "for sale", "sale", "discount", "deal", "coupon", "wholesale", "price", "free shipping"},
	},
	{
		value: "commercial",
		terms: []string{"best", "top", "review", "reviews", "vs", "compare", "comparison", "alternative", "alternatives"},
	},
	{
		value: "informational",
		terms: []string{"how", "what", "why", "guide", "tips", "ideas", "diy", "tutorial", "meaning"},
	},
	{
		value: "navigational",
		terms: []string{"amazon", "etsy", "temu", "walmart", "target", "official", "login"},
	},
}

// keywordIntentForTerm classifies a term with a deterministic token heuristic.
// It is deliberately a heuristic, not a claim about actual search intent.
func keywordIntentForTerm(term string) KeywordIntent {
	lower := " " + strings.ToLower(strings.Join(keywords.KeywordTokens(term), " ")) + " "
	for _, category := range keywordIntentHeuristics {
		matched := make([]string, 0)
		for _, candidate := range category.terms {
			if strings.Contains(lower, " "+strings.ToLower(candidate)+" ") {
				if len(matched) == 0 || matched[len(matched)-1] != candidate {
					matched = append(matched, candidate)
				}
			}
		}
		if len(matched) > 0 {
			return KeywordIntent{Value: category.value, Method: "token_heuristic_v1", MatchedTerms: matched}
		}
	}
	return KeywordIntent{Value: "unknown", Method: "token_heuristic_v1", MatchedTerms: []string{}}
}

func keywordClustersFor(related []KeywordRelatedTerm, targetTerm string) []KeywordCluster {
	if len(related) == 0 {
		return make([]KeywordCluster, 0)
	}
	type clusterItem struct {
		id   string
		term string
	}
	items := []clusterItem{{id: "__target__", term: targetTerm}}
	termByID := make(map[string]string, len(related)+1)
	termByID["__target__"] = targetTerm
	for _, item := range related {
		termByID[item.KeywordID] = item.Term
		items = append(items, clusterItem{id: item.KeywordID, term: item.Term})
	}
	tokenIDs := map[string][]string{}
	for _, item := range items {
		seenTokens := map[string]struct{}{}
		for _, token := range keywords.KeywordTokens(item.term) {
			if _, seen := seenTokens[token]; seen {
				continue
			}
			seenTokens[token] = struct{}{}
			tokenIDs[token] = append(tokenIDs[token], item.id)
		}
	}
	tokens := make([]string, 0, len(tokenIDs))
	for token, ids := range tokenIDs {
		if len(ids) >= 2 {
			tokens = append(tokens, token)
		}
	}
	sort.Slice(tokens, func(i, j int) bool {
		if len(tokenIDs[tokens[i]]) != len(tokenIDs[tokens[j]]) {
			return len(tokenIDs[tokens[i]]) > len(tokenIDs[tokens[j]])
		}
		return tokens[i] < tokens[j]
	})
	assigned := map[string]struct{}{}
	clusters := make([]KeywordCluster, 0)
	for _, token := range tokens {
		terms := make([]string, 0)
		for _, keywordID := range tokenIDs[token] {
			if _, already := assigned[keywordID]; already {
				continue
			}
			assigned[keywordID] = struct{}{}
			terms = append(terms, termByID[keywordID])
		}
		if len(terms) < 2 {
			continue
		}
		sort.Strings(terms)
		clusters = append(clusters, KeywordCluster{
			Label:  token,
			Terms:  terms,
			Method: "token_overlap_v1",
		})
		if len(clusters) >= 5 {
			break
		}
	}
	return clusters
}

func keywordTrendDirection(latest, previous float64) (string, float64) {
	delta := latest - previous
	threshold := math.Abs(previous) * 0.02
	if threshold < 0.000001 {
		threshold = 0.000001
	}
	switch {
	case delta > threshold:
		return "rising", delta
	case delta < -threshold:
		return "declining", delta
	default:
		return "stable", delta
	}
}

// keywordTrendSummaryFor derives a direction only from persisted points. It
// prefers trend observations, then falls back to trend-index observations.
func keywordTrendSummaryFor(observations []KeywordObservation, trendPoints []TrendObservation) KeywordTrendSummary {
	points := append([]TrendObservation(nil), trendPoints...)
	sort.Slice(points, func(i, j int) bool {
		left := keywordParseTimestamp(points[i].PeriodStart)
		right := keywordParseTimestamp(points[j].PeriodStart)
		if left != right {
			return left > right
		}
		return points[i].ID < points[j].ID
	})
	if len(points) >= 2 {
		latest, previous := points[0].Value, points[1].Value
		direction, delta := keywordTrendDirection(latest, previous)
		return KeywordTrendSummary{
			Direction:     direction,
			Method:        "trend_observations",
			PointCount:    len(points),
			LatestValue:   &latest,
			PreviousValue: &previous,
			Delta:         &delta,
		}
	}
	if len(points) == 1 {
		latest := points[0].Value
		return KeywordTrendSummary{
			Direction:   "unknown",
			Method:      "trend_observations",
			PointCount:  1,
			LatestValue: &latest,
		}
	}
	indexPoints := make([]KeywordObservation, 0)
	for _, observation := range observations {
		if observation.TrendIndex != nil {
			indexPoints = append(indexPoints, observation)
		}
	}
	sort.Slice(indexPoints, func(i, j int) bool {
		left := keywordParseTimestamp(indexPoints[i].ObservedAt)
		right := keywordParseTimestamp(indexPoints[j].ObservedAt)
		if left != right {
			return left > right
		}
		return indexPoints[i].ID < indexPoints[j].ID
	})
	if len(indexPoints) >= 2 {
		latest, previous := *indexPoints[0].TrendIndex, *indexPoints[1].TrendIndex
		direction, delta := keywordTrendDirection(latest, previous)
		return KeywordTrendSummary{
			Direction:     direction,
			Method:        "keyword_observations",
			PointCount:    len(indexPoints),
			LatestValue:   &latest,
			PreviousValue: &previous,
			Delta:         &delta,
		}
	}
	if len(indexPoints) == 1 {
		latest := *indexPoints[0].TrendIndex
		return KeywordTrendSummary{
			Direction:   "unknown",
			Method:      "keyword_observations",
			PointCount:  1,
			LatestValue: &latest,
		}
	}
	return KeywordTrendSummary{
		Direction:  "unknown",
		Method:     "insufficient_data",
		PointCount: 0,
	}
}

// GetKeyword is an alias for Get.
func (s *KeywordsService) GetKeyword(input KeywordIDInput) (KeywordDetail, error) {
	return s.Get(input)
}

func (s *KeywordsService) buildProductKeywords(ctx context.Context, repo *repositories.Keywords, productID string) (ProductKeywordsResult, error) {
	observedRecords, err := repo.ListObservedForProduct(ctx, productID)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	observed := make([]ProductObservedKeyword, 0, len(observedRecords))
	for _, record := range observedRecords {
		platforms := record.Platforms
		if platforms == nil {
			platforms = make([]string, 0)
		}
		observed = append(observed, ProductObservedKeyword{
			KeywordID:            record.KeywordID,
			Term:                 record.Term,
			MarketID:             record.MarketID,
			BestRank:             record.BestRank,
			LatestRank:           record.LatestRank,
			Appearances:          record.Appearances,
			SponsoredAppearances: record.SponsoredAppearances,
			LastSeenAt:           record.LastSeenAt,
			Platforms:            platforms,
			LatestEvidenceID:     record.LatestEvidenceID,
		})
	}
	links, err := repo.ListProductKeywordLinks(ctx, productID)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	keywordIDs := make([]string, 0, len(links)+len(observed))
	seenIDs := map[string]struct{}{}
	for _, link := range links {
		if _, ok := seenIDs[link.KeywordID]; !ok {
			seenIDs[link.KeywordID] = struct{}{}
			keywordIDs = append(keywordIDs, link.KeywordID)
		}
	}
	for _, row := range observedRecords {
		if _, ok := seenIDs[row.KeywordID]; !ok {
			seenIDs[row.KeywordID] = struct{}{}
			keywordIDs = append(keywordIDs, row.KeywordID)
		}
	}
	keywordRecords, err := repo.ListKeywordsByIDs(ctx, keywordIDs)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	keywordByID := make(map[string]repositories.KeywordRecord, len(keywordRecords))
	for _, record := range keywordRecords {
		keywordByID[record.ID] = record
	}
	enrichment, err := s.loadMetricEnrichment(ctx, repo, keywordIDs)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	keywordsOut := make([]ProductKeywordInsight, 0, len(links))
	for _, link := range links {
		keywordRecord, ok := keywordByID[link.KeywordID]
		if !ok {
			continue
		}
		insight := ProductKeywordInsight{
			KeywordID:  link.KeywordID,
			Term:       keywordRecord.Term,
			MarketID:   keywordRecord.MarketID,
			Origin:     link.Origin,
			Status:     link.Status,
			SourceKind: link.SourceKind,
			Confidence: link.Confidence,
		}
		if metrics, ok := enrichment[link.KeywordID]; ok {
			insight.LatestSearchVolume = metrics.LatestSearchVolume
			insight.LatestTrendIndex = metrics.LatestTrendIndex
			insight.LatestMetricAt = metrics.LatestMetricAt
			insight.LatestEstimate = metrics.LatestEstimate
		}
		keywordsOut = append(keywordsOut, insight)
	}
	return ProductKeywordsResult{ProductID: productID, Keywords: keywordsOut, Observed: observed}, nil
}

// GetProductKeywords returns linked and observed keywords for one product.
func (s *KeywordsService) GetProductKeywords(input ProductKeywordsInput) (ProductKeywordsResult, error) {
	repo, products, err := s.requireStore()
	if err != nil {
		return ProductKeywordsResult{}, err
	}
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductKeywordsResult{}, invalidInput("product id is required")
	}
	ctx := context.Background()
	if _, err := products.Get(ctx, productID); err != nil {
		return ProductKeywordsResult{}, wrapRepoError(err, "PRODUCT_NOT_FOUND: product "+productID, map[string]any{
			"id": productID, "productId": productID, "reason": "PRODUCT_NOT_FOUND",
		})
	}
	return s.buildProductKeywords(ctx, repo, productID)
}

// ExtractProductKeywords derives proposed keyword links from the product's own
// listings and canonical fields, grouped by listing market.
func (s *KeywordsService) ExtractProductKeywords(input ProductKeywordsInput) (ProductKeywordsResult, error) {
	repo, products, err := s.requireStore()
	if err != nil {
		return ProductKeywordsResult{}, err
	}
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductKeywordsResult{}, invalidInput("product id is required")
	}
	ctx := context.Background()
	product, err := products.Get(ctx, productID)
	if err != nil {
		return ProductKeywordsResult{}, wrapRepoError(err, "PRODUCT_NOT_FOUND: product "+productID, map[string]any{
			"id": productID, "productId": productID, "reason": "PRODUCT_NOT_FOUND",
		})
	}
	listings, err := products.ListingsByProduct(ctx, productID)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	if len(listings) == 0 {
		return s.buildProductKeywords(ctx, repo, productID)
	}

	type keywordTextGroup struct {
		marketID     string
		titles       []string
		descriptions []string
		categories   []string
	}
	groups := make([]*keywordTextGroup, 0)
	groupByKey := map[string]*keywordTextGroup{}
	groupFor := func(rawMarketID *string) *keywordTextGroup {
		key := strings.TrimSpace(ptrStringValue(rawMarketID))
		if existing, ok := groupByKey[key]; ok {
			return existing
		}
		created := &keywordTextGroup{marketID: key}
		groupByKey[key] = created
		groups = append(groups, created)
		return created
	}
	for _, listing := range listings {
		group := groupFor(listing.MarketID)
		if strings.TrimSpace(listing.Title) != "" {
			group.titles = append(group.titles, listing.Title)
		}
		if listing.Description != nil && strings.TrimSpace(*listing.Description) != "" {
			group.descriptions = append(group.descriptions, *listing.Description)
		}
		if listing.Category != nil && strings.TrimSpace(*listing.Category) != "" {
			group.categories = append(group.categories, *listing.Category)
		}
	}

	existingLinkRecords, err := repo.ListProductKeywordLinks(ctx, productID)
	if err != nil {
		return ProductKeywordsResult{}, internalError(err)
	}
	existingLinks := make(map[string]repositories.ProductKeywordLinkRecord, len(existingLinkRecords))
	for _, link := range existingLinkRecords {
		existingLinks[link.KeywordID] = link
	}

	includeProductFields := len(groups) == 1
	now := s.now()
	for _, group := range groups {
		titles := append([]string(nil), group.titles...)
		descriptions := append([]string(nil), group.descriptions...)
		categories := append([]string(nil), group.categories...)
		if includeProductFields {
			titles = append([]string{product.CanonicalName}, titles...)
			if product.Description != nil && strings.TrimSpace(*product.Description) != "" {
				descriptions = append([]string{*product.Description}, descriptions...)
			}
			if product.CategoryID != nil && strings.TrimSpace(*product.CategoryID) != "" {
				categories = append([]string{*product.CategoryID}, categories...)
			}
		}
		candidates := keywords.ExtractCandidates(keywords.KeywordCandidateInput{
			Titles:       titles,
			Descriptions: descriptions,
			Categories:   categories,
		}, keywords.ExtractOptions{})
		for _, candidate := range candidates {
			term := keywords.NormalizeDisplay(candidate.Term)
			if term == "" {
				continue
			}
			keywordID, err := products.EnsureKeyword(ctx, term, group.marketID, now)
			if err != nil {
				return ProductKeywordsResult{}, internalError(err)
			}
			if existing, ok := existingLinks[keywordID]; ok &&
				(existing.Status == "confirmed" || existing.Status == "ignored") {
				continue
			}
			confidence := candidate.Confidence
			if err := products.UpsertKeywordLink(
				ctx, productID, keywordID, "derived", "proposed", candidate.SourceKind, &confidence, now,
			); err != nil {
				return ProductKeywordsResult{}, internalError(err)
			}
			existingLinks[keywordID] = repositories.ProductKeywordLinkRecord{
				ProductID:  productID,
				KeywordID:  keywordID,
				Origin:     "derived",
				Status:     "proposed",
				SourceKind: candidate.SourceKind,
				Confidence: &confidence,
			}
		}
	}
	return s.buildProductKeywords(ctx, repo, productID)
}

var keywordSourceIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

var keywordMetricNames = []string{"search_volume", "competition", "difficulty", "trend_index"}

func keywordMetricNameValid(value string) bool {
	for _, metric := range keywordMetricNames {
		if metric == value {
			return true
		}
	}
	return false
}

func keywordStableJSON(values ...any) string {
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(values); err != nil {
		return "[]"
	}
	return strings.TrimSuffix(buf.String(), "\n")
}

func keywordStableHashID(prefix, value string) string {
	sum := sha256.Sum256([]byte(value))
	return prefix + "-" + hex.EncodeToString(sum[:])[:32]
}

type keywordParsedMetricRow struct {
	Term        string
	Metric      string
	Value       float64
	MarketID    *string
	PlatformID  *string
	Unit        *string
	PeriodStart *string
	PeriodEnd   *string
	ObservedAt  *string
	Confidence  *float64
}

func keywordOptionalString(raw any, present bool, field string, issues *[]string) *string {
	if !present || raw == nil {
		return nil
	}
	value, ok := raw.(string)
	if !ok {
		*issues = append(*issues, field+" must be a string")
		return nil
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func keywordRecordValue(record map[string]any, keys ...string) (any, bool) {
	for _, key := range keys {
		if value, ok := record[key]; ok {
			return value, true
		}
	}
	return nil, false
}

var keywordDateOnlyPattern = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})$`)
var keywordDateTimePattern = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$`)

func keywordValidCalendarDate(year, month, day int) bool {
	if month < 1 || month > 12 || day < 1 {
		return false
	}
	leap := year%4 == 0 && (year%100 != 0 || year%400 == 0)
	days := []int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}
	if leap {
		days[1] = 29
	}
	return day <= days[month-1]
}

func keywordNormalizeISODate(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	if match := keywordDateOnlyPattern.FindStringSubmatch(trimmed); match != nil {
		year, _ := strconv.Atoi(match[1])
		month, _ := strconv.Atoi(match[2])
		day, _ := strconv.Atoi(match[3])
		if !keywordValidCalendarDate(year, month, day) {
			return nil
		}
		parsed, err := time.Parse("2006-01-02", trimmed)
		if err != nil {
			return nil
		}
		formatted := parsed.UTC().Format("2006-01-02T15:04:05.000Z")
		return &formatted
	}
	match := keywordDateTimePattern.FindStringSubmatch(trimmed)
	if match == nil {
		return nil
	}
	year, _ := strconv.Atoi(match[1])
	month, _ := strconv.Atoi(match[2])
	day, _ := strconv.Atoi(match[3])
	hour, _ := strconv.Atoi(match[4])
	minute, _ := strconv.Atoi(match[5])
	second, _ := strconv.Atoi(match[6])
	if !keywordValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59 {
		return nil
	}
	offset := match[7]
	if offset != "Z" {
		offsetHour, _ := strconv.Atoi(offset[1:3])
		offsetMinute, _ := strconv.Atoi(offset[4:6])
		if offsetHour > 23 || offsetMinute > 59 {
			return nil
		}
	}
	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return nil
	}
	formatted := parsed.UTC().Format("2006-01-02T15:04:05.000Z")
	return &formatted
}

func keywordParseNumeric(raw any) (float64, bool) {
	switch value := raw.(type) {
	case json.Number:
		parsed, err := value.Float64()
		if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return 0, false
		}
		return parsed, true
	case float64:
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return 0, false
		}
		return value, true
	case float32:
		v := float64(value)
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case int:
		return float64(value), true
	case int64:
		return float64(value), true
	case string:
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return 0, false
		}
		parsed, err := strconv.ParseFloat(trimmed, 64)
		if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return 0, false
		}
		return parsed, true
	default:
		return 0, false
	}
}

func keywordValidateMetricRow(raw any, rowNumber int) (keywordParsedMetricRow, string) {
	label := fmt.Sprintf("Row %d", rowNumber)
	record, ok := raw.(map[string]any)
	if !ok || record == nil {
		return keywordParsedMetricRow{}, label + ": row must be an object"
	}
	issues := make([]string, 0)
	termRaw, _ := keywordRecordValue(record, "term")
	term := ""
	if value, ok := termRaw.(string); !ok || strings.TrimSpace(keywords.NormalizeDisplay(value)) == "" {
		issues = append(issues, "term is required")
	} else {
		term = keywords.NormalizeDisplay(value)
	}

	metricRaw, _ := keywordRecordValue(record, "metric")
	metric := ""
	if value, ok := metricRaw.(string); !ok || strings.TrimSpace(value) == "" {
		issues = append(issues, "metric is required")
	} else {
		candidate := strings.ToLower(strings.TrimSpace(value))
		if !keywordMetricNameValid(candidate) {
			issues = append(issues, "metric must be one of "+strings.Join(keywordMetricNames, ", "))
		} else {
			metric = candidate
		}
	}

	valueRaw, _ := keywordRecordValue(record, "value")
	value, valueOK := keywordParseNumeric(valueRaw)
	if !valueOK || value < 0 {
		issues = append(issues, "value must be a finite non-negative number")
	}

	marketRaw, marketPresent := keywordRecordValue(record, "market", "marketId")
	marketID := keywordOptionalString(marketRaw, marketPresent, "market", &issues)
	platformRaw, platformPresent := keywordRecordValue(record, "platform", "platformId")
	platformID := keywordOptionalString(platformRaw, platformPresent, "platform", &issues)
	unitRaw, unitPresent := keywordRecordValue(record, "unit")
	unit := keywordOptionalString(unitRaw, unitPresent, "unit", &issues)

	readDate := func(field string) *string {
		rawValue, present := keywordRecordValue(record, field)
		if !present || rawValue == nil {
			return nil
		}
		value, ok := rawValue.(string)
		if !ok {
			issues = append(issues, field+" must be an ISO date string")
			return nil
		}
		if strings.TrimSpace(value) == "" {
			return nil
		}
		normalized := keywordNormalizeISODate(value)
		if normalized == nil {
			issues = append(issues, field+" must be an ISO date string")
		}
		return normalized
	}
	periodStart := readDate("periodStart")
	periodEnd := readDate("periodEnd")
	observedAt := readDate("observedAt")

	var confidence *float64
	if confidenceRaw, present := keywordRecordValue(record, "confidence"); present && confidenceRaw != nil {
		if confidenceString, isString := confidenceRaw.(string); isString && strings.TrimSpace(confidenceString) == "" {
			confidence = nil
		} else {
			parsed, ok := keywordParseNumeric(confidenceRaw)
			if !ok || parsed < 0 || parsed > 1 {
				issues = append(issues, "confidence must be a number between 0 and 1")
			} else {
				confidence = &parsed
			}
		}
	}

	if len(issues) > 0 {
		return keywordParsedMetricRow{}, label + ": " + strings.Join(issues, "; ")
	}
	return keywordParsedMetricRow{
		Term:        term,
		Metric:      metric,
		Value:       value,
		MarketID:    marketID,
		PlatformID:  platformID,
		Unit:        unit,
		PeriodStart: periodStart,
		PeriodEnd:   periodEnd,
		ObservedAt:  observedAt,
		Confidence:  confidence,
	}, ""
}

func keywordParseJSONRecords(content string) ([]any, error) {
	decoder := json.NewDecoder(strings.NewReader(content))
	decoder.UseNumber()
	var parsed any
	if err := decoder.Decode(&parsed); err != nil {
		return nil, invalidInput("Invalid JSON metric import")
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, invalidInput("Invalid JSON metric import")
	}
	if rows, ok := parsed.([]any); ok {
		return rows, nil
	}
	if object, ok := parsed.(map[string]any); ok {
		if rows, ok := object["rows"].([]any); ok {
			return rows, nil
		}
	}
	return nil, invalidInput("JSON metric import must be an array of rows or an object with a rows array")
}

func keywordParseCSVRecords(content string) ([]any, error) {
	source := strings.TrimPrefix(content, "\uFEFF")
	if strings.TrimSpace(source) == "" {
		return nil, invalidInput("CSV metric import is empty")
	}
	reader := csv.NewReader(strings.NewReader(source))
	reader.FieldsPerRecord = -1
	reader.TrimLeadingSpace = false
	table := make([][]string, 0)
	for {
		record, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, invalidInput("Malformed CSV: " + err.Error())
		}
		hasValue := false
		for _, cell := range record {
			if strings.TrimSpace(cell) != "" {
				hasValue = true
				break
			}
		}
		if hasValue {
			table = append(table, record)
		}
	}
	if len(table) == 0 {
		return nil, invalidInput("CSV metric import is empty")
	}
	columns := map[string]string{
		"term":        "term",
		"metric":      "metric",
		"value":       "value",
		"market":      "market",
		"marketid":    "market",
		"platform":    "platform",
		"platformid":  "platform",
		"unit":        "unit",
		"periodstart": "periodStart",
		"periodend":   "periodEnd",
		"observedat":  "observedAt",
		"confidence":  "confidence",
	}
	indices := map[string]int{}
	for index, cell := range table[0] {
		normalized := strings.ToLower(strings.TrimSpace(cell))
		column, ok := columns[normalized]
		if !ok {
			continue
		}
		if _, exists := indices[column]; !exists {
			indices[column] = index
		}
	}
	missing := make([]string, 0)
	for _, required := range []string{"term", "metric", "value"} {
		if _, ok := indices[required]; !ok {
			missing = append(missing, required)
		}
	}
	if len(missing) > 0 {
		return nil, invalidInput("CSV header must include " + strings.Join(missing, ", "))
	}
	records := make([]any, 0, len(table)-1)
	for _, cells := range table[1:] {
		record := map[string]any{}
		for column, index := range indices {
			if index < len(cells) {
				record[column] = cells[index]
			} else {
				record[column] = ""
			}
		}
		records = append(records, record)
	}
	return records, nil
}

func keywordParseMetricImport(format, content string) ([]keywordParsedMetricRow, int, []string, error) {
	var (
		records []any
		err     error
	)
	if format == "json" {
		records, err = keywordParseJSONRecords(content)
	} else {
		records, err = keywordParseCSVRecords(content)
	}
	if err != nil {
		return nil, 0, nil, err
	}
	rows := make([]keywordParsedMetricRow, 0, len(records))
	warnings := make([]string, 0)
	for index, record := range records {
		row, warning := keywordValidateMetricRow(record, index+1)
		if warning != "" {
			warnings = append(warnings, warning)
			continue
		}
		rows = append(rows, row)
	}
	return rows, len(warnings), warnings, nil
}

type keywordImportEvidenceRaw struct {
	Term        string   `json:"term"`
	Metric      string   `json:"metric"`
	Value       float64  `json:"value"`
	Market      string   `json:"market,omitempty"`
	Platform    string   `json:"platform,omitempty"`
	Unit        string   `json:"unit,omitempty"`
	PeriodStart *string  `json:"periodStart,omitempty"`
	PeriodEnd   *string  `json:"periodEnd,omitempty"`
	ObservedAt  *string  `json:"observedAt,omitempty"`
	Confidence  *float64 `json:"confidence,omitempty"`
}

type keywordImportEvidenceMetadata struct {
	KeywordID   string `json:"keywordId"`
	KeywordTerm string `json:"keywordTerm"`
	Method      string `json:"method"`
	MarketID    string `json:"marketId,omitempty"`
	PlatformID  string `json:"platformId,omitempty"`
	Unit        string `json:"unit,omitempty"`
}

// ImportMetrics parses and imports externally sourced keyword metric estimates.
func (s *KeywordsService) ImportMetrics(input KeywordMetricImportRequest) (KeywordMetricImportResult, error) {
	repo, products, err := s.requireStore()
	if err != nil {
		return KeywordMetricImportResult{}, err
	}
	format := strings.TrimSpace(input.Format)
	if format != "json" && format != "csv" {
		return KeywordMetricImportResult{}, invalidInput("INVALID_IMPORT_REQUEST: format must be json or csv")
	}
	if input.Content == "" || len(input.Content) > 5*1024*1024 {
		return KeywordMetricImportResult{}, invalidInput("INVALID_IMPORT_REQUEST: content must be between 1 byte and 5 MB")
	}
	sourceID := strings.TrimSpace(input.Source.ID)
	if !keywordSourceIDPattern.MatchString(sourceID) {
		return KeywordMetricImportResult{}, invalidInput("INVALID_IMPORT_REQUEST: source.id is invalid")
	}
	method := strings.TrimSpace(input.Source.Method)
	if method == "" || len(method) > 200 {
		return KeywordMetricImportResult{}, invalidInput("INVALID_IMPORT_REQUEST: source.method is required")
	}
	rawURL := strings.TrimSpace(input.Source.URL)
	var sourceURL *string
	if rawURL != "" {
		parsed, err := url.Parse(rawURL)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" {
			return KeywordMetricImportResult{}, invalidInput("INVALID_IMPORT_REQUEST: source.url is invalid")
		}
		value := rawURL
		sourceURL = &value
	}

	rows, skipped, warnings, err := keywordParseMetricImport(format, input.Content)
	if err != nil {
		return KeywordMetricImportResult{}, err
	}
	result := KeywordMetricImportResult{Skipped: skipped, Warnings: warnings}
	if result.Warnings == nil {
		result.Warnings = make([]string, 0)
	}
	ctx := context.Background()
	now := s.now()
	for _, row := range rows {
		keywordID, err := products.EnsureKeyword(ctx, row.Term, ptrStringValue(row.MarketID), now)
		if err != nil {
			return KeywordMetricImportResult{}, internalError(err)
		}
		keywordRecord, err := repo.FindKeywordByID(ctx, keywordID)
		keywordTerm := row.Term
		if err == nil {
			keywordTerm = keywordRecord.Term
		} else if !errors.Is(err, sql.ErrNoRows) {
			return KeywordMetricImportResult{}, internalError(err)
		}

		identity := keywordStableJSON(
			keywordID,
			sourceID,
			method,
			row.Metric,
			nullableKeywordArg(row.PlatformID),
			nullableKeywordArg(row.MarketID),
			nullableKeywordArg(row.PeriodStart),
			nullableKeywordArg(row.PeriodEnd),
			nullableKeywordArg(row.ObservedAt),
		)
		estimateID := keywordStableHashID("kme", identity)
		evidenceIdentity := keywordStableJSON(
			identity,
			row.Value,
			nullableKeywordArg(row.Unit),
			nullableKeywordFloatArg(row.Confidence),
		)
		evidenceID := keywordStableHashID("ev-kme", evidenceIdentity)

		rawStruct := keywordImportEvidenceRaw{
			Term:        row.Term,
			Metric:      row.Metric,
			Value:       row.Value,
			Market:      ptrStringValue(row.MarketID),
			Platform:    ptrStringValue(row.PlatformID),
			Unit:        ptrStringValue(row.Unit),
			PeriodStart: row.PeriodStart,
			PeriodEnd:   row.PeriodEnd,
			ObservedAt:  row.ObservedAt,
			Confidence:  row.Confidence,
		}
		rawBytes, _ := json.Marshal(rawStruct)
		rawValue := string(rawBytes)
		metadataStruct := keywordImportEvidenceMetadata{
			KeywordID:   keywordID,
			KeywordTerm: keywordTerm,
			Method:      method,
			MarketID:    ptrStringValue(row.MarketID),
			PlatformID:  ptrStringValue(row.PlatformID),
			Unit:        ptrStringValue(row.Unit),
		}
		metadataBytes, _ := json.Marshal(metadataStruct)
		normalizedValue := strconv.FormatFloat(row.Value, 'f', -1, 64)
		fieldPath := "keyword.metric." + row.Metric
		methodology := method
		evidence := repositories.KeywordEvidenceRecord{
			ID:              evidenceID,
			SourceType:      "third_party",
			SourceID:        sourceID,
			SourceURL:       sourceURL,
			ObservedAt:      row.ObservedAt,
			CollectedAt:     now,
			FieldPath:       &fieldPath,
			RawValue:        &rawValue,
			NormalizedValue: &normalizedValue,
			Methodology:     &methodology,
			Confidence:      row.Confidence,
			MetadataJSON:    string(metadataBytes),
		}
		evidenceIDCopy := evidenceID
		estimate := repositories.KeywordEstimateRecord{
			ID:          estimateID,
			KeywordID:   keywordID,
			PlatformID:  row.PlatformID,
			MarketID:    row.MarketID,
			Metric:      row.Metric,
			Value:       row.Value,
			Unit:        row.Unit,
			PeriodStart: row.PeriodStart,
			PeriodEnd:   row.PeriodEnd,
			ObservedAt:  row.ObservedAt,
			SourceID:    sourceID,
			Method:      method,
			Confidence:  row.Confidence,
			EvidenceID:  &evidenceIDCopy,
			CreatedAt:   now,
		}
		state, err := repo.SaveMetricImportRow(ctx, evidence, estimate)
		if err != nil {
			return KeywordMetricImportResult{}, internalError(err)
		}
		switch state {
		case "inserted":
			result.Inserted++
		case "updated":
			result.Updated++
		case "unchanged":
			result.Unchanged++
		}
	}
	return result, nil
}
