package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// ProductAnalysisObservation is a listing observation projection that keeps
// the evidence id used by product analysis and observed trend calculations.
type ListingRatingDistributionBucket struct {
	Rating int      `json:"rating"`
	Ratio  *float64 `json:"ratio,omitempty"`
	Count  *int     `json:"count,omitempty"`
}

type ProductAnalysisObservation struct {
	ID                 string
	ListingID          string
	ObservedAt         string
	Price              *float64
	Currency           *string
	ReviewCount        *int
	Rating             *float64
	EvidenceID         *string
	RatingDistribution []ListingRatingDistributionBucket
}

func scanAnalysisObservation(scanner interface{ Scan(...any) error }) (ProductAnalysisObservation, error) {
	var (
		record           ProductAnalysisObservation
		price            sql.NullFloat64
		currency         sql.NullString
		reviewCount      sql.NullInt64
		rating           sql.NullFloat64
		evidenceID       sql.NullString
		distributionJSON sql.NullString
	)
	if err := scanner.Scan(
		&record.ID, &record.ListingID, &record.ObservedAt, &price, &currency,
		&reviewCount, &rating, &evidenceID, &distributionJSON,
	); err != nil {
		return ProductAnalysisObservation{}, err
	}
	if price.Valid {
		v := price.Float64
		record.Price = &v
	}
	record.Currency = nullStringPtr(currency)
	if reviewCount.Valid {
		v := int(reviewCount.Int64)
		record.ReviewCount = &v
	}
	if rating.Valid {
		v := rating.Float64
		record.Rating = &v
	}
	record.EvidenceID = nullStringPtr(evidenceID)
	if distributionJSON.Valid && strings.TrimSpace(distributionJSON.String) != "" {
		var buckets []ListingRatingDistributionBucket
		if err := json.Unmarshal([]byte(distributionJSON.String), &buckets); err == nil {
			record.RatingDistribution = buckets
		}
	}
	return record, nil
}

// ListObservationsForListings returns all observations for the supplied
// listings ordered oldest-first, tie-breaking by observation id ascending.
func (r *Products) ListObservationsForListings(ctx context.Context, listingIDs []string) ([]ProductAnalysisObservation, error) {
	ids := uniqueAnalysisIDs(listingIDs)
	if len(ids) == 0 {
		return make([]ProductAnalysisObservation, 0), nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, listing_id, observed_at, price, currency, review_count, rating, evidence_id,
		       rating_distribution_json
		  FROM listing_observations
		 WHERE listing_id IN (`+placeholders+`)
		 ORDER BY observed_at ASC, id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list observations for listings: %w", err)
	}
	defer rows.Close()
	out := make([]ProductAnalysisObservation, 0)
	for rows.Next() {
		record, err := scanAnalysisObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan listing observation: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list observations for listings: %w", err)
	}
	return out, nil
}

// ProductReviewRecord mirrors a persisted review row used by product analysis.
type ProductReviewRecord struct {
	ID          string
	ListingID   string
	Rating      float64
	Content     string
	Language    *string
	Country     *string
	CreatedAt   string
	CollectedAt string
	EvidenceID  *string
}

func scanProductReview(scanner interface{ Scan(...any) error }) (ProductReviewRecord, error) {
	var (
		record            ProductReviewRecord
		language, country sql.NullString
		evidenceID        sql.NullString
	)
	if err := scanner.Scan(
		&record.ID, &record.ListingID, &record.Rating, &record.Content,
		&language, &country, &record.CreatedAt, &record.CollectedAt, &evidenceID,
	); err != nil {
		return ProductReviewRecord{}, err
	}
	record.Language = nullStringPtr(language)
	record.Country = nullStringPtr(country)
	record.EvidenceID = nullStringPtr(evidenceID)
	return record, nil
}

