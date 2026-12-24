package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// ListingSellerRecord is the joined seller summary for a listing.
type ListingSellerRecord struct {
	ID         string
	PlatformID *string
	Name       *string
	ShopURL    *string
	LogoURL    *string
}

// ProductListingRecord is a persisted platform listing joined to its seller.
type ProductListingRecord struct {
	ID          string
	ProductID   *string
	PlatformID  string
	MarketID    *string
	ExternalID  string
	URL         string
	Title       string
	Description *string
	Price       *float64
	Currency    *string
	SellerID    *string
	Seller      *ListingSellerRecord
	Category    *string
	ImageURLs   []string
	Attributes  map[string]any
	FirstSeenAt string
	LastSeenAt  string
}

// ProductKeywordLinkRecord is a keyword link joined with its keyword term.
type ProductKeywordLinkRecord struct {
	ProductID  string
	KeywordID  string
	Term       string
	Origin     string
	Status     string
	SourceKind string
	Confidence *float64
}

// ProductCompetitorLinkRecord is a competitor link joined with its listing.
type ProductCompetitorLinkRecord struct {
	ProductID  string
	ListingID  string
	Title      string
	PlatformID string
	URL        string
	Origin     string
	Status     string
	Confidence *float64
}

// ProductOpportunityLinkRecord is an opportunity link joined with opportunity fields.
type ProductOpportunityLinkRecord struct {
	ProductID     string
	OpportunityID string
	Name          string
	Score         *float64
	Status        string
	Origin        string
}

// ProductMatchRecord mirrors the product_matches table row.
type ProductMatchRecord struct {
	ID              string
	SourceListingID string
	TargetListingID string
	MatchType       string
	Confidence      float64
	MatchingMethod  string
	ReviewedAt      *string
}

// ProductMatchWithProducts adds the products owning each matched listing.
type ProductMatchWithProducts struct {
	ProductMatchRecord
	SourceProductID *string
	TargetProductID *string
}

// ProductEvidenceRecord mirrors the evidence table row.
type ProductEvidenceRecord struct {
	ID               string
	SourceType       string
	SourceID         *string
	SourceURL        *string
	ObservedAt       *string
	CollectedAt      string
	FieldPath        *string
	RawValue         *string
	NormalizedValue  *string
	Methodology      *string
	Confidence       *float64
	Metadata         map[string]any
	Platform         *string
	ExecutionID      *string
	BatchID          *string
	RawRecordID      *string
	CollectorVersion *string
	SchemaVersion    *string
	EvidenceKey      string
	CreatedAt        string
}

func parseStringList(raw string) []string {
	out := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return make([]string, 0)
	}
	return out
}

func parseJSONObject(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

// ListingsByProduct returns a product's dedicated listings, newest seen first.
func (r *Products) ListingsByProduct(ctx context.Context, productID string) ([]ProductListingRecord, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT l.id, l.product_id, l.platform_id, l.market_id, l.external_id, l.url, l.title,
		       l.description, l.price, l.currency, l.seller_id, l.category,
		       l.image_urls_json, l.attributes_json, l.first_seen_at, l.last_seen_at,
		       s.id, s.platform_id, s.name, s.shop_url, s.logo_url
		  FROM product_listings l
		  LEFT JOIN sellers s ON s.id = l.seller_id
		 WHERE l.product_id = ?
		 ORDER BY l.last_seen_at DESC, l.id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list listings for product %q: %w", productID, err)
	}
	defer rows.Close()
	out := make([]ProductListingRecord, 0)
	for rows.Next() {
		var (
			l                                                        ProductListingRecord
			productIDv, marketID, desc, currency, sellerID, category sql.NullString
			price                                                    sql.NullFloat64
			imageJSON, attributesJSON                                sql.NullString
			sellerIDv, sellerPlatform, sellerName, shopURL, logoURL  sql.NullString
		)
		if err := rows.Scan(
			&l.ID, &productIDv, &l.PlatformID, &marketID, &l.ExternalID, &l.URL, &l.Title,
			&desc, &price, &currency, &sellerID, &category,
			&imageJSON, &attributesJSON, &l.FirstSeenAt, &l.LastSeenAt,
			&sellerIDv, &sellerPlatform, &sellerName, &shopURL, &logoURL,
		); err != nil {
			return nil, fmt.Errorf("scan product listing: %w", err)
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
				ID:         sellerIDv.String,
				PlatformID: nullStringPtr(sellerPlatform),
				Name:       nullStringPtr(sellerName),
				ShopURL:    nullStringPtr(shopURL),
				LogoURL:    nullStringPtr(logoURL),
			}
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list listings for product %q: %w", productID, err)
	}
	return out, nil
}

