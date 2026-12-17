package services

import (
	"context"
	"database/sql"
	"strings"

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
	Items []PlatformListing `json:"items"`
	Total int               `json:"total"`
}

// ListingsService exposes collected listing bindings to the frontend.
type ListingsService struct {
	db       *sql.DB
	listings *repositories.Listings
}

// NewListingsService creates a ListingsService backed by db.
func NewListingsService(db *sql.DB) *ListingsService {
	return &ListingsService{db: db, listings: repositories.NewListings(db)}
}

func listingSellerSummaryFromRepo(summary *repositories.SellerSummary) *ListingSellerSummary {
	if summary == nil {
		return nil
	}
	return &ListingSellerSummary{
		ID:      summary.ID,
		Name:    summary.Name,
		ShopURL: summary.ShopURL,
		LogoURL: summary.LogoURL,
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
	items := make([]PlatformListing, 0, len(page.Items))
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
		items = append(items, PlatformListing{
			ID:          record.ID,
			ProductID:   record.ProductID,
			Platform:    record.PlatformID,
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