// ListReviewsByListingIDs returns review rows for the supplied listings newest
// first, tie-breaking by review id ascending (mirrors the TS repository order).
func (r *Products) ListReviewsByListingIDs(ctx context.Context, listingIDs []string) ([]ProductReviewRecord, error) {
	ids := uniqueAnalysisIDs(listingIDs)
	if len(ids) == 0 {
		return make([]ProductReviewRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, listing_id, rating, content, language, country,
		       created_at, collected_at, evidence_id
		  FROM reviews
		 WHERE listing_id IN (`+placeholders+`)
		 ORDER BY created_at DESC, id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list reviews by listings: %w", err)
	}
	defer rows.Close()
	out := make([]ProductReviewRecord, 0)
	for rows.Next() {
		record, err := scanProductReview(rows)
		if err != nil {
			return nil, fmt.Errorf("scan review: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list reviews by listings: %w", err)
	}
	return out, nil
}

// ProductReviewPageRecord is a review joined to its listing context.
type ProductReviewPageRecord struct {
	ProductReviewRecord
	Platform     string
	ListingTitle string
	ListingURL   string
}

// ListReviewsByProduct returns one page of reviews for a product, newest first.
func (r *Products) ListReviewsByProduct(ctx context.Context, productID string, limit, offset int) ([]ProductReviewPageRecord, int, error) {
	var total int
	if err := r.db.QueryRowContext(ctx, `
		SELECT COUNT(*)
		  FROM reviews r
		  JOIN platform_listings l ON l.id = r.listing_id
		 WHERE l.product_id = ?`, productID).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count product reviews: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT r.id, r.listing_id, r.rating, r.content, r.language, r.country,
		       r.created_at, r.collected_at, r.evidence_id,
		       l.platform_id, l.title, l.url
		  FROM reviews r
		  JOIN platform_listings l ON l.id = r.listing_id
		 WHERE l.product_id = ?
		 ORDER BY r.created_at DESC, r.id ASC
		 LIMIT ? OFFSET ?`, productID, limit, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("list product review page: %w", err)
	}
	defer rows.Close()
	out := make([]ProductReviewPageRecord, 0)
	for rows.Next() {
		var (
			record                      ProductReviewPageRecord
			language, country, evidence sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.ListingID, &record.Rating, &record.Content,
			&language, &country, &record.CreatedAt, &record.CollectedAt, &evidence,
			&record.Platform, &record.ListingTitle, &record.ListingURL,
		); err != nil {
			return nil, 0, fmt.Errorf("scan product review page: %w", err)
		}
		record.Language = nullStringPtr(language)
		record.Country = nullStringPtr(country)
		record.EvidenceID = nullStringPtr(evidence)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("list product review page: %w", err)
	}
	return out, total, nil
}

// ListReviewsByListing returns one page of reviews for a single listing. The
// result includes the listing context so the detail drawer can reuse the
// product review item shape.
func (r *Products) ListReviewsByListing(ctx context.Context, listingID string, limit, offset int) ([]ProductReviewPageRecord, int, error) {
	var total int
	if err := r.db.QueryRowContext(ctx, `
		SELECT COUNT(*)
		  FROM reviews r
		  JOIN platform_listings l ON l.id = r.listing_id
		 WHERE r.listing_id = ?`, listingID).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count listing reviews: %w", err)
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT r.id, r.listing_id, r.rating, r.content, r.language, r.country,
		       r.created_at, r.collected_at, r.evidence_id,
		       l.platform_id, l.title, l.url
		  FROM reviews r
		  JOIN platform_listings l ON l.id = r.listing_id
		 WHERE r.listing_id = ?
		 ORDER BY r.created_at DESC, r.id ASC
		 LIMIT ? OFFSET ?`, listingID, limit, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("list listing review page: %w", err)
	}
	defer rows.Close()
	out := make([]ProductReviewPageRecord, 0)
	for rows.Next() {
		var (
			record                      ProductReviewPageRecord
			language, country, evidence sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.ListingID, &record.Rating, &record.Content,
			&language, &country, &record.CreatedAt, &record.CollectedAt, &evidence,
			&record.Platform, &record.ListingTitle, &record.ListingURL,
		); err != nil {
			return nil, 0, fmt.Errorf("scan listing review page: %w", err)
		}
		record.Language = nullStringPtr(language)
		record.Country = nullStringPtr(country)
		record.EvidenceID = nullStringPtr(evidence)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("list listing review page: %w", err)
	}
	return out, total, nil
}

// ProductKeywordAnalysisLink carries link data plus the linked keyword term and
// market metadata needed to scope product analysis.
type ProductKeywordAnalysisLink struct {
	ProductID       string
	KeywordID       string
	Term            string
	KeywordExists   bool
	KeywordMarketID *string
	Origin          string
	Status          string
	SourceKind      string
	Confidence      *float64
}

// KeywordLinksForAnalysis returns all keyword links for a product, including
// ignored links, with their linked keyword metadata.
func (r *Products) KeywordLinksForAnalysis(ctx context.Context, productID string) ([]ProductKeywordAnalysisLink, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT pk.product_id, pk.keyword_id, k.id, k.term, k.market_id,
		       pk.origin, pk.status, pk.source_kind, pk.confidence
		  FROM product_keywords pk
		  LEFT JOIN keywords k ON k.id = pk.keyword_id
		 WHERE pk.product_id = ?
		 ORDER BY pk.created_at ASC, pk.keyword_id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list keyword links for analysis: %w", err)
	}
	defer rows.Close()
	out := make([]ProductKeywordAnalysisLink, 0)
	for rows.Next() {
		var (
			link       ProductKeywordAnalysisLink
			keywordID  sql.NullString
			term       sql.NullString
			marketID   sql.NullString
			sourceKind sql.NullString
			confidence sql.NullFloat64
		)
		if err := rows.Scan(
			&link.ProductID, &link.KeywordID, &keywordID, &term, &marketID,
			&link.Origin, &link.Status, &sourceKind, &confidence,
		); err != nil {
			return nil, fmt.Errorf("scan keyword analysis link: %w", err)
		}
		if keywordID.Valid {
			link.KeywordExists = true
			link.Term = term.String
			link.KeywordMarketID = nullStringPtr(marketID)
		}
		if sourceKind.Valid {
			link.SourceKind = sourceKind.String
		} else {
			link.SourceKind = "search_query"
		}
		if confidence.Valid {
			v := confidence.Float64
			link.Confidence = &v
		}
		out = append(out, link)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword links for analysis: %w", err)
	}
	return out, nil
}

