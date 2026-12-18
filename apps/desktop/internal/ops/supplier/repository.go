package supplier

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// SupplierRecord mirrors the existing suppliers table columns while keeping the
// ops supplier package independent from database/repositories.Sourcing.
type SupplierRecord struct {
	ID                   string  `json:"id"`
	Name                 string  `json:"name"`
	Platform             *string `json:"platform"`
	URL                  *string `json:"url"`
	Country              *string `json:"country"`
	Contact              *string `json:"contact"`
	MinimumOrderQuantity *int    `json:"minimumOrderQuantity"`
	LeadTimeDays         *int    `json:"leadTimeDays"`
	VerificationStatus   string  `json:"verificationStatus"`
	VerifiedAt           *string `json:"verifiedAt"`
	MetadataJSON         string  `json:"metadataJson"`
	CreatedAt            string  `json:"createdAt"`
}

// OrderSupplierLink mirrors the single order_supplier_links row per order.
type OrderSupplierLink struct {
	OrderID           string `json:"orderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor"`
	Currency          string `json:"currency"`
	Note              string `json:"note"`
	UpdatedAt         string `json:"updatedAt"`
}

// Repository provides SQL access to suppliers and order supplier links.
type Repository struct {
	db *sql.DB
}

// New creates an ops supplier repository backed by db.
func New(db *sql.DB) *Repository {
	return &Repository{db: db}
}

const supplierColumns = `id, name, platform, url, country, contact,
	minimum_order_quantity, lead_time_days, verification_status, verified_at,
	metadata_json, created_at`

const orderLinkColumns = `order_id, supplier_id, purchase_status,
	purchase_cost_minor, currency, note, updated_at`

type rowScanner interface {
	Scan(dest ...any) error
}

func normalizeTimestamp(value string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return time.Now().UTC().Format(time.RFC3339)
}

