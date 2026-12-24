package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/opportunity"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
)

// ComparisonInput mirrors ComparisonInputSchema.
type ComparisonInput struct {
	ProductIDs []string `json:"productIds"`
}

// ProductComparisonWarning mirrors ComparisonWarningSchema.
type ProductComparisonWarning struct {
	Code      string `json:"code"`
	ProductID string `json:"productId,omitempty"`
	Message   string `json:"message"`
}

// ProductComparisonProfit mirrors ProductComparisonProfitSchema and serializes
// decimals as JSON numbers, reusing the same wire format as profit results.
type ProductComparisonProfit struct {
	ScenarioID        string           `json:"scenarioId"`
	ScenarioName      string           `json:"scenarioName"`
	Currency          string           `json:"currency"`
	CreatedAt         string           `json:"createdAt"`
	Revenue           decimal.Decimal  `json:"revenue"`
	TotalVariableCost decimal.Decimal  `json:"totalVariableCost"`
	GrossProfit       decimal.Decimal  `json:"grossProfit"`
	NetProfit         decimal.Decimal  `json:"netProfit"`
	GrossMargin       decimal.Decimal  `json:"grossMargin"`
	NetMargin         decimal.Decimal  `json:"netMargin"`
	BreakEvenPrice    decimal.Decimal  `json:"breakEvenPrice"`
	BreakEvenQuantity *decimal.Decimal `json:"breakEvenQuantity,omitempty"`
}

type productComparisonProfitWire struct {
	ScenarioID        string           `json:"scenarioId"`
	ScenarioName      string           `json:"scenarioName"`
	Currency          string           `json:"currency"`
	CreatedAt         string           `json:"createdAt"`
	Revenue           json.RawMessage  `json:"revenue"`
	TotalVariableCost json.RawMessage  `json:"totalVariableCost"`
	GrossProfit       json.RawMessage  `json:"grossProfit"`
	NetProfit         json.RawMessage  `json:"netProfit"`
	GrossMargin       json.RawMessage  `json:"grossMargin"`
	NetMargin         json.RawMessage  `json:"netMargin"`
	BreakEvenPrice    json.RawMessage  `json:"breakEvenPrice"`
	BreakEvenQuantity *json.RawMessage `json:"breakEvenQuantity,omitempty"`
}

func (p ProductComparisonProfit) MarshalJSON() ([]byte, error) {
	return json.Marshal(productComparisonProfitWire{
		ScenarioID:        p.ScenarioID,
		ScenarioName:      p.ScenarioName,
		Currency:          p.Currency,
		CreatedAt:         p.CreatedAt,
		Revenue:           profitDecimalRaw(p.Revenue),
		TotalVariableCost: profitDecimalRaw(p.TotalVariableCost),
		GrossProfit:       profitDecimalRaw(p.GrossProfit),
		NetProfit:         profitDecimalRaw(p.NetProfit),
		GrossMargin:       profitDecimalRaw(p.GrossMargin),
		NetMargin:         profitDecimalRaw(p.NetMargin),
		BreakEvenPrice:    profitDecimalRaw(p.BreakEvenPrice),
		BreakEvenQuantity: profitDecimalRawPtr(p.BreakEvenQuantity),
	})
}

// ProductComparisonItem mirrors ProductComparisonItemSchema.
type ProductComparisonItem struct {
	Product           ProductRecord              `json:"product"`
	Status            string                     `json:"status"`
	Decision          string                     `json:"decision"`
	ListingCount      int                        `json:"listingCount"`
	Platforms         []string                   `json:"platforms"`
	PriceRanges       []ProductPriceRange        `json:"priceRanges"`
	ReviewCount       *int                       `json:"reviewCount,omitempty"`
	ReviewCoverage    float64                    `json:"reviewCoverage"`
	OpportunityID     string                     `json:"opportunityId,omitempty"`
	OpportunityName   string                     `json:"opportunityName,omitempty"`
	OpportunityScore  *float64                   `json:"opportunityScore,omitempty"`
	Coverage          *float64                   `json:"coverage,omitempty"`
	Confidence        *float64                   `json:"confidence,omitempty"`
	MissingDimensions []string                   `json:"missingDimensions"`
	OpportunityStatus string                     `json:"opportunityStatus,omitempty"`
	Profit            *ProductComparisonProfit   `json:"profit,omitempty"`
	EvidenceCount     int                        `json:"evidenceCount"`
	Warnings          []ProductComparisonWarning `json:"warnings"`
}

