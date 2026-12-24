package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// StringPatch distinguishes an omitted field from an explicit null value.
type StringPatch struct {
	Set   bool
	Value *string
}

// ProductPatch carries the fields accepted by a product update. Nil pointers
// mean the field was omitted; StringPatch tracks nullable columns.
type ProductPatch struct {
	CanonicalName *string
	Description   StringPatch
	Notes         StringPatch
	Status        *string
	Decision      *string
	MergedIntoID  StringPatch
}

// ProductListQuery mirrors the products.list filters.
type ProductListQuery struct {
	Query           string
	PlatformID      string
	KeywordID       string
	Status          string
	Decision        string
	IncludeArchived bool
	Sort            string
	Limit           int
	Offset          int
}

// ProductPriceRange is one currency's listing price span.
type ProductPriceRange struct {
	Currency string  `json:"currency"`
	Min      float64 `json:"min"`
	Max      float64 `json:"max"`
	Count    int     `json:"count"`
}

// ProductKeywordRef is a keyword chip projected onto a list row.
type ProductKeywordRef struct {
	KeywordID string `json:"keywordId"`
	Term      string `json:"term"`
	Status    string `json:"status"`
}

// ProductListRow is the persisted read model behind ProductSummary.
type ProductListRow struct {
	ID               string
	CanonicalName    string
	Status           string
	Decision         string
	Platforms        []string
	ListingCount     int
	PriceRanges      []ProductPriceRange
	ThumbnailURL     *string
	Keywords         []ProductKeywordRef
	ReviewCount      *int
	ReviewCoverage   float64
	AverageRating    *float64
	RatingCoverage   float64
	OpportunityScore *float64
	ProfitMargin     *float64
	FirstSeenAt      *string
	LastSeenAt       *string
}

// ProductListResult is one page of product list rows.
type ProductListResult struct {
	Items []ProductListRow
	Total int
}

// ProductKeywordFacet is a keyword facet for the product list filter.
type ProductKeywordFacet struct {
	KeywordID    string `json:"keywordId"`
	Term         string `json:"term"`
	ProductCount int    `json:"productCount"`
}

const productListWhere = `
WHERE (? = 1 OR p.status <> 'archived')
  AND (? IS NULL OR p.canonical_name LIKE '%' || ? || '%' OR EXISTS (
    SELECT 1 FROM product_listings l WHERE l.product_id = p.id AND l.title LIKE '%' || ? || '%'
  ))
  AND (? IS NULL OR p.status = ?)
  AND (? IS NULL OR p.decision = ?)
  AND (? IS NULL OR EXISTS (
    SELECT 1 FROM product_listings l WHERE l.product_id = p.id AND l.platform_id = ?
  ))
  AND (? IS NULL OR EXISTS (
    SELECT 1 FROM product_keywords pk
     WHERE pk.product_id = p.id AND pk.keyword_id = ? AND pk.status <> 'ignored'
  ))`

