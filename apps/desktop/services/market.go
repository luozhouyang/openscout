package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/customer"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/market"
)

// Market mirrors MarketSchema.
type Market struct {
	ID          string  `json:"id"`
	CountryCode string  `json:"countryCode"`
	Name        string  `json:"name"`
	Currency    string  `json:"currency"`
	Language    *string `json:"language,omitempty"`
}

// MarketWarning mirrors MarketWarningSchema.
type MarketWarning struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Params  map[string]any `json:"params,omitempty"`
}

// AnalysisScope mirrors AnalysisScopeSchema for market-scoped analysis payloads.
type AnalysisScope struct {
	Kind      string `json:"kind"`
	MarketID  string `json:"marketId,omitempty"`
	Platform  string `json:"platform,omitempty"`
	ProductID string `json:"productId,omitempty"`
	NicheID   string `json:"nicheId,omitempty"`
}

// MetricDefinition mirrors MetricDefinitionSchema.
type MetricDefinition struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Unit        string `json:"unit,omitempty"`
	Basis       string `json:"basis"`
	Description string `json:"description"`
}

// MarketOverview mirrors MarketOverviewSchema.
type MarketOverview struct {
	Market            Market                      `json:"market"`
	Available         bool                        `json:"available"`
	ListingCount      int                         `json:"listingCount"`
	SellerCount       int                         `json:"sellerCount"`
	KeywordCount      int                         `json:"keywordCount"`
	AveragePrice      *float64                    `json:"averagePrice,omitempty"`
	Confidence        float64                     `json:"confidence"`
	Warnings          []MarketWarning             `json:"warnings"`
	Scope             *AnalysisScope              `json:"scope,omitempty"`
	MetricDefinitions map[string]MetricDefinition `json:"metricDefinitions,omitempty"`
}

// TrendObservation mirrors TrendObservationSchema.
type TrendObservation struct {
	ID          string  `json:"id"`
	KeywordID   string  `json:"keywordId"`
	PeriodStart string  `json:"periodStart"`
	PeriodEnd   string  `json:"periodEnd"`
	Value       float64 `json:"value"`
	SourceID    string  `json:"sourceId"`
	EvidenceID  *string `json:"evidenceId,omitempty"`
}

// PriceRange mirrors PriceRangeSchema.
type PriceRange struct {
	Minimum float64 `json:"minimum"`
	Maximum float64 `json:"maximum"`
}

// CompetitionAnalysis mirrors CompetitionAnalysisSchema.
type CompetitionAnalysis struct {
	CompetitorCount     int                         `json:"competitorCount"`
	SellerConcentration float64                     `json:"sellerConcentration"`
	AveragePrice        *float64                    `json:"averagePrice,omitempty"`
	PriceRange          *PriceRange                 `json:"priceRange,omitempty"`
	Confidence          float64                     `json:"confidence"`
	Warnings            []MarketWarning             `json:"warnings"`
	Scope               *AnalysisScope              `json:"scope,omitempty"`
	MetricDefinitions   map[string]MetricDefinition `json:"metricDefinitions,omitempty"`
}

// CustomerAnalysisSegment mirrors CustomerAnalysisSegmentSchema.
type CustomerAnalysisSegment struct {
	Name        string   `json:"name"`
	Description *string  `json:"description,omitempty"`
	Share       *float64 `json:"share,omitempty"`
}

// CountryDistributionEntry mirrors CountryDistributionEntrySchema.
type CountryDistributionEntry struct {
	Country     string   `json:"country"`
	Count       int      `json:"count"`
	EvidenceIDs []string `json:"evidenceIds"`
}

// CustomerAnalysis mirrors CustomerAnalysisSchema.
type CustomerAnalysis struct {
	Segments            []CustomerAnalysisSegment  `json:"segments"`
	PainPoints          []string                   `json:"painPoints"`
	Motivations         []string                   `json:"motivations"`
	CountryDistribution []CountryDistributionEntry `json:"countryDistribution"`
	Confidence          float64                    `json:"confidence"`
	Warnings            []MarketWarning            `json:"warnings"`
}