// ComparisonInsight mirrors ComparisonInsightSchema.
type ComparisonInsight struct {
	Kind        string  `json:"kind"`
	ProductID   string  `json:"productId"`
	ProductName string  `json:"productName"`
	Value       float64 `json:"value"`
	Currency    string  `json:"currency,omitempty"`
}

// ComparisonMissingData mirrors ComparisonMissingDataSchema.
type ComparisonMissingData struct {
	ProductID         string   `json:"productId"`
	ProductName       string   `json:"productName"`
	Fields            []string `json:"fields"`
	MissingDimensions []string `json:"missingDimensions"`
}

// ComparisonScope mirrors ComparisonScopeSchema.
type ComparisonScope struct {
	ProductCount  int      `json:"productCount"`
	ListingCount  int      `json:"listingCount"`
	EvidenceCount int      `json:"evidenceCount"`
	Platforms     []string `json:"platforms"`
}

// ComparisonSummary mirrors ComparisonSummarySchema.
type ComparisonSummary struct {
	ProductCount       int                     `json:"productCount"`
	ComparedDimensions []string                `json:"comparedDimensions"`
	Insights           []ComparisonInsight     `json:"insights"`
	MissingData        []ComparisonMissingData `json:"missingData"`
	Scope              ComparisonScope         `json:"scope"`
}

// ComparisonResult mirrors ComparisonResultSchema.
type ComparisonResult struct {
	Items    []ProductComparisonItem    `json:"items"`
	Summary  ComparisonSummary          `json:"summary"`
	Warnings []ProductComparisonWarning `json:"warnings"`
}

// ComparisonServiceOptions injects collaborators for deterministic comparison.
type ComparisonServiceOptions struct {
	DB            *sql.DB
	Products      *repositories.Products
	Opportunities *repositories.Opportunities
	Comparison    *repositories.Comparison
}

// ComparisonService exposes deterministic product comparison to Wails.
type ComparisonService struct {
	db            *sql.DB
	products      *repositories.Products
	opportunities *repositories.Opportunities
	comparison    *repositories.Comparison
}

// NewComparisonService creates a ComparisonService backed by db.
func NewComparisonService(db *sql.DB) *ComparisonService {
	return NewComparisonServiceWithOptions(ComparisonServiceOptions{DB: db})
}

// NewComparisonServiceWithOptions creates a ComparisonService with injected repos.
func NewComparisonServiceWithOptions(opts ComparisonServiceOptions) *ComparisonService {
	products := opts.Products
	if products == nil && opts.DB != nil {
		products = repositories.NewProducts(opts.DB)
	}
	opportunities := opts.Opportunities
	if opportunities == nil && opts.DB != nil {
		opportunities = repositories.NewOpportunities(opts.DB)
	}
	comparison := opts.Comparison
	if comparison == nil && opts.DB != nil {
		comparison = repositories.NewComparison(opts.DB)
	}
	return &ComparisonService{
		db:            opts.DB,
		products:      products,
		opportunities: opportunities,
		comparison:    comparison,
	}
}

const (
	comparisonWarningNoListings        = "no_listings"
	comparisonWarningNoPriceData       = "no_price_data"
	comparisonWarningNoReviewData      = "no_review_data"
	comparisonWarningNoOpportunity     = "no_opportunity"
	comparisonWarningMissingDimensions = "opportunity_missing_dimensions"
	comparisonWarningScoreUnavailable  = "opportunity_score_unavailable"
	comparisonWarningNoProfitScenario  = "no_profit_scenario"
	comparisonWarningProfitUnavailable = "profit_scenario_unavailable"
	comparisonWarningNoEvidence        = "no_evidence"
	comparisonWarningArchivedProduct   = "archived_product"
)