func nullStringValue(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullIntValue(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullInt64Value(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func scanSupplier(row rowScanner) (*SupplierRecord, error) {
	var (
		out        SupplierRecord
		platform   sql.NullString
		url        sql.NullString
		country    sql.NullString
		contact    sql.NullString
		minOrder   sql.NullInt64
		leadTime   sql.NullInt64
		verifiedAt sql.NullString
	)
	if err := row.Scan(
		&out.ID, &out.Name, &platform, &url, &country, &contact,
		&minOrder, &leadTime, &out.VerificationStatus, &verifiedAt,
		&out.MetadataJSON, &out.CreatedAt,
	); err != nil {
		return nil, err
	}
	if platform.Valid {
		v := platform.String
		out.Platform = &v
	}
	if url.Valid {
		v := url.String
		out.URL = &v
	}
	if country.Valid {
		v := country.String
		out.Country = &v
	}
	if contact.Valid {
		v := contact.String
		out.Contact = &v
	}
	if minOrder.Valid {
		v := int(minOrder.Int64)
		out.MinimumOrderQuantity = &v
	}
	if leadTime.Valid {
		v := int(leadTime.Int64)
		out.LeadTimeDays = &v
	}
	if verifiedAt.Valid {
		v := verifiedAt.String
		out.VerifiedAt = &v
	}
	return &out, nil
}

// UpsertSupplier inserts or updates a supplier by id, preserving created_at on update.
func (r *Repository) UpsertSupplier(ctx context.Context, input SupplierRecord) (*SupplierRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops supplier repository: database is nil")
	}
	metadata := input.MetadataJSON
	if strings.TrimSpace(metadata) == "" {
		metadata = "{}"
	}
	status := input.VerificationStatus
	if strings.TrimSpace(status) == "" {
		status = "unverified"
	}
	createdAt := normalizeTimestamp(input.CreatedAt)
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO suppliers (
			id, name, platform, url, country, contact, minimum_order_quantity,
			lead_time_days, verification_status, verified_at, metadata_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			platform = excluded.platform,
			url = excluded.url,
			country = excluded.country,
			contact = excluded.contact,
			minimum_order_quantity = excluded.minimum_order_quantity,
			lead_time_days = excluded.lead_time_days,
			verification_status = excluded.verification_status,
			verified_at = excluded.verified_at,
			metadata_json = excluded.metadata_json`,
		input.ID, input.Name, nullStringValue(input.Platform), nullStringValue(input.URL),
		nullStringValue(input.Country), nullStringValue(input.Contact),
		nullIntValue(input.MinimumOrderQuantity), nullIntValue(input.LeadTimeDays),
		status, nullStringValue(input.VerifiedAt), metadata, createdAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert supplier %q: %w", input.ID, err)
	}
	return r.GetSupplier(ctx, input.ID)
}

// GetSupplier returns a supplier by id, wrapping sql.ErrNoRows when absent.
func (r *Repository) GetSupplier(ctx context.Context, id string) (*SupplierRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops supplier repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+supplierColumns+" FROM suppliers WHERE id = ?", id,
	)
	out, err := scanSupplier(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get supplier %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get supplier %q: %w", id, err)
	}
	return out, nil
}

// ListSuppliers lists suppliers matching query across name, platform, contact and country.
func (r *Repository) ListSuppliers(ctx context.Context, query string, limit, offset int) ([]SupplierRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops supplier repository: database is nil")
	}
	sqlQuery := "SELECT " + supplierColumns + " FROM suppliers WHERE 1 = 1"
	args := make([]any, 0, 6)
	if q := strings.ToLower(strings.TrimSpace(query)); q != "" {
		like := "%" + q + "%"
		sqlQuery += " AND (lower(name) LIKE ? OR lower(coalesce(platform, '')) LIKE ? OR lower(coalesce(contact, '')) LIKE ? OR lower(coalesce(country, '')) LIKE ?)"
		args = append(args, like, like, like, like)
	}
	sqlQuery += " ORDER BY created_at DESC, id ASC"
	if limit > 0 {
		sqlQuery += " LIMIT ? OFFSET ?"
		args = append(args, limit, offset)
	} else if offset > 0 {
		sqlQuery += " LIMIT -1 OFFSET ?"
		args = append(args, offset)
	}
	rows, err := r.db.QueryContext(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("list suppliers: %w", err)
	}
	defer rows.Close()
	out := make([]SupplierRecord, 0)
	for rows.Next() {
		item, err := scanSupplier(rows)
		if err != nil {
			return nil, fmt.Errorf("scan supplier: %w", err)
		}
		out = append(out, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list suppliers: %w", err)
	}
	return out, nil
}

// SetOrderLink creates or replaces the single supplier link for an order.
func (r *Repository) SetOrderLink(ctx context.Context, link OrderSupplierLink) (*OrderSupplierLink, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops supplier repository: database is nil")
	}
	status := link.PurchaseStatus
	if strings.TrimSpace(status) == "" {
		status = "pending"
	}
	currency := link.Currency
	if strings.TrimSpace(currency) == "" {
		currency = "USD"
	}
	updatedAt := normalizeTimestamp(link.UpdatedAt)
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO order_supplier_links (
			order_id, supplier_id, purchase_status, purchase_cost_minor,
			currency, note, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(order_id) DO UPDATE SET
			supplier_id = excluded.supplier_id,
			purchase_status = excluded.purchase_status,
			purchase_cost_minor = excluded.purchase_cost_minor,
			currency = excluded.currency,
			note = excluded.note,
			updated_at = excluded.updated_at`,
		link.OrderID, link.SupplierID, status, nullInt64Value(link.PurchaseCostMinor),
		currency, link.Note, updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("set order supplier link for %q: %w", link.OrderID, err)
	}
	return r.GetOrderLink(ctx, link.OrderID)
}

// GetOrderLink returns the supplier link for orderID, wrapping sql.ErrNoRows when absent.
func (r *Repository) GetOrderLink(ctx context.Context, orderID string) (*OrderSupplierLink, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops supplier repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+orderLinkColumns+" FROM order_supplier_links WHERE order_id = ?", orderID,
	)
	var (
		out  OrderSupplierLink
		cost sql.NullInt64
	)
	if err := row.Scan(
		&out.OrderID, &out.SupplierID, &out.PurchaseStatus,
		&cost, &out.Currency, &out.Note, &out.UpdatedAt,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get order supplier link for %q: %w", orderID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get order supplier link for %q: %w", orderID, err)
	}
	if cost.Valid {
		v := cost.Int64
		out.PurchaseCostMinor = &v
	}
	return &out, nil
}
