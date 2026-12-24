package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/keywords"
)

// ListingOptimizationInput mirrors ListingOptimizationInputSchema.
type ListingOptimizationInput struct {
	ProductID string `json:"productId"`
	ListingID string `json:"listingId,omitempty"`
}

// ListingOptimizationIssue mirrors ListingOptimizationIssueSchema.
type ListingOptimizationIssue struct {
	Code           string `json:"code"`
	Severity       string `json:"severity"`
	Field          string `json:"field"`
	Message        string `json:"message"`
	Recommendation string `json:"recommendation"`
}

// ListingOptimizationMetrics mirrors ListingOptimizationResultSchema.metrics.
type ListingOptimizationMetrics struct {
	TitleLength         int      `json:"titleLength"`
	DescriptionLength   int      `json:"descriptionLength"`
	ImageCount          int      `json:"imageCount"`
	AttributeCount      int      `json:"attributeCount"`
	LinkedKeywordCount  int      `json:"linkedKeywordCount"`
	CoveredKeywordCount int      `json:"coveredKeywordCount"`
	MissingKeywords     []string `json:"missingKeywords"`
}

// ListingOptimizationResult mirrors ListingOptimizationResultSchema.
type ListingOptimizationResult struct {
	Status    string                     `json:"status"`
	ProductID string                     `json:"productId"`
	ListingID *string                    `json:"listingId,omitempty"`
	Method    string                     `json:"method"`
	Metrics   ListingOptimizationMetrics `json:"metrics"`
	Issues    []ListingOptimizationIssue `json:"issues"`
	Warnings  []string                   `json:"warnings"`
}

// PricingIntelligenceInput mirrors PricingIntelligenceInputSchema.
type PricingIntelligenceInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId,omitempty"`
}

// PricingOwnPrice mirrors one own priced listing.
type PricingOwnPrice struct {
	ListingID string  `json:"listingId"`
	Title     string  `json:"title"`
	Price     float64 `json:"price"`
	Currency  string  `json:"currency"`
}

// PricingCompetitor mirrors PricingCompetitorSchema.
type PricingCompetitor struct {
	ListingID  string  `json:"listingId"`
	Title      string  `json:"title"`
	Price      float64 `json:"price"`
	Currency   string  `json:"currency"`
	PlatformID string  `json:"platformId"`
	SellerID   *string `json:"sellerId,omitempty"`
	SellerName *string `json:"sellerName,omitempty"`
}

// PricingIntelligenceResult mirrors PricingIntelligenceResultSchema.
type PricingIntelligenceResult struct {
	Status             string              `json:"status"`
	ProductID          string              `json:"productId"`
	MarketID           *string             `json:"marketId,omitempty"`
	Currency           *string             `json:"currency,omitempty"`
	Method             string              `json:"method"`
	OwnPrices          []PricingOwnPrice   `json:"ownPrices"`
	MarketAveragePrice *float64            `json:"marketAveragePrice,omitempty"`
	MarketPriceMin     *float64            `json:"marketPriceMin,omitempty"`
	MarketPriceMax     *float64            `json:"marketPriceMax,omitempty"`
	Position           string              `json:"position"`
	Competitors        []PricingCompetitor `json:"competitors"`
	Warnings           []string            `json:"warnings"`
}

// ProductIntelligenceService exposes deterministic local listing and pricing
// intelligence. It never mutates platform listings or fabricates data.
type ProductIntelligenceService struct {
	db *sql.DB
}

// NewProductIntelligenceService creates the service backed by db.
func NewProductIntelligenceService(db *sql.DB) *ProductIntelligenceService {
	return &ProductIntelligenceService{db: db}
}

