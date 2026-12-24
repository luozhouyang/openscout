package services

import (
	"context"
	"database/sql"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// SellerIDInput mirrors SellerParamsSchema.
type SellerIDInput struct {
	SellerID string `json:"sellerId"`
}

// SellerStatsOutput mirrors SellerStatsSchema.
type SellerStatsOutput struct {
	ListingCount     int64    `json:"listingCount"`
	TotalReviewCount int64    `json:"totalReviewCount"`
	AverageRating    *float64 `json:"averageRating,omitempty"`
}

// SellerDetailOutput mirrors SellerDetailSchema.
type SellerDetailOutput struct {
	ID               string             `json:"id"`
	PlatformID       string             `json:"platformId"`
	ExternalID       string             `json:"externalId"`
	Name             *string            `json:"name,omitempty"`
	Country          *string            `json:"country,omitempty"`
	ShopURL          *string            `json:"shopUrl,omitempty"`
	LogoURL          *string            `json:"logoUrl,omitempty"`
	BannerURL        *string            `json:"bannerUrl,omitempty"`
	Description      *string            `json:"description,omitempty"`
	Announcement     *string            `json:"announcement,omitempty"`
	Location         *string            `json:"location,omitempty"`
	Currency         *string            `json:"currency,omitempty"`
	SalesCount       *int64             `json:"salesCount,omitempty"`
	ReviewCount      *int64             `json:"reviewCount,omitempty"`
	Rating           *float64           `json:"rating,omitempty"`
	FollowerCount    *int64             `json:"followerCount,omitempty"`
	ListingCount     *int64             `json:"listingCount,omitempty"`
	JoinedYear       *int               `json:"joinedYear,omitempty"`
	ProfileUpdatedAt *string            `json:"profileUpdatedAt,omitempty"`
	Metadata         map[string]any     `json:"metadata"`
	Stats            *SellerStatsOutput `json:"stats,omitempty"`
}

// SellersService exposes persisted seller detail bindings.
type SellersService struct {
	db      *sql.DB
	sellers *repositories.Sellers
}

// NewSellersService creates a SellersService backed by db.
func NewSellersService(db *sql.DB) *SellersService {
	return &SellersService{db: db, sellers: repositories.NewSellers(db)}
}

// Get returns one seller with local listing/review stats.
func (s *SellersService) Get(input SellerIDInput) (SellerDetailOutput, error) {
	if s == nil || s.db == nil || s.sellers == nil {
		return SellerDetailOutput{}, internalError(sql.ErrConnDone)
	}
	sellerID := strings.TrimSpace(input.SellerID)
	if sellerID == "" {
		return SellerDetailOutput{}, invalidInput("sellerId is required")
	}
	record, stats, err := s.sellers.GetWithStats(context.Background(), sellerID)
	if err != nil {
		return SellerDetailOutput{}, wrapRepoError(err, "seller not found: "+sellerID, map[string]any{
			"reason":   "not_found",
			"sellerId": sellerID,
		})
	}
	metadata := record.Metadata
	if metadata == nil {
		metadata = map[string]any{}
	}
	statsOut := &SellerStatsOutput{
		ListingCount:     stats.ListingCount,
		TotalReviewCount: stats.TotalReviewCount,
		AverageRating:    stats.AverageRating,
	}
	return SellerDetailOutput{
		ID:               record.ID,
		PlatformID:       record.PlatformID,
		ExternalID:       record.ExternalID,
		Name:             record.Name,
		Country:          record.Country,
		ShopURL:          record.ShopURL,
		LogoURL:          record.LogoURL,
		BannerURL:        record.BannerURL,
		Description:      record.Description,
		Announcement:     record.Announcement,
		Location:         record.Location,
		Currency:         record.Currency,
		SalesCount:       record.SalesCount,
		ReviewCount:      record.ReviewCount,
		Rating:           record.Rating,
		FollowerCount:    record.FollowerCount,
		ListingCount:     record.ListingCount,
		JoinedYear:       record.JoinedYear,
		ProfileUpdatedAt: record.ProfileUpdatedAt,
		Metadata:         metadata,
		Stats:            statsOut,
	}, nil
}
