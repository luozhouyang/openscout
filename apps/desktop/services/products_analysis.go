package services

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/customer"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/keywords"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/market"
)

// ---------------------------------------------------------------------------
// Product analysis / review DTOs (mirroring @openscout/contracts)
// ---------------------------------------------------------------------------

type ProductSuggestion struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Confidence *float64 `json:"confidence,omitempty"`
}

type PromoteOpportunityInput struct {
	OpportunityID string `json:"opportunityId"`
}

type SuggestKeywordsInput struct {
	ProductID string `json:"productId"`
}

type SuggestCompetitorsInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId"`
}

type BackfillKeywordsInput struct {
	DryRun bool `json:"dryRun,omitempty"`
}

type ProductBackfillKeywordsResult struct {
	TasksScanned    int      `json:"tasksScanned"`
	TasksWithChunks int      `json:"tasksWithChunks"`
	ListingsScanned int      `json:"listingsScanned"`
	KeywordsCreated int      `json:"keywordsCreated"`
	LinksCreated    int      `json:"linksCreated"`
	LinksConfirmed  int      `json:"linksConfirmed"`
	LinksProposed   int      `json:"linksProposed"`
	Warnings        []string `json:"warnings"`
}

type ProductPeriod struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

type GetDemandAnalysisInput struct {
	ProductID string        `json:"productId"`
	MarketID  string        `json:"marketId"`
	Period    ProductPeriod `json:"period"`
}

type GetCompetitionAnalysisInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId"`
}

type GetCustomerAnalysisInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId"`
}

type GetEntryStrategyInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId"`
}

type GetReviewSummaryInput struct {
	ProductID string `json:"productId"`
	ListingID string `json:"listingId,omitempty"`
}

type GetReviewsInput struct {
	ProductID string `json:"productId"`
	Limit     int    `json:"limit,omitempty"`
	Offset    int    `json:"offset,omitempty"`
}

type ProductMetric struct {
	Value       float64  `json:"value"`
	Unit        string   `json:"unit,omitempty"`
	Confidence  float64  `json:"confidence"`
	EvidenceIDs []string `json:"evidenceIds"`
	Method      string   `json:"method,omitempty"`
}

