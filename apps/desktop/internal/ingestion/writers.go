package ingestion

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/data"
)

// ListingWrite is one normalized listing snapshot to upsert.
type ListingWrite struct {
	PlatformID string
	MarketID   string
	SellerID   string
	Listing    data.NormalizedListing
	ObservedAt string
}

// ListingWriter upserts platform listing snapshots idempotently.
type ListingWriter interface {
	Upsert(ctx context.Context, tx *sql.Tx, input ListingWrite) (string, error)
}

// SellerWrite is one normalized seller profile to upsert.
type SellerWrite struct {
	PlatformID string
	Seller     SellerInput
	Now        string
}

// SellerWriter upserts platform sellers idempotently.
type SellerWriter interface {
	Upsert(ctx context.Context, tx *sql.Tx, input SellerWrite) (string, error)
}

// ListingObservationWrite is one listing observation row to persist.
type ListingObservationWrite struct {
	ID                 string
	ListingID          string
	ObservedAt         string
	Price              *float64
	Currency           string
	ReviewCount        *int
	Rating             *float64
	SalesEstimate      *float64
	RevenueEstimate    *float64
	Rank               *int
	StockStatus        string
	RatingDistribution any
	SourceID           string
	ObservationKey     string
	CreatedAt          string
}

// ObservationWriter persists listing observations idempotently.
type ObservationWriter interface {
	Write(ctx context.Context, tx *sql.Tx, input ListingObservationWrite) (string, error)
}

// EvidenceWriter persists evidence rows idempotently by evidence_key.
type EvidenceWriter interface {
	Write(ctx context.Context, tx *sql.Tx, record repositories.PersistedEvidence) (string, error)
}

// SQLEvidenceWriter delegates to the shared Evidence repository writer.
type SQLEvidenceWriter struct{}

// Write inserts evidence idempotently through repositories.UpsertEvidenceTx.
func (SQLEvidenceWriter) Write(
	ctx context.Context,
	tx *sql.Tx,
	record repositories.PersistedEvidence,
) (string, error) {
	return repositories.UpsertEvidenceTx(ctx, tx, record)
}

// SQLListingWriter implements ListingWriter against product_listings.
type SQLListingWriter struct {
	NewID func(prefix string) string
}

func (w SQLListingWriter) newID(prefix string) string {
	if w.NewID != nil {
		return w.NewID(prefix)
	}
	return ingestionNewID(prefix)
}