// MarketOverviewInput mirrors MarketIdInputSchema.
type MarketOverviewInput struct {
	MarketID string `json:"marketId"`
}

// MarketTrendsInput mirrors MarketTrendsInputSchema.
type MarketTrendsInput struct {
	MarketID   string   `json:"marketId"`
	KeywordIDs []string `json:"keywordIds,omitempty"`
	Limit      *int     `json:"limit,omitempty"`
}

// MarketCompetitionInput mirrors CompetitionAnalysisInputSchema.
type MarketCompetitionInput struct {
	MarketID string `json:"marketId"`
	NicheID  string `json:"nicheId,omitempty"`
}

// MarketCustomerInput mirrors CustomerAnalysisInputSchema.
type MarketCustomerInput struct {
	MarketID string `json:"marketId"`
	NicheID  string `json:"nicheId,omitempty"`
}

// MarketService exposes market analysis bindings to the frontend.
type MarketService struct {
	db     *sql.DB
	market *repositories.Market
}

// NewMarketService creates a MarketService backed by db.
func NewMarketService(db *sql.DB) *MarketService {
	return &MarketService{db: db, market: repositories.NewMarket(db)}
}

func (s *MarketService) requireStore() (*repositories.Market, error) {
	if s == nil || s.db == nil || s.market == nil {
		return nil, apperr.New(apperr.CodeInternal, "database is not configured")
	}
	return s.market, nil
}

const marketLocalCorpusWarning = "Listing and seller counts come from listings persisted in the local database, not platform-wide totals."

var marketMetricDefinitionCatalog = map[string]MetricDefinition{
	"market.averagePrice": {
		Key:         "market.averagePrice",
		Label:       "Average listing price",
		Unit:        "market_currency",
		Basis:       "listing_price",
		Description: "Mean of usable prices among market-filtered persisted listings; not sales-weighted.",
	},
	"market.sellerConcentration": {
		Key:         "market.sellerConcentration",
		Label:       "Seller listing-share concentration",
		Unit:        "hhi_0_1",
		Basis:       "listing_share",
		Description: "Listing-share HHI over persisted listings with a seller id; not sales share and not review share.",
	},
	"market.priceRange": {
		Key:         "market.priceRange",
		Label:       "Price range",
		Unit:        "market_currency",
		Basis:       "listing_price",
		Description: "Minimum and maximum usable persisted listing prices in the market currency.",
	},
}

func marketScope(marketID string) *AnalysisScope {
	return &AnalysisScope{Kind: "market", MarketID: marketID}
}

func marketMetricDefinitions() map[string]MetricDefinition {
	out := make(map[string]MetricDefinition, len(marketMetricDefinitionCatalog))
	for key, def := range marketMetricDefinitionCatalog {
		out[key] = def
	}
	return out
}

func marketWarning(code, message string, params map[string]any) MarketWarning {
	return MarketWarning{Code: code, Message: message, Params: params}
}

func marketUniqueWarnings(warnings []MarketWarning) []MarketWarning {
	seen := map[string]struct{}{}
	out := make([]MarketWarning, 0, len(warnings))
	for _, warning := range warnings {
		if _, ok := seen[warning.Code]; ok {
			continue
		}
		seen[warning.Code] = struct{}{}
		out = append(out, warning)
	}
	return out
}

func marketResolve(ctx context.Context, repo *repositories.Market, raw string) (Market, bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return Market{}, false, nil
	}
	if def, ok := market.Resolve(trimmed); ok {
		var language *string
		if def.Language != "" {
			value := def.Language
			language = &value
		}
		return Market{
			ID:          def.ID,
			CountryCode: strings.ToUpper(def.CountryCode),
			Name:        def.Name,
			Currency:    strings.ToUpper(def.Currency),
			Language:    language,
		}, true, nil
	}
	row, err := repo.FindMarket(ctx, trimmed)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Market{}, false, nil
		}
		return Market{}, false, err
	}
	return Market{
		ID:          row.ID,
		CountryCode: strings.ToUpper(row.CountryCode),
		Name:        row.Name,
		Currency:    strings.ToUpper(row.Currency),
		Language:    row.Language,
	}, true, nil
}

