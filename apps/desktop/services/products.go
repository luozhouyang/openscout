package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

func nowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func wrapRepoError(err error, notFoundMessage string, notFoundContext map[string]any) error {
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.CodeNotFound, notFoundMessage, apperr.WithContext(notFoundContext))
	}
	return apperr.New(apperr.CodeInternal, err.Error())
}

func internalError(err error) error {
	return apperr.New(apperr.CodeInternal, err.Error())
}

func invalidInput(message string) error {
	return apperr.New(apperr.CodeInvalidInput, message)
}

// ---------------------------------------------------------------------------
// Input DTOs
// ---------------------------------------------------------------------------

// ProductListInput mirrors ProductListInputSchema.
type ProductListInput struct {
	Query           string `json:"query,omitempty"`
	PlatformID      string `json:"platformId,omitempty"`
	KeywordID       string `json:"keywordId,omitempty"`
	Status          string `json:"status,omitempty"`
	Decision        string `json:"decision,omitempty"`
	IncludeArchived bool   `json:"includeArchived,omitempty"`
	Sort            string `json:"sort,omitempty"`
	Limit           int    `json:"limit,omitempty"`
	Offset          int    `json:"offset,omitempty"`
}

// ProductIDInput carries a single product id.
type ProductIDInput struct {
	ID string `json:"id"`
}

// ProductUpdateInput mirrors ProductUpdateInputSchema. Description and Notes
// are nullable: UnmarshalJSON records whether the key was present so an
// explicit null clears the column while an omitted field keeps it.
type ProductUpdateInput struct {
	ID            string  `json:"id"`
	CanonicalName *string `json:"canonicalName,omitempty"`
	Description   *string `json:"description,omitempty"`
	Notes         *string `json:"notes,omitempty"`
	Status        *string `json:"status,omitempty"`
	Decision      *string `json:"decision,omitempty"`

	descriptionSet bool
	notesSet       bool
}

// UnmarshalJSON decodes ProductUpdateInput and tracks nullable field presence.
func (in *ProductUpdateInput) UnmarshalJSON(data []byte) error {
	type alias ProductUpdateInput
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*in = ProductUpdateInput(decoded)
	if raw, ok := fields["description"]; ok {
		in.descriptionSet = true
		if string(raw) == "null" {
			in.Description = nil
		} else {
			var value string
			if err := json.Unmarshal(raw, &value); err != nil {
				return err
			}
			in.Description = &value
		}
	}
	if raw, ok := fields["notes"]; ok {
		in.notesSet = true
		if string(raw) == "null" {
			in.Notes = nil
		} else {
			var value string
			if err := json.Unmarshal(raw, &value); err != nil {
				return err
			}
			in.Notes = &value
		}
	}
	return nil
}

// ProductKeywordAddInput is one keyword add item.
type ProductKeywordAddInput struct {
	KeywordID string `json:"keywordId,omitempty"`
	Term      string `json:"term,omitempty"`
	MarketID  string `json:"marketId,omitempty"`
}

// ProductUpdateKeywordsInput mirrors ProductUpdateKeywordsInputSchema.
type ProductUpdateKeywordsInput struct {
	ProductID string                   `json:"productId"`
	Add       []ProductKeywordAddInput `json:"add,omitempty"`
	Confirm   []string                 `json:"confirm,omitempty"`
	Remove    []string                 `json:"remove,omitempty"`
	Ignore    []string                 `json:"ignore,omitempty"`
}

// ProductUpdateCompetitorsInput mirrors ProductUpdateCompetitorsInputSchema.
type ProductUpdateCompetitorsInput struct {
	ProductID string   `json:"productId"`
	Add       []string `json:"add,omitempty"`
	Confirm   []string `json:"confirm,omitempty"`
	Remove    []string `json:"remove,omitempty"`
}

// ProductUpdateOpportunitiesInput mirrors ProductUpdateOpportunitiesInputSchema.
type ProductUpdateOpportunitiesInput struct {
	ProductID string   `json:"productId"`
	Add       []string `json:"add,omitempty"`
	Remove    []string `json:"remove,omitempty"`
}

// ListProductMatchesInput mirrors the products.listMatches input.
type ListProductMatchesInput struct {
	Limit  int `json:"limit,omitempty"`
	Offset int `json:"offset,omitempty"`
}

// ResolveProductMatchInput mirrors ProductResolveMatchInputSchema.
type ResolveProductMatchInput struct {
	MatchID         string `json:"matchId"`
	Action          string `json:"action"`
	TargetProductID string `json:"targetProductId,omitempty"`
}

// MergeProductsInput mirrors ProductMergeInputSchema.
type MergeProductsInput struct {
	TargetID  string   `json:"targetId"`
	SourceIDs []string `json:"sourceIds"`
}

// SplitProductInput mirrors ProductSplitInputSchema.
type SplitProductInput struct {
	ProductID string `json:"productId"`
	ListingID string `json:"listingId"`
}

// GetProductEvidenceInput mirrors the getEvidence input.
type GetProductEvidenceInput struct {
	ProductID string `json:"productId"`
	Limit     int    `json:"limit,omitempty"`
}

// ---------------------------------------------------------------------------
// Output DTOs (JSON field names match @openscout/contracts)
// ---------------------------------------------------------------------------

// ProductRecord mirrors ProductRecordSchema.
type ProductRecord struct {
	ID            string         `json:"id"`
	CanonicalName string         `json:"canonicalName"`
	Description   *string        `json:"description,omitempty"`
	CategoryID    *string        `json:"categoryId,omitempty"`
	Attributes    map[string]any `json:"attributes"`
	ProductType   string         `json:"productType"`
	CreatedAt     string         `json:"createdAt"`
	UpdatedAt     string         `json:"updatedAt"`
	Status        string         `json:"status"`
	Decision      string         `json:"decision"`
	MergedIntoID  *string        `json:"mergedIntoId,omitempty"`
	Notes         *string        `json:"notes,omitempty"`
}

// ProductPriceRange mirrors ProductPriceRangeSchema.
type ProductPriceRange struct {
	Currency string  `json:"currency"`
	Min      float64 `json:"min"`
	Max      float64 `json:"max"`
	Count    int     `json:"count"`
}

// ProductKeywordRef mirrors ProductKeywordRefSchema.
type ProductKeywordRef struct {
	KeywordID string `json:"keywordId"`
	Term      string `json:"term"`
	Status    string `json:"status"`
}