const productListSelect = `
SELECT
  p.id,
  p.canonical_name,
  p.status,
  p.decision,
  (SELECT GROUP_CONCAT(DISTINCT l.platform_id) FROM product_listings l WHERE l.product_id = p.id) AS platforms,
  (SELECT COUNT(*) FROM product_listings l WHERE l.product_id = p.id) AS listing_count,
  (SELECT json_group_array(json_object('currency', currency, 'min', min_price, 'max', max_price, 'count', count))
     FROM (
       SELECT currency, MIN(price) AS min_price, MAX(price) AS max_price, COUNT(*) AS count
       FROM product_listings
       WHERE product_id = p.id AND price IS NOT NULL AND currency IS NOT NULL
       GROUP BY currency
     )) AS price_ranges_json,
  (SELECT json_extract(l.image_urls_json, '$[0]')
     FROM product_listings l
     WHERE l.product_id = p.id
       AND json_array_length(l.image_urls_json) > 0
       AND coalesce(json_extract(l.image_urls_json, '$[0]'), '') <> ''
     ORDER BY l.last_seen_at DESC, l.id ASC
     LIMIT 1) AS thumbnail_url,
  (SELECT json_group_array(json_object('keywordId', keyword_id, 'term', term, 'status', status))
     FROM (
       SELECT pk.keyword_id AS keyword_id, k.term AS term, pk.status AS status
       FROM product_keywords pk
       JOIN keywords k ON k.id = pk.keyword_id
       WHERE pk.product_id = p.id AND pk.status <> 'ignored'
       ORDER BY CASE pk.status WHEN 'confirmed' THEN 0 ELSE 1 END, k.term ASC
       LIMIT 6
     )) AS keywords_json,
  (SELECT SUM(o.review_count)
     FROM product_listings l
     JOIN product_listing_observations o ON o.id = (
       SELECT o2.id FROM product_listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.review_count IS NOT NULL) AS review_count,
  (SELECT COUNT(DISTINCT l.id)
     FROM product_listings l
     JOIN product_listing_observations o ON o.id = (
       SELECT o2.id FROM product_listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.review_count IS NOT NULL) AS reviews_covered,
  (SELECT SUM(o.rating * COALESCE(NULLIF(o.review_count, 0), 1))
       / SUM(COALESCE(NULLIF(o.review_count, 0), 1))
     FROM product_listings l
     JOIN product_listing_observations o ON o.id = (
       SELECT o2.id FROM product_listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.rating BETWEEN 1 AND 5) AS average_rating,
  (SELECT COUNT(DISTINCT l.id)
     FROM product_listings l
     JOIN product_listing_observations o ON o.id = (
       SELECT o2.id FROM product_listing_observations o2
       WHERE o2.listing_id = l.id
       ORDER BY o2.observed_at DESC, o2.id DESC
       LIMIT 1
     )
     WHERE l.product_id = p.id AND o.rating BETWEEN 1 AND 5) AS ratings_covered,
  (SELECT MAX(op.score)
     FROM product_opportunities po
     JOIN opportunities op ON op.id = po.opportunity_id
     WHERE po.product_id = p.id) AS opportunity_score,
  (SELECT json_extract(ps.result_json, '$.netMargin')
     FROM profit_scenarios ps
     WHERE ps.product_id = p.id
     ORDER BY ps.created_at DESC, ps.id DESC
     LIMIT 1) AS profit_margin,
  (SELECT MIN(l.first_seen_at) FROM product_listings l WHERE l.product_id = p.id) AS first_seen_at,
  (SELECT MAX(l.last_seen_at) FROM product_listings l WHERE l.product_id = p.id) AS last_seen_at
FROM products p`

const productListSQL = productListSelect + productListWhere + `
ORDER BY
  CASE WHEN ? = 'name' THEN p.canonical_name END ASC,
  CASE WHEN ? = 'lastSeen' THEN last_seen_at END DESC,
  CASE WHEN ? = 'reviewCount' THEN review_count END DESC,
  CASE WHEN ? = 'opportunityScore' THEN opportunity_score END DESC,
  CASE WHEN ? = 'profitMargin' THEN profit_margin END DESC,
  p.updated_at DESC,
  p.id ASC
LIMIT ? OFFSET ?`

const productCountSQL = `SELECT COUNT(*) AS total FROM products p ` + productListWhere

