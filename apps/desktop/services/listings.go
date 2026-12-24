package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// ListingsListInput mirrors ListingsListInputSchema.
type ListingsListInput struct {
	Platform string `json:"platform,omitempty"`
	Query    string `json:"query,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// ListingsListResult mirrors ListingsListResultSchema.
type ListingsListResult struct {
	Items []ProductListing `json:"items"`
	Total int              `json:"total"`
}

// ListingPlatformOption is a real platform filter option derived from persisted listings.
type ListingPlatformOption struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
	Count       int    `json:"count"`
}

// ListingsDeleteInput carries the persisted listing ids to remove.
type ListingsDeleteInput struct {
	IDs []string `json:"ids"`
}

// ListingsDeleteResult reports how many listings were removed.
type ListingsDeleteResult struct {
	Deleted int `json:"deleted"`
}

// ListingReviewSummaryInput identifies one listing for review aggregation.
type ListingReviewSummaryInput struct {
	ListingID string `json:"listingId"`
}

// ListingReviewsInput selects one page of reviews for one listing.
type ListingReviewsInput struct {
	ListingID string `json:"listingId"`
	Limit     int    `json:"limit,omitempty"`
	Offset    int    `json:"offset,omitempty"`
}

// ListingsService exposes collected listing bindings to the frontend.
type ListingsService struct {
	db       *sql.DB
	listings *repositories.Listings
	products *repositories.Products
	analysis *ReviewAnalysisCoordinator
}

// ListingsServiceOptions injects optional cross-domain collaborators.
type ListingsServiceOptions struct {
	Analysis *ReviewAnalysisCoordinator
}

// NewListingsService creates a ListingsService backed by db.
func NewListingsService(db *sql.DB) *ListingsService {
	return NewListingsServiceWithOptions(db, ListingsServiceOptions{})
}

// NewListingsServiceWithOptions creates a ListingsService with injected collaborators.
func NewListingsServiceWithOptions(db *sql.DB, opts ListingsServiceOptions) *ListingsService {
	return &ListingsService{
		db:       db,
		listings: repositories.NewListings(db),
		products: repositories.NewProducts(db),
		analysis: opts.Analysis,
	}
}

func listingSellerSummaryFromRepo(summary *repositories.SellerSummary) *ListingSellerSummary {
	if summary == nil {
		return nil
	}
	return &ListingSellerSummary{
		ID:         summary.ID,
		PlatformID: summary.PlatformID,
		Name:       summary.Name,
		ShopURL:    summary.ShopURL,
		LogoURL:    summary.LogoURL,
	}
}

// List returns one page of persisted listings filtered by platform and title.
func (s *ListingsService) List(input ListingsListInput) (ListingsListResult, error) {
	if s == nil || s.db == nil || s.listings == nil {
		return ListingsListResult{}, internalError(sql.ErrConnDone)
	}
	if input.Limit < 0 || input.Offset < 0 {
		return ListingsListResult{}, invalidInput("limit and offset must not be negative")
	}
	platform := strings.TrimSpace(input.Platform)
	if len(platform) > 200 {
		return ListingsListResult{}, invalidInput("platform filter is too long")
	}
	query := strings.TrimSpace(input.Query)
	if len(query) > 200 {
		return ListingsListResult{}, invalidInput("query must be at most 200 characters")
	}
	page, err := s.listings.ListPage(context.Background(), repositories.ListingsPageInput{
		PlatformID: platform,
		Query:      query,
		Limit:      input.Limit,
		Offset:     input.Offset,
	})
	if err != nil {
		return ListingsListResult{}, internalError(err)
	}
	items := make([]ProductListing, 0, len(page.Items))
	for _, item := range page.Items {
		record := item.Listing
		imageURLs := record.ImageURLs
		if imageURLs == nil {
			imageURLs = []string{}
		}
		attributes := record.Attributes
		if attributes == nil {
			attributes = map[string]any{}
		}
		items = append(items, ProductListing{
			ID:          record.ID,
			ProductID:   record.ProductID,
			PlatformID:  record.PlatformID,
			MarketID:    record.MarketID,
			ExternalID:  record.ExternalID,
			URL:         record.URL,
			Title:       record.Title,
			Description: record.Description,
			Price:       record.Price,
			Currency:    record.Currency,
			SellerID:    record.SellerID,
			Seller:      listingSellerSummaryFromRepo(item.Seller),
			Category:    record.Category,
			ImageURLs:   imageURLs,
			Attributes:  attributes,
			FirstSeenAt: record.FirstSeenAt,
			LastSeenAt:  record.LastSeenAt,
		})
	}
	return ListingsListResult{Items: items, Total: page.Total}, nil
}

// ListPlatforms returns platform filter options derived from persisted listings.
func (s *ListingsService) ListPlatforms() ([]ListingPlatformOption, error) {
	if s == nil || s.db == nil || s.listings == nil {
		return nil, internalError(sql.ErrConnDone)
	}
	options, err := s.listings.PlatformOptions(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]ListingPlatformOption, 0, len(options))
	for _, option := range options {
		out = append(out, ListingPlatformOption{
			ID:          option.ID,
			DisplayName: option.DisplayName,
			Count:       option.Count,
		})
	}
	return out, nil
}

func (s *ListingsService) requireListing(ctx context.Context, listingID string) error {
	var exists int
	err := s.db.QueryRowContext(ctx, "SELECT 1 FROM product_listings WHERE id = ?", listingID).Scan(&exists)
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(
			apperr.CodeNotFound,
			fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not exist", listingID),
			apperr.WithContext(map[string]any{"listingId": listingID}),
		)
	}
	return internalError(err)
}

// GetReviewSummary returns the review aggregate for one persisted listing.
func (s *ListingsService) GetReviewSummary(input ListingReviewSummaryInput) (ProductReviewSummary, error) {
	if s == nil || s.db == nil || s.listings == nil || s.products == nil {
		return ProductReviewSummary{}, internalError(sql.ErrConnDone)
	}
	listingID := strings.TrimSpace(input.ListingID)
	if listingID == "" {
		return ProductReviewSummary{}, invalidInput("listingId is required")
	}
	ctx := context.Background()
	if err := s.requireListing(ctx, listingID); err != nil {
		return ProductReviewSummary{}, err
	}
	return NewProductsService(s.db).reviewSummaryForListings(ctx, []string{listingID})
}

// ListReviews returns one page of persisted reviews for one listing.
func (s *ListingsService) ListReviews(input ListingReviewsInput) (ProductReviewListResult, error) {
	if s == nil || s.db == nil || s.listings == nil || s.products == nil {
		return ProductReviewListResult{}, internalError(sql.ErrConnDone)
	}
	listingID := strings.TrimSpace(input.ListingID)
	if listingID == "" {
		return ProductReviewListResult{}, invalidInput("listingId is required")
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
	if err := s.requireListing(ctx, listingID); err != nil {
		return ProductReviewListResult{}, err
	}
	records, total, err := s.products.ListReviewsByListing(ctx, listingID, limit, input.Offset)
	if err != nil {
		return ProductReviewListResult{}, internalError(err)
	}
	items := make([]ProductReviewItem, 0, len(records))
	for _, record := range records {
		item := ProductReviewItem{
			ID:           record.ID,
			ListingID:    record.ListingID,
			PlatformID:   record.PlatformID,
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

// Delete removes one or more persisted listings and their dependent rows.
func (s *ListingsService) Delete(input ListingsDeleteInput) (ListingsDeleteResult, error) {
	if s == nil || s.db == nil || s.listings == nil {
		return ListingsDeleteResult{}, internalError(sql.ErrConnDone)
	}
	if len(input.IDs) == 0 {
		return ListingsDeleteResult{}, invalidInput("at least one listing id is required")
	}
	if len(input.IDs) > 500 {
		return ListingsDeleteResult{}, invalidInput("at most 500 listings can be deleted at once")
	}
	ids := make([]string, 0, len(input.IDs))
	seen := make(map[string]struct{}, len(input.IDs))
	for _, raw := range input.IDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			return ListingsDeleteResult{}, invalidInput("listing ids must not be empty")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	deleted, err := s.listings.DeleteByIDs(context.Background(), ids)
	if err != nil {
		return ListingsDeleteResult{}, internalError(err)
	}
	return ListingsDeleteResult{Deleted: deleted}, nil
}