func marketResolveRequired(ctx context.Context, repo *repositories.Market, raw string) (Market, error) {
	resolved, ok, err := marketResolve(ctx, repo, raw)
	if err != nil {
		return Market{}, internalError(err)
	}
	if !ok {
		return Market{}, invalidInput(fmt.Sprintf("unsupported market: %s", strings.TrimSpace(raw)))
	}
	return resolved, nil
}

type marketCorpus struct {
	listings              []repositories.MarketListingRecord
	prices                []float64
	sellerIDs             map[string]struct{}
	listingsWithoutSeller int
	listingsWithoutPrice  int
	legacyFallbackCount   int
}

func ptrStringValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func marketCollectCorpus(all []repositories.MarketListingRecord, resolved Market) marketCorpus {
	definition := market.Definition{
		ID:          resolved.ID,
		CountryCode: resolved.CountryCode,
		Name:        resolved.Name,
		Currency:    resolved.Currency,
	}
	corpus := marketCorpus{sellerIDs: map[string]struct{}{}}
	for _, listing := range all {
		match := market.MatchesListing(market.Listing{
			MarketID: ptrStringValue(listing.MarketID),
			Currency: ptrStringValue(listing.Currency),
		}, definition)
		if match == market.MatchLegacy {
			corpus.legacyFallbackCount++
		}
		if match == market.MatchOther {
			continue
		}
		corpus.listings = append(corpus.listings, listing)
		sellerID := strings.TrimSpace(ptrStringValue(listing.SellerID))
		if sellerID == "" {
			corpus.listingsWithoutSeller++
		} else {
			corpus.sellerIDs[sellerID] = struct{}{}
		}
		if listing.Price != nil && !math.IsNaN(*listing.Price) && !math.IsInf(*listing.Price, 0) && *listing.Price >= 0 {
			corpus.prices = append(corpus.prices, *listing.Price)
		} else {
			corpus.listingsWithoutPrice++
		}
	}
	return corpus
}

func marketAveragePrice(prices []float64) *float64 {
	if len(prices) == 0 {
		return nil
	}
	sum := 0.0
	for _, price := range prices {
		sum += price
	}
	value := math.Round((sum/float64(len(prices)))*100) / 100
	return &value
}

func marketPriceRange(prices []float64) *PriceRange {
	if len(prices) == 0 {
		return nil
	}
	minimum, maximum := math.Inf(1), math.Inf(-1)
	for _, price := range prices {
		if price < minimum {
			minimum = price
		}
		if price > maximum {
			maximum = price
		}
	}
	return &PriceRange{Minimum: minimum, Maximum: maximum}
}

func marketListingConcentration(sellerCounts map[string]int) float64 {
	total := 0
	for _, count := range sellerCounts {
		total += count
	}
	if total == 0 {
		return 0
	}
	hhi := 0.0
	for _, count := range sellerCounts {
		share := float64(count) / float64(total)
		hhi += share * share
	}
	return math.Min(1, hhi)
}

