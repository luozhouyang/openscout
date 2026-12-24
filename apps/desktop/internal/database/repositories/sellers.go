package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// SellerRecord mirrors a persisted sellers row.
type SellerRecord struct {
	ID               string
	PlatformID       string
	ExternalID       string
	Name             *string
	Country          *string
	ShopURL          *string
	LogoURL          *string
	BannerURL        *string
	Description      *string
	Announcement     *string
	Location         *string
	Currency         *string
	SalesCount       *int64
	ReviewCount      *int64
	Rating           *float64
	FollowerCount    *int64
	ListingCount     *int64
	JoinedYear       *int
	ProfileUpdatedAt *string
	Metadata         map[string]any
}

// SellerStats aggregates local listing and review rows for a seller.
type SellerStats struct {
	ListingCount     int64
	TotalReviewCount int64
	AverageRating    *float64
}

// SellerSummary is the joined listing seller summary shape.
type SellerSummary struct {
	ID         string
	PlatformID *string
	Name       *string
	ShopURL    *string
	LogoURL    *string
}

// Sellers provides read access to persisted seller rows.
type Sellers struct {
	db *sql.DB
}

// NewSellers creates a Sellers repository backed by db.
func NewSellers(db *sql.DB) *Sellers { return &Sellers{db: db} }

func (r *Sellers) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("sellers repository: database is nil")
	}
	return nil
}

func nullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	value := v.Int64
	return &value
}

func nullIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	value := int(v.Int64)
	return &value
}

func nullFloat64Ptr(v sql.NullFloat64) *float64 {
	if !v.Valid {
		return nil
	}
	value := v.Float64
	return &value
}

// Get returns one seller row, or sql.ErrNoRows when absent.
func (r *Sellers) Get(ctx context.Context, id string) (*SellerRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	var (
		record                                        SellerRecord
		name, country, shopURL, logoURL, bannerURL    sql.NullString
		description, announcement, location, currency sql.NullString
		salesCount, reviewCount, followerCount        sql.NullInt64
		listingCount, joinedYear                      sql.NullInt64
		rating                                        sql.NullFloat64
		profileUpdatedAt, metadataJSON                sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, platform_id, external_id, name, country, shop_url, logo_url,
		       banner_url, description, announcement, location, currency,
		       sales_count, review_count, rating, follower_count, listing_count,
		       joined_year, profile_updated_at, metadata_json
		  FROM sellers
		 WHERE id = ?`, id).Scan(
		&record.ID, &record.PlatformID, &record.ExternalID, &name, &country,
		&shopURL, &logoURL, &bannerURL, &description, &announcement, &location,
		&currency, &salesCount, &reviewCount, &rating, &followerCount,
		&listingCount, &joinedYear, &profileUpdatedAt, &metadataJSON,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find seller %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("find seller %q: %w", id, err)
	}
	record.Name = nullStringPtr(name)
	record.Country = nullStringPtr(country)
	record.ShopURL = nullStringPtr(shopURL)
	record.LogoURL = nullStringPtr(logoURL)
	record.BannerURL = nullStringPtr(bannerURL)
	record.Description = nullStringPtr(description)
	record.Announcement = nullStringPtr(announcement)
	record.Location = nullStringPtr(location)
	record.Currency = nullStringPtr(currency)
	record.SalesCount = nullInt64Ptr(salesCount)
	record.ReviewCount = nullInt64Ptr(reviewCount)
	record.Rating = nullFloat64Ptr(rating)
	record.FollowerCount = nullInt64Ptr(followerCount)
	record.ListingCount = nullInt64Ptr(listingCount)
	record.JoinedYear = nullIntPtr(joinedYear)
	record.ProfileUpdatedAt = nullStringPtr(profileUpdatedAt)
	record.Metadata = decodeJSONMap(metadataJSON.String)
	return &record, nil
}

// StatsForSeller computes local listing and review aggregates.
func (r *Sellers) StatsForSeller(ctx context.Context, sellerID string) (SellerStats, error) {
	if err := r.requireDB(); err != nil {
		return SellerStats{}, err
	}
	var listingCount int64
	if err := r.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM product_listings WHERE seller_id = ?", sellerID,
	).Scan(&listingCount); err != nil {
		return SellerStats{}, fmt.Errorf("count seller listings: %w", err)
	}
	var (
		totalReviews int64
		average      sql.NullFloat64
	)
	if err := r.db.QueryRowContext(ctx, `
		SELECT COUNT(*), AVG(r.rating)
		  FROM reviews AS r
		  JOIN product_listings AS l ON l.id = r.listing_id
		 WHERE l.seller_id = ?`, sellerID,
	).Scan(&totalReviews, &average); err != nil {
		return SellerStats{}, fmt.Errorf("aggregate seller reviews: %w", err)
	}
	return SellerStats{
		ListingCount:     listingCount,
		TotalReviewCount: totalReviews,
		AverageRating:    nullFloat64Ptr(average),
	}, nil
}

// FindSummaries returns seller summaries keyed by id for the given ids.
func (r *Sellers) FindSummaries(ctx context.Context, ids []string) (map[string]SellerSummary, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	out := map[string]SellerSummary{}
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
	if len(unique) == 0 {
		return out, nil
	}
	placeholders, args := stringPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		"SELECT id, platform_id, name, shop_url, logo_url FROM sellers WHERE id IN ("+placeholders+")", args...)
	if err != nil {
		return nil, fmt.Errorf("find seller summaries: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			id                              string
			platformID, name, shop, logoURL sql.NullString
		)
		if err := rows.Scan(&id, &platformID, &name, &shop, &logoURL); err != nil {
			return nil, fmt.Errorf("scan seller summary: %w", err)
		}
		out[id] = SellerSummary{
			ID:         id,
			PlatformID: nullStringPtr(platformID),
			Name:       nullStringPtr(name),
			ShopURL:    nullStringPtr(shop),
			LogoURL:    nullStringPtr(logoURL),
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("find seller summaries: %w", err)
	}
	return out, nil
}

// GetWithStats returns the seller row and its local stats.
func (r *Sellers) GetWithStats(ctx context.Context, id string) (*SellerRecord, SellerStats, error) {
	record, err := r.Get(ctx, id)
	if err != nil {
		return nil, SellerStats{}, err
	}
	stats, err := r.StatsForSeller(ctx, id)
	if err != nil {
		return nil, SellerStats{}, err
	}
	return record, stats, nil
}