func productWhereParams(q ProductListQuery) []any {
	text := strings.TrimSpace(q.Query)
	var textArg any
	if text != "" {
		textArg = text
	}
	var statusArg, decisionArg, platformArg, keywordArg any
	if q.Status != "" {
		statusArg = q.Status
	}
	if q.Decision != "" {
		decisionArg = q.Decision
	}
	if q.PlatformID != "" {
		platformArg = q.PlatformID
	}
	if q.KeywordID != "" {
		keywordArg = q.KeywordID
	}
	includeArchived := 0
	if q.IncludeArchived {
		includeArchived = 1
	}
	return []any{
		includeArchived,
		textArg, textArg, textArg,
		statusArg, statusArg,
		decisionArg, decisionArg,
		platformArg, platformArg,
		keywordArg, keywordArg,
	}
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanProductListRow(row rowScanner) (ProductListRow, error) {
	var (
		out             ProductListRow
		platforms       sql.NullString
		priceRangesJSON sql.NullString
		thumbnailURL    sql.NullString
		keywordsJSON    sql.NullString
		reviewCount     sql.NullInt64
		reviewsCovered  int64
		averageRating   sql.NullFloat64
		ratingsCovered  int64
		opportunity     sql.NullFloat64
		profitMargin    sql.NullFloat64
		firstSeenAt     sql.NullString
		lastSeenAt      sql.NullString
	)
	if err := row.Scan(
		&out.ID, &out.CanonicalName, &out.Status, &out.Decision,
		&platforms, &out.ListingCount, &priceRangesJSON, &thumbnailURL, &keywordsJSON,
		&reviewCount, &reviewsCovered, &averageRating, &ratingsCovered,
		&opportunity, &profitMargin, &firstSeenAt, &lastSeenAt,
	); err != nil {
		return ProductListRow{}, err
	}
	out.Platforms = make([]string, 0)
	if platforms.Valid && platforms.String != "" {
		parts := strings.Split(platforms.String, ",")
		out.Platforms = append(out.Platforms, parts...)
		sortStrings(out.Platforms)
	}
	out.PriceRanges = make([]ProductPriceRange, 0)
	if priceRangesJSON.Valid && priceRangesJSON.String != "" {
		_ = json.Unmarshal([]byte(priceRangesJSON.String), &out.PriceRanges)
		if out.PriceRanges == nil {
			out.PriceRanges = make([]ProductPriceRange, 0)
		}
	}
	if thumbnailURL.Valid && thumbnailURL.String != "" {
		s := thumbnailURL.String
		out.ThumbnailURL = &s
	}
	out.Keywords = make([]ProductKeywordRef, 0)
	if keywordsJSON.Valid && keywordsJSON.String != "" {
		_ = json.Unmarshal([]byte(keywordsJSON.String), &out.Keywords)
		if out.Keywords == nil {
			out.Keywords = make([]ProductKeywordRef, 0)
		}
	}
	if reviewCount.Valid {
		v := int(reviewCount.Int64)
		out.ReviewCount = &v
	}
	if out.ListingCount == 0 {
		out.ReviewCoverage = 0
		out.RatingCoverage = 0
	} else {
		out.ReviewCoverage = float64(reviewsCovered) / float64(out.ListingCount)
		out.RatingCoverage = float64(ratingsCovered) / float64(out.ListingCount)
	}
	if averageRating.Valid {
		v := averageRating.Float64
		out.AverageRating = &v
	}
	if opportunity.Valid {
		v := opportunity.Float64
		out.OpportunityScore = &v
	}
	if profitMargin.Valid {
		v := profitMargin.Float64
		out.ProfitMargin = &v
	}
	if firstSeenAt.Valid && firstSeenAt.String != "" {
		s := firstSeenAt.String
		out.FirstSeenAt = &s
	}
	if lastSeenAt.Valid && lastSeenAt.String != "" {
		s := lastSeenAt.String
		out.LastSeenAt = &s
	}
	return out, nil
}

func sortStrings(values []string) {
	for i := 1; i < len(values); i++ {
		for j := i; j > 0 && values[j] < values[j-1]; j-- {
			values[j], values[j-1] = values[j-1], values[j]
		}
	}
}

// ListFiltered returns the product list read model with filters, sorting and
// pagination applied in one bounded query.
func (r *Products) ListFiltered(ctx context.Context, query ProductListQuery) (ProductListResult, error) {
	if query.Limit <= 0 {
		query.Limit = 50
	}
	if query.Offset < 0 {
		query.Offset = 0
	}
	params := productWhereParams(query)
	args := append([]any{}, params...)
	args = append(args,
		query.Sort, query.Sort, query.Sort, query.Sort, query.Sort,
		query.Limit, query.Offset,
	)
	rows, err := r.db.QueryContext(ctx, productListSQL, args...)
	if err != nil {
		return ProductListResult{}, fmt.Errorf("list products: %w", err)
	}
	defer rows.Close()
	items := make([]ProductListRow, 0)
	for rows.Next() {
		row, err := scanProductListRow(rows)
		if err != nil {
			return ProductListResult{}, fmt.Errorf("scan product list row: %w", err)
		}
		items = append(items, row)
	}
	if err := rows.Err(); err != nil {
		return ProductListResult{}, fmt.Errorf("list products: %w", err)
	}
	var total int
	if err := r.db.QueryRowContext(ctx, productCountSQL, params...).Scan(&total); err != nil {
		return ProductListResult{}, fmt.Errorf("count products: %w", err)
	}
	return ProductListResult{Items: items, Total: total}, nil
}

// Summary computes the ProductSummary projection for one product. The caller
// is expected to have verified that the product exists.
func (r *Products) Summary(ctx context.Context, id string) (ProductListRow, error) {
	row := r.db.QueryRowContext(ctx, productListSelect+` WHERE p.id = ?`, id)
	out, err := scanProductListRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ProductListRow{}, fmt.Errorf("get product summary %q: %w", id, sql.ErrNoRows)
		}
		return ProductListRow{}, fmt.Errorf("get product summary %q: %w", id, err)
	}
	return out, nil
}