// Upsert resolves by (platform_id, external_id) and updates the current
// snapshot only when incoming values are non-empty and not older.
func (w SQLListingWriter) Upsert(ctx context.Context, tx *sql.Tx, input ListingWrite) (string, error) {
	listing := input.Listing
	externalID := strings.TrimSpace(listing.ExternalID)
	if externalID == "" {
		return "", fmt.Errorf("ingestion: listing externalId is required")
	}
	imagesJSON := "[]"
	if len(listing.Images) > 0 {
		if encoded, err := json.Marshal(listing.Images); err == nil {
			imagesJSON = string(encoded)
		}
	}
	attributesJSON := "{}"
	if len(listing.Attributes) > 0 {
		if encoded, err := json.Marshal(listing.Attributes); err == nil {
			attributesJSON = string(encoded)
		}
	}
	var priceArg any
	var currencyArg any
	if listing.Price != nil {
		priceArg = listing.Price.Amount
		if strings.TrimSpace(listing.Price.Currency) != "" {
			currencyArg = strings.ToUpper(strings.TrimSpace(listing.Price.Currency))
		}
	}
	sellerArg := nullableString(input.SellerID)
	marketArg := nullableString(input.MarketID)

	var (
		existingID string
		lastSeen   sql.NullString
	)
	err := tx.QueryRowContext(ctx, `
		SELECT id, last_seen_at FROM product_listings
		 WHERE platform_id = ? AND external_id = ?`, input.PlatformID, externalID).
		Scan(&existingID, &lastSeen)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		listingID := w.newID("listing")
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_listings (
				id, platform_id, market_id, seller_id, external_id, url, title,
				description, price, currency, category, image_urls_json,
				attributes_json, first_seen_at, last_seen_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			listingID, input.PlatformID, marketArg, sellerArg, externalID,
			listing.URL, listing.Title, nullableString(listing.Description),
			priceArg, currencyArg, nullableString(listing.Category),
			imagesJSON, attributesJSON, input.ObservedAt, input.ObservedAt); err != nil {
			return "", fmt.Errorf("ingestion: insert listing %s: %w", externalID, err)
		}
		return listingID, nil
	case err != nil:
		return "", fmt.Errorf("ingestion: lookup listing %s: %w", externalID, err)
	}
	if lastSeen.Valid && strings.TrimSpace(lastSeen.String) != "" &&
		strings.TrimSpace(input.ObservedAt) != "" && input.ObservedAt < lastSeen.String {
		return existingID, nil
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE product_listings SET
			url = CASE WHEN ? <> '' THEN ? ELSE url END,
			title = CASE WHEN ? <> '' THEN ? ELSE title END,
			description = COALESCE(?, description),
			price = COALESCE(?, price),
			currency = COALESCE(?, currency),
			seller_id = COALESCE(?, seller_id),
			category = COALESCE(?, category),
			image_urls_json = CASE WHEN ? <> '[]' THEN ? ELSE image_urls_json END,
			attributes_json = CASE WHEN ? <> '{}' THEN ? ELSE attributes_json END,
			market_id = COALESCE(?, market_id),
			last_seen_at = CASE WHEN last_seen_at < ? THEN ? ELSE last_seen_at END
		 WHERE id = ?`,
		listing.URL, listing.URL, listing.Title, listing.Title,
		nullableString(listing.Description), priceArg, currencyArg, sellerArg,
		nullableString(listing.Category), imagesJSON, imagesJSON,
		attributesJSON, attributesJSON, marketArg, input.ObservedAt, input.ObservedAt,
		existingID); err != nil {
		return "", fmt.Errorf("ingestion: update listing %s: %w", externalID, err)
	}
	return existingID, nil
}

// SQLSellerWriter implements SellerWriter against sellers.
type SQLSellerWriter struct {
	NewID func(prefix string) string
}

func (w SQLSellerWriter) newID(prefix string) string {
	if w.NewID != nil {
		return w.NewID(prefix)
	}
	return ingestionNewID(prefix)
}

// Upsert resolves sellers by (platform_id, external_id).
func (w SQLSellerWriter) Upsert(ctx context.Context, tx *sql.Tx, input SellerWrite) (string, error) {
	seller := input.Seller
	externalID := strings.TrimSpace(seller.ExternalID)
	if externalID == "" {
		return "", fmt.Errorf("ingestion: seller externalId is required")
	}
	metadataJSON := "{}"
	if len(seller.Metadata) > 0 {
		if encoded, err := json.Marshal(seller.Metadata); err == nil {
			metadataJSON = string(encoded)
		}
	}
	var existingID string
	err := tx.QueryRowContext(ctx,
		`SELECT id FROM sellers WHERE platform_id = ? AND external_id = ?`,
		input.PlatformID, externalID).Scan(&existingID)
	if errors.Is(err, sql.ErrNoRows) {
		sellerID := w.newID("seller")
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sellers (
				id, platform_id, external_id, name, country, shop_url, logo_url,
				banner_url, description, announcement, location, currency,
				sales_count, review_count, rating, follower_count, listing_count,
				joined_year, profile_updated_at, metadata_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			sellerID, input.PlatformID, externalID, nullableString(seller.Name),
			nullableString(seller.Country), nullableString(seller.ShopURL),
			nullableString(seller.LogoURL), nullableString(seller.BannerURL),
			nullableString(seller.Description), nullableString(seller.Announcement),
			nullableString(seller.Location), nullableString(seller.Currency),
			intPtrArg(seller.SalesCount), intPtrArg(seller.ReviewCount),
			floatPtrArg(seller.Rating), intPtrArg(seller.FollowerCount),
			intPtrArg(seller.ListingCount), intPtrArg(seller.JoinedYear),
			nullableString(seller.ProfileUpdatedAt), metadataJSON,
			input.Now, input.Now); err != nil {
			return "", fmt.Errorf("ingestion: insert seller %s: %w", externalID, err)
		}
		return sellerID, nil
	}
	if err != nil {
		return "", fmt.Errorf("ingestion: lookup seller %s: %w", externalID, err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE sellers SET
			name = COALESCE(?, name),
			country = COALESCE(?, country),
			shop_url = COALESCE(?, shop_url),
			logo_url = COALESCE(?, logo_url),
			banner_url = COALESCE(?, banner_url),
			description = COALESCE(?, description),
			announcement = COALESCE(?, announcement),
			location = COALESCE(?, location),
			currency = COALESCE(?, currency),
			sales_count = COALESCE(?, sales_count),
			review_count = COALESCE(?, review_count),
			rating = COALESCE(?, rating),
			follower_count = COALESCE(?, follower_count),
			listing_count = COALESCE(?, listing_count),
			joined_year = COALESCE(?, joined_year),
			profile_updated_at = COALESCE(?, profile_updated_at),
			metadata_json = CASE WHEN ? <> '{}' THEN ? ELSE metadata_json END,
			updated_at = ?
		 WHERE id = ?`,
		nullableString(seller.Name), nullableString(seller.Country),
		nullableString(seller.ShopURL), nullableString(seller.LogoURL),
		nullableString(seller.BannerURL), nullableString(seller.Description),
		nullableString(seller.Announcement), nullableString(seller.Location),
		nullableString(seller.Currency), intPtrArg(seller.SalesCount),
		intPtrArg(seller.ReviewCount), floatPtrArg(seller.Rating),
		intPtrArg(seller.FollowerCount), intPtrArg(seller.ListingCount),
		intPtrArg(seller.JoinedYear), nullableString(seller.ProfileUpdatedAt),
		metadataJSON, metadataJSON, input.Now, existingID); err != nil {
		return "", fmt.Errorf("ingestion: update seller %s: %w", externalID, err)
	}
	return existingID, nil
}