// KeywordSuggestionRecord is a persisted keyword considered for suggestions.
type KeywordSuggestionRecord struct {
	ID       string
	Term     string
	MarketID *string
}

// ListKeywordsForSuggestions returns all persisted keywords ordered by id.
func (r *Products) ListKeywordsForSuggestions(ctx context.Context) ([]KeywordSuggestionRecord, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, term, market_id
		  FROM keywords
		 ORDER BY id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list keywords for suggestions: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordSuggestionRecord, 0)
	for rows.Next() {
		var (
			record   KeywordSuggestionRecord
			marketID sql.NullString
		)
		if err := rows.Scan(&record.ID, &record.Term, &marketID); err != nil {
			return nil, fmt.Errorf("scan keyword suggestion: %w", err)
		}
		record.MarketID = nullStringPtr(marketID)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keywords for suggestions: %w", err)
	}
	return out, nil
}

// ListingSuggestionRecord is a persisted listing title considered for
// competitor suggestions.
type ListingSuggestionRecord struct {
	ID    string
	Title string
}

// ListListingSuggestions returns persisted listing titles ordered by last seen
// desc, then id asc.
func (r *Products) ListListingSuggestions(ctx context.Context) ([]ListingSuggestionRecord, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, title
		  FROM platform_listings
		 ORDER BY last_seen_at DESC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list listing suggestions: %w", err)
	}
	defer rows.Close()
	out := make([]ListingSuggestionRecord, 0)
	for rows.Next() {
		var record ListingSuggestionRecord
		if err := rows.Scan(&record.ID, &record.Title); err != nil {
			return nil, fmt.Errorf("scan listing suggestion: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list listing suggestions: %w", err)
	}
	return out, nil
}