var comparisonDimensions = []string{
	"product",
	"listings",
	"pricing",
	"opportunity",
	"profit",
	"evidence",
	"decision",
}

func comparisonNormalizeIDs(raw []string) ([]string, error) {
	if len(raw) < 3 || len(raw) > 5 {
		return nil, invalidInput("compare requires between 3 and 5 productIds")
	}
	ids := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, value := range raw {
		id := strings.TrimSpace(value)
		if id == "" {
			return nil, invalidInput("productIds must not contain blank ids")
		}
		if _, ok := seen[id]; ok {
			return nil, invalidInput("productIds must be unique")
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	return ids, nil
}

func comparisonAddWarning(warnings *[]ProductComparisonWarning, productID, code, message string) {
	for _, warning := range *warnings {
		if warning.Code == code {
			return
		}
	}
	*warnings = append(*warnings, ProductComparisonWarning{
		Code:      code,
		ProductID: productID,
		Message:   message,
	})
}

func comparisonUniqueStrings(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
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

type comparisonOpportunityStats struct {
	opportunityID     string
	opportunityName   string
	score             *float64
	coverage          *float64
	confidence        *float64
	missingDimensions []string
	status            string
}

func comparisonOpportunityFromAssessments(opportunityID string, rows []repositories.OpportunityDimensionAssessmentRow) comparisonOpportunityStats {
	scores := map[string]float64{}
	dimensionEvidence := map[string][]string{}
	confidenceSum := 0.0
	confidenceCount := 0
	for _, row := range rows {
		validScore := !math.IsNaN(row.Score) && !math.IsInf(row.Score, 0) && row.Score >= 0 && row.Score <= 100
		ids := comparisonUniqueStrings(row.EvidenceIDs)
		if !validScore || len(ids) == 0 {
			continue
		}
		scores[row.Dimension] = row.Score
		dimensionEvidence[row.Dimension] = ids
		if row.Confidence == nil {
			confidenceSum += 0.5
		} else {
			confidenceSum += comparisonClamp01(*row.Confidence)
		}
		confidenceCount++
	}
	averageConfidence := 0.0
	if confidenceCount > 0 {
		averageConfidence = confidenceSum / float64(confidenceCount)
	}
	scored, err := opportunity.ScoreOpportunity(opportunity.ScoreInput{
		OpportunityID:      opportunityID,
		Dimensions:         scores,
		EvidenceConfidence: averageConfidence,
		DimensionEvidence:  dimensionEvidence,
	})
	if err != nil {
		return comparisonOpportunityStats{
			opportunityID:     opportunityID,
			missingDimensions: append([]string(nil), opportunity.Dimensions...),
		}
	}
	stats := comparisonOpportunityStats{
		opportunityID:     opportunityID,
		coverage:          new(scored.Coverage),
		confidence:        new(scored.EvidenceConfidence),
		missingDimensions: append([]string(nil), scored.MissingData...),
		status:            scored.Status,
	}
	if scored.Status != "insufficient_data" && scored.TotalScore != nil {
		stats.score = new(*scored.TotalScore)
	}
	return stats
}

func comparisonClamp01(value float64) float64 {
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
}

func comparisonOpportunityForProduct(ctx context.Context, svc *ComparisonService, productID string) (*comparisonOpportunityStats, error) {
	links, _, err := svc.products.OpportunityLinks(ctx, productID)
	if err != nil {
		return nil, err
	}
	if len(links) == 0 {
		return nil, nil
	}
	best := links[0]
	for _, link := range links[1:] {
		if link.Score == nil {
			continue
		}
		if best.Score == nil || *link.Score > *best.Score {
			best = link
		}
	}
	record, err := svc.opportunities.Get(ctx, best.OpportunityID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	assessments, err := svc.comparison.ProductDimensionAssessments(ctx, record.ID, productID)
	if err != nil {
		return nil, err
	}
	if len(assessments) > 0 {
		stats := comparisonOpportunityFromAssessments(record.ID, assessments)
		stats.opportunityName = record.Name
		return &stats, nil
	}
	scoreRows, err := svc.opportunities.ListLatestScores(ctx, record.ID)
	if err != nil {
		return nil, err
	}
	snapshot := opportunitiesScoreFromRecords(*record, scoreRows)
	if snapshot != nil {
		stats := comparisonOpportunityStats{
			opportunityID:     record.ID,
			opportunityName:   record.Name,
			coverage:          new(snapshot.Coverage),
			confidence:        new(snapshot.EvidenceConfidence),
			missingDimensions: append([]string(nil), snapshot.MissingData...),
			status:            snapshot.Status,
		}
		if snapshot.Status != "insufficient_data" && snapshot.TotalScore != nil {
			stats.score = new(*snapshot.TotalScore)
		}
		return &stats, nil
	}
	stats := comparisonOpportunityStats{
		opportunityID:     record.ID,
		opportunityName:   record.Name,
		missingDimensions: append([]string(nil), opportunity.Dimensions...),
	}
	if record.Score != nil {
		stats.score = new(*record.Score)
	}
	return &stats, nil
}

func comparisonProfitFromScenario(scenario *repositories.ProfitScenario) (*ProductComparisonProfit, error) {
	if scenario == nil {
		return nil, nil
	}
	var result ProfitCalculationResult
	if err := json.Unmarshal([]byte(scenario.ResultJSON), &result); err != nil {
		return nil, fmt.Errorf("decode profit scenario result: %w", err)
	}
	var input profit.ProfitCalculationInput
	if err := json.Unmarshal([]byte(scenario.InputJSON), &input); err != nil {
		return nil, fmt.Errorf("decode profit scenario input: %w", err)
	}
	currency := strings.TrimSpace(input.Costs.Currency)
	if currency == "" {
		return nil, fmt.Errorf("profit scenario %s is missing currency", scenario.ID)
	}
	return &ProductComparisonProfit{
		ScenarioID:        scenario.ID,
		ScenarioName:      scenario.Name,
		Currency:          currency,
		CreatedAt:         scenario.CreatedAt,
		Revenue:           result.Revenue,
		TotalVariableCost: result.TotalVariableCost,
		GrossProfit:       result.GrossProfit,
		NetProfit:         result.NetProfit,
		GrossMargin:       result.GrossMargin,
		NetMargin:         result.NetMargin,
		BreakEvenPrice:    result.BreakEvenPrice,
		BreakEvenQuantity: result.BreakEvenQuantity,
	}, nil
}

func comparisonSortItems(items []ProductComparisonItem) {
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if (a.OpportunityScore != nil) != (b.OpportunityScore != nil) {
			return a.OpportunityScore != nil
		}
		if a.OpportunityScore != nil && *a.OpportunityScore != *b.OpportunityScore {
			return *a.OpportunityScore > *b.OpportunityScore
		}
		if (a.Coverage != nil) != (b.Coverage != nil) {
			return a.Coverage != nil
		}
		if a.Coverage != nil && *a.Coverage != *b.Coverage {
			return *a.Coverage > *b.Coverage
		}
		if a.EvidenceCount != b.EvidenceCount {
			return a.EvidenceCount > b.EvidenceCount
		}
		if a.Product.CanonicalName != b.Product.CanonicalName {
			return a.Product.CanonicalName < b.Product.CanonicalName
		}
		return a.Product.ID < b.Product.ID
	})
}

func comparisonBuildSummary(items []ProductComparisonItem) ComparisonSummary {
	insights := make([]ComparisonInsight, 0)
	var bestScore, bestCoverage, mostEvidence, bestMargin *ProductComparisonItem
	for index := range items {
		item := &items[index]
		if item.OpportunityScore != nil && (bestScore == nil || *item.OpportunityScore > *bestScore.OpportunityScore) {
			bestScore = item
		}
		if item.Coverage != nil && (bestCoverage == nil || *item.Coverage > *bestCoverage.Coverage) {
			bestCoverage = item
		}
		if item.EvidenceCount > 0 && (mostEvidence == nil || item.EvidenceCount > mostEvidence.EvidenceCount) {
			mostEvidence = item
		}
		if item.Profit != nil && (bestMargin == nil || item.Profit.NetMargin.GreaterThan(bestMargin.Profit.NetMargin)) {
			bestMargin = item
		}
	}
	if bestScore != nil {
		insights = append(insights, ComparisonInsight{
			Kind:        "highest_opportunity_score",
			ProductID:   bestScore.Product.ID,
			ProductName: bestScore.Product.CanonicalName,
			Value:       *bestScore.OpportunityScore,
		})
	}
	if bestCoverage != nil {
		insights = append(insights, ComparisonInsight{
			Kind:        "highest_opportunity_coverage",
			ProductID:   bestCoverage.Product.ID,
			ProductName: bestCoverage.Product.CanonicalName,
			Value:       *bestCoverage.Coverage,
		})
	}
	if mostEvidence != nil {
		insights = append(insights, ComparisonInsight{
			Kind:        "most_evidence",
			ProductID:   mostEvidence.Product.ID,
			ProductName: mostEvidence.Product.CanonicalName,
			Value:       float64(mostEvidence.EvidenceCount),
		})
	}
	type currencyLowest struct {
		item  *ProductComparisonItem
		value float64
	}
	lowestByCurrency := map[string]currencyLowest{}
	for index := range items {
		item := &items[index]
		for _, priceRange := range item.PriceRanges {
			current, ok := lowestByCurrency[priceRange.Currency]
			if !ok || priceRange.Min < current.value {
				lowestByCurrency[priceRange.Currency] = currencyLowest{item: item, value: priceRange.Min}
			}
		}
	}
	currencies := make([]string, 0, len(lowestByCurrency))
	for currency := range lowestByCurrency {
		currencies = append(currencies, currency)
	}
	sort.Strings(currencies)
	for _, currency := range currencies {
		lowest := lowestByCurrency[currency]
		insights = append(insights, ComparisonInsight{
			Kind:        "lowest_price",
			ProductID:   lowest.item.Product.ID,
			ProductName: lowest.item.Product.CanonicalName,
			Value:       lowest.value,
			Currency:    currency,
		})
	}
	if bestMargin != nil {
		insights = append(insights, ComparisonInsight{
			Kind:        "highest_net_margin",
			ProductID:   bestMargin.Product.ID,
			ProductName: bestMargin.Product.CanonicalName,
			Value:       bestMargin.Profit.NetMargin.InexactFloat64(),
		})
	}

	missingData := make([]ComparisonMissingData, 0)
	for _, item := range items {
		if len(item.Warnings) == 0 && len(item.MissingDimensions) == 0 {
			continue
		}
		fields := make([]string, 0, len(item.Warnings))
		for _, warning := range item.Warnings {
			fields = append(fields, warning.Code)
		}
		missingData = append(missingData, ComparisonMissingData{
			ProductID:         item.Product.ID,
			ProductName:       item.Product.CanonicalName,
			Fields:            fields,
			MissingDimensions: append([]string(nil), item.MissingDimensions...),
		})
	}

	listingCount := 0
	evidenceCount := 0
	platformSet := map[string]struct{}{}
	for _, item := range items {
		listingCount += item.ListingCount
		evidenceCount += item.EvidenceCount
		for _, platform := range item.Platforms {
			platformSet[platform] = struct{}{}
		}
	}
	platforms := make([]string, 0, len(platformSet))
	for platform := range platformSet {
		platforms = append(platforms, platform)
	}
	sort.Strings(platforms)

	return ComparisonSummary{
		ProductCount:       len(items),
		ComparedDimensions: append([]string(nil), comparisonDimensions...),
		Insights:           insights,
		MissingData:        missingData,
		Scope: ComparisonScope{
			ProductCount:  len(items),
			ListingCount:  listingCount,
			EvidenceCount: evidenceCount,
			Platforms:     platforms,
		},
	}
}

// Compare builds a deterministic, read-only comparison of 3 to 5 products
// from persisted product, listing, observation, evidence, opportunity score and
// profit scenario data. Missing data stays absent and is reported as warnings.
func (s *ComparisonService) Compare(input ComparisonInput) (ComparisonResult, error) {
	ids, err := comparisonNormalizeIDs(input.ProductIDs)
	if err != nil {
		return ComparisonResult{}, err
	}
	if s == nil || s.db == nil || s.products == nil || s.opportunities == nil || s.comparison == nil {
		return ComparisonResult{}, internalError(sql.ErrConnDone)
	}
	ctx := context.Background()
	items := make([]ProductComparisonItem, 0, len(ids))
	for _, id := range ids {
		product, err := s.products.Get(ctx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ComparisonResult{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
			}
			return ComparisonResult{}, internalError(err)
		}
		summaryRow, err := s.products.Summary(ctx, id)
		if err != nil {
			return ComparisonResult{}, internalError(err)
		}
		summary := toProductSummary(summaryRow)
		evidenceIDs, err := s.products.EvidenceIDsForProduct(ctx, id)
		if err != nil {
			return ComparisonResult{}, internalError(err)
		}
		item := ProductComparisonItem{
			Product:           toProductRecord(*product),
			Status:            product.Status,
			Decision:          product.Decision,
			ListingCount:      summary.ListingCount,
			Platforms:         append([]string(nil), summary.Platforms...),
			PriceRanges:       append([]ProductPriceRange(nil), summary.PriceRanges...),
			ReviewCount:       summary.ReviewCount,
			ReviewCoverage:    summary.ReviewCoverage,
			MissingDimensions: make([]string, 0),
			EvidenceCount:     len(evidenceIDs),
			Warnings:          make([]ProductComparisonWarning, 0),
		}

		if item.ListingCount == 0 {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoListings, "product has no linked listings")
		}
		if len(item.PriceRanges) == 0 {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoPriceData, "no priced listing data")
		}
		if item.ReviewCount == nil {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoReviewData, "no listing observation review data")
		}
		if item.EvidenceCount == 0 {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoEvidence, "no linked evidence")
		}
		if product.Status == "archived" {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningArchivedProduct, "product is archived and read-only")
		}

		opportunityStats, err := comparisonOpportunityForProduct(ctx, s, id)
		if err != nil {
			return ComparisonResult{}, internalError(err)
		}
		if opportunityStats == nil {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoOpportunity, "product is not linked to any opportunity")
			item.MissingDimensions = append([]string(nil), opportunity.Dimensions...)
		} else {
			item.OpportunityID = opportunityStats.opportunityID
			item.OpportunityName = opportunityStats.opportunityName
			item.OpportunityScore = opportunityStats.score
			item.Coverage = opportunityStats.coverage
			item.Confidence = opportunityStats.confidence
			item.OpportunityStatus = opportunityStats.status
			item.MissingDimensions = comparisonUniqueStrings(opportunityStats.missingDimensions)
			if item.OpportunityScore == nil && item.Coverage == nil && item.Confidence == nil {
				comparisonAddWarning(&item.Warnings, id, comparisonWarningScoreUnavailable, "linked opportunity has no persisted score breakdown")
			}
			if len(item.MissingDimensions) > 0 {
				comparisonAddWarning(&item.Warnings, id, comparisonWarningMissingDimensions, "opportunity score is missing one or more dimensions")
			}
		}

		scenario, err := s.comparison.LatestProfitScenario(ctx, id)
		if err != nil {
			return ComparisonResult{}, internalError(err)
		}
		if scenario == nil {
			comparisonAddWarning(&item.Warnings, id, comparisonWarningNoProfitScenario, "no saved profit scenario")
		} else {
			profitDTO, err := comparisonProfitFromScenario(scenario)
			if err != nil {
				comparisonAddWarning(&item.Warnings, id, comparisonWarningProfitUnavailable, "saved profit scenario could not be read")
			} else {
				item.Profit = profitDTO
			}
		}
		items = append(items, item)
	}

	comparisonSortItems(items)
	resultWarnings := make([]ProductComparisonWarning, 0)
	for _, item := range items {
		resultWarnings = append(resultWarnings, item.Warnings...)
	}
	return ComparisonResult{
		Items:    items,
		Summary:  comparisonBuildSummary(items),
		Warnings: resultWarnings,
	}, nil
}
