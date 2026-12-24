package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// MarketListingRecord is the listing projection used by market analysis.
type MarketListingRecord struct {
	ID         string
	Price      *float64
	Currency   *string
	SellerID   *string
	MarketID   *string
	PlatformID *string
}

// MarketKeywordRecord is a persisted keyword row for market scoping.
type MarketKeywordRecord struct {
	ID             string
	Term           string
	NormalizedTerm string
	MarketID       *string
}

// MarketTrendRecord mirrors a persisted trend_observations row.
type MarketTrendRecord struct {
	ID          string
	KeywordID   string
	PeriodStart string
	PeriodEnd   string
	Value       float64
	SourceID    string
	EvidenceID  *string
	EvidenceIDs []string
}

// MarketReviewRecord mirrors a persisted review row.
type MarketReviewRecord struct {
	ID          string
	ListingID   string
	Rating      float64
	Content     string
	Language    *string
	Country     *string
	CreatedAt   string
	CollectedAt string
	EvidenceID  *string
	EvidenceIDs []string
}

// MarketRow is a row from the markets table.
type MarketRow struct {
	ID          string
	CountryCode string
	Name        string
	Currency    string
	Language    *string
}

// Market provides read access to listings, keywords, trends and reviews used
// by the market analysis service.
type Market struct {
	db *sql.DB
}

// NewMarket creates a Market repository backed by db.
func NewMarket(db *sql.DB) *Market {
	return &Market{db: db}
}

func (r *Market) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("market repository: database is nil")
	}
	return nil
}