// KeywordLinks returns non-ignored keyword links for a product, skipping and
// warning about links whose target keyword row vanished.
func (r *Products) KeywordLinks(ctx context.Context, productID string) ([]ProductKeywordLinkRecord, []string, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT pk.product_id, pk.keyword_id, k.term, pk.origin, pk.status, pk.source_kind, pk.confidence
		  FROM product_keywords pk
		  LEFT JOIN keywords k ON k.id = pk.keyword_id
		 WHERE pk.product_id = ?
		 ORDER BY pk.created_at ASC, pk.keyword_id ASC`, productID)
	if err != nil {
		return nil, nil, fmt.Errorf("list keyword links for product %q: %w", productID, err)
	}
	defer rows.Close()
	links := make([]ProductKeywordLinkRecord, 0)
	warnings := make([]string, 0)
	for rows.Next() {
		var (
			l          ProductKeywordLinkRecord
			term       sql.NullString
			sourceKind sql.NullString
			confidence sql.NullFloat64
		)
		if err := rows.Scan(&l.ProductID, &l.KeywordID, &term, &l.Origin, &l.Status, &sourceKind, &confidence); err != nil {
			return nil, nil, fmt.Errorf("scan keyword link: %w", err)
		}
		if l.Status == "ignored" {
			continue
		}
		if !term.Valid {
			warnings = append(warnings, fmt.Sprintf("keyword %s is missing; the link was skipped", l.KeywordID))
			continue
		}
		l.Term = term.String
		if sourceKind.Valid && sourceKind.String != "" {
			l.SourceKind = sourceKind.String
		} else {
			l.SourceKind = "search_query"
		}
		if confidence.Valid {
			v := confidence.Float64
			l.Confidence = &v
		}
		links = append(links, l)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("list keyword links for product %q: %w", productID, err)
	}
	return links, warnings, nil
}

// CompetitorLinks returns competitor links joined to listing display fields.
func (r *Products) CompetitorLinks(ctx context.Context, productID string) ([]ProductCompetitorLinkRecord, []string, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT pc.product_id, pc.listing_id, l.title, l.platform_id, l.url,
		       pc.origin, pc.status, pc.confidence
		  FROM product_competitors pc
		  LEFT JOIN product_listings l ON l.id = pc.listing_id
		 WHERE pc.product_id = ?
		 ORDER BY pc.created_at ASC, pc.listing_id ASC`, productID)
	if err != nil {
		return nil, nil, fmt.Errorf("list competitor links for product %q: %w", productID, err)
	}
	defer rows.Close()
	links := make([]ProductCompetitorLinkRecord, 0)
	warnings := make([]string, 0)
	for rows.Next() {
		var (
			l               ProductCompetitorLinkRecord
			title, platform sql.NullString
			url             sql.NullString
			confidence      sql.NullFloat64
		)
		if err := rows.Scan(&l.ProductID, &l.ListingID, &title, &platform, &url,
			&l.Origin, &l.Status, &confidence); err != nil {
			return nil, nil, fmt.Errorf("scan competitor link: %w", err)
		}
		if !title.Valid || !platform.Valid || !url.Valid {
			warnings = append(warnings, fmt.Sprintf("competitor listing %s is missing; the link was skipped", l.ListingID))
			continue
		}
		l.Title = title.String
		l.PlatformID = platform.String
		l.URL = url.String
		if confidence.Valid {
			v := confidence.Float64
			l.Confidence = &v
		}
		links = append(links, l)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("list competitor links for product %q: %w", productID, err)
	}
	return links, warnings, nil
}