// ProductSummary mirrors ProductSummarySchema.
type ProductSummary struct {
	ID               string              `json:"id"`
	CanonicalName    string              `json:"canonicalName"`
	Status           string              `json:"status"`
	Decision         string              `json:"decision"`
	Platforms        []string            `json:"platforms"`
	ListingCount     int                 `json:"listingCount"`
	PriceRanges      []ProductPriceRange `json:"priceRanges"`
	ThumbnailURL     *string             `json:"thumbnailUrl,omitempty"`
	ReviewCount      *int                `json:"reviewCount,omitempty"`
	ReviewCoverage   float64             `json:"reviewCoverage"`
	AverageRating    *float64            `json:"averageRating,omitempty"`
	RatingCoverage   float64             `json:"ratingCoverage"`
	Keywords         []ProductKeywordRef `json:"keywords"`
	OpportunityScore *float64            `json:"opportunityScore,omitempty"`
	ProfitMargin     *float64            `json:"profitMargin,omitempty"`
	FirstSeenAt      *string             `json:"firstSeenAt,omitempty"`
	LastSeenAt       *string             `json:"lastSeenAt,omitempty"`
}

// ProductListResult mirrors ProductListResultSchema.
type ProductListResult struct {
	Items []ProductSummary `json:"items"`
	Total int              `json:"total"`
}

// ProductKeywordFacet mirrors ProductKeywordFacetSchema.
type ProductKeywordFacet struct {
	KeywordID    string `json:"keywordId"`
	Term         string `json:"term"`
	ProductCount int    `json:"productCount"`
}

// ListingSellerSummary mirrors ListingSellerSummarySchema.
type ListingSellerSummary struct {
	ID         string  `json:"id"`
	PlatformID *string `json:"platformId,omitempty"`
	Name       *string `json:"name,omitempty"`
	ShopURL    *string `json:"shopUrl,omitempty"`
	LogoURL    *string `json:"logoUrl,omitempty"`
}

// ProductListing mirrors ProductListingSchema.
type ProductListing struct {
	ID          string                `json:"id"`
	ProductID   *string               `json:"productId,omitempty"`
	PlatformID  string                `json:"platformId"`
	MarketID    *string               `json:"marketId,omitempty"`
	ExternalID  string                `json:"externalId"`
	URL         string                `json:"url"`
	Title       string                `json:"title"`
	Description *string               `json:"description,omitempty"`
	Price       *float64              `json:"price,omitempty"`
	Currency    *string               `json:"currency,omitempty"`
	SellerID    *string               `json:"sellerId,omitempty"`
	Seller      *ListingSellerSummary `json:"seller,omitempty"`
	Category    *string               `json:"category,omitempty"`
	ImageURLs   []string              `json:"imageUrls"`
	Attributes  map[string]any        `json:"attributes"`
	FirstSeenAt string                `json:"firstSeenAt"`
	LastSeenAt  string                `json:"lastSeenAt"`
}

// ProductKeywordLink mirrors ProductKeywordLinkSchema.
type ProductKeywordLink struct {
	ProductID  string   `json:"productId"`
	KeywordID  string   `json:"keywordId"`
	Term       string   `json:"term"`
	Origin     string   `json:"origin"`
	Status     string   `json:"status"`
	SourceKind string   `json:"sourceKind,omitempty"`
	Confidence *float64 `json:"confidence,omitempty"`
}

// ProductCompetitorLink mirrors ProductCompetitorLinkSchema.
type ProductCompetitorLink struct {
	ProductID  string   `json:"productId"`
	ListingID  string   `json:"listingId"`
	Title      string   `json:"title"`
	PlatformID string   `json:"platformId"`
	URL        string   `json:"url"`
	Origin     string   `json:"origin"`
	Status     string   `json:"status"`
	Confidence *float64 `json:"confidence,omitempty"`
}

// ProductOpportunityLink mirrors ProductOpportunityLinkSchema.
type ProductOpportunityLink struct {
	ProductID     string   `json:"productId"`
	OpportunityID string   `json:"opportunityId"`
	Name          string   `json:"name"`
	Score         *float64 `json:"score,omitempty"`
	Status        string   `json:"status"`
	Origin        string   `json:"origin"`
}

// ProductMatch mirrors ProductMatchSchema.
type ProductMatch struct {
	ID              string  `json:"id"`
	SourceListingID string  `json:"sourceListingId"`
	TargetListingID string  `json:"targetListingId"`
	MatchType       string  `json:"matchType"`
	Confidence      float64 `json:"confidence"`
	MatchingMethod  string  `json:"matchingMethod"`
	ReviewedAt      *string `json:"reviewedAt,omitempty"`
}

// ProductDetail mirrors ProductDetailSchema.
type ProductDetail struct {
	Product        ProductRecord            `json:"product"`
	Listings       []ProductListing         `json:"listings"`
	Keywords       []ProductKeywordLink     `json:"keywords"`
	Competitors    []ProductCompetitorLink  `json:"competitors"`
	Opportunities  []ProductOpportunityLink `json:"opportunities"`
	PendingMatches []ProductMatch           `json:"pendingMatches"`
	Summary        ProductSummary           `json:"summary"`
	EvidenceIDs    []string                 `json:"evidenceIds"`
	Warnings       []string                 `json:"warnings"`
}

// DeleteProductResult mirrors { deleted: boolean }.
type DeleteProductResult struct {
	Deleted bool `json:"deleted"`
}

// ResolveProductMatchResult mirrors { merged: boolean }.
type ResolveProductMatchResult struct {
	Merged bool `json:"merged"`
}

// ProductMatchGroup mirrors ProductMatchGroupSchema.
type ProductMatchGroup struct {
	Left              ProductSummary `json:"left"`
	Right             ProductSummary `json:"right"`
	Matches           []ProductMatch `json:"matches"`
	HighestConfidence float64        `json:"highestConfidence"`
}

// ProductMatchListResult mirrors ProductMatchListResultSchema.
type ProductMatchListResult struct {
	Groups []ProductMatchGroup `json:"groups"`
	Total  int                 `json:"total"`
}