// ListingsByIDs returns persisted listings by id, using the same projection
// as ListingsByProduct.
func (r *Products) ListingsByIDs(ctx context.Context, ids []string) ([]ProductListingRecord, error) {
	unique := uniqueAnalysisIDs(ids)
	if len(unique) == 0 {
		return make([]ProductListingRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx, `
		SELECT l.id, l.product_id, l.platform_id, l.market_id, l.external_id, l.url, l.title,
		       l.description, l.price, l.currency, l.seller_id, l.category,
		       l.image_urls_json, l.attributes_json, l.first_seen_at, l.last_seen_at,
		       s.id, s.platform, s.name, s.shop_url, s.logo_url
		  FROM platform_listings l
		  LEFT JOIN sellers s ON s.id = l.seller_id
		 WHERE l.id IN (`+placeholders+`)
		 ORDER BY l.last_seen_at DESC, l.id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list listings by ids: %w", err)
	}
	defer rows.Close()
	out := make([]ProductListingRecord, 0, len(unique))
	for rows.Next() {
		var (
			l                                                        ProductListingRecord
			productIDv, marketID, desc, currency, sellerID, category sql.NullString
			price                                                    sql.NullFloat64
			imageJSON, attributesJSON                                sql.NullString
			sellerIDv, sellerPlatform, sellerName, shopURL, logoURL  sql.NullString
		)
		if err := rows.Scan(
			&l.ID, &productIDv, &l.Platform, &marketID, &l.ExternalID, &l.URL, &l.Title,
			&desc, &price, &currency, &sellerID, &category,
			&imageJSON, &attributesJSON, &l.FirstSeenAt, &l.LastSeenAt,
			&sellerIDv, &sellerPlatform, &sellerName, &shopURL, &logoURL,
		); err != nil {
			return nil, fmt.Errorf("scan listing by id: %w", err)
		}
		l.ProductID = nullStringPtr(productIDv)
		l.MarketID = nullStringPtr(marketID)
		l.Description = nullStringPtr(desc)
		if price.Valid {
			v := price.Float64
			l.Price = &v
		}
		l.Currency = nullStringPtr(currency)
		l.SellerID = nullStringPtr(sellerID)
		l.Category = nullStringPtr(category)
		l.ImageURLs = parseStringList(imageJSON.String)
		l.Attributes = parseJSONObject(attributesJSON.String)
		if sellerIDv.Valid {
			l.Seller = &ListingSellerRecord{
				ID:       sellerIDv.String,
				Platform: nullStringPtr(sellerPlatform),
				Name:     nullStringPtr(sellerName),
				ShopURL:  nullStringPtr(shopURL),
				LogoURL:  nullStringPtr(logoURL),
			}
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list listings by ids: %w", err)
	}
	return out, nil
}

// ReviewAspectMentionAnalysisRecord mirrors a persisted aspect mention.
type ReviewAspectMentionAnalysisRecord struct {
	ReviewID   string
	ListingID  string
	AspectID   string
	Sentiment  string
	Confidence float64
	Quote      string
	Method     string
}

// ListReviewAspectMentionsByListingIDs returns persisted aspect mentions for
// the supplied listings ordered by review id then aspect id.
func (r *Products) ListReviewAspectMentionsByListingIDs(ctx context.Context, listingIDs []string) ([]ReviewAspectMentionAnalysisRecord, error) {
	ids := uniqueAnalysisIDs(listingIDs)
	if len(ids) == 0 {
		return make([]ReviewAspectMentionAnalysisRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT review_id, listing_id, aspect_id, sentiment, confidence, quote, method
		  FROM review_aspect_mentions
		 WHERE listing_id IN (`+placeholders+`)
		 ORDER BY review_id ASC, aspect_id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list review aspect mentions: %w", err)
	}
	defer rows.Close()
	out := make([]ReviewAspectMentionAnalysisRecord, 0)
	for rows.Next() {
		var record ReviewAspectMentionAnalysisRecord
		if err := rows.Scan(
			&record.ReviewID, &record.ListingID, &record.AspectID,
			&record.Sentiment, &record.Confidence, &record.Quote, &record.Method,
		); err != nil {
			return nil, fmt.Errorf("scan review aspect mention: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list review aspect mentions: %w", err)
	}
	return out, nil
}

// ReviewAnalysisJobAnalysisRecord mirrors a persisted review analysis job.
type ReviewAnalysisJobAnalysisRecord struct {
	ListingID         string
	Status            string
	TotalReviews      int
	AnalyzedReviews   int
	PendingLlmReviews int
	LlmStatus         string
	UpdatedAt         string
}

// ListReviewAnalysisJobsByListingIDs returns review analysis job rows for the
// supplied listings.
func (r *Products) ListReviewAnalysisJobsByListingIDs(ctx context.Context, listingIDs []string) ([]ReviewAnalysisJobAnalysisRecord, error) {
	ids := uniqueAnalysisIDs(listingIDs)
	if len(ids) == 0 {
		return make([]ReviewAnalysisJobAnalysisRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT listing_id, status, total_reviews, analyzed_reviews,
		       pending_llm_reviews, llm_status, updated_at
		  FROM review_analysis_jobs
		 WHERE listing_id IN (`+placeholders+`)
		 ORDER BY listing_id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list review analysis jobs: %w", err)
	}
	defer rows.Close()
	out := make([]ReviewAnalysisJobAnalysisRecord, 0)
	for rows.Next() {
		var record ReviewAnalysisJobAnalysisRecord
		if err := rows.Scan(
			&record.ListingID, &record.Status, &record.TotalReviews,
			&record.AnalyzedReviews, &record.PendingLlmReviews,
			&record.LlmStatus, &record.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan review analysis job: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list review analysis jobs: %w", err)
	}
	return out, nil
}

// CollectionChunkAnalysisRecord is a raw collection chunk payload for backfill.
type CollectionChunkAnalysisRecord struct {
	ID         string
	TaskID     string
	PageIndex  int
	ChunkIndex int
	Payload    string
}

// ListCollectionChunksForTaskPrefix returns chunks whose task_id starts with
// "<taskID>::", mirroring the extension task id convention.
func (r *Products) ListCollectionChunksForTaskPrefix(ctx context.Context, taskID string) ([]CollectionChunkAnalysisRecord, error) {
	pattern := escapeAnalysisLike(taskID+"::") + "%"
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, task_id, page_index, chunk_index, payload
		  FROM collection_result_chunks
		 WHERE task_id LIKE ? ESCAPE '\'
		 ORDER BY page_index ASC, chunk_index ASC`, pattern)
	if err != nil {
		return nil, fmt.Errorf("list collection chunks for task %q: %w", taskID, err)
	}
	defer rows.Close()
	out := make([]CollectionChunkAnalysisRecord, 0)
	for rows.Next() {
		var record CollectionChunkAnalysisRecord
		if err := rows.Scan(&record.ID, &record.TaskID, &record.PageIndex, &record.ChunkIndex, &record.Payload); err != nil {
			return nil, fmt.Errorf("scan collection chunk: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list collection chunks for task %q: %w", taskID, err)
	}
	return out, nil
}

func escapeAnalysisLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}

// BackfillListingRecord is the listing projection used by keyword backfill.
type BackfillListingRecord struct {
	ID         string
	PlatformID string
	ExternalID string
	Title      string
	ProductID  *string
}

// FindListingByPlatformExternal looks up a listing by platform id and external
// id; a missing listing returns nil, nil.
func (r *Products) FindListingByPlatformExternal(ctx context.Context, platformID, externalID string) (*BackfillListingRecord, error) {
	var (
		record    BackfillListingRecord
		productID sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, platform_id, external_id, title, product_id
		  FROM platform_listings
		 WHERE platform_id = ? AND external_id = ?
		 LIMIT 1`, platformID, externalID).Scan(
		&record.ID, &record.PlatformID, &record.ExternalID, &record.Title, &productID,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("find listing %q/%q: %w", platformID, externalID, err)
	}
	record.ProductID = nullStringPtr(productID)
	return &record, nil
}

// FindKeywordByTerm returns the keyword for (term, marketId) without creating it.
func (r *Products) FindKeywordByTerm(ctx context.Context, term, marketID string) (*KeywordRecord, error) {
	normalized := NormalizeKeywordTerm(term)
	if normalized == "" {
		return nil, nil
	}
	market := strings.TrimSpace(marketID)
	var (
		record    KeywordRecord
		marketIDv sql.NullString
		err       error
	)
	if market == "" {
		err = r.db.QueryRowContext(ctx,
			`SELECT id, term, normalized_term, market_id
			   FROM keywords
			  WHERE normalized_term = ? AND market_id IS NULL
			  ORDER BY id ASC LIMIT 1`, normalized).Scan(
			&record.ID, &record.Term, &record.NormalizedTerm, &marketIDv)
	} else {
		err = r.db.QueryRowContext(ctx,
			`SELECT id, term, normalized_term, market_id
			   FROM keywords
			  WHERE normalized_term = ? AND market_id = ?
			  ORDER BY id ASC LIMIT 1`, normalized, market).Scan(
			&record.ID, &record.Term, &record.NormalizedTerm, &marketIDv)
	}
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("find keyword %q: %w", term, err)
	}
	record.MarketID = nullStringPtr(marketIDv)
	return &record, nil
}

// KeywordLinkStatuses returns the current link status per keyword id for a
// product (including ignored links).
func (r *Products) KeywordLinkStatuses(ctx context.Context, productID string) (map[string]string, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT keyword_id, status FROM product_keywords WHERE product_id = ?`, productID)
	if err != nil {
		return nil, fmt.Errorf("list keyword link statuses: %w", err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var keywordID, status string
		if err := rows.Scan(&keywordID, &status); err != nil {
			return nil, fmt.Errorf("scan keyword link status: %w", err)
		}
		out[keywordID] = status
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword link statuses: %w", err)
	}
	return out, nil
}

// PromotedProductID returns the live product previously promoted from an opportunity.
func (r *Products) PromotedProductID(ctx context.Context, opportunityID string) (*string, error) {
	var productID string
	err := r.db.QueryRowContext(ctx, `
		SELECT po.product_id
		  FROM product_opportunities po
		  JOIN products p ON p.id = po.product_id
		 WHERE po.opportunity_id = ?
		   AND po.origin = 'promoted'
		   AND p.status <> 'archived'
		 ORDER BY po.created_at ASC, po.product_id ASC
		 LIMIT 1`, opportunityID).Scan(&productID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("find promoted product for opportunity %q: %w", opportunityID, err)
	}
	return &productID, nil
}

// PromoteOpportunity creates a confirmed product, links it to the opportunity
// as promoted and inherits niche keyword/listing links in one transaction.
func (r *Products) PromoteOpportunity(ctx context.Context, p Product, opportunityID string, nicheID *string, now string) error {
	if p.ProductType == "" {
		p.ProductType = "unknown"
	}
	if p.AttributesJSON == "" {
		p.AttributesJSON = "{}"
	}
	if p.Status == "" {
		p.Status = "confirmed"
	}
	if p.Decision == "" {
		p.Decision = "undecided"
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("promote opportunity: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO products (
			id, canonical_name, description, category_id, product_type,
			attributes_json, status, decision, merged_into_id, notes,
			created_at, updated_at
		) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
		p.ID, p.CanonicalName, nullStringValue(p.Description), p.ProductType,
		p.AttributesJSON, p.Status, p.Decision, p.CreatedAt, p.UpdatedAt,
	); err != nil {
		return fmt.Errorf("promote opportunity: create product: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
		VALUES (?, ?, 'promoted', ?)`, p.ID, opportunityID, now); err != nil {
		return fmt.Errorf("promote opportunity: link opportunity: %w", err)
	}
	if nicheID != nil && strings.TrimSpace(*nicheID) != "" {
		id := strings.TrimSpace(*nicheID)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_keywords (
				product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at
			)
			SELECT ?, nk.keyword_id, 'inherited', 'confirmed', 'search_query', NULL, ?, ?
			  FROM niche_keywords nk
			  JOIN keywords k ON k.id = nk.keyword_id
			 WHERE nk.niche_id = ?
			ON CONFLICT(product_id, keyword_id) DO NOTHING`, p.ID, now, now, id); err != nil {
			return fmt.Errorf("promote opportunity: inherit keywords: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_competitors (
				product_id, listing_id, origin, status, confidence, created_at, confirmed_at
			)
			SELECT ?, nl.listing_id, 'inherited', 'confirmed', NULL, ?, ?
			  FROM niche_listings nl
			  JOIN platform_listings l ON l.id = nl.listing_id
			 WHERE nl.niche_id = ?
			   AND (l.product_id IS NULL OR l.product_id <> ?)
			ON CONFLICT(product_id, listing_id) DO NOTHING`, p.ID, now, now, id, p.ID); err != nil {
			return fmt.Errorf("promote opportunity: inherit listings: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("promote opportunity: commit: %w", err)
	}
	return nil
}

func uniqueAnalysisIDs(values []string) []string {
	seen := map[string]struct{}{}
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