// OpportunityLinks returns opportunity links joined to opportunity display fields.
func (r *Products) OpportunityLinks(ctx context.Context, productID string) ([]ProductOpportunityLinkRecord, []string, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT po.product_id, po.opportunity_id, o.name, o.score, o.status, po.origin
		  FROM product_opportunities po
		  LEFT JOIN opportunities o ON o.id = po.opportunity_id
		 WHERE po.product_id = ?
		 ORDER BY po.created_at ASC, po.opportunity_id ASC`, productID)
	if err != nil {
		return nil, nil, fmt.Errorf("list opportunity links for product %q: %w", productID, err)
	}
	defer rows.Close()
	links := make([]ProductOpportunityLinkRecord, 0)
	warnings := make([]string, 0)
	for rows.Next() {
		var (
			l      ProductOpportunityLinkRecord
			name   sql.NullString
			status sql.NullString
			score  sql.NullFloat64
		)
		if err := rows.Scan(&l.ProductID, &l.OpportunityID, &name, &score, &status, &l.Origin); err != nil {
			return nil, nil, fmt.Errorf("scan opportunity link: %w", err)
		}
		if !name.Valid || !status.Valid {
			warnings = append(warnings, fmt.Sprintf("opportunity %s is missing; the link was skipped", l.OpportunityID))
			continue
		}
		l.Name = name.String
		l.Status = status.String
		if score.Valid {
			v := score.Float64
			l.Score = &v
		}
		links = append(links, l)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("list opportunity links for product %q: %w", productID, err)
	}
	return links, warnings, nil
}

// PendingMatchesForProduct returns pending match proposals touching a listing
// of the product.
func (r *Products) PendingMatchesForProduct(ctx context.Context, productID string) ([]ProductMatchRecord, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT DISTINCT m.id, m.source_listing_id, m.target_listing_id, m.match_type,
		       m.confidence, m.matching_method, m.reviewed_at
		  FROM product_matches m
		  JOIN product_listings l
		    ON l.id = m.source_listing_id OR l.id = m.target_listing_id
		 WHERE l.product_id = ? AND m.reviewed_at IS NULL
		 ORDER BY m.id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list pending matches for product %q: %w", productID, err)
	}
	defer rows.Close()
	out := make([]ProductMatchRecord, 0)
	for rows.Next() {
		var (
			m          ProductMatchRecord
			reviewedAt sql.NullString
		)
		if err := rows.Scan(&m.ID, &m.SourceListingID, &m.TargetListingID, &m.MatchType,
			&m.Confidence, &m.MatchingMethod, &reviewedAt); err != nil {
			return nil, fmt.Errorf("scan product match: %w", err)
		}
		m.ReviewedAt = nullStringPtr(reviewedAt)
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list pending matches for product %q: %w", productID, err)
	}
	return out, nil
}

// EvidenceIDsForProduct collects evidence ids referenced by the product's
// listing observations, reviews and social post links.
func (r *Products) EvidenceIDsForProduct(ctx context.Context, productID string) ([]string, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT evidence_id FROM (
		  SELECT ple.evidence_id AS evidence_id
		    FROM product_listings l
		    JOIN product_listing_evidence ple ON ple.product_listing_id = l.id
		   WHERE l.product_id = ?
		  UNION
		  SELECT poe.evidence_id AS evidence_id
		    FROM product_listings l
		    JOIN product_listing_observations o ON o.listing_id = l.id
		    JOIN product_listing_observation_evidence poe ON poe.observation_id = o.id
		   WHERE l.product_id = ?
		  UNION
		  SELECT re.evidence_id AS evidence_id
		    FROM product_listings l
		    JOIN reviews r ON r.listing_id = l.id
		    JOIN review_evidence re ON re.review_id = r.id
		   WHERE l.product_id = ?
		  UNION
		  SELECT sple.evidence_id AS evidence_id
		    FROM product_listings l
		    JOIN social_post_listings spl ON spl.listing_id = l.id
		    JOIN social_post_listing_evidence sple
		      ON sple.post_id = spl.post_id AND sple.listing_id = spl.listing_id
		   WHERE l.product_id = ?
		)
		ORDER BY evidence_id ASC`, productID, productID, productID, productID)
	if err != nil {
		return nil, fmt.Errorf("list evidence ids for product %q: %w", productID, err)
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan evidence id: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list evidence ids for product %q: %w", productID, err)
	}
	return ids, nil
}