// ProductEvidence mirrors EvidenceSchema.
type ProductEvidence struct {
	ID               string         `json:"id"`
	SourceType       string         `json:"sourceType"`
	SourceID         *string        `json:"sourceId,omitempty"`
	SourceURL        *string        `json:"sourceUrl,omitempty"`
	ObservedAt       *string        `json:"observedAt,omitempty"`
	CollectedAt      string         `json:"collectedAt"`
	FieldPath        *string        `json:"fieldPath,omitempty"`
	RawValue         *string        `json:"rawValue,omitempty"`
	NormalizedValue  *string        `json:"normalizedValue,omitempty"`
	Methodology      *string        `json:"methodology,omitempty"`
	Confidence       *float64       `json:"confidence,omitempty"`
	Metadata         map[string]any `json:"metadata"`
	Platform         *string        `json:"platform,omitempty"`
	ExecutionID      *string        `json:"executionId,omitempty"`
	BatchID          *string        `json:"batchId,omitempty"`
	RawRecordID      *string        `json:"rawRecordId,omitempty"`
	CollectorVersion *string        `json:"collectorVersion,omitempty"`
	SchemaVersion    *string        `json:"schemaVersion,omitempty"`
	EvidenceKey      string         `json:"evidenceKey,omitempty"`
	CreatedAt        string         `json:"createdAt,omitempty"`
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

// ProductsService exposes product workspace bindings to the frontend.
type ProductsService struct {
	db       *sql.DB
	products *repositories.Products
	now      func() string
	analysis *ReviewAnalysisCoordinator
}

// ProductsServiceOptions injects optional cross-domain collaborators.
type ProductsServiceOptions struct {
	Analysis *ReviewAnalysisCoordinator
}

// NewProductsService creates a ProductsService backed by db.
func NewProductsService(db *sql.DB) *ProductsService {
	return NewProductsServiceWithOptions(db, ProductsServiceOptions{})
}

// NewProductsServiceWithOptions creates a ProductsService with injected collaborators.
func NewProductsServiceWithOptions(db *sql.DB, opts ProductsServiceOptions) *ProductsService {
	return &ProductsService{
		db:       db,
		products: repositories.NewProducts(db),
		now:      nowISO,
		analysis: opts.Analysis,
	}
}

var validProductStatuses = map[string]bool{"provisional": true, "confirmed": true, "archived": true}
var validProductDecisions = map[string]bool{"undecided": true, "watch": true, "pursue": true, "reject": true}
var validProductSorts = map[string]bool{"lastSeen": true, "opportunityScore": true, "profitMargin": true, "reviewCount": true, "name": true}
var validProductTypes = map[string]bool{"physical": true, "digital": true, "handmade": true, "pod": true, "unknown": true}

func toProductRecord(p repositories.Product) ProductRecord {
	productType := p.ProductType
	if !validProductTypes[productType] {
		productType = "unknown"
	}
	return ProductRecord{
		ID:            p.ID,
		CanonicalName: p.CanonicalName,
		Description:   p.Description,
		CategoryID:    p.CategoryID,
		Attributes:    parseAttributes(p.AttributesJSON),
		ProductType:   productType,
		CreatedAt:     p.CreatedAt,
		UpdatedAt:     p.UpdatedAt,
		Status:        p.Status,
		Decision:      p.Decision,
		MergedIntoID:  p.MergedIntoID,
		Notes:         p.Notes,
	}
}

func parseAttributes(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func toProductSummary(row repositories.ProductListRow) ProductSummary {
	platforms := row.Platforms
	if platforms == nil {
		platforms = make([]string, 0)
	}
	priceRanges := make([]ProductPriceRange, 0, len(row.PriceRanges))
	for _, r := range row.PriceRanges {
		priceRanges = append(priceRanges, ProductPriceRange{
			Currency: r.Currency, Min: r.Min, Max: r.Max, Count: r.Count,
		})
	}
	keywords := make([]ProductKeywordRef, 0, len(row.Keywords))
	for _, k := range row.Keywords {
		keywords = append(keywords, ProductKeywordRef{
			KeywordID: k.KeywordID, Term: k.Term, Status: k.Status,
		})
	}
	return ProductSummary{
		ID:               row.ID,
		CanonicalName:    row.CanonicalName,
		Status:           row.Status,
		Decision:         row.Decision,
		Platforms:        platforms,
		ListingCount:     row.ListingCount,
		PriceRanges:      priceRanges,
		ThumbnailURL:     row.ThumbnailURL,
		ReviewCount:      row.ReviewCount,
		ReviewCoverage:   row.ReviewCoverage,
		AverageRating:    row.AverageRating,
		RatingCoverage:   row.RatingCoverage,
		Keywords:         keywords,
		OpportunityScore: row.OpportunityScore,
		ProfitMargin:     row.ProfitMargin,
		FirstSeenAt:      row.FirstSeenAt,
		LastSeenAt:       row.LastSeenAt,
	}
}

func toProductListing(l repositories.ProductListingRecord) ProductListing {
	imageURLs := l.ImageURLs
	if imageURLs == nil {
		imageURLs = make([]string, 0)
	}
	attributes := l.Attributes
	if attributes == nil {
		attributes = map[string]any{}
	}
	var seller *ListingSellerSummary
	if l.Seller != nil {
		seller = &ListingSellerSummary{
			ID:         l.Seller.ID,
			PlatformID: l.Seller.PlatformID,
			Name:       l.Seller.Name,
			ShopURL:    l.Seller.ShopURL,
			LogoURL:    l.Seller.LogoURL,
		}
	}
	return ProductListing{
		ID:          l.ID,
		ProductID:   l.ProductID,
		PlatformID:  l.PlatformID,
		MarketID:    l.MarketID,
		ExternalID:  l.ExternalID,
		URL:         l.URL,
		Title:       l.Title,
		Description: l.Description,
		Price:       l.Price,
		Currency:    l.Currency,
		SellerID:    l.SellerID,
		Seller:      seller,
		Category:    l.Category,
		ImageURLs:   imageURLs,
		Attributes:  attributes,
		FirstSeenAt: l.FirstSeenAt,
		LastSeenAt:  l.LastSeenAt,
	}
}

func toKeywordLinks(records []repositories.ProductKeywordLinkRecord) []ProductKeywordLink {
	out := make([]ProductKeywordLink, 0, len(records))
	for _, l := range records {
		out = append(out, ProductKeywordLink{
			ProductID:  l.ProductID,
			KeywordID:  l.KeywordID,
			Term:       l.Term,
			Origin:     l.Origin,
			Status:     l.Status,
			SourceKind: l.SourceKind,
			Confidence: l.Confidence,
		})
	}
	return out
}

func toCompetitorLinks(records []repositories.ProductCompetitorLinkRecord) []ProductCompetitorLink {
	out := make([]ProductCompetitorLink, 0, len(records))
	for _, l := range records {
		out = append(out, ProductCompetitorLink{
			ProductID: l.ProductID, ListingID: l.ListingID, Title: l.Title,
			PlatformID: l.PlatformID, URL: l.URL, Origin: l.Origin, Status: l.Status,
			Confidence: l.Confidence,
		})
	}
	return out
}

func toOpportunityLinks(records []repositories.ProductOpportunityLinkRecord) []ProductOpportunityLink {
	out := make([]ProductOpportunityLink, 0, len(records))
	for _, l := range records {
		out = append(out, ProductOpportunityLink{
			ProductID: l.ProductID, OpportunityID: l.OpportunityID, Name: l.Name,
			Score: l.Score, Status: l.Status, Origin: l.Origin,
		})
	}
	return out
}

func toProductMatch(m repositories.ProductMatchRecord) ProductMatch {
	return ProductMatch{
		ID:              m.ID,
		SourceListingID: m.SourceListingID,
		TargetListingID: m.TargetListingID,
		MatchType:       m.MatchType,
		Confidence:      m.Confidence,
		MatchingMethod:  m.MatchingMethod,
		ReviewedAt:      m.ReviewedAt,
	}
}

// ListProducts returns one filtered page of product summaries.
func (s *ProductsService) ListProducts(input ProductListInput) (ProductListResult, error) {
	if input.Status != "" && !validProductStatuses[input.Status] {
		return ProductListResult{}, invalidInput("invalid product status: " + input.Status)
	}
	if input.Decision != "" && !validProductDecisions[input.Decision] {
		return ProductListResult{}, invalidInput("invalid product decision: " + input.Decision)
	}
	if input.Sort != "" && !validProductSorts[input.Sort] {
		return ProductListResult{}, invalidInput("invalid product sort: " + input.Sort)
	}
	if input.Limit < 0 || input.Limit > 100 {
		return ProductListResult{}, invalidInput("limit must be between 1 and 100")
	}
	if input.Offset < 0 {
		return ProductListResult{}, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	query := strings.TrimSpace(input.Query)
	if utf8.RuneCountInString(query) > 200 {
		return ProductListResult{}, invalidInput("query must be at most 200 characters")
	}
	result, err := s.products.ListFiltered(context.Background(), repositories.ProductListQuery{
		Query: query, PlatformID: strings.TrimSpace(input.PlatformID),
		KeywordID: strings.TrimSpace(input.KeywordID), Status: input.Status,
		Decision: input.Decision, IncludeArchived: input.IncludeArchived,
		Sort: input.Sort, Limit: limit, Offset: input.Offset,
	})
	if err != nil {
		return ProductListResult{}, internalError(err)
	}
	items := make([]ProductSummary, 0, len(result.Items))
	for _, row := range result.Items {
		items = append(items, toProductSummary(row))
	}
	return ProductListResult{Items: items, Total: result.Total}, nil
}

// GetProduct returns the full product detail projection.
func (s *ProductsService) GetProduct(input ProductIDInput) (ProductDetail, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ProductDetail{}, invalidInput("product id is required")
	}
	ctx := context.Background()
	product, err := s.products.Get(ctx, id)
	if err != nil {
		return ProductDetail{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	summaryRow, err := s.products.Summary(ctx, id)
	if err != nil {
		return ProductDetail{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	listingRecords, err := s.products.ListingsByProduct(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	listings := make([]ProductListing, 0, len(listingRecords))
	for _, l := range listingRecords {
		listings = append(listings, toProductListing(l))
	}
	warnings := make([]string, 0)
	keywordRecords, keywordWarnings, err := s.products.KeywordLinks(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	warnings = append(warnings, keywordWarnings...)
	competitorRecords, competitorWarnings, err := s.products.CompetitorLinks(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	warnings = append(warnings, competitorWarnings...)
	opportunityRecords, opportunityWarnings, err := s.products.OpportunityLinks(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	warnings = append(warnings, opportunityWarnings...)
	matchRecords, err := s.products.PendingMatchesForProduct(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	matches := make([]ProductMatch, 0, len(matchRecords))
	for _, m := range matchRecords {
		matches = append(matches, toProductMatch(m))
	}
	evidenceIDs, err := s.products.EvidenceIDsForProduct(ctx, id)
	if err != nil {
		return ProductDetail{}, internalError(err)
	}
	if evidenceIDs == nil {
		evidenceIDs = make([]string, 0)
	}
	return ProductDetail{
		Product:        toProductRecord(*product),
		Listings:       listings,
		Keywords:       toKeywordLinks(keywordRecords),
		Competitors:    toCompetitorLinks(competitorRecords),
		Opportunities:  toOpportunityLinks(opportunityRecords),
		PendingMatches: matches,
		Summary:        toProductSummary(summaryRow),
		EvidenceIDs:    evidenceIDs,
		Warnings:       warnings,
	}, nil
}

// UpdateProduct applies editable product fields and validates status transitions.
func (s *ProductsService) UpdateProduct(input ProductUpdateInput) (ProductRecord, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ProductRecord{}, invalidInput("product id is required")
	}
	ctx := context.Background()
	product, err := s.products.Get(ctx, id)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	if product.Status == "archived" {
		return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: product %s is archived", id))
	}
	patch := repositories.ProductPatch{}
	if input.CanonicalName != nil {
		name := strings.TrimSpace(*input.CanonicalName)
		if name == "" {
			return ProductRecord{}, invalidInput("canonicalName must not be empty")
		}
		if utf8.RuneCountInString(name) > 300 {
			return ProductRecord{}, invalidInput("canonicalName must be at most 300 characters")
		}
		patch.CanonicalName = &name
	}
	if input.descriptionSet {
		if input.Description != nil && utf8.RuneCountInString(*input.Description) > 5000 {
			return ProductRecord{}, invalidInput("description must be at most 5000 characters")
		}
		patch.Description = repositories.StringPatch{Set: true, Value: input.Description}
	} else if input.Description != nil {
		if utf8.RuneCountInString(*input.Description) > 5000 {
			return ProductRecord{}, invalidInput("description must be at most 5000 characters")
		}
		patch.Description = repositories.StringPatch{Set: true, Value: input.Description}
	}
	if input.notesSet {
		if input.Notes != nil && utf8.RuneCountInString(*input.Notes) > 20000 {
			return ProductRecord{}, invalidInput("notes must be at most 20000 characters")
		}
		patch.Notes = repositories.StringPatch{Set: true, Value: input.Notes}
	} else if input.Notes != nil {
		if utf8.RuneCountInString(*input.Notes) > 20000 {
			return ProductRecord{}, invalidInput("notes must be at most 20000 characters")
		}
		patch.Notes = repositories.StringPatch{Set: true, Value: input.Notes}
	}
	if input.Status != nil {
		status := strings.TrimSpace(*input.Status)
		if !validProductStatuses[status] {
			return ProductRecord{}, invalidInput("invalid product status: " + status)
		}
		if status != product.Status {
			listingCount, err := s.products.CountListings(ctx, id)
			if err != nil {
				return ProductRecord{}, internalError(err)
			}
			if status == "confirmed" && listingCount == 0 {
				return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_CONFIRM_EMPTY: product %s needs a listing before it can be confirmed", id))
			}
			if status == "archived" && listingCount > 0 {
				return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: product %s still owns listings and cannot be archived", id))
			}
		}
		patch.Status = &status
	}
	if input.Decision != nil {
		decision := strings.TrimSpace(*input.Decision)
		if !validProductDecisions[decision] {
			return ProductRecord{}, invalidInput("invalid product decision: " + decision)
		}
		patch.Decision = &decision
	}
	now := s.now()
	updated, err := s.products.Update(ctx, id, patch, now)
	if err != nil {
		if errors.Is(err, repositories.ErrProductConfirmedWithoutListing) {
			return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_CONFIRM_EMPTY: product %s needs a listing before it can be confirmed", id))
		}
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	if patch.Decision != nil && *patch.Decision != product.Decision {
		nowTracked := *patch.Decision == "watch" || *patch.Decision == "pursue"
		wasTracked := product.Decision == "watch" || product.Decision == "pursue"
		if nowTracked {
			if err := s.products.EnsureTracked(ctx, id, now); err != nil {
				return ProductRecord{}, internalError(err)
			}
		} else if wasTracked {
			if err := s.products.ResetTracked(ctx, id, now); err != nil {
				return ProductRecord{}, internalError(err)
			}
		}
	}
	return toProductRecord(*updated), nil
}

// DeleteProduct permanently removes a product and its owned rows.
func (s *ProductsService) DeleteProduct(input ProductIDInput) (DeleteProductResult, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return DeleteProductResult{}, invalidInput("product id is required")
	}
	deleted, err := s.products.Delete(context.Background(), id)
	if err != nil {
		return DeleteProductResult{}, internalError(err)
	}
	return DeleteProductResult{Deleted: deleted}, nil
}

// ArchiveProduct archives an empty product; replaying on an archived product is idempotent.
func (s *ProductsService) ArchiveProduct(input ProductIDInput) (ProductRecord, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ProductRecord{}, invalidInput("product id is required")
	}
	ctx := context.Background()
	product, err := s.products.Get(ctx, id)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	if product.Status == "archived" {
		return toProductRecord(*product), nil
	}
	listingCount, err := s.products.CountListings(ctx, id)
	if err != nil {
		return ProductRecord{}, internalError(err)
	}
	if listingCount > 0 {
		return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: product %s still owns listings and cannot be archived", id))
	}
	status := "archived"
	now := s.now()
	updated, err := s.products.Update(ctx, id, repositories.ProductPatch{Status: &status}, now)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	if err := s.products.ResetTracked(ctx, id, now); err != nil {
		return ProductRecord{}, internalError(err)
	}
	return toProductRecord(*updated), nil
}

// ListProductKeywordFacets returns keyword facets for the list filter.
func (s *ProductsService) ListProductKeywordFacets() ([]ProductKeywordFacet, error) {
	records, err := s.products.ListKeywordFacets(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]ProductKeywordFacet, 0, len(records))
	for _, r := range records {
		out = append(out, ProductKeywordFacet{
			KeywordID: r.KeywordID, Term: r.Term, ProductCount: r.ProductCount,
		})
	}
	return out, nil
}

// ListKeywordFacets is an alias for ListProductKeywordFacets.
func (s *ProductsService) ListKeywordFacets() ([]ProductKeywordFacet, error) {
	return s.ListProductKeywordFacets()
}

func (s *ProductsService) requireActiveProduct(ctx context.Context, id string) (repositories.Product, error) {
	product, err := s.products.Get(ctx, id)
	if err != nil {
		return repositories.Product{}, wrapRepoError(err, "product not found", map[string]any{"id": id})
	}
	if product.Status == "archived" {
		return repositories.Product{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: product %s is archived and read-only", id))
	}
	return *product, nil
}

// UpdateProductKeywords adds, confirms, removes or ignores keyword links.
func (s *ProductsService) UpdateProductKeywords(input ProductUpdateKeywordsInput) ([]ProductKeywordLink, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := s.requireActiveProduct(ctx, productID); err != nil {
		return nil, err
	}
	now := s.now()
	for _, item := range input.Add {
		term := strings.TrimSpace(item.Term)
		keywordID := strings.TrimSpace(item.KeywordID)
		switch {
		case term != "":
			ensured, err := s.products.EnsureKeyword(ctx, term, item.MarketID, now)
			if err != nil {
				return nil, internalError(err)
			}
			if err := s.products.UpsertKeywordLink(ctx, productID, ensured, "manual", "confirmed", "search_query", nil, now); err != nil {
				return nil, internalError(err)
			}
		case keywordID != "":
			exists, err := s.products.KeywordExists(ctx, keywordID)
			if err != nil {
				return nil, internalError(err)
			}
			if !exists {
				return nil, apperr.New(apperr.CodeNotFound, "keyword not found", apperr.WithContext(map[string]any{"keywordId": keywordID}))
			}
			if err := s.products.UpsertKeywordLink(ctx, productID, keywordID, "manual", "proposed", "search_query", nil, now); err != nil {
				return nil, internalError(err)
			}
		default:
			return nil, invalidInput("keyword add item requires keywordId or term")
		}
	}
	for _, keywordID := range input.Confirm {
		if keywordID = strings.TrimSpace(keywordID); keywordID == "" {
			continue
		}
		if err := s.products.ConfirmKeywordLink(ctx, productID, keywordID, now); err != nil {
			return nil, internalError(err)
		}
	}
	for _, keywordID := range input.Remove {
		if keywordID = strings.TrimSpace(keywordID); keywordID == "" {
			continue
		}
		if err := s.products.RemoveKeywordLink(ctx, productID, keywordID); err != nil {
			return nil, internalError(err)
		}
	}
	for _, keywordID := range input.Ignore {
		if keywordID = strings.TrimSpace(keywordID); keywordID == "" {
			continue
		}
		if err := s.products.IgnoreKeywordLink(ctx, productID, keywordID); err != nil {
			return nil, internalError(err)
		}
	}
	records, _, err := s.products.KeywordLinks(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	return toKeywordLinks(records), nil
}

// UpdateKeywords is an alias for UpdateProductKeywords.
func (s *ProductsService) UpdateKeywords(input ProductUpdateKeywordsInput) ([]ProductKeywordLink, error) {
	return s.UpdateProductKeywords(input)
}

// UpdateProductCompetitors adds, confirms or removes competitor links.
func (s *ProductsService) UpdateProductCompetitors(input ProductUpdateCompetitorsInput) ([]ProductCompetitorLink, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := s.requireActiveProduct(ctx, productID); err != nil {
		return nil, err
	}
	now := s.now()
	for _, listingID := range input.Add {
		listingID = strings.TrimSpace(listingID)
		if listingID == "" {
			return nil, invalidInput("listingId is required")
		}
		listing, err := s.products.GetListingInfo(ctx, listingID)
		if err != nil {
			return nil, wrapRepoError(err, "listing not found", map[string]any{"listingId": listingID})
		}
		if listing.ProductID != nil && *listing.ProductID == productID {
			return nil, invalidInput(fmt.Sprintf("PRODUCT_COMPETITOR_OWN_LISTING: listing %s belongs to the product", listingID))
		}
		if err := s.products.UpsertCompetitorLink(ctx, productID, listingID, "manual", "proposed", nil, now); err != nil {
			return nil, internalError(err)
		}
	}
	for _, listingID := range input.Confirm {
		if listingID = strings.TrimSpace(listingID); listingID == "" {
			continue
		}
		if err := s.products.ConfirmCompetitorLink(ctx, productID, listingID, now); err != nil {
			return nil, internalError(err)
		}
	}
	for _, listingID := range input.Remove {
		if listingID = strings.TrimSpace(listingID); listingID == "" {
			continue
		}
		if err := s.products.RemoveCompetitorLink(ctx, productID, listingID); err != nil {
			return nil, internalError(err)
		}
	}
	records, _, err := s.products.CompetitorLinks(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	return toCompetitorLinks(records), nil
}

// UpdateCompetitors is an alias for UpdateProductCompetitors.
func (s *ProductsService) UpdateCompetitors(input ProductUpdateCompetitorsInput) ([]ProductCompetitorLink, error) {
	return s.UpdateProductCompetitors(input)
}

// UpdateProductOpportunities links and unlinks opportunities for a product.
func (s *ProductsService) UpdateProductOpportunities(input ProductUpdateOpportunitiesInput) ([]ProductOpportunityLink, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := s.requireActiveProduct(ctx, productID); err != nil {
		return nil, err
	}
	now := s.now()
	for _, opportunityID := range input.Add {
		opportunityID = strings.TrimSpace(opportunityID)
		if opportunityID == "" {
			return nil, invalidInput("opportunityId is required")
		}
		exists, err := s.products.OpportunityExists(ctx, opportunityID)
		if err != nil {
			return nil, internalError(err)
		}
		if !exists {
			return nil, apperr.New(apperr.CodeNotFound, "opportunity not found", apperr.WithContext(map[string]any{"opportunityId": opportunityID}))
		}
		if err := s.products.LinkOpportunity(ctx, productID, opportunityID, "manual", now); err != nil {
			return nil, internalError(err)
		}
	}
	for _, opportunityID := range input.Remove {
		if opportunityID = strings.TrimSpace(opportunityID); opportunityID == "" {
			continue
		}
		if err := s.products.UnlinkOpportunity(ctx, productID, opportunityID); err != nil {
			return nil, internalError(err)
		}
	}
	records, _, err := s.products.OpportunityLinks(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	return toOpportunityLinks(records), nil
}

// UpdateOpportunities is an alias for UpdateProductOpportunities.
func (s *ProductsService) UpdateOpportunities(input ProductUpdateOpportunitiesInput) ([]ProductOpportunityLink, error) {
	return s.UpdateProductOpportunities(input)
}

// ListProductMatches returns pending match proposals grouped by product pair.
func (s *ProductsService) ListProductMatches(input ListProductMatchesInput) (ProductMatchListResult, error) {
	if input.Limit < 0 || input.Limit > 100 {
		return ProductMatchListResult{}, invalidInput("limit must be between 1 and 100")
	}
	if input.Offset < 0 {
		return ProductMatchListResult{}, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	ctx := context.Background()
	pairs, err := s.products.ListPendingMatchPairs(ctx, 1000)
	if err != nil {
		return ProductMatchListResult{}, internalError(err)
	}
	productCache := map[string]*repositories.Product{}
	summaryCache := map[string]*ProductSummary{}
	loadProduct := func(id string) (*repositories.Product, error) {
		if p, ok := productCache[id]; ok {
			return p, nil
		}
		p, err := s.products.Get(ctx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				productCache[id] = nil
				return nil, nil
			}
			return nil, err
		}
		productCache[id] = p
		return p, nil
	}
	loadSummary := func(id string) (*ProductSummary, error) {
		if summary, ok := summaryCache[id]; ok {
			return summary, nil
		}
		row, err := s.products.Summary(ctx, id)
		if err != nil {
			return nil, err
		}
		summary := toProductSummary(row)
		summaryCache[id] = &summary
		return &summary, nil
	}

	type groupAccumulator struct {
		leftID  string
		rightID string
		matches []ProductMatch
	}
	groups := map[string]*groupAccumulator{}
	for _, pair := range pairs {
		if pair.SourceProductID == nil || pair.TargetProductID == nil {
			continue
		}
		leftID, rightID := *pair.SourceProductID, *pair.TargetProductID
		if leftID == rightID {
			continue
		}
		if leftID > rightID {
			leftID, rightID = rightID, leftID
		}
		left, err := loadProduct(leftID)
		if err != nil {
			return ProductMatchListResult{}, internalError(err)
		}
		right, err := loadProduct(rightID)
		if err != nil {
			return ProductMatchListResult{}, internalError(err)
		}
		if left == nil || right == nil || left.Status == "archived" || right.Status == "archived" {
			continue
		}
		key := leftID + "\x00" + rightID
		acc := groups[key]
		if acc == nil {
			acc = &groupAccumulator{leftID: leftID, rightID: rightID, matches: make([]ProductMatch, 0)}
			groups[key] = acc
		}
		acc.matches = append(acc.matches, toProductMatch(pair.ProductMatchRecord))
	}
	type sortableGroup struct {
		group             ProductMatchGroup
		highestConfidence float64
	}
	rows := make([]sortableGroup, 0, len(groups))
	for _, acc := range groups {
		leftSummary, err := loadSummary(acc.leftID)
		if err != nil {
			return ProductMatchListResult{}, internalError(err)
		}
		rightSummary, err := loadSummary(acc.rightID)
		if err != nil {
			return ProductMatchListResult{}, internalError(err)
		}
		highest := 0.0
		for _, m := range acc.matches {
			if m.Confidence > highest {
				highest = m.Confidence
			}
		}
		rows = append(rows, sortableGroup{
			group: ProductMatchGroup{
				Left: *leftSummary, Right: *rightSummary, Matches: acc.matches,
				HighestConfidence: highest,
			},
			highestConfidence: highest,
		})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].highestConfidence != rows[j].highestConfidence {
			return rows[i].highestConfidence > rows[j].highestConfidence
		}
		if rows[i].group.Left.ID != rows[j].group.Left.ID {
			return rows[i].group.Left.ID < rows[j].group.Left.ID
		}
		return rows[i].group.Right.ID < rows[j].group.Right.ID
	})
	total := len(rows)
	start := input.Offset
	if start > total {
		start = total
	}
	end := start + limit
	if end > total {
		end = total
	}
	page := make([]ProductMatchGroup, 0, end-start)
	for _, row := range rows[start:end] {
		page = append(page, row.group)
	}
	return ProductMatchListResult{Groups: page, Total: total}, nil
}

// ListMatches is an alias for ListProductMatches.
func (s *ProductsService) ListMatches(input ListProductMatchesInput) (ProductMatchListResult, error) {
	return s.ListProductMatches(input)
}

// ResolveProductMatch rejects a match or merges the matched products.
func (s *ProductsService) ResolveProductMatch(input ResolveProductMatchInput) (ResolveProductMatchResult, error) {
	matchID := strings.TrimSpace(input.MatchID)
	if matchID == "" {
		return ResolveProductMatchResult{}, invalidInput("matchId is required")
	}
	action := strings.TrimSpace(input.Action)
	if action != "merge" && action != "reject" {
		return ResolveProductMatchResult{}, invalidInput("action must be merge or reject")
	}
	ctx := context.Background()
	match, err := s.products.GetMatchWithProducts(ctx, matchID)
	if err != nil {
		return ResolveProductMatchResult{}, wrapRepoError(err, "product match not found", map[string]any{"matchId": matchID})
	}
	now := s.now()
	if action == "reject" {
		if _, err := s.products.MarkMatchReviewed(ctx, matchID, now); err != nil {
			return ResolveProductMatchResult{}, internalError(err)
		}
		return ResolveProductMatchResult{Merged: false}, nil
	}
	targetID := strings.TrimSpace(input.TargetProductID)
	if targetID == "" {
		return ResolveProductMatchResult{}, invalidInput("PRODUCT_RESOLVE_TARGET_REQUIRED: a merge needs targetProductId")
	}
	if match.SourceProductID == nil || match.TargetProductID == nil {
		return ResolveProductMatchResult{}, invalidInput("matched listings are not grouped into products")
	}
	leftID, rightID := *match.SourceProductID, *match.TargetProductID
	if targetID != leftID && targetID != rightID {
		return ResolveProductMatchResult{}, invalidInput(fmt.Sprintf("PRODUCT_RESOLVE_TARGET_INVALID: product %s is not one of the matched products", targetID))
	}
	sources := make([]string, 0, 1)
	if other := leftID; other != targetID {
		sources = append(sources, other)
	}
	if rightID != targetID && rightID != leftID {
		sources = append(sources, rightID)
	}
	if len(sources) > 0 {
		if _, err := s.mergeProducts(ctx, targetID, sources, now); err != nil {
			return ResolveProductMatchResult{}, err
		}
	}
	if _, err := s.products.MarkMatchReviewed(ctx, matchID, now); err != nil {
		return ResolveProductMatchResult{}, internalError(err)
	}
	return ResolveProductMatchResult{Merged: len(sources) > 0}, nil
}

// ResolveMatch is an alias for ResolveProductMatch.
func (s *ProductsService) ResolveMatch(input ResolveProductMatchInput) (ResolveProductMatchResult, error) {
	return s.ResolveProductMatch(input)
}

// MergeProducts folds source products into target and archives the sources.
func (s *ProductsService) MergeProducts(input MergeProductsInput) (ProductRecord, error) {
	targetID := strings.TrimSpace(input.TargetID)
	if targetID == "" {
		return ProductRecord{}, invalidInput("targetId is required")
	}
	sourceIDs := make([]string, 0, len(input.SourceIDs))
	seen := map[string]bool{}
	for _, raw := range input.SourceIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			return ProductRecord{}, invalidInput("sourceIds must not contain blank ids")
		}
		if id == targetID || seen[id] {
			continue
		}
		seen[id] = true
		sourceIDs = append(sourceIDs, id)
	}
	if len(sourceIDs) == 0 {
		return ProductRecord{}, invalidInput("PRODUCT_MERGE_EMPTY: a merge needs at least one source")
	}
	return s.mergeProducts(context.Background(), targetID, sourceIDs, s.now())
}

func (s *ProductsService) ancestry(ctx context.Context, product *repositories.Product) ([]string, error) {
	ancestors := make([]string, 0)
	seen := map[string]bool{product.ID: true}
	current := product.MergedIntoID
	for current != nil && !seen[*current] {
		seen[*current] = true
		ancestors = append(ancestors, *current)
		next, err := s.products.Get(ctx, *current)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				break
			}
			return nil, err
		}
		current = next.MergedIntoID
	}
	return ancestors, nil
}

func (s *ProductsService) mergeProducts(ctx context.Context, targetID string, sourceIDs []string, now string) (ProductRecord, error) {
	target, err := s.products.Get(ctx, targetID)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": targetID})
	}
	if target.Status == "archived" {
		return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: product %s is archived", targetID))
	}
	sourceSet := map[string]bool{}
	for _, sourceID := range sourceIDs {
		sourceSet[sourceID] = true
	}
	sources := make([]repositories.Product, 0, len(sourceIDs))
	for _, sourceID := range sourceIDs {
		source, err := s.products.Get(ctx, sourceID)
		if err != nil {
			return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": sourceID})
		}
		if source.Status == "archived" {
			return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_ARCHIVED: source product %s is archived", sourceID))
		}
		sources = append(sources, *source)
	}
	targetAncestors, err := s.ancestry(ctx, target)
	if err != nil {
		return ProductRecord{}, internalError(err)
	}
	for _, ancestorID := range targetAncestors {
		if sourceSet[ancestorID] {
			return ProductRecord{}, invalidInput("PRODUCT_MERGE_CYCLE: the target product descends from one of the sources")
		}
	}
	for _, source := range sources {
		ancestors, err := s.ancestry(ctx, &source)
		if err != nil {
			return ProductRecord{}, internalError(err)
		}
		for _, ancestorID := range ancestors {
			if ancestorID == targetID {
				return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_MERGE_CYCLE: source product %s descends from the target", source.ID))
			}
		}
	}
	if err := s.products.Merge(ctx, targetID, sourceIDs, now); err != nil {
		return ProductRecord{}, internalError(err)
	}
	merged, err := s.products.Get(ctx, targetID)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": targetID})
	}
	return toProductRecord(*merged), nil
}

// Merge is an alias for MergeProducts.
func (s *ProductsService) Merge(input MergeProductsInput) (ProductRecord, error) {
	return s.MergeProducts(input)
}

func newProductID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("product-%d", time.Now().UnixNano())
	}
	return "product-" + hex.EncodeToString(buf)
}

// SplitProduct detaches one listing into a fresh provisional product.
func (s *ProductsService) SplitProduct(input SplitProductInput) (ProductRecord, error) {
	productID := strings.TrimSpace(input.ProductID)
	listingID := strings.TrimSpace(input.ListingID)
	if productID == "" {
		return ProductRecord{}, invalidInput("productId is required")
	}
	if listingID == "" {
		return ProductRecord{}, invalidInput("listingId is required")
	}
	ctx := context.Background()
	if _, err := s.products.Get(ctx, productID); err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": productID})
	}
	listing, err := s.products.GetListingInfo(ctx, listingID)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "listing not found", map[string]any{"listingId": listingID})
	}
	if listing.ProductID == nil || *listing.ProductID != productID {
		return ProductRecord{}, invalidInput(fmt.Sprintf("PRODUCT_SPLIT_FOREIGN_LISTING: listing %s does not belong to product %s", listingID, productID))
	}
	listingCount, err := s.products.CountListings(ctx, productID)
	if err != nil {
		return ProductRecord{}, internalError(err)
	}
	if listingCount < 2 {
		return ProductRecord{}, invalidInput("PRODUCT_SPLIT_LAST_LISTING: cannot split the last listing of a product")
	}
	now := s.now()
	newID := newProductID()
	created := repositories.Product{
		ID:             newID,
		CanonicalName:  listing.Title,
		ProductType:    "unknown",
		AttributesJSON: "{}",
		Status:         "provisional",
		Decision:       "undecided",
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.products.Create(ctx, created); err != nil {
		return ProductRecord{}, internalError(err)
	}
	if err := s.products.SetListingProduct(ctx, listingID, newID); err != nil {
		return ProductRecord{}, internalError(err)
	}
	product, err := s.products.Get(ctx, newID)
	if err != nil {
		return ProductRecord{}, wrapRepoError(err, "product not found", map[string]any{"id": newID})
	}
	return toProductRecord(*product), nil
}