// Update applies only the supplied fields and refreshes updated_at.
func (r *Products) Update(ctx context.Context, id string, patch ProductPatch, updatedAt string) (*Product, error) {
	sets := []string{"updated_at = ?"}
	args := []any{updatedAt}
	if patch.CanonicalName != nil {
		sets = append(sets, "canonical_name = ?")
		args = append(args, *patch.CanonicalName)
	}
	if patch.Description.Set {
		sets = append(sets, "description = ?")
		args = append(args, nullStringValue(patch.Description.Value))
	}
	if patch.Notes.Set {
		sets = append(sets, "notes = ?")
		args = append(args, nullStringValue(patch.Notes.Value))
	}
	if patch.Status != nil {
		sets = append(sets, "status = ?")
		args = append(args, *patch.Status)
	}
	if patch.Decision != nil {
		sets = append(sets, "decision = ?")
		args = append(args, *patch.Decision)
	}
	if patch.MergedIntoID.Set {
		sets = append(sets, "merged_into_id = ?")
		args = append(args, nullStringValue(patch.MergedIntoID.Value))
	}
	args = append(args, id)
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("update product %q: begin: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE products SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return nil, fmt.Errorf("update product %q: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("update product %q: %w", id, err)
	}
	if n == 0 {
		return nil, fmt.Errorf("update product %q: %w", id, sql.ErrNoRows)
	}
	if patch.Status != nil && *patch.Status == "confirmed" {
		hasListing, err := productHasListingTx(ctx, tx, id)
		if err != nil {
			return nil, fmt.Errorf("update product %q: verify listing: %w", id, err)
		}
		if !hasListing {
			return nil, fmt.Errorf("update product %q: %w", id, ErrProductConfirmedWithoutListing)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("update product %q: commit: %w", id, err)
	}
	return r.Get(ctx, id)
}

// CountListings reports how many listings belong to the product.
func (r *Products) CountListings(ctx context.Context, productID string) (int, error) {
	var n int
	if err := r.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM product_listings WHERE product_id = ?`, productID,
	).Scan(&n); err != nil {
		return 0, fmt.Errorf("count listings for product %q: %w", productID, err)
	}
	return n, nil
}

// ListKeywordFacets returns keyword facets over non-archived products.
func (r *Products) ListKeywordFacets(ctx context.Context) ([]ProductKeywordFacet, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT pk.keyword_id AS keyword_id,
		       k.term AS term,
		       COUNT(DISTINCT p.id) AS product_count
		  FROM product_keywords pk
		  JOIN keywords k ON k.id = pk.keyword_id
		  JOIN products p ON p.id = pk.product_id
		 WHERE p.status <> 'archived' AND pk.status <> 'ignored'
		 GROUP BY pk.keyword_id, k.term
		 ORDER BY product_count DESC, k.term ASC, pk.keyword_id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list product keyword facets: %w", err)
	}
	defer rows.Close()
	facets := make([]ProductKeywordFacet, 0)
	for rows.Next() {
		var f ProductKeywordFacet
		if err := rows.Scan(&f.KeywordID, &f.Term, &f.ProductCount); err != nil {
			return nil, fmt.Errorf("scan product keyword facet: %w", err)
		}
		facets = append(facets, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list product keyword facets: %w", err)
	}
	return facets, nil
}

// Delete permanently removes a product and the rows owned by it in one
// transaction. Deleting a missing id is idempotent and returns false.
func (r *Products) Delete(ctx context.Context, id string) (bool, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("delete product %q: begin: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM products WHERE id = ?`, id).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("delete product %q: %w", id, err)
	}

	const listingsOfProduct = `SELECT id FROM product_listings WHERE product_id = ?`
	exec := func(query string, args ...any) error {
		if _, err := tx.ExecContext(ctx, query, args...); err != nil {
			return fmt.Errorf("delete product %q: %w", id, err)
		}
		return nil
	}

	for _, table := range []string{
		"product_listing_observations", "reviews", "social_post_listings", "niche_listings",
		"product_competitors",
	} {
		if err := exec(`DELETE FROM `+table+` WHERE listing_id IN (`+listingsOfProduct+`)`, id); err != nil {
			return false, err
		}
	}
	if err := exec(`DELETE FROM product_matches
		WHERE source_listing_id IN (`+listingsOfProduct+`)
		   OR target_listing_id IN (`+listingsOfProduct+`)`, id, id); err != nil {
		return false, err
	}
	for _, table := range []string{
		"product_keywords", "product_competitors", "product_opportunities",
		"product_tracking_settings", "opportunity_dimension_assessments",
		"supplier_quotes", "cost_profiles", "profit_scenarios",
	} {
		if err := exec(`DELETE FROM `+table+` WHERE product_id = ?`, id); err != nil {
			return false, err
		}
	}
	if err := exec(`UPDATE products SET merged_into_id = NULL WHERE merged_into_id = ?`, id); err != nil {
		return false, err
	}
	if err := exec(`DELETE FROM product_listings WHERE product_id = ?`, id); err != nil {
		return false, err
	}
	if err := exec(`DELETE FROM products WHERE id = ?`, id); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("delete product %q: commit: %w", id, err)
	}
	return true, nil
}
