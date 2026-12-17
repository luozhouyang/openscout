package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	defaultListingsPageSize = 50
	maxListingsPageSize     = 200
)

// ListingRecord mirrors a platform_listings row with decoded JSON fields.
type ListingRecord struct {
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
	Category    *string
	ImageURLs   []string
	Attributes  map[string]any
	FirstSeenAt string
	LastSeenAt  string
}

// ListingsPageInput filters the collected-listings page.
type ListingsPageInput struct {
	PlatformID string
	Query      string
	Limit      int
	Offset     int
}

// ListingsPageItem joins a listing with its optional seller summary.
type ListingsPageItem struct {
	Listing ListingRecord
	Seller  *SellerSummary
}

// ListingsPageResult is one page of persisted listings plus the total match count.
type ListingsPageResult struct {
	Items []ListingsPageItem
	Total int
}

// Listings provides read access to persisted platform listings.
type Listings struct {
	db *sql.DB
}

// NewListings creates a Listings repository backed by db.
func NewListings(db *sql.DB) *Listings { return &Listings{db: db} }

func (r *Listings) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("listings repository: database is nil")
	}
	return nil
}

const listingColumns = `id, product_id, platform_id, market_id, external_id, url, title,
	description, price, currency, seller_id, category, image_urls_json, attributes_json,
	first_seen_at, last_seen_at`

func scanListingRecord(scanner interface{ Scan(...any) error }) (ListingRecord, error) {
	var (
		record                      ListingRecord
		productID, marketID         sql.NullString
		description, currency       sql.NullString
		sellerID, category          sql.NullString
		price                       sql.NullFloat64
		imageURLsJSON, attributesJS sql.NullString
	)
	err := scanner.Scan(
		&record.ID, &productID, &record.PlatformID, &marketID, &record.ExternalID,
		&record.URL, &record.Title, &description, &price, &currency, &sellerID,
		&category, &imageURLsJSON, &attributesJS, &record.FirstSeenAt, &record.LastSeenAt,
	)
	if err != nil {
		return ListingRecord{}, err
	}
	record.ProductID = nullStringPtr(productID)
	record.MarketID = nullStringPtr(marketID)
	record.Description = nullStringPtr(description)
	record.Currency = nullStringPtr(currency)
	record.SellerID = nullStringPtr(sellerID)
	record.Category = nullStringPtr(category)
	if price.Valid {
		v := price.Float64
		record.Price = &v
	}
	record.ImageURLs = decodeStringArray(imageURLsJSON.String)
	record.Attributes = decodeJSONMap(attributesJS.String)
	return record, nil
}

func decodeJSONMap(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func escapeListingLike(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r == '\\' || r == '%' || r == '_' {
			b.WriteRune('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// ListPage returns persisted listings filtered by platform and title, newest
// seen first, with the total matching count before pagination.
func (r *Listings) ListPage(ctx context.Context, input ListingsPageInput) (ListingsPageResult, error) {
	if err := r.requireDB(); err != nil {
		return ListingsPageResult{}, err
	}
	limit := input.Limit
	if limit <= 0 {
		limit = defaultListingsPageSize
	}
	if limit > maxListingsPageSize {
		limit = maxListingsPageSize
	}
	offset := input.Offset
	if offset < 0 {
		offset = 0
	}
	conditions := make([]string, 0, 2)
	args := make([]any, 0, 2)
	if platform := strings.TrimSpace(input.PlatformID); platform != "" {
		conditions = append(conditions, "platform_id = ?")
		args = append(args, platform)
	}
	if query := strings.TrimSpace(input.Query); query != "" {
		conditions = append(conditions, "title LIKE ? ESCAPE '\\'")
		args = append(args, "%"+escapeListingLike(query)+"%")
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}

	var total int
	if err := r.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM platform_listings"+where, args...).Scan(&total); err != nil {
		return ListingsPageResult{}, fmt.Errorf("count listings: %w", err)
	}
	pageArgs := append(append([]any{}, args...), limit, offset)
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+listingColumns+" FROM platform_listings"+where+
			" ORDER BY last_seen_at DESC, id ASC LIMIT ? OFFSET ?",
		pageArgs...)
	if err != nil {
		return ListingsPageResult{}, fmt.Errorf("list listings: %w", err)
	}
	defer rows.Close()

	records := make([]ListingRecord, 0)
	for rows.Next() {
		record, err := scanListingRecord(rows)
		if err != nil {
			return ListingsPageResult{}, fmt.Errorf("scan listing: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return ListingsPageResult{}, fmt.Errorf("list listings: %w", err)
	}

	sellerIDs := make([]string, 0)
	seenSellers := map[string]struct{}{}
	for _, record := range records {
		if record.SellerID == nil {
			continue
		}
		id := strings.TrimSpace(*record.SellerID)
		if id == "" {
			continue
		}
		if _, ok := seenSellers[id]; ok {
			continue
		}
		seenSellers[id] = struct{}{}
		sellerIDs = append(sellerIDs, id)
	}
	sellers, err := NewSellers(r.db).FindSummaries(ctx, sellerIDs)
	if err != nil {
		return ListingsPageResult{}, err
	}
	items := make([]ListingsPageItem, 0, len(records))
	for _, record := range records {
		item := ListingsPageItem{Listing: record}
		if record.SellerID != nil {
			id := strings.TrimSpace(*record.SellerID)
			if seller, ok := sellers[id]; ok {
				copySeller := seller
				item.Seller = &copySeller
			}
		}
		items = append(items, item)
	}
	return ListingsPageResult{Items: items, Total: total}, nil
}

// ListAll returns every persisted listing newest seen first, id ascending.
func (r *Listings) ListAll(ctx context.Context) ([]ListingRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+listingColumns+" FROM platform_listings ORDER BY last_seen_at DESC, id ASC")
	if err != nil {
		return nil, fmt.Errorf("list all listings: %w", err)
	}
	defer rows.Close()
	records := make([]ListingRecord, 0)
	for rows.Next() {
		record, err := scanListingRecord(rows)
		if err != nil {
			return nil, fmt.Errorf("scan listing: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list all listings: %w", err)
	}
	return records, nil
}