// FindMarket looks up a persisted market by id or country code (case-insensitive).
func (r *Market) FindMarket(ctx context.Context, marketID string) (*MarketRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(marketID)
	upper := strings.ToUpper(trimmed)
	var (
		row      MarketRow
		language sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, country_code, name, currency, language
		  FROM markets
		 WHERE id = ? OR UPPER(id) = ? OR country_code = ? OR UPPER(country_code) = ?
		 ORDER BY CASE WHEN id = ? THEN 0 WHEN UPPER(id) = ? THEN 1 WHEN UPPER(country_code) = ? THEN 2 ELSE 3 END, id ASC
		 LIMIT 1`,
		trimmed, upper, trimmed, upper, trimmed, upper, upper,
	).Scan(&row.ID, &row.CountryCode, &row.Name, &row.Currency, &language)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find market %q: %w", marketID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("find market %q: %w", marketID, err)
	}
	row.Language = nullStringPtr(language)
	return &row, nil
}

// ListListings returns all persisted platform listings with price and market fields.
func (r *Market) ListListings(ctx context.Context) ([]MarketListingRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, price, currency, seller_id, market_id, platform_id
		  FROM product_listings
		 ORDER BY id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list market listings: %w", err)
	}
	defer rows.Close()

	listings := make([]MarketListingRecord, 0)
	for rows.Next() {
		var (
			record             MarketListingRecord
			price              sql.NullFloat64
			currency, sellerID sql.NullString
			marketID, platform sql.NullString
		)
		if err := rows.Scan(&record.ID, &price, &currency, &sellerID, &marketID, &platform); err != nil {
			return nil, fmt.Errorf("scan market listing: %w", err)
		}
		if price.Valid {
			v := price.Float64
			record.Price = &v
		}
		record.Currency = nullStringPtr(currency)
		record.SellerID = nullStringPtr(sellerID)
		record.MarketID = nullStringPtr(marketID)
		record.PlatformID = nullStringPtr(platform)
		listings = append(listings, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list market listings: %w", err)
	}
	return listings, nil
}

// CountKeywords counts persisted keywords, optionally scoped to one market.
func (r *Market) CountKeywords(ctx context.Context, marketID *string) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	var (
		n   int
		err error
	)
	if marketID == nil {
		err = r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM keywords`).Scan(&n)
	} else {
		err = r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM keywords WHERE market_id = ?`, *marketID).Scan(&n)
	}
	if err != nil {
		return 0, fmt.Errorf("count market keywords: %w", err)
	}
	return n, nil
}

// ListKeywords lists persisted keywords, optionally scoped to one market.
func (r *Market) ListKeywords(ctx context.Context, marketID *string) ([]MarketKeywordRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	query := `SELECT id, term, normalized_term, market_id FROM keywords`
	args := make([]any, 0, 1)
	if marketID != nil {
		query += ` WHERE market_id = ?`
		args = append(args, *marketID)
	}
	query += ` ORDER BY normalized_term ASC, id ASC`
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list market keywords: %w", err)
	}
	defer rows.Close()

	keywords := make([]MarketKeywordRecord, 0)
	for rows.Next() {
		var (
			record   MarketKeywordRecord
			marketID sql.NullString
		)
		if err := rows.Scan(&record.ID, &record.Term, &record.NormalizedTerm, &marketID); err != nil {
			return nil, fmt.Errorf("scan market keyword: %w", err)
		}
		record.MarketID = nullStringPtr(marketID)
		keywords = append(keywords, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list market keywords: %w", err)
	}
	return keywords, nil
}

// ListTrends returns persisted trend points for the given keywords ordered by
// period_start desc, then id asc.
func (r *Market) ListTrends(ctx context.Context, keywordIDs []string, limit *int) ([]MarketTrendRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if len(keywordIDs) == 0 {
		return make([]MarketTrendRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(keywordIDs)
	query := `
		SELECT t.id, t.keyword_id, t.period_start, t.period_end, t.value, t.source_id,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM trend_observation_evidence e
		         WHERE e.trend_observation_id = t.id) AS evidence_ids
		  FROM trend_observations t
		 WHERE t.keyword_id IN (` + placeholders + `)
		 ORDER BY t.period_start DESC, t.id ASC`
	if limit != nil && *limit > 0 {
		query += ` LIMIT ?`
		args = append(args, *limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list market trends: %w", err)
	}
	defer rows.Close()

	trends := make([]MarketTrendRecord, 0)
	for rows.Next() {
		var (
			record      MarketTrendRecord
			evidenceIDs sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.KeywordID, &record.PeriodStart, &record.PeriodEnd,
			&record.Value, &record.SourceID, &evidenceIDs,
		); err != nil {
			return nil, fmt.Errorf("scan market trend: %w", err)
		}
		record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
		trends = append(trends, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list market trends: %w", err)
	}
	return trends, nil
}

// ReviewCount returns the number of persisted reviews.
func (r *Market) ReviewCount(ctx context.Context) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	var n int
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM reviews`).Scan(&n); err != nil {
		return 0, fmt.Errorf("count reviews: %w", err)
	}
	return n, nil
}

// ListReviews returns newest reviews first (created_at desc, id asc).
func (r *Market) ListReviews(ctx context.Context, limit int) ([]MarketReviewRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 500
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT r.id, r.listing_id, r.rating, r.content, r.language, r.country,
		       r.created_at, r.collected_at,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM review_evidence e
		         WHERE e.review_id = r.id) AS evidence_ids
		  FROM reviews r
		 ORDER BY r.created_at DESC, r.id ASC
		 LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list reviews: %w", err)
	}
	defer rows.Close()

	reviews := make([]MarketReviewRecord, 0)
	for rows.Next() {
		var (
			record            MarketReviewRecord
			language, country sql.NullString
			evidenceIDs       sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.ListingID, &record.Rating, &record.Content,
			&language, &country, &record.CreatedAt, &record.CollectedAt, &evidenceIDs,
		); err != nil {
			return nil, fmt.Errorf("scan review: %w", err)
		}
		record.Language = nullStringPtr(language)
		record.Country = nullStringPtr(country)
		record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
		reviews = append(reviews, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list reviews: %w", err)
	}
	return reviews, nil
}