// EvidenceByIDs loads evidence rows by id.
func (r *Products) EvidenceByIDs(ctx context.Context, ids []string) ([]ProductEvidenceRecord, error) {
	if len(ids) == 0 {
		return make([]ProductEvidenceRecord, 0), nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args[i] = id
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, source_type, source_id, source_url, observed_at, collected_at,
		       field_path, raw_value, normalized_value, methodology, confidence, metadata_json,
		       platform, execution_id, batch_id, raw_record_id, collector_version, schema_version,
		       evidence_key, created_at
		  FROM evidence
		 WHERE id IN (`+strings.Join(placeholders, ", ")+`)`, args...)
	if err != nil {
		return nil, fmt.Errorf("load evidence: %w", err)
	}
	defer rows.Close()
	out := make([]ProductEvidenceRecord, 0, len(ids))
	for rows.Next() {
		var (
			e                                    ProductEvidenceRecord
			sourceID, sourceURL, observedAt      sql.NullString
			fieldPath, rawValue, normalizedValue sql.NullString
			methodology                          sql.NullString
			confidence                           sql.NullFloat64
			metadataJSON                         sql.NullString
			platform, executionID, batchID       sql.NullString
			rawRecordID, collectorVersion        sql.NullString
			schemaVersion                        sql.NullString
		)
		if err := rows.Scan(&e.ID, &e.SourceType, &sourceID, &sourceURL, &observedAt, &e.CollectedAt,
			&fieldPath, &rawValue, &normalizedValue, &methodology, &confidence, &metadataJSON,
			&platform, &executionID, &batchID, &rawRecordID, &collectorVersion, &schemaVersion,
			&e.EvidenceKey, &e.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan evidence: %w", err)
		}
		e.SourceID = nullStringPtr(sourceID)
		e.SourceURL = nullStringPtr(sourceURL)
		e.ObservedAt = nullStringPtr(observedAt)
		e.FieldPath = nullStringPtr(fieldPath)
		e.RawValue = nullStringPtr(rawValue)
		e.NormalizedValue = nullStringPtr(normalizedValue)
		e.Methodology = nullStringPtr(methodology)
		if confidence.Valid {
			v := confidence.Float64
			e.Confidence = &v
		}
		e.Metadata = parseJSONObject(metadataJSON.String)
		e.Platform = nullStringPtr(platform)
		e.ExecutionID = nullStringPtr(executionID)
		e.BatchID = nullStringPtr(batchID)
		e.RawRecordID = nullStringPtr(rawRecordID)
		e.CollectorVersion = nullStringPtr(collectorVersion)
		e.SchemaVersion = nullStringPtr(schemaVersion)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load evidence: %w", err)
	}
	return out, nil
}

func scanMatchWithProducts(row rowScanner) (ProductMatchWithProducts, error) {
	var (
		m                         ProductMatchWithProducts
		reviewedAt                sql.NullString
		sourceProduct, targetProd sql.NullString
	)
	if err := row.Scan(&m.ID, &m.SourceListingID, &m.TargetListingID, &m.MatchType,
		&m.Confidence, &m.MatchingMethod, &reviewedAt, &sourceProduct, &targetProd); err != nil {
		return ProductMatchWithProducts{}, err
	}
	m.ReviewedAt = nullStringPtr(reviewedAt)
	m.SourceProductID = nullStringPtr(sourceProduct)
	m.TargetProductID = nullStringPtr(targetProd)
	return m, nil
}

// ListPendingMatchPairs returns pending matches with the products owning both
// matched listings.
func (r *Products) ListPendingMatchPairs(ctx context.Context, limit int) ([]ProductMatchWithProducts, error) {
	if limit <= 0 {
		limit = 1000
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT m.id, m.source_listing_id, m.target_listing_id, m.match_type,
		       m.confidence, m.matching_method, m.reviewed_at,
		       sl.product_id, tl.product_id
		  FROM product_matches m
		  JOIN product_listings sl ON sl.id = m.source_listing_id
		  JOIN product_listings tl ON tl.id = m.target_listing_id
		 WHERE m.reviewed_at IS NULL
		 ORDER BY m.created_at ASC, m.id ASC
		 LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list pending matches: %w", err)
	}
	defer rows.Close()
	out := make([]ProductMatchWithProducts, 0)
	for rows.Next() {
		m, err := scanMatchWithProducts(rows)
		if err != nil {
			return nil, fmt.Errorf("scan pending match: %w", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list pending matches: %w", err)
	}
	return out, nil
}

// GetMatchWithProducts loads one match with the products owning its listings.
func (r *Products) GetMatchWithProducts(ctx context.Context, id string) (*ProductMatchWithProducts, error) {
	row := r.db.QueryRowContext(ctx, `
		SELECT m.id, m.source_listing_id, m.target_listing_id, m.match_type,
		       m.confidence, m.matching_method, m.reviewed_at,
		       sl.product_id, tl.product_id
		  FROM product_matches m
		  LEFT JOIN product_listings sl ON sl.id = m.source_listing_id
		  LEFT JOIN product_listings tl ON tl.id = m.target_listing_id
		 WHERE m.id = ?`, id)
	m, err := scanMatchWithProducts(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get product match %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get product match %q: %w", id, err)
	}
	return &m, nil
}

// MarkMatchReviewed stamps a match as reviewed and reports whether it existed.
func (r *Products) MarkMatchReviewed(ctx context.Context, id, reviewedAt string) (bool, error) {
	res, err := r.db.ExecContext(ctx,
		`UPDATE product_matches SET reviewed_at = ? WHERE id = ?`, reviewedAt, id)
	if err != nil {
		return false, fmt.Errorf("mark match %q reviewed: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("mark match %q reviewed: %w", id, err)
	}
	return n > 0, nil
}