func marketCountKeywords(ctx context.Context, repo *repositories.Market, resolved Market) (int, int, error) {
	byID, err := repo.CountKeywords(ctx, &resolved.ID)
	if err != nil {
		return 0, 0, err
	}
	total, err := repo.CountKeywords(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	if byID > 0 || resolved.CountryCode == resolved.ID {
		return byID, total, nil
	}
	fallback, err := repo.CountKeywords(ctx, &resolved.CountryCode)
	if err != nil {
		return 0, 0, err
	}
	return fallback, total, nil
}

func marketListKeywords(ctx context.Context, repo *repositories.Market, resolved Market) ([]repositories.MarketKeywordRecord, error) {
	byID, err := repo.ListKeywords(ctx, &resolved.ID)
	if err != nil {
		return nil, err
	}
	if len(byID) > 0 || resolved.CountryCode == resolved.ID {
		return byID, nil
	}
	return repo.ListKeywords(ctx, &resolved.CountryCode)
}

// GetOverview returns the market overview payload.
func (s *MarketService) GetOverview(input MarketOverviewInput) (MarketOverview, error) {
	repo, err := s.requireStore()
	if err != nil {
		return MarketOverview{}, err
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repo, input.MarketID)
	if err != nil {
		return MarketOverview{}, err
	}
	allListings, err := repo.ListListings(ctx)
	if err != nil {
		return MarketOverview{}, internalError(err)
	}
	corpus := marketCollectCorpus(allListings, resolved)
	keywordCount, totalKeywords, err := marketCountKeywords(ctx, repo, resolved)
	if err != nil {
		return MarketOverview{}, internalError(err)
	}

	available := len(corpus.listings) > 0
	warnings := make([]MarketWarning, 0)
	if !available {
		warnings = append(warnings, marketWarning(
			"overview.noListings",
			fmt.Sprintf("No persisted %s listings for %s; the overview is unavailable.", resolved.Currency, resolved.Name),
			map[string]any{"currency": resolved.Currency, "market": resolved.Name},
		))
	}
	warnings = append(warnings, marketWarning("localCorpus", marketLocalCorpusWarning, nil))
	if corpus.legacyFallbackCount > 0 {
		warnings = append(warnings, marketWarning(
			"overview.legacyCurrencyFallback",
			fmt.Sprintf("%d listing(s) have no market id and were matched by currency fallback.", corpus.legacyFallbackCount),
			map[string]any{"count": corpus.legacyFallbackCount},
		))
	}
	if corpus.listingsWithoutPrice > 0 {
		warnings = append(warnings, marketWarning(
			"overview.listingsWithoutPrice",
			fmt.Sprintf("%d listing(s) have no usable price and are excluded from averagePrice.", corpus.listingsWithoutPrice),
			map[string]any{"count": corpus.listingsWithoutPrice},
		))
	}
	if corpus.listingsWithoutSeller > 0 {
		warnings = append(warnings, marketWarning(
			"overview.listingsWithoutSeller",
			fmt.Sprintf("%d listing(s) have no seller id and are excluded from sellerCount.", corpus.listingsWithoutSeller),
			map[string]any{"count": corpus.listingsWithoutSeller},
		))
	}
	if keywordCount == 0 {
		if totalKeywords == 0 {
			warnings = append(warnings, marketWarning(
				"keywordsMissing",
				"No keywords are persisted; keywordCount is 0.",
				nil,
			))
		} else {
			warnings = append(warnings, marketWarning(
				"keywordsUntagged",
				fmt.Sprintf("%d keyword(s) are persisted but none are tagged with market %s; keywordCount counts only market-tagged keywords.", totalKeywords, resolved.ID),
				map[string]any{"total": totalKeywords, "marketId": resolved.ID},
			))
		}
	} else {
		warnings = append(warnings, marketWarning(
			"keywordCountSemantics",
			"keywordCount counts persisted keywords tagged with the market, not search-volume observations.",
			nil,
		))
	}
	warnings = append(warnings, marketWarning(
		"overview.confidenceIsPriceCoverage",
		"confidence is the share of persisted listings with a usable price, not a market-level certainty estimate.",
		nil,
	))

	confidence := 0.0
	if len(corpus.listings) > 0 {
		confidence = float64(len(corpus.prices)) / float64(len(corpus.listings))
	}
	return MarketOverview{
		Market:            resolved,
		Available:         available,
		ListingCount:      len(corpus.listings),
		SellerCount:       len(corpus.sellerIDs),
		KeywordCount:      keywordCount,
		AveragePrice:      marketAveragePrice(corpus.prices),
		Confidence:        confidence,
		Warnings:          warnings,
		Scope:             marketScope(resolved.ID),
		MetricDefinitions: marketMetricDefinitions(),
	}, nil
}

// GetMarketOverview is an alias for GetOverview.
func (s *MarketService) GetMarketOverview(input MarketOverviewInput) (MarketOverview, error) {
	return s.GetOverview(input)
}

// GetTrends returns trend observations scoped to the market's tagged keywords.
func (s *MarketService) GetTrends(input MarketTrendsInput) ([]TrendObservation, error) {
	repo, err := s.requireStore()
	if err != nil {
		return nil, err
	}
	if input.Limit != nil && *input.Limit <= 0 {
		return nil, invalidInput("limit must be positive")
	}
	ctx := context.Background()
	resolved, ok, err := marketResolve(ctx, repo, input.MarketID)
	if err != nil {
		return nil, internalError(err)
	}
	if !ok {
		return make([]TrendObservation, 0), nil
	}
	keywordRecords, err := marketListKeywords(ctx, repo, resolved)
	if err != nil {
		return nil, internalError(err)
	}
	marketKeywordIDs := make([]string, 0, len(keywordRecords))
	seen := map[string]struct{}{}
	for _, keyword := range keywordRecords {
		if keyword.ID == "" {
			continue
		}
		if _, exists := seen[keyword.ID]; exists {
			continue
		}
		seen[keyword.ID] = struct{}{}
		marketKeywordIDs = append(marketKeywordIDs, keyword.ID)
	}
	keywordIDs := marketKeywordIDs
	if input.KeywordIDs != nil {
		allowed := seen
		filtered := make([]string, 0, len(input.KeywordIDs))
		requestedSeen := map[string]struct{}{}
		for _, id := range input.KeywordIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed == "" {
				continue
			}
			if _, exists := allowed[trimmed]; !exists {
				continue
			}
			if _, exists := requestedSeen[trimmed]; exists {
				continue
			}
			requestedSeen[trimmed] = struct{}{}
			filtered = append(filtered, trimmed)
		}
		keywordIDs = filtered
	}
	if len(keywordIDs) == 0 {
		return make([]TrendObservation, 0), nil
	}
	trends, err := repo.ListTrends(ctx, keywordIDs, input.Limit)
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]TrendObservation, 0, len(trends))
	for _, trend := range trends {
		out = append(out, TrendObservation{
			ID:          trend.ID,
			KeywordID:   trend.KeywordID,
			PeriodStart: trend.PeriodStart,
			PeriodEnd:   trend.PeriodEnd,
			Value:       trend.Value,
			SourceID:    trend.SourceID,
			EvidenceID:  trend.EvidenceID,
		})
	}
	return out, nil
}