type ProductPriceDistribution struct {
	Currency    string   `json:"currency"`
	SampleSize  int      `json:"sampleSize"`
	Min         float64  `json:"min"`
	Max         float64  `json:"max"`
	Median      float64  `json:"median"`
	P25         float64  `json:"p25"`
	P75         float64  `json:"p75"`
	Confidence  float64  `json:"confidence"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type ProductSeasonalityMonth struct {
	Month       int     `json:"month"`
	Average     float64 `json:"average"`
	Index       float64 `json:"index"`
	SampleCount int     `json:"sampleCount"`
}

type ProductSeasonality struct {
	MonthlyIndex   []ProductSeasonalityMonth `json:"monthlyIndex"`
	PeakMonth      int                       `json:"peakMonth"`
	TroughMonth    int                       `json:"troughMonth"`
	Amplitude      *float64                  `json:"amplitude,omitempty"`
	SampleSize     int                       `json:"sampleSize"`
	MonthsObserved int                       `json:"monthsObserved"`
	Methodology    string                    `json:"methodology"`
	Confidence     float64                   `json:"confidence"`
	EvidenceIDs    []string                  `json:"evidenceIds"`
}

type ProductObservationTrend struct {
	Status            string         `json:"status"`
	ObservationPoints int            `json:"observationPoints"`
	ReviewVelocity    *ProductMetric `json:"reviewVelocity,omitempty"`
	ReviewGrowthRate  *ProductMetric `json:"reviewGrowthRate,omitempty"`
	Warnings          []string       `json:"warnings"`
	EvidenceIDs       []string       `json:"evidenceIds"`
}

type ProductTrendPoint struct {
	KeywordID   string  `json:"keywordId"`
	PeriodStart string  `json:"periodStart"`
	PeriodEnd   string  `json:"periodEnd"`
	Value       float64 `json:"value"`
	EvidenceID  *string `json:"evidenceId,omitempty"`
}

type ProductDemandAnalysis struct {
	Status            string                      `json:"status"`
	MarketID          string                      `json:"marketId"`
	Period            ProductPeriod               `json:"period"`
	SearchDemand      *ProductMetric              `json:"searchDemand,omitempty"`
	ListingCount      *ProductMetric              `json:"listingCount,omitempty"`
	ReviewCount       *ProductMetric              `json:"reviewCount,omitempty"`
	GrowthRate        *ProductMetric              `json:"growthRate,omitempty"`
	MedianPrice       *ProductMetric              `json:"medianPrice,omitempty"`
	PriceDistribution *ProductPriceDistribution   `json:"priceDistribution,omitempty"`
	Seasonality       *ProductSeasonality         `json:"seasonality,omitempty"`
	ObservedTrend     *ProductObservationTrend    `json:"observedTrend,omitempty"`
	TrendPoints       []ProductTrendPoint         `json:"trendPoints"`
	Warnings          []string                    `json:"warnings"`
	EvidenceIDs       []string                    `json:"evidenceIds"`
	Scope             *AnalysisScope              `json:"scope,omitempty"`
	MetricDefinitions map[string]MetricDefinition `json:"metricDefinitions,omitempty"`
}

type ProductCompetitionAnalysis struct {
	Status                       string                      `json:"status"`
	MarketID                     string                      `json:"marketId"`
	CompetitorSource             string                      `json:"competitorSource"`
	CompetitorCount              int                         `json:"competitorCount"`
	SellerCount                  *int                        `json:"sellerCount,omitempty"`
	PriceDistribution            *ProductPriceDistribution   `json:"priceDistribution,omitempty"`
	TopProducts                  []string                    `json:"topProducts"`
	TopSellers                   []string                    `json:"topSellers"`
	ConcentrationBasis           string                      `json:"concentrationBasis,omitempty"`
	ConcentrationHHI             *float64                    `json:"concentrationHhi,omitempty"`
	TopShare                     *float64                    `json:"topShare,omitempty"`
	ReviewVolumeBasis            string                      `json:"reviewVolumeBasis,omitempty"`
	ProductSimilarity            *float64                    `json:"productSimilarity,omitempty"`
	DifferentiationOpportunities []string                    `json:"differentiationOpportunities"`
	Confidence                   float64                     `json:"confidence"`
	Warnings                     []string                    `json:"warnings"`
	EvidenceIDs                  []string                    `json:"evidenceIds"`
	Scope                        *AnalysisScope              `json:"scope,omitempty"`
	MetricDefinitions            map[string]MetricDefinition `json:"metricDefinitions,omitempty"`
}

type SocialThemeEntry struct {
	Theme       string   `json:"theme"`
	Count       int      `json:"count"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type ProductCustomerAnalysis struct {
	Status              string                      `json:"status"`
	MarketID            string                      `json:"marketId"`
	Segments            []CustomerAnalysisSegment   `json:"segments"`
	PainPoints          []string                    `json:"painPoints"`
	Motivations         []string                    `json:"motivations"`
	CountryDistribution []CountryDistributionEntry  `json:"countryDistribution"`
	SocialThemes        []SocialThemeEntry          `json:"socialThemes"`
	EvidenceSource      string                      `json:"evidenceSource,omitempty"`
	Confidence          float64                     `json:"confidence"`
	Warnings            []string                    `json:"warnings"`
	EvidenceIDs         []string                    `json:"evidenceIds"`
	Scope               *AnalysisScope              `json:"scope,omitempty"`
	MetricDefinitions   map[string]MetricDefinition `json:"metricDefinitions,omitempty"`
}

type SourcingRecommendation struct {
	SupplierID  string   `json:"supplierId"`
	QuoteID     string   `json:"quoteId,omitempty"`
	Rationale   string   `json:"rationale"`
	Score       *float64 `json:"score,omitempty"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type PricingStrategy struct {
	Currency     string   `json:"currency"`
	TargetPrice  float64  `json:"targetPrice"`
	MinimumPrice *float64 `json:"minimumPrice,omitempty"`
	MaximumPrice *float64 `json:"maximumPrice,omitempty"`
	Rationale    string   `json:"rationale,omitempty"`
	EvidenceIDs  []string `json:"evidenceIds"`
}

type ListingStrategy struct {
	TitleTemplate     *string  `json:"titleTemplate,omitempty"`
	Keywords          []string `json:"keywords"`
	DescriptionPoints []string `json:"descriptionPoints"`
	ImageGuidance     []string `json:"imageGuidance"`
	EvidenceIDs       []string `json:"evidenceIds"`
}

type MarketingStrategy struct {
	Channels    []string `json:"channels"`
	Messaging   []string `json:"messaging"`
	LaunchPlan  []string `json:"launchPlan"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type RiskAssessment struct {
	Category    string   `json:"category"`
	Description string   `json:"description"`
	Severity    string   `json:"severity"`
	Mitigation  string   `json:"mitigation,omitempty"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type ActionItem struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Owner       string `json:"owner,omitempty"`
	DueDate     string `json:"dueDate,omitempty"`
	Status      string `json:"status"`
}

type ProductConcept struct {
	Name            string   `json:"name"`
	Description     string   `json:"description"`
	Differentiation string   `json:"differentiation"`
	EvidenceIDs     []string `json:"evidenceIds,omitempty"`
}

type MarketEntryStrategy struct {
	OpportunityID             string                   `json:"opportunityId"`
	TargetMarkets             []string                 `json:"targetMarkets"`
	ProductConcepts           []ProductConcept         `json:"productConcepts"`
	DifferentiationStrategies []string                 `json:"differentiationStrategies"`
	SourcingRecommendations   []SourcingRecommendation `json:"sourcingRecommendations"`
	PricingStrategy           PricingStrategy          `json:"pricingStrategy"`
	ListingStrategy           ListingStrategy          `json:"listingStrategy"`
	MarketingStrategy         MarketingStrategy        `json:"marketingStrategy"`
	Risks                     []RiskAssessment         `json:"risks"`
	ActionPlan                []ActionItem             `json:"actionPlan"`
	EvidenceIDs               []string                 `json:"evidenceIds,omitempty"`
}

type ProductEntryStrategy struct {
	ProductID   string               `json:"productId"`
	MarketID    string               `json:"marketId"`
	Status      string               `json:"status"`
	Strategy    *MarketEntryStrategy `json:"strategy,omitempty"`
	Missing     []string             `json:"missing"`
	Warnings    []string             `json:"warnings"`
	EvidenceIDs []string             `json:"evidenceIds"`
}

type ReviewAspectQuote struct {
	ReviewID  string `json:"reviewId"`
	Text      string `json:"text"`
	Sentiment string `json:"sentiment"`
}

type ReviewAspectSummary struct {
	AspectID      string              `json:"aspectId"`
	Label         string              `json:"label"`
	MentionCount  int                 `json:"mentionCount"`
	ReviewCount   int                 `json:"reviewCount"`
	PositiveCount int                 `json:"positiveCount"`
	NegativeCount int                 `json:"negativeCount"`
	NeutralCount  int                 `json:"neutralCount"`
	MixedCount    int                 `json:"mixedCount"`
	PositiveScore float64             `json:"positiveScore"`
	NegativeScore float64             `json:"negativeScore"`
	NetScore      float64             `json:"netScore"`
	Confidence    float64             `json:"confidence"`
	Quotes        []ReviewAspectQuote `json:"quotes"`
}

type ReviewAnalysisState struct {
	Status            string   `json:"status"`
	AnalyzedReviews   int      `json:"analyzedReviews"`
	TotalReviews      int      `json:"totalReviews"`
	PendingLlmReviews int      `json:"pendingLlmReviews"`
	Method            string   `json:"method"`
	LlmStatus         string   `json:"llmStatus"`
	UpdatedAt         *string  `json:"updatedAt,omitempty"`
	Warnings          []string `json:"warnings"`
}

type ReviewRatingBucket struct {
	Rating int     `json:"rating"`
	Count  int     `json:"count"`
	Ratio  float64 `json:"ratio"`
}

// DeclaredRatingBucket is one platform-declared histogram bucket. Platforms may
// expose ratios, exact counts, or both, so absent fields stay nil.
type DeclaredRatingBucket struct {
	Rating int      `json:"rating"`
	Ratio  *float64 `json:"ratio,omitempty"`
	Count  *int     `json:"count,omitempty"`
}

type ReviewThemeSummary struct {
	Name        string   `json:"name"`
	Sentiment   string   `json:"sentiment"`
	Count       int      `json:"count"`
	EvidenceIDs []string `json:"evidenceIds"`
}

type ProductReviewSummary struct {
	Status                     string                 `json:"status"`
	CollectedReviewCount       int                    `json:"collectedReviewCount"`
	DeclaredReviewCount        *int                   `json:"declaredReviewCount,omitempty"`
	ReviewCoverage             float64                `json:"reviewCoverage"`
	DeclaredAverageRating      *float64               `json:"declaredAverageRating,omitempty"`
	AverageRating              *float64               `json:"averageRating,omitempty"`
	RatingDistribution         []ReviewRatingBucket   `json:"ratingDistribution"`
	DeclaredRatingDistribution []DeclaredRatingBucket `json:"declaredRatingDistribution,omitempty"`
	Aspects                    []ReviewAspectSummary  `json:"aspects"`
	Analysis                   ReviewAnalysisState    `json:"analysis"`
	Themes                     []ReviewThemeSummary   `json:"themes"`
	Warnings                   []string               `json:"warnings"`
	EvidenceIDs                []string               `json:"evidenceIds"`
}

type ProductReviewItem struct {
	ID           string  `json:"id"`
	ListingID    string  `json:"listingId"`
	Platform     string  `json:"platform"`
	ListingTitle string  `json:"listingTitle"`
	ListingURL   string  `json:"listingUrl"`
	Rating       float64 `json:"rating"`
	Content      string  `json:"content"`
	Language     *string `json:"language,omitempty"`
	Country      *string `json:"country,omitempty"`
	CreatedAt    string  `json:"createdAt"`
	CollectedAt  *string `json:"collectedAt,omitempty"`
}

type ProductReviewListResult struct {
	Items []ProductReviewItem `json:"items"`
	Total int                 `json:"total"`
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

func paRequireProduct(ctx context.Context, repo *repositories.Products, productID string) (repositories.Product, error) {
	product, err := repo.Get(ctx, productID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return repositories.Product{}, apperr.New(
				apperr.CodeNotFound,
				fmt.Sprintf("PRODUCT_NOT_FOUND: product %s does not exist", productID),
				apperr.WithContext(map[string]any{"productId": productID, "id": productID, "reason": "not_found"}),
			)
		}
		return repositories.Product{}, internalError(err)
	}
	return *product, nil
}

func paProductScope(productID, marketID string) *AnalysisScope {
	return &AnalysisScope{Kind: "product", ProductID: productID, MarketID: marketID}
}

func paProductMetricDefinitions() map[string]MetricDefinition {
	return map[string]MetricDefinition{
		"product.priceDistribution": {
			Key:         "product.priceDistribution",
			Label:       "Price distribution",
			Unit:        "market_currency",
			Basis:       "listing_price",
			Description: "Quantiles from confirmed competitor listings in one currency; mixed currencies are excluded with a warning.",
		},
		"product.reviewConcentration": {
			Key:         "product.reviewConcentration",
			Label:       "Review concentration (HHI)",
			Unit:        "hhi_0_1",
			Basis:       "review_concentration",
			Description: "HHI over observable review volume; not sales share or revenue share.",
		},
		"product.observedTrend": {
			Key:         "product.observedTrend",
			Label:       "Observed review trend",
			Unit:        "reviews_per_day_or_ratio",
			Basis:       "listing_observation_proxy",
			Description: "Listing observation review-count velocity/growth; an observed proxy, not platform sales.",
		},
	}
}

func paLatestObservations(observations []repositories.ProductAnalysisObservation) map[string]repositories.ProductAnalysisObservation {
	latest := map[string]repositories.ProductAnalysisObservation{}
	for _, observation := range observations {
		latest[observation.ListingID] = observation
	}
	return latest
}

// ---------------------------------------------------------------------------
// Analysis scope
// ---------------------------------------------------------------------------

type paAnalysisScope struct {
	product                repositories.Product
	market                 Market
	ownListings            []repositories.ProductListingRecord
	ownListingIDs          map[string]struct{}
	confirmedKeywords      []repositories.ProductKeywordAnalysisLink
	proposedKeywords       []repositories.ProductKeywordAnalysisLink
	confirmedCompetitors   []repositories.ProductCompetitorLinkRecord
	proposedCompetitors    []repositories.ProductCompetitorLinkRecord
	ownReviews             []repositories.ProductReviewRecord
	competitorReviews      []repositories.ProductReviewRecord
	ownObservations        []repositories.ProductAnalysisObservation
	competitorObservations []repositories.ProductAnalysisObservation
	latestObservations     map[string]repositories.ProductAnalysisObservation
	competitorListings     map[string]repositories.ProductListingRecord
	warnings               []string
	evidenceIDs            []string
}

func paListingEvidenceFor(latest map[string]repositories.ProductAnalysisObservation, listingIDs []string) []string {
	ids := make([]string, 0, len(listingIDs))
	for _, listingID := range listingIDs {
		observation, ok := latest[listingID]
		if !ok || observation.EvidenceID == nil {
			continue
		}
		id := strings.TrimSpace(*observation.EvidenceID)
		if id != "" {
			ids = append(ids, id)
		}
	}
	return paUniqueEvidenceIDs(ids)
}

func (s *ProductsService) resolveProductAnalysisScope(ctx context.Context, productID string, resolved Market) (*paAnalysisScope, error) {
	product, err := paRequireProduct(ctx, s.products, productID)
	if err != nil {
		return nil, err
	}
	ownListings, err := s.products.ListingsByProduct(ctx, product.ID)
	if err != nil {
		return nil, internalError(err)
	}
	ownListingIDs := map[string]struct{}{}
	ownListingOrder := make([]string, 0, len(ownListings))
	for _, listing := range ownListings {
		ownListingIDs[listing.ID] = struct{}{}
		ownListingOrder = append(ownListingOrder, listing.ID)
	}
	competitorLinks, _, err := s.products.CompetitorLinks(ctx, product.ID)
	if err != nil {
		return nil, internalError(err)
	}
	confirmedCompetitors := make([]repositories.ProductCompetitorLinkRecord, 0)
	proposedCompetitors := make([]repositories.ProductCompetitorLinkRecord, 0)
	for _, link := range competitorLinks {
		if _, own := ownListingIDs[link.ListingID]; own {
			continue
		}
		if link.Status == "confirmed" {
			confirmedCompetitors = append(confirmedCompetitors, link)
		} else if link.Status == "proposed" {
			proposedCompetitors = append(proposedCompetitors, link)
		}
	}
	keywordLinks, err := s.products.KeywordLinksForAnalysis(ctx, product.ID)
	if err != nil {
		return nil, internalError(err)
	}
	confirmedKeywords := make([]repositories.ProductKeywordAnalysisLink, 0)
	proposedKeywords := make([]repositories.ProductKeywordAnalysisLink, 0)
	untagged := 0
	for _, link := range keywordLinks {
		if !link.KeywordExists || link.Status == "ignored" {
			continue
		}
		if link.KeywordMarketID == nil || strings.TrimSpace(*link.KeywordMarketID) == "" {
			untagged++
			continue
		}
		if strings.TrimSpace(*link.KeywordMarketID) != resolved.ID {
			continue
		}
		if link.Status == "confirmed" {
			confirmedKeywords = append(confirmedKeywords, link)
		} else {
			proposedKeywords = append(proposedKeywords, link)
		}
	}
	ownReviews, err := s.products.ListReviewsByListingIDs(ctx, ownListingOrder)
	if err != nil {
		return nil, internalError(err)
	}
	competitorListingOrder := make([]string, 0, len(confirmedCompetitors))
	for _, link := range confirmedCompetitors {
		competitorListingOrder = append(competitorListingOrder, link.ListingID)
	}
	competitorReviews, err := s.products.ListReviewsByListingIDs(ctx, competitorListingOrder)
	if err != nil {
		return nil, internalError(err)
	}
	competitorListings, err := s.products.ListingsByIDs(ctx, competitorListingOrder)
	if err != nil {
		return nil, internalError(err)
	}
	competitorListingMap := map[string]repositories.ProductListingRecord{}
	competitorObservationsOrder := make([]string, 0, len(competitorListings))
	for _, listing := range competitorListings {
		competitorListingMap[listing.ID] = listing
		competitorObservationsOrder = append(competitorObservationsOrder, listing.ID)
	}
	// Preserve confirmed link order for competitor listings.
	orderedCompetitorIDs := make([]string, 0, len(confirmedCompetitors))
	seenCompetitor := map[string]struct{}{}
	for _, link := range confirmedCompetitors {
		if _, ok := competitorListingMap[link.ListingID]; !ok {
			continue
		}
		if _, seen := seenCompetitor[link.ListingID]; seen {
			continue
		}
		seenCompetitor[link.ListingID] = struct{}{}
		orderedCompetitorIDs = append(orderedCompetitorIDs, link.ListingID)
	}
	ownObservations, err := s.products.ListObservationsForListings(ctx, ownListingOrder)
	if err != nil {
		return nil, internalError(err)
	}
	competitorObservations, err := s.products.ListObservationsForListings(ctx, orderedCompetitorIDs)
	if err != nil {
		return nil, internalError(err)
	}
	latest := map[string]repositories.ProductAnalysisObservation{}
	for listingID, observation := range paLatestObservations(ownObservations) {
		latest[listingID] = observation
	}
	for listingID, observation := range paLatestObservations(competitorObservations) {
		latest[listingID] = observation
	}
	warnings := make([]string, 0)
	if untagged > 0 {
		warnings = append(warnings, "product.keywordNotTaggedToMarket")
	}
	if len(ownListings) == 0 {
		warnings = append(warnings, "product.noOwnListings")
	}
	if len(confirmedKeywords) == 0 {
		warnings = append(warnings, "product.keywordsMissing")
	}
	if len(confirmedCompetitors) == 0 {
		warnings = append(warnings, "product.competitorsMissing")
	}
	if len(ownReviews) == 0 {
		warnings = append(warnings, "product.reviewsMissing")
	}
	evidenceIDs := make([]string, 0)
	evidenceIDs = append(evidenceIDs, paListingEvidenceFor(latest, ownListingOrder)...)
	evidenceIDs = append(evidenceIDs, paListingEvidenceFor(latest, orderedCompetitorIDs)...)
	for _, review := range ownReviews {
		if review.EvidenceID != nil {
			evidenceIDs = append(evidenceIDs, *review.EvidenceID)
		}
	}
	for _, review := range competitorReviews {
		if review.EvidenceID != nil {
			evidenceIDs = append(evidenceIDs, *review.EvidenceID)
		}
	}
	return &paAnalysisScope{
		product:                product,
		market:                 resolved,
		ownListings:            ownListings,
		ownListingIDs:          ownListingIDs,
		confirmedKeywords:      confirmedKeywords,
		proposedKeywords:       proposedKeywords,
		confirmedCompetitors:   confirmedCompetitors,
		proposedCompetitors:    proposedCompetitors,
		ownReviews:             ownReviews,
		competitorReviews:      competitorReviews,
		ownObservations:        ownObservations,
		competitorObservations: competitorObservations,
		latestObservations:     latest,
		competitorListings:     competitorListingMap,
		warnings:               warnings,
		evidenceIDs:            paUniqueEvidenceIDs(evidenceIDs),
	}, nil
}

// ---------------------------------------------------------------------------
// Opportunity promotion
// ---------------------------------------------------------------------------

func (s *ProductsService) PromoteOpportunity(input PromoteOpportunityInput) (ProductRecord, error) {
	opportunityID := strings.TrimSpace(input.OpportunityID)
	if opportunityID == "" {
		return ProductRecord{}, invalidInput("opportunityId is required")
	}
	ctx := context.Background()
	opportunity, err := repositories.NewOpportunities(s.db).Get(ctx, opportunityID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ProductRecord{}, apperr.New(
				apperr.CodeNotFound,
				fmt.Sprintf("PRODUCT_OPPORTUNITY_NOT_FOUND: opportunity %s does not exist", opportunityID),
				apperr.WithContext(map[string]any{"opportunityId": opportunityID, "reason": "not_found"}),
			)
		}
		return ProductRecord{}, internalError(err)
	}
	promotedID, err := s.products.PromotedProductID(ctx, opportunityID)
	if err != nil {
		return ProductRecord{}, internalError(err)
	}
	if promotedID != nil {
		existing, err := s.products.Get(ctx, *promotedID)
		if err != nil {
			return ProductRecord{}, wrapRepoError(err, "promoted product not found", map[string]any{"id": *promotedID})
		}
		return toProductRecord(*existing), nil
	}
	now := nowISO()
	if s.now != nil {
		if value := strings.TrimSpace(s.now()); value != "" {
			now = value
		}
	}
	product := repositories.Product{
		ID:             newProductID(),
		CanonicalName:  opportunity.Name,
		Description:    opportunity.Description,
		ProductType:    "unknown",
		AttributesJSON: "{}",
		Status:         "confirmed",
		Decision:       "undecided",
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.products.PromoteOpportunity(ctx, product, opportunityID, opportunity.NicheID, now); err != nil {
		return ProductRecord{}, internalError(err)
	}
	created, err := s.products.Get(ctx, product.ID)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "promoted product not found", map[string]any{"id": product.ID})
	}
	return toProductRecord(*created), nil
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

func (s *ProductsService) SuggestKeywords(input SuggestKeywordsInput) ([]ProductSuggestion, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := paRequireProduct(ctx, s.products, productID); err != nil {
		return nil, err
	}
	listings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	if len(listings) == 0 {
		return make([]ProductSuggestion, 0), nil
	}
	keywordRecords, err := s.products.ListKeywordsForSuggestions(ctx)
	if err != nil {
		return nil, internalError(err)
	}
	if len(keywordRecords) == 0 {
		return make([]ProductSuggestion, 0), nil
	}
	links, err := s.products.KeywordLinksForAnalysis(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	existing := map[string]struct{}{}
	for _, link := range links {
		existing[link.KeywordID] = struct{}{}
	}
	titleTokenSets := make([]map[string]struct{}, 0, len(listings))
	for _, listing := range listings {
		titleTokenSets = append(titleTokenSets, paSuggestionTokenSet([]string{listing.Title}))
	}
	type scored struct {
		suggestion ProductSuggestion
		confidence float64
	}
	scoredSuggestions := make([]scored, 0)
	for _, keyword := range keywordRecords {
		if _, linked := existing[keyword.ID]; linked {
			continue
		}
		keywordTokens := paSuggestionTokens(keyword.Term)
		keywordSet := map[string]struct{}{}
		for _, token := range keywordTokens {
			keywordSet[token] = struct{}{}
		}
		if len(keywordSet) == 0 {
			continue
		}
		matchedTitles := 0
		for _, titleTokens := range titleTokenSets {
			allPresent := true
			for token := range keywordSet {
				if _, ok := titleTokens[token]; !ok {
					allPresent = false
					break
				}
			}
			if allPresent {
				matchedTitles++
			}
		}
		if matchedTitles == 0 {
			continue
		}
		confidence := paSuggestionConfidence(float64(matchedTitles)/float64(len(listings))*0.8 + 0.2)
		value := confidence
		scoredSuggestions = append(scoredSuggestions, scored{
			suggestion: ProductSuggestion{ID: keyword.ID, Label: keyword.Term, Confidence: &value},
			confidence: confidence,
		})
	}
	sort.SliceStable(scoredSuggestions, func(i, j int) bool {
		if scoredSuggestions[i].confidence != scoredSuggestions[j].confidence {
			return scoredSuggestions[i].confidence > scoredSuggestions[j].confidence
		}
		return scoredSuggestions[i].suggestion.ID < scoredSuggestions[j].suggestion.ID
	})
	if len(scoredSuggestions) > 10 {
		scoredSuggestions = scoredSuggestions[:10]
	}
	out := make([]ProductSuggestion, 0, len(scoredSuggestions))
	for _, item := range scoredSuggestions {
		out = append(out, item.suggestion)
	}
	return out, nil
}

func (s *ProductsService) SuggestCompetitors(input SuggestCompetitorsInput) ([]ProductSuggestion, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return nil, invalidInput("marketId is required")
	}
	ctx := context.Background()
	if _, err := paRequireProduct(ctx, s.products, productID); err != nil {
		return nil, err
	}
	ownListings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	if len(ownListings) == 0 {
		return make([]ProductSuggestion, 0), nil
	}
	ownTitles := make([]string, 0, len(ownListings))
	ownIDs := map[string]struct{}{}
	for _, listing := range ownListings {
		ownTitles = append(ownTitles, listing.Title)
		ownIDs[listing.ID] = struct{}{}
	}
	ownTokens := paSuggestionTokenSet(ownTitles)
	if len(ownTokens) == 0 {
		return make([]ProductSuggestion, 0), nil
	}
	existingLinks, _, err := s.products.CompetitorLinks(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	existingIDs := map[string]struct{}{}
	for _, link := range existingLinks {
		existingIDs[link.ListingID] = struct{}{}
	}
	candidates, err := s.products.ListListingSuggestions(ctx)
	if err != nil {
		return nil, internalError(err)
	}
	type scored struct {
		suggestion ProductSuggestion
		confidence float64
	}
	scoredSuggestions := make([]scored, 0)
	for _, candidate := range candidates {
		if _, own := ownIDs[candidate.ID]; own {
			continue
		}
		if _, linked := existingIDs[candidate.ID]; linked {
			continue
		}
		candidateTokens := paSuggestionTokenSet([]string{candidate.Title})
		if len(candidateTokens) == 0 {
			continue
		}
		intersection := 0
		for token := range candidateTokens {
			if _, ok := ownTokens[token]; ok {
				intersection++
			}
		}
		if intersection == 0 {
			continue
		}
		union := len(ownTokens) + len(candidateTokens) - intersection
		confidence := paSuggestionConfidence(float64(intersection) / float64(union))
		value := confidence
		scoredSuggestions = append(scoredSuggestions, scored{
			suggestion: ProductSuggestion{ID: candidate.ID, Label: candidate.Title, Confidence: &value},
			confidence: confidence,
		})
	}
	sort.SliceStable(scoredSuggestions, func(i, j int) bool {
		if scoredSuggestions[i].confidence != scoredSuggestions[j].confidence {
			return scoredSuggestions[i].confidence > scoredSuggestions[j].confidence
		}
		return scoredSuggestions[i].suggestion.ID < scoredSuggestions[j].suggestion.ID
	})
	if len(scoredSuggestions) > 10 {
		scoredSuggestions = scoredSuggestions[:10]
	}
	out := make([]ProductSuggestion, 0, len(scoredSuggestions))
	for _, item := range scoredSuggestions {
		out = append(out, item.suggestion)
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Keyword backfill
// ---------------------------------------------------------------------------

type paCollectChunkPayload struct {
	TaskID      string
	Platform    string
	Action      string
	PageURL     string
	Records     []json.RawMessage
	ExtractedAt string
	Warnings    []string
}

func paParseCollectChunkPayload(raw string) (*paCollectChunkPayload, bool) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &fields); err != nil {
		return nil, false
	}
	for _, key := range []string{"taskId", "platform", "pageUrl", "records", "extractedAt", "warnings"} {
		if _, ok := fields[key]; !ok {
			return nil, false
		}
	}
	var payload paCollectChunkPayload
	if err := json.Unmarshal(fields["taskId"], &payload.TaskID); err != nil || strings.TrimSpace(payload.TaskID) == "" {
		return nil, false
	}
	if err := json.Unmarshal(fields["platform"], &payload.Platform); err != nil || payload.Platform == "" {
		return nil, false
	}
	if err := json.Unmarshal(fields["pageUrl"], &payload.PageURL); err != nil || strings.TrimSpace(payload.PageURL) == "" {
		return nil, false
	}
	parsedURL, err := url.Parse(payload.PageURL)
	if err != nil || parsedURL.Scheme == "" || parsedURL.Host == "" {
		return nil, false
	}
	if err := json.Unmarshal(fields["records"], &payload.Records); err != nil || payload.Records == nil {
		return nil, false
	}
	if err := json.Unmarshal(fields["extractedAt"], &payload.ExtractedAt); err != nil || strings.TrimSpace(payload.ExtractedAt) == "" {
		return nil, false
	}
	if _, ok := paParseMillis(payload.ExtractedAt); !ok {
		return nil, false
	}
	if err := json.Unmarshal(fields["warnings"], &payload.Warnings); err != nil || payload.Warnings == nil {
		return nil, false
	}
	if rawAction, ok := fields["action"]; ok && string(rawAction) != "null" {
		var action string
		if err := json.Unmarshal(rawAction, &action); err != nil {
			return nil, false
		}
		payload.Action = action
	}
	return &payload, true
}

type paLinkCollectedStats struct {
	ListingsScanned int
	KeywordsCreated int
	LinksCreated    int
	LinksConfirmed  int
	LinksProposed   int
}

func paDeriveProductID(platformID, externalID string) string {
	sum := sha256.Sum256([]byte(platformID + "\x00" + externalID))
	return "product-" + hex.EncodeToString(sum[:])[:32]
}

func (s *ProductsService) followMergedProduct(ctx context.Context, product *repositories.Product) (*repositories.Product, error) {
	if product == nil {
		return nil, nil
	}
	current := product
	seen := map[string]struct{}{product.ID: {}}
	for current.MergedIntoID != nil {
		nextID := strings.TrimSpace(*current.MergedIntoID)
		if nextID == "" {
			break
		}
		if _, ok := seen[nextID]; ok {
			break
		}
		next, err := s.products.Get(ctx, nextID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				break
			}
			return nil, err
		}
		seen[next.ID] = struct{}{}
		current = next
	}
	return current, nil
}

func (s *ProductsService) findExistingBackfillProduct(ctx context.Context, listing repositories.BackfillListingRecord) (*repositories.Product, error) {
	if listing.ProductID != nil && strings.TrimSpace(*listing.ProductID) != "" {
		existing, err := s.products.Get(ctx, strings.TrimSpace(*listing.ProductID))
		if err == nil {
			return s.followMergedProduct(ctx, existing)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	derivedID := paDeriveProductID(listing.PlatformID, listing.ExternalID)
	existing, err := s.products.Get(ctx, derivedID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return s.followMergedProduct(ctx, existing)
}

func (s *ProductsService) ensureBackfillProduct(ctx context.Context, listing repositories.BackfillListingRecord, now string) (*repositories.Product, error) {
	if listing.ProductID != nil && strings.TrimSpace(*listing.ProductID) != "" {
		existing, err := s.products.Get(ctx, strings.TrimSpace(*listing.ProductID))
		if err == nil {
			resolved, err := s.followMergedProduct(ctx, existing)
			if err != nil {
				return nil, err
			}
			if resolved != nil && resolved.ID != strings.TrimSpace(*listing.ProductID) {
				if err := s.products.SetListingProduct(ctx, listing.ID, resolved.ID); err != nil {
					return nil, err
				}
			}
			return resolved, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	derivedID := paDeriveProductID(listing.PlatformID, listing.ExternalID)
	existing, err := s.products.Get(ctx, derivedID)
	if err == nil {
		resolved, err := s.followMergedProduct(ctx, existing)
		if err != nil {
			return nil, err
		}
		if resolved != nil {
			if err := s.products.SetListingProduct(ctx, listing.ID, resolved.ID); err != nil {
				return nil, err
			}
		}
		return resolved, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	product := repositories.Product{
		ID:             derivedID,
		CanonicalName:  listing.Title,
		ProductType:    "unknown",
		AttributesJSON: "{}",
		Status:         "provisional",
		Decision:       "undecided",
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.products.Create(ctx, product); err != nil {
		return nil, err
	}
	if err := s.products.SetListingProduct(ctx, listing.ID, derivedID); err != nil {
		return nil, err
	}
	return &product, nil
}

func (s *ProductsService) linkCollectedListings(ctx context.Context, term, marketID, platform string, listingExternalIDs []string, dryRun bool, now string) (paLinkCollectedStats, error) {
	stats := paLinkCollectedStats{}
	term = strings.TrimSpace(term)
	platform = strings.ToLower(strings.TrimSpace(platform))
	if term == "" || len(listingExternalIDs) == 0 || platform == "" {
		return stats, nil
	}
	existingKeyword, err := s.products.FindKeywordByTerm(ctx, term, marketID)
	if err != nil {
		return stats, err
	}
	keywordID := ""
	if dryRun {
		if existingKeyword == nil {
			stats.KeywordsCreated = 1
		} else {
			keywordID = existingKeyword.ID
		}
	} else {
		ensured, err := s.products.EnsureKeyword(ctx, term, marketID, now)
		if err != nil {
			return stats, err
		}
		if existingKeyword == nil {
			stats.KeywordsCreated = 1
		}
		keywordID = ensured
	}
	termTokenList := keywords.KeywordTokens(term)
	termTokenSet := map[string]struct{}{}
	termTokens := make([]string, 0, len(termTokenList))
	for _, token := range termTokenList {
		if _, ok := termTokenSet[token]; ok {
			continue
		}
		termTokenSet[token] = struct{}{}
		termTokens = append(termTokens, token)
	}
	keywordKey := keywordID
	if keywordKey == "" {
		keywordKey = "__pending_keyword__"
	}
	type productLinkCache struct {
		statuses map[string]string
	}
	caches := map[string]*productLinkCache{}
	seenExternal := map[string]struct{}{}
	for _, rawExternalID := range listingExternalIDs {
		externalID := strings.TrimSpace(rawExternalID)
		if externalID == "" {
			continue
		}
		if _, seen := seenExternal[externalID]; seen {
			continue
		}
		seenExternal[externalID] = struct{}{}
		listing, err := s.products.FindListingByPlatformExternal(ctx, platform, externalID)
		if err != nil {
			return stats, err
		}
		if listing == nil {
			continue
		}
		stats.ListingsScanned++
		var product *repositories.Product
		if dryRun {
			product, err = s.findExistingBackfillProduct(ctx, *listing)
		} else {
			product, err = s.ensureBackfillProduct(ctx, *listing, now)
		}
		if err != nil {
			return stats, err
		}
		if product == nil {
			continue
		}
		cache, ok := caches[product.ID]
		if !ok {
			statuses := map[string]string{}
			if keywordID != "" {
				loaded, err := s.products.KeywordLinkStatuses(ctx, product.ID)
				if err != nil {
					return stats, err
				}
				statuses = loaded
			}
			cache = &productLinkCache{statuses: statuses}
			caches[product.ID] = cache
		}
		titleTokens := map[string]struct{}{}
		for _, token := range keywords.KeywordTokens(listing.Title) {
			titleTokens[token] = struct{}{}
		}
		matched := 0
		for _, token := range termTokens {
			if _, exists := titleTokens[token]; exists {
				matched++
			}
		}
		confirmed := len(termTokens) > 0 && matched == len(termTokens)
		confidence := 0.0
		if len(termTokens) > 0 {
			confidence = paRound(float64(matched)/float64(len(termTokens)), 4)
		}
		existingStatus, hasStatus := cache.statuses[keywordKey]
		if !hasStatus {
			stats.LinksCreated++
			if confirmed {
				stats.LinksConfirmed++
			} else {
				stats.LinksProposed++
			}
		} else if existingStatus == "ignored" {
			// Ignored links stay ignored; no new work counted.
		} else if existingStatus != "confirmed" && confirmed {
			stats.LinksConfirmed++
		}
		nextStatus := "proposed"
		if existingStatus == "ignored" {
			nextStatus = "ignored"
		} else if existingStatus == "confirmed" || confirmed {
			nextStatus = "confirmed"
		}
		cache.statuses[keywordKey] = nextStatus
		if dryRun {
			continue
		}
		if keywordID == "" {
			continue
		}
		writeStatus := "proposed"
		if confirmed {
			writeStatus = "confirmed"
		}
		confidencePtr := confidence
		if err := s.products.UpsertKeywordLink(ctx, product.ID, keywordID, "derived", writeStatus, "search_query", &confidencePtr, now); err != nil {
			return stats, err
		}
	}
	return stats, nil
}

func (s *ProductsService) BackfillKeywords(input BackfillKeywordsInput) (ProductBackfillKeywordsResult, error) {
	ctx := context.Background()
	research := repositories.NewResearch(s.db)
	tasks, err := research.ListTasks(ctx, repositories.ResearchTaskFilter{})
	if err != nil {
		return ProductBackfillKeywordsResult{}, internalError(err)
	}
	type searchTask struct {
		id    string
		input ResearchTaskInput
	}
	searchTasks := make([]searchTask, 0)
	for _, task := range tasks {
		if strings.HasPrefix(task.ID, "quick:") || strings.HasPrefix(task.ID, "session:") {
			continue
		}
		input, _ := decodeResearchPayload(task.PayloadJSON)
		if strings.TrimSpace(input.Mode) != "search" {
			continue
		}
		searchTasks = append(searchTasks, searchTask{id: task.ID, input: input})
	}
	now := nowISO()
	if s.now != nil {
		if value := strings.TrimSpace(s.now()); value != "" {
			now = value
		}
	}
	result := ProductBackfillKeywordsResult{
		TasksScanned: len(searchTasks),
		Warnings:     make([]string, 0),
	}
	warningSeen := map[string]struct{}{}
	addWarning := func(code string) {
		if _, ok := warningSeen[code]; ok {
			return
		}
		warningSeen[code] = struct{}{}
		result.Warnings = append(result.Warnings, code)
	}
	seenListings := map[string]struct{}{}
	countedKeywordScopes := map[string]struct{}{}
	for _, task := range searchTasks {
		chunks, err := s.products.ListCollectionChunksForTaskPrefix(ctx, task.id)
		if err != nil {
			return ProductBackfillKeywordsResult{}, internalError(err)
		}
		if len(chunks) == 0 {
			continue
		}
		result.TasksWithChunks++
		term := strings.TrimSpace(task.input.Goal)
		if term == "" {
			addWarning("empty_search_goal")
			continue
		}
		platformOrder := make([]string, 0)
		platformIDs := map[string][]string{}
		platformSeen := map[string]map[string]struct{}{}
		for _, chunk := range chunks {
			payload, ok := paParseCollectChunkPayload(chunk.Payload)
			if !ok {
				addWarning("invalid_chunk_payload")
				continue
			}
			if payload.Action == "reviews" {
				continue
			}
			platform := strings.ToLower(strings.TrimSpace(payload.Platform))
			if platform == "" {
				addWarning("missing_platform")
				continue
			}
			if _, exists := platformIDs[platform]; !exists {
				platformOrder = append(platformOrder, platform)
				platformIDs[platform] = make([]string, 0)
				platformSeen[platform] = map[string]struct{}{}
			}
			idsSeen := platformSeen[platform]
			for _, rawRecord := range payload.Records {
				var record map[string]json.RawMessage
				if err := json.Unmarshal(rawRecord, &record); err != nil {
					continue
				}
				rawExternal, ok := record["externalId"]
				if !ok {
					continue
				}
				var externalID string
				if err := json.Unmarshal(rawExternal, &externalID); err != nil {
					continue
				}
				externalID = strings.TrimSpace(externalID)
				if externalID == "" {
					continue
				}
				if _, ok := idsSeen[externalID]; !ok {
					idsSeen[externalID] = struct{}{}
					platformIDs[platform] = append(platformIDs[platform], externalID)
				}
				key := platform + "\x00" + externalID
				if _, seen := seenListings[key]; !seen {
					seenListings[key] = struct{}{}
					result.ListingsScanned++
				}
			}
		}
		marketID := strings.TrimSpace(task.input.MarketID)
		keywordScope := strings.ToLower(strings.Join(strings.Fields(term), " ")) + "\x00" + marketID
		for _, platform := range platformOrder {
			ids := platformIDs[platform]
			if len(ids) == 0 {
				continue
			}
			stats, err := s.linkCollectedListings(ctx, term, marketID, platform, ids, input.DryRun, now)
			if err != nil {
				return ProductBackfillKeywordsResult{}, internalError(err)
			}
			if stats.KeywordsCreated > 0 {
				if _, counted := countedKeywordScopes[keywordScope]; !counted {
					countedKeywordScopes[keywordScope] = struct{}{}
					result.KeywordsCreated += stats.KeywordsCreated
				}
			}
			result.LinksCreated += stats.LinksCreated
			result.LinksConfirmed += stats.LinksConfirmed
			result.LinksProposed += stats.LinksProposed
		}
	}
	return result, nil
}

// ---------------------------------------------------------------------------
// Demand analysis
// ---------------------------------------------------------------------------

func (s *ProductsService) GetDemandAnalysis(input GetDemandAnalysisInput) (ProductDemandAnalysis, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductDemandAnalysis{}, invalidInput("productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return ProductDemandAnalysis{}, invalidInput("marketId is required")
	}
	if strings.TrimSpace(input.Period.Start) == "" || strings.TrimSpace(input.Period.End) == "" {
		return ProductDemandAnalysis{}, invalidInput("period start and end are required")
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repositories.NewMarket(s.db), input.MarketID)
	if err != nil {
		return ProductDemandAnalysis{}, err
	}
	return s.getDemandAnalysisForMarket(ctx, productID, resolved, input.Period)
}

func (s *ProductsService) getDemandAnalysisForMarket(ctx context.Context, productID string, resolved Market, period ProductPeriod) (ProductDemandAnalysis, error) {
	scope, err := s.resolveProductAnalysisScope(ctx, productID, resolved)
	if err != nil {
		return ProductDemandAnalysis{}, err
	}
	outputScope := paProductScope(scope.product.ID, resolved.ID)
	keywordIDs := make([]string, 0, len(scope.confirmedKeywords))
	keywordSeen := map[string]struct{}{}
	for _, link := range scope.confirmedKeywords {
		keywordID := strings.TrimSpace(link.KeywordID)
		if keywordID == "" {
			continue
		}
		if _, ok := keywordSeen[keywordID]; ok {
			continue
		}
		keywordSeen[keywordID] = struct{}{}
		keywordIDs = append(keywordIDs, keywordID)
	}
	// Observed review trend from listing observations in the period.
	trendPoints := make([]market.ObservationTrendPoint, 0, len(scope.ownObservations))
	for _, observation := range scope.ownObservations {
		point := market.ObservationTrendPoint{
			ListingID:  observation.ListingID,
			ObservedAt: observation.ObservedAt,
			EvidenceID: observation.EvidenceID,
		}
		if observation.ReviewCount != nil {
			v := float64(*observation.ReviewCount)
			point.ReviewCount = &v
		}
		trendPoints = append(trendPoints, point)
	}
	trendInput := market.ObservationTrendInput{
		Observations: trendPoints,
	}
	trendInput.Period.Start = period.Start
	trendInput.Period.End = period.End
	trendResult := market.ComputeObservationTrend(trendInput)
	observedTrend := &ProductObservationTrend{
		Status:            trendResult.Status,
		ObservationPoints: trendResult.ObservationPoints,
		Warnings:          nonNilStrings(trendResult.Warnings),
		EvidenceIDs:       nonNilStrings(trendResult.EvidenceIDs),
	}
	if trendResult.ReviewVelocity != nil {
		observedTrend.ReviewVelocity = &ProductMetric{
			Value: trendResult.ReviewVelocity.Value, Confidence: trendResult.ReviewVelocity.Confidence,
			EvidenceIDs: nonNilStrings(trendResult.ReviewVelocity.EvidenceIDs), Method: trendResult.ReviewVelocity.Method,
		}
	}
	if trendResult.ReviewGrowthRate != nil {
		observedTrend.ReviewGrowthRate = &ProductMetric{
			Value: trendResult.ReviewGrowthRate.Value, Confidence: trendResult.ReviewGrowthRate.Confidence,
			EvidenceIDs: nonNilStrings(trendResult.ReviewGrowthRate.EvidenceIDs), Method: trendResult.ReviewGrowthRate.Method,
		}
	}

	currencySet := map[string]struct{}{}
	ownCurrencies := make([]string, 0)
	for _, listing := range scope.ownListings {
		if listing.Currency == nil {
			continue
		}
		currency := strings.TrimSpace(*listing.Currency)
		if currency == "" {
			continue
		}
		if _, ok := currencySet[currency]; ok {
			continue
		}
		currencySet[currency] = struct{}{}
		ownCurrencies = append(ownCurrencies, currency)
	}
	warnings := append([]string{}, scope.warnings...)
	marketMismatch := false
	for _, currency := range ownCurrencies {
		if currency != resolved.Currency {
			marketMismatch = true
			break
		}
	}
	if marketMismatch {
		warnings = append(warnings, "product.marketCurrencyMismatch")
	}
	if len(ownCurrencies) > 1 {
		warnings = append(warnings, "product.mixedCurrencies")
	}

	if len(keywordIDs) == 0 {
		status := "insufficient_data"
		if observedTrend.ReviewVelocity != nil || observedTrend.ReviewGrowthRate != nil {
			status = "partial"
		}
		allWarnings := paUniqueStrings(append(append([]string{}, warnings...), observedTrend.Warnings...))
		allEvidence := paUniqueEvidenceIDs(append(append([]string{}, scope.evidenceIDs...), observedTrend.EvidenceIDs...))
		return ProductDemandAnalysis{
			Status:            status,
			MarketID:          resolved.ID,
			Period:            period,
			ObservedTrend:     observedTrend,
			TrendPoints:       make([]ProductTrendPoint, 0),
			Warnings:          allWarnings,
			EvidenceIDs:       allEvidence,
			Scope:             outputScope,
			MetricDefinitions: paProductMetricDefinitions(),
		}, nil
	}

	ownListingIDs := make([]string, 0, len(scope.ownListings))
	for _, listing := range scope.ownListings {
		ownListingIDs = append(ownListingIDs, listing.ID)
	}
	listingEvidence := paListingEvidenceFor(scope.latestObservations, ownListingIDs)
	marketListings := make([]paMarketListing, 0, len(scope.ownListings))
	for _, listing := range scope.ownListings {
		latest, hasLatest := scope.latestObservations[listing.ID]
		entry := paMarketListing{}
		if hasLatest {
			if latest.ReviewCount != nil {
				v := *latest.ReviewCount
				entry.ReviewCount = &v
			}
			if latest.EvidenceID != nil {
				entry.EvidenceIDs = []string{*latest.EvidenceID}
			}
		}
		if listing.Price != nil && listing.Currency != nil && strings.TrimSpace(*listing.Currency) == resolved.Currency {
			v := *listing.Price
			entry.Price = &v
		}
		marketListings = append(marketListings, entry)
	}
	keywordRepo := repositories.NewKeywords(s.db)
	observations, err := keywordRepo.ListObservations(ctx, keywordIDs, 0)
	if err != nil {
		return ProductDemandAnalysis{}, internalError(err)
	}
	keywordObservations := make([]paKeywordObservation, 0, len(observations))
	for _, observation := range observations {
		entry := paKeywordObservation{
			KeywordID:  observation.KeywordID,
			ObservedAt: observation.ObservedAt,
			SourceID:   observation.SourceID,
		}
		if observation.SearchVolume != nil {
			v := float64(*observation.SearchVolume)
			entry.SearchVolume = &v
		}
		if observation.TrendIndex != nil {
			v := *observation.TrendIndex
			entry.TrendIndex = &v
		}
		if observation.EvidenceID != nil {
			entry.EvidenceIDs = []string{*observation.EvidenceID}
		}
		keywordObservations = append(keywordObservations, entry)
	}
	trendRecords, err := keywordRepo.ListTrends(ctx, keywordIDs, 0)
	if err != nil {
		return ProductDemandAnalysis{}, internalError(err)
	}
	outputTrendPoints := make([]ProductTrendPoint, 0, len(trendRecords))
	for _, trend := range trendRecords {
		outputTrendPoints = append(outputTrendPoints, ProductTrendPoint{
			KeywordID:   trend.KeywordID,
			PeriodStart: trend.PeriodStart,
			PeriodEnd:   trend.PeriodEnd,
			Value:       trend.Value,
			EvidenceID:  trend.EvidenceID,
		})
	}
	engineResult := paValidateMarket(paMarketInput{
		Period:              struct{ Start, End string }{Start: period.Start, End: period.End},
		Listings:            marketListings,
		KeywordObservations: keywordObservations,
		EvidenceIDs:         listingEvidence,
		Currency:            resolved.Currency,
	})
	metricEvidence := make([]string, 0)
	for _, metric := range []*ProductMetric{
		engineResult.SearchDemand, engineResult.ListingCount, engineResult.ReviewCount,
		engineResult.MedianPrice, engineResult.GrowthRate,
	} {
		if metric != nil {
			metricEvidence = append(metricEvidence, metric.EvidenceIDs...)
		}
	}
	if engineResult.PriceDistribution != nil {
		metricEvidence = append(metricEvidence, engineResult.PriceDistribution.EvidenceIDs...)
	}
	if engineResult.Seasonality != nil {
		metricEvidence = append(metricEvidence, engineResult.Seasonality.EvidenceIDs...)
	}
	allEvidence := append([]string{}, listingEvidence...)
	allEvidence = append(allEvidence, metricEvidence...)
	for _, point := range outputTrendPoints {
		if point.EvidenceID != nil {
			allEvidence = append(allEvidence, *point.EvidenceID)
		}
	}
	allEvidence = append(allEvidence, observedTrend.EvidenceIDs...)
	allWarnings := append([]string{}, warnings...)
	allWarnings = append(allWarnings, engineResult.Warnings...)
	allWarnings = append(allWarnings, observedTrend.Warnings...)
	return ProductDemandAnalysis{
		Status:            engineResult.Status,
		MarketID:          resolved.ID,
		Period:            period,
		SearchDemand:      engineResult.SearchDemand,
		ListingCount:      engineResult.ListingCount,
		ReviewCount:       engineResult.ReviewCount,
		GrowthRate:        engineResult.GrowthRate,
		MedianPrice:       engineResult.MedianPrice,
		PriceDistribution: engineResult.PriceDistribution,
		Seasonality:       engineResult.Seasonality,
		ObservedTrend:     observedTrend,
		TrendPoints:       outputTrendPoints,
		Warnings:          paUniqueStrings(allWarnings),
		EvidenceIDs:       paUniqueEvidenceIDs(allEvidence),
		Scope:             outputScope,
		MetricDefinitions: paProductMetricDefinitions(),
	}, nil
}

// ---------------------------------------------------------------------------
// Competition analysis
// ---------------------------------------------------------------------------

func (s *ProductsService) GetCompetitionAnalysis(input GetCompetitionAnalysisInput) (ProductCompetitionAnalysis, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductCompetitionAnalysis{}, invalidInput("productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return ProductCompetitionAnalysis{}, invalidInput("marketId is required")
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repositories.NewMarket(s.db), input.MarketID)
	if err != nil {
		return ProductCompetitionAnalysis{}, err
	}
	return s.getCompetitionAnalysisForMarket(ctx, productID, resolved)
}

func paCompetitorSource(links []repositories.ProductCompetitorLinkRecord) string {
	hasInherited, hasManual, hasDerived := false, false, false
	for _, link := range links {
		switch link.Origin {
		case "inherited":
			hasInherited = true
		case "manual":
			hasManual = true
		case "derived", "promoted":
			hasDerived = true
		}
	}
	if hasInherited {
		return "inherited"
	}
	if hasManual {
		return "manual"
	}
	if hasDerived {
		return "derived"
	}
	return "none"
}

func (s *ProductsService) getCompetitionAnalysisForMarket(ctx context.Context, productID string, resolved Market) (ProductCompetitionAnalysis, error) {
	scope, err := s.resolveProductAnalysisScope(ctx, productID, resolved)
	if err != nil {
		return ProductCompetitionAnalysis{}, err
	}
	outputScope := paProductScope(scope.product.ID, resolved.ID)
	confirmed := scope.confirmedCompetitors
	if len(confirmed) == 0 {
		warnings := make([]string, 0)
		for _, warning := range scope.warnings {
			if warning == "product.competitorsMissing" {
				warnings = append(warnings, warning)
			}
		}
		return ProductCompetitionAnalysis{
			Status:                       "insufficient_data",
			MarketID:                     resolved.ID,
			CompetitorSource:             "none",
			CompetitorCount:              0,
			TopProducts:                  make([]string, 0),
			TopSellers:                   make([]string, 0),
			DifferentiationOpportunities: make([]string, 0),
			Confidence:                   0,
			Warnings:                     paUniqueStrings(warnings),
			EvidenceIDs:                  make([]string, 0),
			Scope:                        outputScope,
			MetricDefinitions:            paProductMetricDefinitions(),
		}, nil
	}
	competitorListings := make([]repositories.ProductListingRecord, 0)
	competitorIDs := make([]string, 0)
	seenListings := map[string]struct{}{}
	for _, link := range confirmed {
		if _, own := scope.ownListingIDs[link.ListingID]; own {
			continue
		}
		if _, seen := seenListings[link.ListingID]; seen {
			continue
		}
		listing, ok := scope.competitorListings[link.ListingID]
		if !ok {
			continue
		}
		seenListings[link.ListingID] = struct{}{}
		competitorListings = append(competitorListings, listing)
		competitorIDs = append(competitorIDs, listing.ID)
	}
	listingEvidence := paListingEvidenceFor(scope.latestObservations, competitorIDs)
	competitorReviews := make([]repositories.ProductReviewRecord, 0)
	if len(competitorIDs) == 0 {
		competitorReviews = make([]repositories.ProductReviewRecord, 0)
	} else {
		competitorReviews, err = s.products.ListReviewsByListingIDs(ctx, competitorIDs)
		if err != nil {
			return ProductCompetitionAnalysis{}, internalError(err)
		}
	}
	reviewEvidence := make([]string, 0, len(competitorReviews))
	for _, review := range competitorReviews {
		if review.EvidenceID != nil && strings.TrimSpace(*review.EvidenceID) != "" {
			reviewEvidence = append(reviewEvidence, *review.EvidenceID)
		}
	}
	reviewEvidence = paUniqueEvidenceIDs(reviewEvidence)
	engineListings := make([]paCompetitionListing, 0, len(competitorListings))
	for _, listing := range competitorListings {
		entry := paCompetitionListing{
			ID:         listing.ID,
			Platform:   listing.Platform,
			ExternalID: listing.ExternalID,
			Title:      listing.Title,
			Price:      listing.Price,
			Currency:   listing.Currency,
			SellerID:   listing.SellerID,
			Attributes: listing.Attributes,
		}
		if latest, ok := scope.latestObservations[listing.ID]; ok && latest.ReviewCount != nil {
			v := *latest.ReviewCount
			entry.ReviewCount = &v
		}
		engineListings = append(engineListings, entry)
	}
	engineReviews := make([]paCompetitionReview, 0, len(competitorReviews))
	for _, review := range competitorReviews {
		engineReviews = append(engineReviews, paCompetitionReview{
			ID: review.ID, ListingID: review.ListingID, Content: review.Content,
		})
	}
	inputEvidence := paUniqueEvidenceIDs(append(append([]string{}, listingEvidence...), reviewEvidence...))
	engineResult := paAnalyzeCompetition(paCompetitionInput{
		Listings:    engineListings,
		Reviews:     engineReviews,
		EvidenceIDs: inputEvidence,
	})
	var priceDistribution *ProductPriceDistribution
	dist := engineResult.PriceDistribution
	if dist.Count > 0 && dist.HasCurrency && dist.Min != nil && dist.Max != nil && dist.Median != nil && dist.P25 != nil && dist.P75 != nil {
		priceDistribution = &ProductPriceDistribution{
			Currency:    dist.Currency,
			SampleSize:  dist.Count,
			Min:         *dist.Min,
			Max:         *dist.Max,
			Median:      *dist.Median,
			P25:         *dist.P25,
			P75:         *dist.P75,
			Confidence:  engineResult.Confidence,
			EvidenceIDs: append([]string{}, engineResult.EvidenceIDs...),
		}
	}
	result := ProductCompetitionAnalysis{
		Status:                       "ok",
		MarketID:                     resolved.ID,
		CompetitorSource:             paCompetitorSource(confirmed),
		CompetitorCount:              len(competitorListings),
		PriceDistribution:            priceDistribution,
		TopProducts:                  nonNilStrings(engineResult.TopProducts),
		TopSellers:                   nonNilStrings(engineResult.TopSellers),
		DifferentiationOpportunities: nonNilStrings(engineResult.DifferentiationOpportunities),
		Confidence:                   engineResult.Confidence,
		Warnings:                     make([]string, 0),
		EvidenceIDs:                  paUniqueEvidenceIDs(append(append([]string{}, listingEvidence...), append(reviewEvidence, engineResult.EvidenceIDs...)...)),
		Scope:                        outputScope,
		MetricDefinitions:            paProductMetricDefinitions(),
	}
	sellerCount := engineResult.SellerCount
	result.SellerCount = &sellerCount
	productSimilarity := engineResult.ProductSimilarity
	result.ProductSimilarity = &productSimilarity
	if engineResult.Concentration != nil {
		result.ConcentrationBasis = "review_concentration"
		hhi := engineResult.Concentration.HHI
		topShare := engineResult.Concentration.TopShare
		result.ConcentrationHHI = &hhi
		result.TopShare = &topShare
		result.ReviewVolumeBasis = engineResult.Concentration.VolumeBasis
	}
	scopeWarnings := make([]string, 0)
	for _, warning := range scope.warnings {
		if warning == "product.competitorsMissing" {
			scopeWarnings = append(scopeWarnings, warning)
		}
	}
	result.Warnings = paUniqueStrings(append(scopeWarnings, engineResult.Warnings...))
	if len(competitorListings) == 0 {
		result.Status = "insufficient_data"
	} else if len(result.Warnings) > 0 {
		result.Status = "partial"
	}
	return result, nil
}

// ---------------------------------------------------------------------------
// Customer analysis
// ---------------------------------------------------------------------------

func (s *ProductsService) GetCustomerAnalysis(input GetCustomerAnalysisInput) (ProductCustomerAnalysis, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductCustomerAnalysis{}, invalidInput("productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return ProductCustomerAnalysis{}, invalidInput("marketId is required")
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repositories.NewMarket(s.db), input.MarketID)
	if err != nil {
		return ProductCustomerAnalysis{}, err
	}
	return s.getCustomerAnalysisForMarket(ctx, productID, resolved)
}

func (s *ProductsService) getCustomerAnalysisForMarket(ctx context.Context, productID string, resolved Market) (ProductCustomerAnalysis, error) {
	scope, err := s.resolveProductAnalysisScope(ctx, productID, resolved)
	if err != nil {
		return ProductCustomerAnalysis{}, err
	}
	outputScope := paProductScope(scope.product.ID, resolved.ID)
	warnings := make([]string, 0)
	for _, warning := range scope.warnings {
		if warning != "product.competitorsMissing" {
			warnings = append(warnings, warning)
		}
	}
	groundedOwn := make([]repositories.ProductReviewRecord, 0)
	for _, review := range scope.ownReviews {
		if review.EvidenceID != nil && strings.TrimSpace(*review.EvidenceID) != "" {
			groundedOwn = append(groundedOwn, review)
		}
	}
	groundedCompetitor := make([]repositories.ProductReviewRecord, 0)
	for _, review := range scope.competitorReviews {
		if review.EvidenceID != nil && strings.TrimSpace(*review.EvidenceID) != "" {
			groundedCompetitor = append(groundedCompetitor, review)
		}
	}
	useCompetitor := len(groundedOwn) == 0 && len(groundedCompetitor) > 0
	if len(groundedOwn) < len(scope.ownReviews) || (len(groundedOwn) == 0 && len(groundedCompetitor) < len(scope.competitorReviews)) {
		warnings = append(warnings, "product.reviewsWithoutEvidence")
	}
	selectedReviews := groundedOwn
	evidenceSource := "own_reviews"
	if useCompetitor {
		selectedReviews = groundedCompetitor
		evidenceSource = "competitor_reviews"
		warnings = append(warnings, "product.customerCompetitorCohort")
	}
	socialThemes := make([]SocialThemeEntry, 0)
	if len(selectedReviews) == 0 {
		return ProductCustomerAnalysis{
			Status:              "insufficient_data",
			MarketID:            resolved.ID,
			Segments:            make([]CustomerAnalysisSegment, 0),
			PainPoints:          make([]string, 0),
			Motivations:         make([]string, 0),
			CountryDistribution: make([]CountryDistributionEntry, 0),
			SocialThemes:        socialThemes,
			Confidence:          0,
			Warnings:            paUniqueStrings(warnings),
			EvidenceIDs:         make([]string, 0),
			Scope:               outputScope,
		}, nil
	}
	themeInputs := make([]paThemeInput, 0, len(selectedReviews))
	for _, review := range selectedReviews {
		rating := review.Rating
		evidenceID := ""
		if review.EvidenceID != nil {
			evidenceID = strings.TrimSpace(*review.EvidenceID)
		}
		themeInputs = append(themeInputs, paThemeInput{
			ID: review.ID, Content: review.Content, Rating: &rating, EvidenceID: evidenceID,
		})
	}
	themes := paExtractReviewThemes(themeInputs)
	type countryGroup struct {
		country     string
		count       int
		evidenceIDs []string
		seen        map[string]struct{}
	}
	groups := map[string]*countryGroup{}
	for _, review := range selectedReviews {
		countryRaw := ""
		if review.Country != nil {
			countryRaw = *review.Country
		}
		country := customer.NormalizeCountry(countryRaw)
		if country == "" {
			continue
		}
		group, ok := groups[country]
		if !ok {
			group = &countryGroup{country: country, seen: map[string]struct{}{}}
			groups[country] = group
		}
		group.count++
		if review.EvidenceID != nil {
			evidenceID := strings.TrimSpace(*review.EvidenceID)
			if evidenceID != "" {
				if _, seen := group.seen[evidenceID]; !seen {
					group.seen[evidenceID] = struct{}{}
					group.evidenceIDs = append(group.evidenceIDs, evidenceID)
				}
			}
		}
	}
	countryDistribution := make([]CountryDistributionEntry, 0, len(groups))
	for _, group := range groups {
		evidenceIDs := group.evidenceIDs
		if evidenceIDs == nil {
			evidenceIDs = make([]string, 0)
		}
		countryDistribution = append(countryDistribution, CountryDistributionEntry{
			Country: group.country, Count: group.count, EvidenceIDs: evidenceIDs,
		})
	}
	sort.SliceStable(countryDistribution, func(i, j int) bool {
		if countryDistribution[i].Count != countryDistribution[j].Count {
			return countryDistribution[i].Count > countryDistribution[j].Count
		}
		return countryDistribution[i].Country < countryDistribution[j].Country
	})
	countrySignals := make([]paCountrySignal, 0, len(countryDistribution))
	for _, entry := range countryDistribution {
		countrySignals = append(countrySignals, paCountrySignal{
			Country: entry.Country, Count: entry.Count, EvidenceIDs: entry.EvidenceIDs,
		})
	}
	// Confirmed keyword observation signals.
	keywordIDs := make([]string, 0, len(scope.confirmedKeywords))
	seenKeyword := map[string]struct{}{}
	for _, link := range scope.confirmedKeywords {
		if _, ok := seenKeyword[link.KeywordID]; ok {
			continue
		}
		seenKeyword[link.KeywordID] = struct{}{}
		keywordIDs = append(keywordIDs, link.KeywordID)
	}
	var keywordObservations []repositories.KeywordObservationRecord
	if len(keywordIDs) > 0 {
		keywordObservations, err = repositories.NewKeywords(s.db).ListObservations(ctx, keywordIDs, 0)
		if err != nil {
			return ProductCustomerAnalysis{}, internalError(err)
		}
	}
	keywordSignals := make([]paKeywordSignal, 0)
	for _, link := range scope.confirmedKeywords {
		evidenceIDs := make([]string, 0)
		for _, observation := range keywordObservations {
			if observation.KeywordID != link.KeywordID || observation.EvidenceID == nil {
				continue
			}
			evidenceID := strings.TrimSpace(*observation.EvidenceID)
			if evidenceID != "" {
				evidenceIDs = append(evidenceIDs, evidenceID)
			}
		}
		evidenceIDs = paUniqueEvidenceIDs(evidenceIDs)
		if len(evidenceIDs) == 0 {
			continue
		}
		count := len(evidenceIDs)
		if count < 1 {
			count = 1
		}
		keywordSignals = append(keywordSignals, paKeywordSignal{
			Keyword: link.Term, Count: count, EvidenceIDs: evidenceIDs, Kind: "interest",
		})
	}
	analysis := paAnalyzeCustomerSegments(paCustomerInput{
		Countries: countrySignals,
		Themes:    themes,
		Keywords:  keywordSignals,
	})
	warnings = append(warnings, "product.priceSignalsMissing")
	allWarnings := append([]string{}, warnings...)
	allWarnings = append(allWarnings, analysis.Warnings...)
	segments := make([]CustomerAnalysisSegment, 0, len(analysis.Segments))
	painPointsAll := make([]string, 0)
	motivationsAll := make([]string, 0)
	evidenceAll := make([]string, 0)
	for _, review := range selectedReviews {
		if review.EvidenceID != nil {
			evidenceAll = append(evidenceAll, *review.EvidenceID)
		}
	}
	for _, signal := range keywordSignals {
		evidenceAll = append(evidenceAll, signal.EvidenceIDs...)
	}
	confidence := 0.0
	for _, segment := range analysis.Segments {
		segments = append(segments, CustomerAnalysisSegment{Name: segment.Name})
		painPointsAll = append(painPointsAll, segment.PainPoints...)
		motivationsAll = append(motivationsAll, segment.PurchaseMotivations...)
		evidenceAll = append(evidenceAll, segment.EvidenceIDs...)
		if segment.Confidence > confidence {
			confidence = segment.Confidence
		}
	}
	status := "ok"
	if len(segments) == 0 {
		status = "insufficient_data"
	} else if len(paUniqueStrings(allWarnings)) > 0 {
		status = "partial"
	}
	return ProductCustomerAnalysis{
		Status:              status,
		MarketID:            resolved.ID,
		Segments:            segments,
		PainPoints:          paUniqueStrings(painPointsAll),
		Motivations:         paUniqueStrings(motivationsAll),
		CountryDistribution: countryDistribution,
		SocialThemes:        socialThemes,
		EvidenceSource:      evidenceSource,
		Confidence:          confidence,
		Warnings:            paUniqueStrings(allWarnings),
		EvidenceIDs:         paUniqueEvidenceIDs(evidenceAll),
		Scope:               outputScope,
	}, nil
}

// ---------------------------------------------------------------------------
// Entry strategy
// ---------------------------------------------------------------------------

func paParseNowISO(s *ProductsService) time.Time {
	now := ""
	if s != nil && s.now != nil {
		now = strings.TrimSpace(s.now())
	}
	if now == "" {
		now = nowISO()
	}
	if t, err := time.Parse("2006-01-02T15:04:05.000Z", now); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339Nano, now); err == nil {
		return t.UTC()
	}
	return time.Now().UTC()
}

func (s *ProductsService) GetEntryStrategy(input GetEntryStrategyInput) (ProductEntryStrategy, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductEntryStrategy{}, invalidInput("productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return ProductEntryStrategy{}, invalidInput("marketId is required")
	}
	ctx := context.Background()
	resolved, err := marketResolveRequired(ctx, repositories.NewMarket(s.db), input.MarketID)
	if err != nil {
		return ProductEntryStrategy{}, err
	}
	detail, err := s.GetProduct(ProductIDInput{ID: productID})
	if err != nil {
		return ProductEntryStrategy{}, err
	}
	now := paParseNowISO(s)
	end := now.Format("2006-01-02T15:04:05.000Z")
	start := now.Add(-365 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	period := ProductPeriod{Start: start, End: end}
	demand, err := s.getDemandAnalysisForMarket(ctx, productID, resolved, period)
	if err != nil {
		return ProductEntryStrategy{}, err
	}
	competition, err := s.getCompetitionAnalysisForMarket(ctx, productID, resolved)
	if err != nil {
		return ProductEntryStrategy{}, err
	}
	customerAnalysis, err := s.getCustomerAnalysisForMarket(ctx, productID, resolved)
	if err != nil {
		return ProductEntryStrategy{}, err
	}
	warnings := paUniqueStrings(append(append(append([]string{}, demand.Warnings...), competition.Warnings...), customerAnalysis.Warnings...))
	allEvidenceList := append([]string{}, demand.EvidenceIDs...)
	allEvidenceList = append(allEvidenceList, competition.EvidenceIDs...)
	allEvidenceList = append(allEvidenceList, customerAnalysis.EvidenceIDs...)
	allEvidenceList = append(allEvidenceList, detail.EvidenceIDs...)
	allEvidence := paUniqueEvidenceIDs(allEvidenceList)
	missing := make([]string, 0)
	var distribution *ProductPriceDistribution
	if competition.PriceDistribution != nil {
		distribution = competition.PriceDistribution
	} else {
		distribution = demand.PriceDistribution
	}
	conditional := func(missingReason string) (ProductEntryStrategy, error) {
		missing = append(missing, missingReason)
		return ProductEntryStrategy{
			ProductID:   productID,
			MarketID:    resolved.ID,
			Status:      "conditional",
			Missing:     missing,
			Warnings:    warnings,
			EvidenceIDs: allEvidence,
		}, nil
	}
	if distribution == nil {
		return conditional("price_distribution")
	}
	if distribution.Currency != resolved.Currency {
		return conditional("market_currency_price_distribution")
	}
	if len(distribution.EvidenceIDs) == 0 {
		return conditional("price_evidence")
	}
	confirmedKeywords := make([]string, 0)
	for _, keyword := range detail.Keywords {
		if keyword.Status == "confirmed" && strings.TrimSpace(keyword.Term) != "" {
			confirmedKeywords = append(confirmedKeywords, keyword.Term)
		}
	}
	confirmedKeywords = paUniqueStrings(confirmedKeywords)
	sourcingRepo := repositories.NewSourcing(s.db)
	quoteProductID := productID
	quotes, err := sourcingRepo.ListQuotes(ctx, repositories.QuoteFilter{ProductID: &quoteProductID})
	if err != nil {
		return ProductEntryStrategy{}, internalError(err)
	}
	sourcingRecommendations := make([]SourcingRecommendation, 0)
	for _, quote := range quotes {
		if quote.EvidenceID == nil || strings.TrimSpace(*quote.EvidenceID) == "" {
			continue
		}
		supplier, err := sourcingRepo.GetSupplier(ctx, quote.SupplierID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return ProductEntryStrategy{}, internalError(err)
		}
		if supplier == nil {
			continue
		}
		leadTime := ""
		if quote.LeadTimeDays != nil {
			leadTime = fmt.Sprintf("，交期 %d 天", *quote.LeadTimeDays)
		}
		rationale := fmt.Sprintf(
			"报价 %s %s，MOQ %d%s（供应商 %s）",
			paFormatNumber(quote.UnitPrice), quote.Currency, quote.MinimumOrderQuantity, leadTime, supplier.Name,
		)
		sourcingRecommendations = append(sourcingRecommendations, SourcingRecommendation{
			SupplierID:  quote.SupplierID,
			QuoteID:     quote.ID,
			Rationale:   rationale,
			EvidenceIDs: []string{strings.TrimSpace(*quote.EvidenceID)},
		})
	}
	if len(sourcingRecommendations) == 0 {
		missing = append(missing, "sourcing_quotes_with_evidence")
	}
	if len(competition.DifferentiationOpportunities) == 0 {
		missing = append(missing, "differentiation_opportunities")
	}
	missing = append(missing, "marketing_plan")
	missing = paUniqueStrings(missing)
	productDescription := strings.TrimSpace(detail.Product.CanonicalName)
	if detail.Product.Description != nil && strings.TrimSpace(*detail.Product.Description) != "" {
		productDescription = strings.TrimSpace(*detail.Product.Description)
	} else {
		productDescription = "产品：" + detail.Product.CanonicalName
	}
	concepts := make([]ProductConcept, 0)
	if len(competition.DifferentiationOpportunities) > 0 && len(allEvidence) > 0 {
		conceptEvidence := competition.EvidenceIDs
		if len(conceptEvidence) == 0 {
			conceptEvidence = allEvidence
		}
		concepts = append(concepts, ProductConcept{
			Name:            detail.Product.CanonicalName,
			Description:     productDescription,
			Differentiation: competition.DifferentiationOpportunities[0],
			EvidenceIDs:     paUniqueEvidenceIDs(conceptEvidence),
		})
	}
	actionPlan := make([]ActionItem, 0)
	if len(sourcingRecommendations) == 0 {
		actionPlan = append(actionPlan, ActionItem{
			ID: "collect-supplier-quotes", Title: "补充带证据的供应商报价", Status: "pending",
		})
	}
	actionPlan = append(actionPlan, ActionItem{
		ID: "define-marketing-plan", Title: "基于目标客户证据定义推广渠道与上市节奏", Status: "pending",
	})
	risks := make([]RiskAssessment, 0)
	for _, warning := range warnings {
		risks = append(risks, RiskAssessment{
			Category: "data_quality", Description: warning, Severity: "medium", EvidenceIDs: make([]string, 0),
		})
	}
	if len(missing) > 0 {
		risks = append(risks, RiskAssessment{
			Category:    "data_gap",
			Description: "数据缺口：" + strings.Join(missing, "；"),
			Severity:    "medium",
			EvidenceIDs: make([]string, 0),
		})
	}
	hasCompetitionRisk := false
	for _, risk := range risks {
		if strings.EqualFold(risk.Category, "competition") {
			hasCompetitionRisk = true
			break
		}
	}
	if !hasCompetitionRisk {
		risks = append(risks, RiskAssessment{
			Category:    "competition",
			Description: "竞争风险：现有卖家的价格、评价和广告投入可能压缩进入后的利润空间。",
			Severity:    "medium",
			EvidenceIDs: make([]string, 0),
		})
	}
	rationale := "基于自有 Listing 价格分布中位数（P25–P75 区间）"
	if competition.PriceDistribution != nil {
		rationale = "基于已确认竞品价格分布中位数（P25–P75 区间）"
	}
	minimumPrice := distribution.P25
	maximumPrice := distribution.P75
	titleTemplate := detail.Product.CanonicalName
	opportunityID := detail.Product.ID
	if len(detail.Opportunities) > 0 && strings.TrimSpace(detail.Opportunities[0].OpportunityID) != "" {
		opportunityID = detail.Opportunities[0].OpportunityID
	}
	descriptionPoints := make([]string, 0, len(customerAnalysis.PainPoints)+len(customerAnalysis.Motivations))
	descriptionPoints = append(descriptionPoints, customerAnalysis.PainPoints...)
	descriptionPoints = append(descriptionPoints, customerAnalysis.Motivations...)
	descriptionPoints = paUniqueStrings(descriptionPoints)
	listingTemplatePtr := titleTemplate
	strategy := MarketEntryStrategy{
		OpportunityID:             opportunityID,
		TargetMarkets:             []string{resolved.ID},
		ProductConcepts:           concepts,
		DifferentiationStrategies: append([]string{}, competition.DifferentiationOpportunities...),
		SourcingRecommendations:   sourcingRecommendations,
		PricingStrategy: PricingStrategy{
			Currency:     distribution.Currency,
			TargetPrice:  distribution.Median,
			MinimumPrice: &minimumPrice,
			MaximumPrice: &maximumPrice,
			Rationale:    rationale,
			EvidenceIDs:  append([]string{}, distribution.EvidenceIDs...),
		},
		ListingStrategy: ListingStrategy{
			TitleTemplate:     &listingTemplatePtr,
			Keywords:          confirmedKeywords,
			DescriptionPoints: descriptionPoints,
			ImageGuidance:     make([]string, 0),
			EvidenceIDs:       allEvidence,
		},
		MarketingStrategy: MarketingStrategy{
			Channels:    make([]string, 0),
			Messaging:   make([]string, 0),
			LaunchPlan:  make([]string, 0),
			EvidenceIDs: make([]string, 0),
		},
		Risks:       risks,
		ActionPlan:  actionPlan,
		EvidenceIDs: allEvidence,
	}
	strategyEvidence := append([]string{}, allEvidence...)
	strategyEvidence = append(strategyEvidence, strategy.PricingStrategy.EvidenceIDs...)
	strategyEvidence = append(strategyEvidence, strategy.ListingStrategy.EvidenceIDs...)
	strategyEvidence = append(strategyEvidence, strategy.MarketingStrategy.EvidenceIDs...)
	for _, concept := range strategy.ProductConcepts {
		strategyEvidence = append(strategyEvidence, concept.EvidenceIDs...)
	}
	for _, recommendation := range strategy.SourcingRecommendations {
		strategyEvidence = append(strategyEvidence, recommendation.EvidenceIDs...)
	}
	for _, risk := range strategy.Risks {
		strategyEvidence = append(strategyEvidence, risk.EvidenceIDs...)
	}
	strategy.EvidenceIDs = paUniqueEvidenceIDs(strategyEvidence)
	return ProductEntryStrategy{
		ProductID:   productID,
		MarketID:    resolved.ID,
		Status:      "available",
		Strategy:    &strategy,
		Missing:     missing,
		Warnings:    warnings,
		EvidenceIDs: paUniqueEvidenceIDs(append(allEvidence, strategy.EvidenceIDs...)),
	}, nil
}

// ---------------------------------------------------------------------------
// Review summary & list
// ---------------------------------------------------------------------------

func (s *ProductsService) reviewAnalysisState(ctx context.Context, listingIDs []string) (ReviewAnalysisState, error) {
	return reviewAnalysisStateForListings(ctx, s.products, listingIDs)
}

func reviewAnalysisStateForListings(ctx context.Context, products *repositories.Products, listingIDs []string) (ReviewAnalysisState, error) {
	defaultState := ReviewAnalysisState{
		Status:            "idle",
		AnalyzedReviews:   0,
		TotalReviews:      0,
		PendingLlmReviews: 0,
		Method:            "rule",
		LlmStatus:         "not_needed",
		Warnings:          make([]string, 0),
	}
	progressByListing, progressErr := currentReviewAnalysisProgress(ctx, products, listingIDs)
	if progressErr != nil {
		return defaultState, progressErr
	}
	jobs, err := products.ListReviewAnalysisJobsByListingIDs(ctx, listingIDs)
	if err != nil {
		return defaultState, err
	}
	if len(jobs) == 0 {
		for _, progress := range progressByListing {
			defaultState.TotalReviews += progress.Total
		}
		return defaultState, nil
	}
	totalReviews := 0
	analyzedReviews := 0
	pendingLlm := 0
	hasRunning, hasQueued, hasFailed, hasPartial := false, false, false, false
	llmFailed, llmUnavailable, llmPending, llmDone := false, false, false, false
	method := "rule"
	hasLLMEnhanced := false
	currentFailedLLM := false
	var updatedAt *string
	for _, job := range jobs {
		switch job.Status {
		case "running":
			hasRunning = true
		case "queued":
			hasQueued = true
		case "failed":
			hasFailed = true
		case "partial":
			hasPartial = true
		}
		switch job.LlmStatus {
		case "failed":
			llmFailed = true
		case "unavailable":
			llmUnavailable = true
		case "pending":
			llmPending = true
		case "done":
		}
		value := job.UpdatedAt
		if updatedAt == nil || value > *updatedAt {
			updatedAt = &value
		}
	}
	for _, progress := range progressByListing {
		totalReviews += progress.Total
		analyzedReviews += progress.Analyzed
		pendingLlm += progress.PendingLLM
		if progress.LLMEnhanced > 0 {
			hasLLMEnhanced = true
		}
		if progress.FailedLLM > 0 {
			currentFailedLLM = true
		}
	}
	if hasLLMEnhanced {
		method = "rule+llm"
		llmDone = true
	} else {
		llmDone = false
	}
	if currentFailedLLM {
		llmFailed = true
	}
	status := "done"
	if hasRunning {
		status = "running"
	} else if hasQueued {
		status = "queued"
	} else if hasFailed {
		status = "failed"
	} else if hasPartial {
		status = "partial"
	}
	llmStatus := "not_needed"
	if llmFailed {
		llmStatus = "failed"
	} else if llmUnavailable && pendingLlm > 0 {
		llmStatus = "unavailable"
	} else if llmPending || pendingLlm > 0 {
		llmStatus = "pending"
	} else if llmDone {
		llmStatus = "done"
	}
	if status == "done" && (analyzedReviews < totalReviews || currentFailedLLM) {
		status = "partial"
	} else if status == "done" && pendingLlm > 0 && !llmUnavailable && llmStatus == "pending" {
		status = "partial"
	}
	stateWarnings := make([]string, 0)
	if status == "failed" {
		stateWarnings = append(stateWarnings, "product.reviewAnalysisFailed")
	}
	if llmStatus == "failed" {
		stateWarnings = append(stateWarnings, "product.reviewAnalysisLlmFailed")
	}
	if llmStatus == "unavailable" && pendingLlm > 0 {
		stateWarnings = append(stateWarnings, "product.reviewAnalysisLlmUnavailable")
	}
	return ReviewAnalysisState{
		Status:            status,
		AnalyzedReviews:   analyzedReviews,
		TotalReviews:      totalReviews,
		PendingLlmReviews: pendingLlm,
		Method:            method,
		LlmStatus:         llmStatus,
		UpdatedAt:         updatedAt,
		Warnings:          stateWarnings,
	}, nil
}

func (s *ProductsService) GetReviewSummary(input GetReviewSummaryInput) (ProductReviewSummary, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductReviewSummary{}, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := paRequireProduct(ctx, s.products, productID); err != nil {
		return ProductReviewSummary{}, err
	}
	productListings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return ProductReviewSummary{}, internalError(err)
	}
	listingFilter := strings.TrimSpace(input.ListingID)
	listings := productListings
	if listingFilter != "" {
		filtered := make([]repositories.ProductListingRecord, 0)
		for _, listing := range productListings {
			if listing.ID == listingFilter {
				filtered = append(filtered, listing)
			}
		}
		if len(filtered) == 0 {
			return ProductReviewSummary{}, apperr.New(
				apperr.CodeInvalidInput,
				fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not belong to product %s", listingFilter, productID),
				apperr.WithContext(map[string]any{"productId": productID, "listingId": listingFilter}),
			)
		}
		listings = filtered
	}
	listingIDs := make([]string, 0, len(listings))
	for _, listing := range listings {
		listingIDs = append(listingIDs, listing.ID)
	}
	return s.reviewSummaryForListings(ctx, listingIDs)
}

// reviewSummaryForListings aggregates review metrics across the supplied
// listings. Product and listing-scoped review views share this logic.
func (s *ProductsService) reviewSummaryForListings(ctx context.Context, listingIDs []string) (ProductReviewSummary, error) {
	allReviews, err := s.products.ListReviewsByListingIDs(ctx, listingIDs)
	if err != nil {
		return ProductReviewSummary{}, internalError(err)
	}
	const reviewSummaryLimit = 500
	analyzed := allReviews
	if len(analyzed) > reviewSummaryLimit {
		analyzed = analyzed[:reviewSummaryLimit]
	}
	warnings := make([]string, 0)
	if len(allReviews) == 0 {
		warnings = append(warnings, "product.reviewsMissing")
	}
	if len(allReviews) > reviewSummaryLimit {
		warnings = append(warnings, "product.reviewSampleTruncated")
	}
	grounded := make([]repositories.ProductReviewRecord, 0)
	for _, review := range analyzed {
		if review.EvidenceID != nil && strings.TrimSpace(*review.EvidenceID) != "" {
			grounded = append(grounded, review)
		}
	}
	if len(grounded) < len(analyzed) {
		warnings = append(warnings, "product.reviewsWithoutEvidence")
	}
	ratedCount := 0
	ratingSum := 0.0
	ratedCounts := map[int]int{}
	for _, review := range analyzed {
		if review.Rating >= 1 && review.Rating <= 5 {
			ratedCount++
			ratingSum += review.Rating
			if review.Rating == math.Trunc(review.Rating) {
				ratedCounts[int(review.Rating)]++
			}
		}
	}
	var averageRating *float64
	if ratedCount > 0 {
		value := ratingSum / float64(ratedCount)
		averageRating = &value
	}
	ratingDistribution := make([]ReviewRatingBucket, 0, 5)
	for rating := 5; rating >= 1; rating-- {
		count := ratedCounts[rating]
		ratio := 0.0
		if ratedCount > 0 {
			ratio = paRound(float64(count)/float64(ratedCount), 3)
		}
		ratingDistribution = append(ratingDistribution, ReviewRatingBucket{
			Rating: rating, Count: count, Ratio: ratio,
		})
	}
	themeInputs := make([]paThemeInput, 0, len(grounded))
	for _, review := range grounded {
		rating := review.Rating
		evidenceID := ""
		if review.EvidenceID != nil {
			evidenceID = strings.TrimSpace(*review.EvidenceID)
		}
		themeInputs = append(themeInputs, paThemeInput{
			ID: review.ID, Content: review.Content, Rating: &rating, EvidenceID: evidenceID,
		})
	}
	themeResults := paExtractReviewThemes(themeInputs)
	themes := make([]ReviewThemeSummary, 0, len(themeResults))
	for _, theme := range themeResults {
		themes = append(themes, ReviewThemeSummary{
			Name: theme.Theme, Sentiment: theme.Sentiment, Count: theme.Count, EvidenceIDs: theme.EvidenceIDs,
		})
	}
	observations, err := s.products.ListObservationsForListings(ctx, listingIDs)
	if err != nil {
		return ProductReviewSummary{}, internalError(err)
	}
	latest := paLatestObservations(observations)
	declaredCounts := make([]int, 0)
	var declaredReviewCount *int
	for _, listingID := range listingIDs {
		observation, ok := latest[listingID]
		if !ok || observation.ReviewCount == nil {
			continue
		}
		declaredCounts = append(declaredCounts, *observation.ReviewCount)
	}
	if len(declaredCounts) > 0 {
		total := 0
		for _, count := range declaredCounts {
			total += count
		}
		declaredReviewCount = &total
	}
	reviewCoverage := 0.0
	if len(listingIDs) > 0 {
		reviewCoverage = float64(len(declaredCounts)) / float64(len(listingIDs))
	}
	ratingWeightTotal := 0.0
	ratingWeightedSum := 0.0
	for _, listingID := range listingIDs {
		observation, ok := latest[listingID]
		if !ok || observation.Rating == nil {
			continue
		}
		rating := *observation.Rating
		if rating < 1 || rating > 5 {
			continue
		}
		weight := 1.0
		if observation.ReviewCount != nil && *observation.ReviewCount > 0 {
			weight = float64(*observation.ReviewCount)
		}
		ratingWeightTotal += weight
		ratingWeightedSum += rating * weight
	}
	var declaredAverageRating *float64
	if ratingWeightTotal > 0 {
		value := ratingWeightedSum / ratingWeightTotal
		declaredAverageRating = &value
	}
	declaredRatingDistribution := declaredRatingDistributionFromLatest(listingIDs, latest)
	mentions, err := s.products.ListReviewAspectMentionsByListingIDs(ctx, listingIDs)
	if err != nil {
		return ProductReviewSummary{}, internalError(err)
	}
	aspectInputs := make([]paAspectMentionInput, 0, len(mentions))
	for _, mention := range mentions {
		aspectInputs = append(aspectInputs, paAspectMentionInput{
			ReviewID: mention.ReviewID, AspectID: mention.AspectID,
			Sentiment: mention.Sentiment, Confidence: mention.Confidence, Quote: mention.Quote,
		})
	}
	aspects := paAggregateReviewAspects(aspectInputs, 8)
	analysis, err := reviewAnalysisStateForListings(ctx, s.products, listingIDs)
	if err != nil {
		return ProductReviewSummary{}, internalError(err)
	}
	hasAnySignal := len(allReviews) > 0 || declaredAverageRating != nil || declaredReviewCount != nil ||
		len(declaredRatingDistribution) > 0
	status := "ok"
	if !hasAnySignal {
		status = "insufficient_data"
	} else if len(warnings) > 0 {
		status = "partial"
	}
	evidenceIDs := make([]string, 0)
	for _, review := range grounded {
		if review.EvidenceID != nil {
			evidenceIDs = append(evidenceIDs, *review.EvidenceID)
		}
	}
	for _, theme := range themes {
		evidenceIDs = append(evidenceIDs, theme.EvidenceIDs...)
	}
	return ProductReviewSummary{
		Status:                     status,
		CollectedReviewCount:       len(allReviews),
		DeclaredReviewCount:        declaredReviewCount,
		ReviewCoverage:             reviewCoverage,
		DeclaredAverageRating:      declaredAverageRating,
		AverageRating:              averageRating,
		RatingDistribution:         ratingDistribution,
		DeclaredRatingDistribution: declaredRatingDistribution,
		Aspects:                    aspects,
		Analysis:                   analysis,
		Themes:                     themes,
		Warnings:                   paUniqueStrings(warnings),
		EvidenceIDs:                paUniqueEvidenceIDs(evidenceIDs),
	}, nil
}

func declaredRatingDistributionFromLatest(
	listingIDs []string,
	latest map[string]repositories.ProductAnalysisObservation,
) []DeclaredRatingBucket {
	type accumulator struct {
		ratioSum    float64
		ratioWeight float64
		hasRatio    bool
		countSum    int
		countWeight float64
		hasCount    bool
	}
	accumulators := map[int]*accumulator{}
	totalWeight := 0.0
	for _, listingID := range listingIDs {
		observation, ok := latest[listingID]
		if !ok || len(observation.RatingDistribution) == 0 {
			continue
		}
		weight := 1.0
		if observation.ReviewCount != nil && *observation.ReviewCount > 0 {
			weight = float64(*observation.ReviewCount)
		}
		totalWeight += weight
		for _, bucket := range observation.RatingDistribution {
			if bucket.Rating < 1 || bucket.Rating > 5 {
				continue
			}
			acc, ok := accumulators[bucket.Rating]
			if !ok {
				acc = &accumulator{}
				accumulators[bucket.Rating] = acc
			}
			if bucket.Ratio != nil {
				acc.ratioSum += *bucket.Ratio * weight
				acc.ratioWeight += weight
				acc.hasRatio = true
			}
			if bucket.Count != nil {
				acc.countSum += *bucket.Count
				acc.countWeight += weight
				acc.hasCount = true
			}
		}
	}
	if totalWeight <= 0 || len(accumulators) == 0 {
		return nil
	}
	out := make([]DeclaredRatingBucket, 0, len(accumulators))
	for rating := 5; rating >= 1; rating-- {
		acc, ok := accumulators[rating]
		if !ok {
			continue
		}
		bucket := DeclaredRatingBucket{Rating: rating}
		if acc.hasRatio && acc.ratioWeight > 0 {
			ratio := paRound(acc.ratioSum/acc.ratioWeight, 4)
			bucket.Ratio = &ratio
		}
		if acc.hasCount && acc.countWeight == totalWeight {
			count := acc.countSum
			bucket.Count = &count
		}
		if bucket.Ratio == nil && bucket.Count == nil {
			continue
		}
		out = append(out, bucket)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (s *ProductsService) GetReviews(input GetReviewsInput) (ProductReviewListResult, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ProductReviewListResult{}, invalidInput("productId is required")
	}
	if input.Limit < 0 || input.Limit > 100 {
		return ProductReviewListResult{}, invalidInput("limit must be between 1 and 100")
	}
	if input.Offset < 0 {
		return ProductReviewListResult{}, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	ctx := context.Background()
	if _, err := paRequireProduct(ctx, s.products, productID); err != nil {
		return ProductReviewListResult{}, err
	}
	records, total, err := s.products.ListReviewsByProduct(ctx, productID, limit, input.Offset)
	if err != nil {
		return ProductReviewListResult{}, internalError(err)
	}
	items := make([]ProductReviewItem, 0, len(records))
	for _, record := range records {
		item := ProductReviewItem{
			ID:           record.ID,
			ListingID:    record.ListingID,
			Platform:     record.Platform,
			ListingTitle: record.ListingTitle,
			ListingURL:   record.ListingURL,
			Rating:       record.Rating,
			Content:      record.Content,
			Language:     record.Language,
			Country:      record.Country,
			CreatedAt:    record.CreatedAt,
		}
		if strings.TrimSpace(record.CollectedAt) != "" {
			collected := record.CollectedAt
			item.CollectedAt = &collected
		}
		items = append(items, item)
	}
	return ProductReviewListResult{Items: items, Total: total}, nil
}