// Split is an alias for SplitProduct.
func (s *ProductsService) Split(input SplitProductInput) (ProductRecord, error) {
	return s.SplitProduct(input)
}

// GetProductEvidence returns evidence rows referenced by the product, newest first.
func (s *ProductsService) GetProductEvidence(input GetProductEvidenceInput) ([]ProductEvidence, error) {
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return nil, invalidInput("productId is required")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 200
	}
	if limit < 0 || limit > 200 {
		return nil, invalidInput("limit must be between 1 and 200")
	}
	ctx := context.Background()
	if _, err := s.products.Get(ctx, productID); err != nil {
		return nil, wrapRepoError(err, "product not found", map[string]any{"id": productID})
	}
	ids, err := s.products.EvidenceIDsForProduct(ctx, productID)
	if err != nil {
		return nil, internalError(err)
	}
	records, err := s.products.EvidenceByIDs(ctx, ids)
	if err != nil {
		return nil, internalError(err)
	}
	sort.SliceStable(records, func(i, j int) bool {
		if records[i].CollectedAt != records[j].CollectedAt {
			return records[i].CollectedAt > records[j].CollectedAt
		}
		return records[i].ID > records[j].ID
	})
	if len(records) > limit {
		records = records[:limit]
	}
	out := make([]ProductEvidence, 0, len(records))
	for _, e := range records {
		metadata := e.Metadata
		if metadata == nil {
			metadata = map[string]any{}
		}
		out = append(out, ProductEvidence{
			ID: e.ID, SourceType: e.SourceType, SourceID: e.SourceID, SourceURL: e.SourceURL,
			ObservedAt: e.ObservedAt, CollectedAt: e.CollectedAt, FieldPath: e.FieldPath,
			RawValue: e.RawValue, NormalizedValue: e.NormalizedValue, Methodology: e.Methodology,
			Confidence: e.Confidence, Metadata: metadata,
			Platform: e.Platform, ExecutionID: e.ExecutionID, BatchID: e.BatchID,
			RawRecordID: e.RawRecordID, CollectorVersion: e.CollectorVersion,
			SchemaVersion: e.SchemaVersion, EvidenceKey: e.EvidenceKey, CreatedAt: e.CreatedAt,
		})
	}
	return out, nil
}

// GetEvidence is an alias for GetProductEvidence.
func (s *ProductsService) GetEvidence(input GetProductEvidenceInput) ([]ProductEvidence, error) {
	return s.GetProductEvidence(input)
}