// GetMarketTrends is an alias for GetTrends.
func (s *MarketService) GetMarketTrends(input MarketTrendsInput) ([]TrendObservation, error) {
	return s.GetTrends(input)
}

// GetCompetition returns listing-derived competition analysis for the market.
func (s *MarketService) GetCompetition(input MarketCompetitionInput) (CompetitionAnalysis, error) {
	repo, err := s.requireStore()
	if err != nil {
		return CompetitionAnalysis{}, err
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repo, input.MarketID)
	if err != nil {
		return CompetitionAnalysis{}, err
	}
	allListings, err := repo.ListListings(ctx)
	if err != nil {
		return CompetitionAnalysis{}, internalError(err)
	}
	corpus := marketCollectCorpus(allListings, resolved)
	sellerCounts := map[string]int{}
	listingsWithSeller := 0
	for _, listing := range corpus.listings {
		sellerID := strings.TrimSpace(ptrStringValue(listing.SellerID))
		if sellerID == "" {
			continue
		}
		listingsWithSeller++
		sellerCounts[sellerID]++
	}

	warnings := make([]MarketWarning, 0)
	if len(corpus.listings) == 0 {
		warnings = append(warnings, marketWarning(
			"competition.noListings",
			fmt.Sprintf("No persisted %s listings for %s; competition is unavailable.", resolved.Currency, resolved.Name),
			map[string]any{"currency": resolved.Currency, "market": resolved.Name},
		))
	}
	if corpus.legacyFallbackCount > 0 {
		warnings = append(warnings, marketWarning(
			"competition.legacyCurrencyFallback",
			fmt.Sprintf("%d listing(s) have no market id and were matched by currency fallback.", corpus.legacyFallbackCount),
			map[string]any{"count": corpus.legacyFallbackCount},
		))
	}
	if corpus.listingsWithoutSeller > 0 {
		warnings = append(warnings, marketWarning(
			"competition.listingsWithoutSeller",
			fmt.Sprintf("%d listing(s) have no seller id and are excluded from competitorCount and sellerConcentration.", corpus.listingsWithoutSeller),
			map[string]any{"count": corpus.listingsWithoutSeller},
		))
	}
	if strings.TrimSpace(input.NicheID) != "" {
		warnings = append(warnings, marketWarning(
			"competition.nicheNotStored",
			"nicheId is not stored on listings; the analysis covers all persisted listings for the market.",
			nil,
		))
	}
	warnings = append(warnings, marketWarning(
		"competition.concentrationIsShare",
		"sellerConcentration is the listing-share HHI (0–1), not sales share or revenue share.",
		nil,
	))
	warnings = append(warnings, marketWarning("localCorpus", marketLocalCorpusWarning, nil))

	confidence := 0.0
	if len(corpus.listings) > 0 {
		confidence = float64(listingsWithSeller) / float64(len(corpus.listings))
	}
	return CompetitionAnalysis{
		CompetitorCount:     len(sellerCounts),
		SellerConcentration: marketListingConcentration(sellerCounts),
		AveragePrice:        marketAveragePrice(corpus.prices),
		PriceRange:          marketPriceRange(corpus.prices),
		Confidence:          confidence,
		Warnings:            warnings,
		Scope:               marketScope(resolved.ID),
		MetricDefinitions:   marketMetricDefinitions(),
	}, nil
}

