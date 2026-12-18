package supplier

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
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

// OrderSupplierLink mirrors a row in ops_order_supplier_links. Links reference
// platform orders by connection id + external order id, never a local order row.
type OrderSupplierLink struct {
	ConnectionID      string `json:"connectionId"`
	ExternalOrderID   string `json:"externalOrderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor"`
	Currency          string `json:"currency"`
	Note              string `json:"note"`
	UpdatedAt         string `json:"updatedAt"`
}

// Repository provides SQL access to suppliers and the order supplier overlay.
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

const orderLinkColumns = `connection_id, external_order_id, supplier_id,
	purchase_status, purchase_cost_minor, currency, note, updated_at`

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

func (r *Repository) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("ops supplier repository: database is nil")
	}
	return nil
}

func newAuditID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err == nil {
		return "audit-" + hex.EncodeToString(buf)
	}
	return fmt.Sprintf("audit-%d", time.Now().UnixNano())
}

func (r *Repository) recordAudit(ctx context.Context, aggregateType, aggregateID, action string, payload any, at string) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode audit payload: %w", err)
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO audit_events (id, workspace, aggregate_type, aggregate_id, action, payload_json, created_at)
		VALUES (?, 'ops', ?, ?, ?, ?, ?)
	`, newAuditID(), aggregateType, aggregateID, action, string(encoded), normalizeTimestamp(at))
	if err != nil {
		return fmt.Errorf("record audit for %s %q: %w", aggregateType, aggregateID, err)
	}
	return nil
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
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.ID) == "" {
		return nil, fmt.Errorf("ops supplier repository: supplier id is required")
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
	saved, err := r.GetSupplier(ctx, input.ID)
	if err != nil {
		return nil, err
	}
	if err := r.recordAudit(ctx, "supplier", saved.ID, "supplier.upserted", map[string]any{
		"id":                 saved.ID,
		"name":               saved.Name,
		"platform":           saved.Platform,
		"verificationStatus": saved.VerificationStatus,
	}, createdAt); err != nil {
		return nil, err
	}
	return saved, nil
}

// GetSupplier returns a supplier by id, wrapping sql.ErrNoRows when absent.
func (r *Repository) GetSupplier(ctx context.Context, id string) (*SupplierRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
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
	if err := r.requireDB(); err != nil {
		return nil, err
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

// SetOrderLink creates or replaces the supplier overlay row for a platform
// order identified by connection id and external order id.
func (r *Repository) SetOrderLink(ctx context.Context, link OrderSupplierLink) (*OrderSupplierLink, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(link.ConnectionID) == "" {
		return nil, fmt.Errorf("ops supplier repository: connectionId is required")
	}
	if strings.TrimSpace(link.ExternalOrderID) == "" {
		return nil, fmt.Errorf("ops supplier repository: externalOrderId is required")
	}
	if strings.TrimSpace(link.SupplierID) == "" {
		return nil, fmt.Errorf("ops supplier repository: supplierId is required")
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
		INSERT INTO ops_order_supplier_links (
			connection_id, external_order_id, supplier_id, purchase_status,
			purchase_cost_minor, currency, note, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(connection_id, external_order_id) DO UPDATE SET
			supplier_id = excluded.supplier_id,
			purchase_status = excluded.purchase_status,
			purchase_cost_minor = excluded.purchase_cost_minor,
			currency = excluded.currency,
			note = excluded.note,
			updated_at = excluded.updated_at`,
		link.ConnectionID, link.ExternalOrderID, link.SupplierID, status,
		nullInt64Value(link.PurchaseCostMinor), currency, link.Note, updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("set order supplier link for %q/%q: %w", link.ConnectionID, link.ExternalOrderID, err)
	}
	saved, err := r.GetOrderLink(ctx, link.ConnectionID, link.ExternalOrderID)
	if err != nil {
		return nil, err
	}
	aggregateID := link.ConnectionID + ":" + link.ExternalOrderID
	if err := r.recordAudit(ctx, "order_supplier_link", aggregateID, "order_supplier_link.updated", map[string]any{
		"connectionId":      link.ConnectionID,
		"externalOrderId":   link.ExternalOrderID,
		"supplierId":        link.SupplierID,
		"purchaseStatus":    status,
		"purchaseCostMinor": link.PurchaseCostMinor,
		"currency":          currency,
		"note":              link.Note,
	}, updatedAt); err != nil {
		return nil, err
	}
	return saved, nil
}

// GetOrderLink returns the overlay link for a connection + external order, or
// (nil, nil) when no link exists so callers can render an optional annotation.
func (r *Repository) GetOrderLink(ctx context.Context, connectionID, externalOrderID string) (*OrderSupplierLink, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(connectionID) == "" {
		return nil, fmt.Errorf("ops supplier repository: connectionId is required")
	}
	if strings.TrimSpace(externalOrderID) == "" {
		return nil, fmt.Errorf("ops supplier repository: externalOrderId is required")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+orderLinkColumns+" FROM ops_order_supplier_links WHERE connection_id = ? AND external_order_id = ?",
		connectionID, externalOrderID,
	)
	var (
		out  OrderSupplierLink
		cost sql.NullInt64
	)
	if err := row.Scan(
		&out.ConnectionID, &out.ExternalOrderID, &out.SupplierID,
		&out.PurchaseStatus, &cost, &out.Currency, &out.Note, &out.UpdatedAt,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("get order supplier link for %q/%q: %w", connectionID, externalOrderID, err)
	}
	if cost.Valid {
		v := cost.Int64
		out.PurchaseCostMinor = &v
	}
	return &out, nil
}