func (s *ProductIntelligenceService) requireProduct(ctx context.Context, productID string) error {
	var exists int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM products WHERE id = ?`, productID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.CodeNotFound, "PRODUCT_NOT_FOUND: product "+productID)
	}
	if err != nil {
		return internalError(err)
	}
	return nil
}

func decodeStringArray(raw string) []string {
	out := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return make([]string, 0)
	}
	return out
}

func decodeObject(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return map[string]any{}
	}
	return out
}

func runeLength(value string) int {
	return len([]rune(strings.TrimSpace(value)))
}

func listingOptimizationIssue(code, severity, field, message, recommendation string) ListingOptimizationIssue {
	return ListingOptimizationIssue{
		Code:           code,
		Severity:       severity,
		Field:          field,
		Message:        message,
		Recommendation: recommendation,
	}
}

// AnalyzeListing audits one persisted listing against its own fields and
// linked keywords. It returns actionable suggestions only; nothing is written.
func (s *ProductIntelligenceService) AnalyzeListing(input ListingOptimizationInput) (ListingOptimizationResult, error) {
	if s == nil || s.db == nil {
		return ListingOptimizationResult{}, internalError(sql.ErrConnDone)
	}
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ListingOptimizationResult{}, invalidInput("productId is required")
	}
	ctx := context.Background()
	if err := s.requireProduct(ctx, productID); err != nil {
		return ListingOptimizationResult{}, err
	}
	query := `SELECT id, title, description, image_urls_json, attributes_json, COALESCE(category, '')
		FROM product_listings WHERE product_id = ?`
	args := []any{productID}
	if listingID := strings.TrimSpace(input.ListingID); listingID != "" {
		query += ` AND id = ?`
		args = append(args, listingID)
	}
	query += ` ORDER BY first_seen_at ASC, id ASC LIMIT 1`

	var (
		listingID                string
		title                    string
		description, imagesJSON  sql.NullString
		attributesJSON, category sql.NullString
	)
	err := s.db.QueryRowContext(ctx, query, args...).Scan(
		&listingID, &title, &description, &imagesJSON, &attributesJSON, &category,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ListingOptimizationResult{
			Status:    "insufficient_data",
			ProductID: productID,
			Method:    "deterministic_listing_audit_v1",
			Metrics: ListingOptimizationMetrics{
				MissingKeywords: make([]string, 0),
			},
			Issues: []ListingOptimizationIssue{
				listingOptimizationIssue(
					"listing_missing", "warning", "listing",
					"No persisted listing is available for this product.",
					"Collect a product detail page before optimizing the listing.",
				),
			},
			Warnings: []string{"listing_missing"},
		}, nil
	}
	if err != nil {
		return ListingOptimizationResult{}, internalError(err)
	}

	imageURLs := decodeStringArray(imagesJSON.String)
	attributes := decodeObject(attributesJSON.String)
	descriptionText := strings.TrimSpace(description.String)
	issues := make([]ListingOptimizationIssue, 0)
	warnings := make([]string, 0)

	titleLength := runeLength(title)
	if titleLength < 30 {
		issues = append(issues, listingOptimizationIssue(
			"title_short", "warning", "title",
			fmt.Sprintf("Listing title is short (%d characters).", titleLength),
			"Add the most specific product attributes and use cases to the title.",
		))
	} else if titleLength > 140 {
		issues = append(issues, listingOptimizationIssue(
			"title_long", "warning", "title",
			fmt.Sprintf("Listing title is long (%d characters).", titleLength),
			"Move secondary details into the description to keep the title scannable.",
		))
	}
	descriptionLength := runeLength(descriptionText)
	if descriptionLength == 0 {
		issues = append(issues, listingOptimizationIssue(
			"description_missing", "warning", "description",
			"Listing description is missing.",
			"Add material, dimensions, care instructions and what is included.",
		))
	} else if descriptionLength < 80 {
		issues = append(issues, listingOptimizationIssue(
			"description_short", "info", "description",
			fmt.Sprintf("Listing description is short (%d characters).", descriptionLength),
			"Add concrete product facts and usage details.",
		))
	}
	if len(imageURLs) == 0 {
		issues = append(issues, listingOptimizationIssue(
			"images_missing", "warning", "images",
			"No images are recorded for this listing.",
			"Collect or verify listing images before publishing changes.",
		))
	} else if len(imageURLs) < 3 {
		issues = append(issues, listingOptimizationIssue(
			"images_low", "info", "images",
			fmt.Sprintf("Only %d image(s) are recorded.", len(imageURLs)),
			"Consider adding alternate angles or detail shots after verifying platform requirements.",
		))
	}
	if len(attributes) == 0 {
		issues = append(issues, listingOptimizationIssue(
			"attributes_missing", "info", "attributes",
			"No structured attributes are persisted for this listing.",
			"Fill in material, color, size or other platform-declared attributes when available.",
		))
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT k.term
		  FROM product_keywords pk
		  JOIN keywords k ON k.id = pk.keyword_id
		 WHERE pk.product_id = ? AND pk.status != 'ignored'
		 ORDER BY k.term ASC`, productID)
	if err != nil {
		return ListingOptimizationResult{}, internalError(err)
	}
	terms := make([]string, 0)
	for rows.Next() {
		var term string
		if err := rows.Scan(&term); err != nil {
			_ = rows.Close()
			return ListingOptimizationResult{}, internalError(err)
		}
		if strings.TrimSpace(term) != "" {
			terms = append(terms, term)
		}
	}
	if err := rows.Close(); err != nil {
		return ListingOptimizationResult{}, internalError(err)
	}
	if err := rows.Err(); err != nil {
		return ListingOptimizationResult{}, internalError(err)
	}

	haystackTokens := map[string]struct{}{}
	haystack := strings.Join([]string{title, descriptionText, category.String, attributesJSON.String}, " ")
	for _, token := range keywords.KeywordTokens(haystack) {
		haystackTokens[token] = struct{}{}
	}
	covered := 0
	missing := make([]string, 0)
	for _, term := range terms {
		tokens := keywords.KeywordTokens(term)
		if len(tokens) == 0 {
			continue
		}
		matched := true
		for _, token := range tokens {
			if _, ok := haystackTokens[token]; !ok {
				matched = false
				break
			}
		}
		if matched {
			covered++
		} else {
			missing = append(missing, term)
		}
	}
	if len(terms) == 0 {
		issues = append(issues, listingOptimizationIssue(
			"keywords_missing", "info", "keywords",
			"No linked keywords are available for coverage analysis.",
			"Confirm product keywords or capture a search page before optimizing.",
		))
	} else if len(missing) > 0 {
		issues = append(issues, listingOptimizationIssue(
			"keyword_coverage_gap", "warning", "keywords",
			fmt.Sprintf("%d of %d linked keywords are not fully present in the listing text.", len(missing), len(terms)),
			"Review missing keywords: "+strings.Join(missing, ", "),
		))
	}
	if len(issues) == 0 {
		warnings = append(warnings, "no_deterministic_issues")
	}
	warnings = append(warnings, "suggestions_only_no_auto_update")
	return ListingOptimizationResult{
		Status:    "ok",
		ProductID: productID,
		ListingID: &listingID,
		Method:    "deterministic_listing_audit_v1",
		Metrics: ListingOptimizationMetrics{
			TitleLength:         titleLength,
			DescriptionLength:   descriptionLength,
			ImageCount:          len(imageURLs),
			AttributeCount:      len(attributes),
			LinkedKeywordCount:  len(terms),
			CoveredKeywordCount: covered,
			MissingKeywords:     missing,
		},
		Issues:   issues,
		Warnings: warnings,
	}, nil
}