func intPtrArg(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

func floatPtrArg(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}

func observationIDForKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return "obs-" + hex.EncodeToString(sum[:])[:32]
}

// SQLObservationWriter implements ObservationWriter against
// product_listing_observations using observation_key for idempotency.
type SQLObservationWriter struct{}

// Write inserts an observation idempotently and returns the persisted row id.
func (SQLObservationWriter) Write(ctx context.Context, tx *sql.Tx, input ListingObservationWrite) (string, error) {
	key := strings.TrimSpace(input.ObservationKey)
	if key == "" {
		return "", fmt.Errorf("ingestion: observation_key is required")
	}
	createdAt := strings.TrimSpace(input.CreatedAt)
	if createdAt == "" {
		createdAt = ingestionNowISO()
	}
	observationID := strings.TrimSpace(input.ID)
	if observationID == "" {
		observationID = observationIDForKey(key)
	}
	priceArg := floatPtrArg(input.Price)
	reviewCountArg := intPtrArg(input.ReviewCount)
	ratingArg := floatPtrArg(input.Rating)
	salesEstimateArg := floatPtrArg(input.SalesEstimate)
	revenueEstimateArg := floatPtrArg(input.RevenueEstimate)
	rankArg := intPtrArg(input.Rank)
	currencyArg := nullableString(input.Currency)
	stockStatusArg := nullableString(input.StockStatus)
	result, err := tx.ExecContext(ctx, `
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, price, currency, review_count, rating,
			sales_estimate, revenue_estimate, rank, stock_status,
			rating_distribution_json, source_id, observation_key, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT DO NOTHING`,
		observationID, input.ListingID, input.ObservedAt, priceArg, currencyArg,
		reviewCountArg, ratingArg, salesEstimateArg, revenueEstimateArg, rankArg,
		stockStatusArg, input.RatingDistribution, input.SourceID, key, createdAt)
	if err != nil {
		return "", fmt.Errorf("ingestion: insert observation: %w", err)
	}
	if affected, _ := result.RowsAffected(); affected > 0 {
		return observationID, nil
	}
	var existing string
	err = tx.QueryRowContext(ctx,
		`SELECT id FROM product_listing_observations WHERE observation_key = ?`, key).Scan(&existing)
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("ingestion: lookup existing observation: %w", err)
	}
	return "", fmt.Errorf("ingestion: insert observation ignored without existing row")
}

func ingestionNowISO() string {
	return time.Now().UTC().Format(defaultISO)
}

// EnsurePlatformTx resolves a platform by name/id or creates it idempotently.
func EnsurePlatformTx(ctx context.Context, tx *sql.Tx, platform, now string) (string, error) {
	normalized := strings.ToLower(strings.TrimSpace(platform))
	if normalized == "" {
		return "", fmt.Errorf("%w: platform is required", ErrValidation)
	}
	var id string
	err := tx.QueryRowContext(ctx, `
		SELECT id FROM platforms
		WHERE lower(name) = ? OR id = ?
		ORDER BY CASE WHEN lower(name) = ? THEN 0 ELSE 1 END
		LIMIT 1`, normalized, normalized, normalized).Scan(&id)
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("ingestion: lookup platform %q: %w", platform, err)
	}
	id = normalized
	display := strings.ToUpper(id[:1]) + id[1:]
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES (?, ?, ?, 1, ?)`, id, normalized, display, now); err != nil {
		return "", fmt.Errorf("ingestion: create platform %q: %w", platform, err)
	}
	return id, nil
}

var knownMarketCurrencies = map[string]string{
	"US": "USD", "UK": "GBP", "GB": "GBP", "DE": "EUR", "FR": "EUR",
	"CA": "CAD", "AU": "AUD", "SG": "SGD",
}

// EnsureMarketTx resolves a market by id/country code or creates it.
func EnsureMarketTx(ctx context.Context, tx *sql.Tx, marketID, now string) (string, error) {
	trimmed := strings.TrimSpace(marketID)
	if trimmed == "" {
		return "", nil
	}
	upper := strings.ToUpper(trimmed)
	var id string
	err := tx.QueryRowContext(ctx, `
		SELECT id FROM markets
		WHERE id = ? OR upper(country_code) = ?
		LIMIT 1`, trimmed, upper).Scan(&id)
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("ingestion: lookup market %q: %w", marketID, err)
	}
	currency := knownMarketCurrencies[upper]
	if currency == "" {
		currency = "USD"
	}
	id = upper
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO markets (id, country_code, name, currency, language, created_at)
		VALUES (?, ?, ?, ?, 'en', ?)`, id, upper, upper, currency, now); err != nil {
		return "", fmt.Errorf("ingestion: create market %q: %w", marketID, err)
	}
	return id, nil
}