// GetMarketCompetition is an alias for GetCompetition.
func (s *MarketService) GetMarketCompetition(input MarketCompetitionInput) (CompetitionAnalysis, error) {
	return s.GetCompetition(input)
}

const marketCustomerReviewLimit = 500

func marketEmptyCustomerAnalysis(warnings []MarketWarning) CustomerAnalysis {
	all := append([]MarketWarning{}, warnings...)
	all = append(all, marketWarning(
		"customer.reviewerDistribution",
		"Country distribution describes reviewers who left persisted reviews, not all buyers of the market.",
		nil,
	))
	return CustomerAnalysis{
		Segments:            make([]CustomerAnalysisSegment, 0),
		PainPoints:          make([]string, 0),
		Motivations:         make([]string, 0),
		CountryDistribution: make([]CountryDistributionEntry, 0),
		Confidence:          0,
		Warnings:            marketUniqueWarnings(all),
	}
}

// GetCustomer returns review-grounded customer analysis. Country distribution
// and data-quality warnings are derived from persisted reviews; segments, pain
// points and motivations stay empty until review themes are extracted.
func (s *MarketService) GetCustomer(input MarketCustomerInput) (CustomerAnalysis, error) {
	repo, err := s.requireStore()
	if err != nil {
		return CustomerAnalysis{}, err
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repo, input.MarketID)
	if err != nil {
		return CustomerAnalysis{}, err
	}
	total, err := repo.ReviewCount(ctx)
	if err != nil {
		return CustomerAnalysis{}, internalError(err)
	}
	if total == 0 {
		return marketEmptyCustomerAnalysis([]MarketWarning{
			marketWarning(
				"customer.noReviews",
				"No persisted reviews are available; customer segments, pain points and motivations stay empty.",
				nil,
			),
		}), nil
	}

	warnings := make([]MarketWarning, 0)
	warnings = append(warnings, marketWarning(
		"customer.reviewsNotMarketScoped",
		fmt.Sprintf("Reviews are not market-scoped; the analysis covers all persisted reviews, not only %s.", resolved.Name),
		map[string]any{"market": resolved.Name},
	))
	sample, err := repo.ListReviews(ctx, marketCustomerReviewLimit)
	if err != nil {
		return CustomerAnalysis{}, internalError(err)
	}
	if len(sample) == 0 {
		return marketEmptyCustomerAnalysis([]MarketWarning{
			marketWarning(
				"customer.emptySample",
				"Review storage reported reviews but returned none; customer analysis is unavailable.",
				nil,
			),
		}), nil
	}
	if len(sample) < total {
		warnings = append(warnings, marketWarning(
			"customer.sampleTruncated",
			fmt.Sprintf("Customer analysis used the %d newest of %d persisted reviews.", len(sample), total),
			map[string]any{"used": len(sample), "total": total},
		))
	}

	type countryGroup struct {
		country     string
		count       int
		evidenceIDs []string
		seenIDs     map[string]struct{}
	}
	groups := map[string]*countryGroup{}
	grounded := 0
	for _, review := range sample {
		evidenceID := strings.TrimSpace(ptrStringValue(review.EvidenceID))
		if evidenceID != "" {
			grounded++
		}
		countryCode := customer.NormalizeCountry(ptrStringValue(review.Country))
		if countryCode == "" {
			continue
		}
		group, ok := groups[countryCode]
		if !ok {
			group = &countryGroup{country: countryCode, seenIDs: map[string]struct{}{}}
			groups[countryCode] = group
		}
		group.count++
		if evidenceID != "" {
			if _, exists := group.seenIDs[evidenceID]; !exists {
				group.seenIDs[evidenceID] = struct{}{}
				group.evidenceIDs = append(group.evidenceIDs, evidenceID)
			}
		}
	}
	if grounded < len(sample) {
		warnings = append(warnings, marketWarning(
			"customer.reviewsWithoutEvidence",
			fmt.Sprintf("%d review(s) carry no evidence id and cannot ground a theme.", len(sample)-grounded),
			map[string]any{"count": len(sample) - grounded},
		))
	}
	distribution := make([]CountryDistributionEntry, 0, len(groups))
	for _, group := range groups {
		evidenceIDs := group.evidenceIDs
		if evidenceIDs == nil {
			evidenceIDs = make([]string, 0)
		}
		distribution = append(distribution, CountryDistributionEntry{
			Country:     group.country,
			Count:       group.count,
			EvidenceIDs: evidenceIDs,
		})
	}
	sort.SliceStable(distribution, func(i, j int) bool {
		if distribution[i].Count != distribution[j].Count {
			return distribution[i].Count > distribution[j].Count
		}
		return distribution[i].Country < distribution[j].Country
	})
	if len(distribution) == 0 {
		warnings = append(warnings, marketWarning(
			"customer.countryDistributionUnavailable",
			"Reviews are persisted but none carry a normalizable country field; country distribution stays unavailable.",
			nil,
		))
	}
	warnings = append(warnings, marketWarning(
		"customer.reviewerDistribution",
		"Country distribution describes reviewers who left persisted reviews, not all buyers of the market.",
		nil,
	))
	if grounded > 0 {
		warnings = append(warnings, marketWarning(
			"customer.noThemes",
			"No repeated, evidence-backed review themes were found; customer segments stay empty.",
			nil,
		))
	}
	if strings.TrimSpace(input.NicheID) != "" {
		warnings = append(warnings, marketWarning(
			"customer.nicheNotStored",
			"nicheId is not stored on reviews; the analysis covers all persisted reviews for the market.",
			nil,
		))
	}
	return CustomerAnalysis{
		Segments:            make([]CustomerAnalysisSegment, 0),
		PainPoints:          make([]string, 0),
		Motivations:         make([]string, 0),
		CountryDistribution: distribution,
		Confidence:          0,
		Warnings:            marketUniqueWarnings(warnings),
	}, nil
}

// GetMarketCustomer is an alias for GetCustomer.
func (s *MarketService) GetMarketCustomer(input MarketCustomerInput) (CustomerAnalysis, error) {
	return s.GetCustomer(input)
}