// GetPricingIntelligence compares persisted own prices with local market corpus
// listings. It reports local sample context and never claims platform-wide data.
func (s *ProductIntelligenceService) GetPricingIntelligence(input PricingIntelligenceInput) (PricingIntelligenceResult, error) {
	if s == nil || s.db == nil {
		return PricingIntelligenceResult{}, internalError(sql.ErrConnDone)
	}
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return PricingIntelligenceResult{}, invalidInput("productId is required")
	}
	ctx := context.Background()
	if err := s.requireProduct(ctx, productID); err != nil {
		return PricingIntelligenceResult{}, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, title, price, currency, market_id
		  FROM product_listings
		 WHERE product_id = ? AND price IS NOT NULL
		 ORDER BY first_seen_at ASC, id ASC`, productID)
	if err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	own := make([]PricingOwnPrice, 0)
	var resolvedMarketID, currencyID string
	for rows.Next() {
		var (
			id, title string
			price     sql.NullFloat64
			currency  sql.NullString
			marketID  sql.NullString
		)
		if err := rows.Scan(&id, &title, &price, &currency, &marketID); err != nil {
			_ = rows.Close()
			return PricingIntelligenceResult{}, internalError(err)
		}
		if !price.Valid {
			continue
		}
		cur := strings.ToUpper(strings.TrimSpace(currency.String))
		own = append(own, PricingOwnPrice{
			ListingID: id,
			Title:     title,
			Price:     price.Float64,
			Currency:  cur,
		})
		if resolvedMarketID == "" && marketID.Valid {
			resolvedMarketID = marketID.String
		}
		if currencyID == "" && cur != "" {
			currencyID = cur
		}
	}
	if err := rows.Close(); err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	if err := rows.Err(); err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	warnings := []string{"local_market_price_comparison_v1"}
	marketID := strings.TrimSpace(input.MarketID)
	if marketID == "" {
		marketID = resolvedMarketID
	}
	result := PricingIntelligenceResult{
		Status:      "insufficient_data",
		ProductID:   productID,
		Method:      "local_market_price_comparison_v1",
		OwnPrices:   own,
		Position:    "unknown",
		Competitors: make([]PricingCompetitor, 0),
		Warnings:    warnings,
	}
	if len(own) == 0 {
		warnings = append(warnings, "own_price_missing")
		result.Warnings = warnings
		return result, nil
	}
	if marketID == "" {
		warnings = append(warnings, "market_missing")
		result.Warnings = warnings
		return result, nil
	}
	marketRepo := repositories.NewMarket(s.db)
	resolved, ok, err := marketResolve(ctx, marketRepo, marketID)
	if err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	if !ok {
		warnings = append(warnings, "market_not_found")
		result.Warnings = warnings
		return result, nil
	}
	idCopy := resolved.ID
	currencyCopy := strings.ToUpper(resolved.Currency)
	result.MarketID = &idCopy
	result.Currency = &currencyCopy

	allListings, err := marketRepo.ListListings(ctx)
	if err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	corpus := marketCollectCorpus(allListings, resolved)
	result.MarketAveragePrice = marketAveragePrice(corpus.prices)
	priceRange := marketPriceRange(corpus.prices)
	if priceRange != nil {
		result.MarketPriceMin = &priceRange.Minimum
		result.MarketPriceMax = &priceRange.Maximum
	}
	warnings = append(warnings, "local_corpus")
	if corpus.legacyFallbackCount > 0 {
		warnings = append(warnings, "legacy_currency_fallback")
	}
	ownPrices := make([]float64, 0)
	for _, item := range own {
		if strings.EqualFold(item.Currency, resolved.Currency) {
			ownPrices = append(ownPrices, item.Price)
		}
	}
	if len(ownPrices) == 0 {
		warnings = append(warnings, "own_price_currency_mismatch")
	} else {
		ownAverage := 0.0
		for _, price := range ownPrices {
			ownAverage += price
		}
		ownAverage = math.Round((ownAverage/float64(len(ownPrices)))*100) / 100
		if result.MarketAveragePrice != nil && *result.MarketAveragePrice > 0 {
			marketAverage := *result.MarketAveragePrice
			switch {
			case ownAverage < marketAverage*0.9:
				result.Position = "below_market"
			case ownAverage > marketAverage*1.1:
				result.Position = "above_market"
			default:
				result.Position = "within_market"
			}
		}
	}

	competitorRows, err := s.db.QueryContext(ctx, `
		SELECT l.id, l.title, l.price, l.currency, l.platform_id, l.seller_id, s.name
		  FROM product_listings l
		  LEFT JOIN sellers s ON s.id = l.seller_id
		 WHERE l.price IS NOT NULL
		   AND (l.market_id = ? OR (l.market_id IS NULL AND UPPER(l.currency) = ?))
		   AND (l.product_id IS NULL OR l.product_id <> ?)
		 ORDER BY l.price ASC, l.id ASC
		 LIMIT 10`, resolved.ID, resolved.Currency, productID)
	if err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	for competitorRows.Next() {
		var (
			item                           PricingCompetitor
			price                          sql.NullFloat64
			currency, sellerID, sellerName sql.NullString
		)
		if err := competitorRows.Scan(
			&item.ListingID, &item.Title, &price, &currency, &item.PlatformID,
			&sellerID, &sellerName,
		); err != nil {
			_ = competitorRows.Close()
			return PricingIntelligenceResult{}, internalError(err)
		}
		if !price.Valid {
			continue
		}
		item.Price = price.Float64
		item.Currency = strings.ToUpper(currency.String)
		item.SellerID = watchStringPtrFromNull(sellerID)
		item.SellerName = watchStringPtrFromNull(sellerName)
		result.Competitors = append(result.Competitors, item)
	}
	if err := competitorRows.Close(); err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	if err := competitorRows.Err(); err != nil {
		return PricingIntelligenceResult{}, internalError(err)
	}
	if len(corpus.prices) > 0 && len(ownPrices) > 0 {
		result.Status = "ok"
	}
	result.Warnings = warnings
	return result, nil
}
