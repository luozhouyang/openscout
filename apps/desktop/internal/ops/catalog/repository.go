package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// Product mirrors a row in ops_products.
type Product struct {
	ID                 string  `json:"id"`
	ConnectionID       string  `json:"connectionId"`
	ExternalListingID  string  `json:"externalListingId"`
	Title              string  `json:"title"`
	Status             string  `json:"status"`
	PriceMinor         int64   `json:"priceMinor"`
	Currency           string  `json:"currency"`
	SelectionProductID *string `json:"selectionProductId,omitempty"`
	RawSnapshotJSON    string  `json:"rawSnapshotJson"`
	SyncedAt           string  `json:"syncedAt"`
	CreatedAt          string  `json:"createdAt"`
	UpdatedAt          string  `json:"updatedAt"`
}

// ProductFilter filters and paginates ListProducts.
type ProductFilter struct {
	ConnectionID string `json:"connectionId,omitempty"`
	Status       string `json:"status,omitempty"`
	Query        string `json:"query,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Offset       int    `json:"offset,omitempty"`
}

// Repository provides SQL access to ops_products.
type Repository struct {
	db *sql.DB
}

// New creates an operations catalog repository.
func New(db *sql.DB) *Repository {
	return &Repository{db: db}
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func normalizeTime(field, value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return "", apperr.New(apperr.CodeInvalidInput, field+" must be RFC3339 UTC timestamp")
	}
	return parsed.UTC().Format(time.RFC3339), nil
}

func normalizeJSON(field, value, fallback string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback, nil
	}
	if !json.Valid([]byte(value)) {
		return "", apperr.New(apperr.CodeInvalidInput, field+" must be valid JSON")
	}
	return value, nil
}

func requireField(field, value string) error {
	if strings.TrimSpace(value) == "" {
		return apperr.New(apperr.CodeInvalidInput, field+" is required")
	}
	return nil
}

func nullString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func stringPointerFromNull(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	value := ns.String
	return &value
}

func (r *Repository) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("catalog repository: database is nil")
	}
	return nil
}

const productColumns = `id, connection_id, external_listing_id, title, status, price_minor,
	currency, selection_product_id, raw_snapshot_json, synced_at, created_at, updated_at`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanProduct(row rowScanner) (*Product, error) {
	var p Product
	var selection sql.NullString
	if err := row.Scan(
		&p.ID, &p.ConnectionID, &p.ExternalListingID, &p.Title, &p.Status,
		&p.PriceMinor, &p.Currency, &selection, &p.RawSnapshotJSON, &p.SyncedAt,
		&p.CreatedAt, &p.UpdatedAt,
	); err != nil {
		return nil, err
	}
	p.SelectionProductID = stringPointerFromNull(selection)
	return &p, nil
}

// UpsertProduct inserts or updates a product keyed by (connection_id, external_listing_id).
func (r *Repository) UpsertProduct(ctx context.Context, product Product) (*Product, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("id", product.ID); err != nil {
		return nil, err
	}
	if err := requireField("connectionId", product.ConnectionID); err != nil {
		return nil, err
	}
	if err := requireField("externalListingId", product.ExternalListingID); err != nil {
		return nil, err
	}
	if err := requireField("title", product.Title); err != nil {
		return nil, err
	}
	if strings.TrimSpace(product.Status) == "" {
		product.Status = "active"
	}
	if strings.TrimSpace(product.Currency) == "" {
		product.Currency = "USD"
	}
	if product.PriceMinor < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "priceMinor must be >= 0")
	}
	rawSnapshot, err := normalizeJSON("rawSnapshotJson", product.RawSnapshotJSON, "{}")
	if err != nil {
		return nil, err
	}
	syncedAt, err := normalizeTime("syncedAt", product.SyncedAt)
	if err != nil {
		return nil, err
	}
	if syncedAt == "" {
		syncedAt = nowUTC()
	}
	createdAt, err := normalizeTime("createdAt", product.CreatedAt)
	if err != nil {
		return nil, err
	}
	if createdAt == "" {
		createdAt = nowUTC()
	}
	updatedAt, err := normalizeTime("updatedAt", product.UpdatedAt)
	if err != nil {
		return nil, err
	}
	if updatedAt == "" {
		updatedAt = nowUTC()
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO ops_products (
			id, connection_id, external_listing_id, title, status, price_minor, currency,
			selection_product_id, raw_snapshot_json, synced_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(connection_id, external_listing_id) DO UPDATE SET
			title = excluded.title,
			status = excluded.status,
			price_minor = excluded.price_minor,
			currency = excluded.currency,
			selection_product_id = COALESCE(ops_products.selection_product_id, excluded.selection_product_id),
			raw_snapshot_json = excluded.raw_snapshot_json,
			synced_at = excluded.synced_at,
			updated_at = excluded.updated_at
	`,
		product.ID, product.ConnectionID, product.ExternalListingID, product.Title, product.Status,
		product.PriceMinor, product.Currency, nullString(product.SelectionProductID), rawSnapshot,
		syncedAt, createdAt, updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert product %q: %w", product.ID, err)
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+productColumns+" FROM ops_products WHERE connection_id = ? AND external_listing_id = ?",
		product.ConnectionID, product.ExternalListingID,
	)
	saved, err := scanProduct(row)
	if err != nil {
		return nil, fmt.Errorf("read upserted product %q: %w", product.ID, err)
	}
	return saved, nil
}

func (r *Repository) GetProduct(ctx context.Context, id string) (*Product, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("id", id); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+productColumns+" FROM ops_products WHERE id = ?", id,
	)
	product, err := scanProduct(row)
	if err == sql.ErrNoRows {
		return nil, apperr.New(apperr.CodeNotFound, "product not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get product %q: %w", id, err)
	}
	return product, nil
}

func (r *Repository) ListProducts(ctx context.Context, filter ProductFilter) ([]Product, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if filter.Limit < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "limit must be >= 0")
	}
	if filter.Offset < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "offset must be >= 0")
	}
	limit := filter.Limit
	if limit == 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}

	where := make([]string, 0, 3)
	args := make([]any, 0, 5)
	if connectionID := strings.TrimSpace(filter.ConnectionID); connectionID != "" {
		where = append(where, "connection_id = ?")
		args = append(args, connectionID)
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		where = append(where, "status = ?")
		args = append(args, status)
	}
	if query := strings.ToLower(strings.TrimSpace(filter.Query)); query != "" {
		where = append(where, "(lower(title) LIKE ? OR lower(external_listing_id) LIKE ?)")
		pattern := "%" + query + "%"
		args = append(args, pattern, pattern)
	}
	querySQL := "SELECT " + productColumns + " FROM ops_products"
	if len(where) > 0 {
		querySQL += " WHERE " + strings.Join(where, " AND ")
	}
	querySQL += " ORDER BY synced_at DESC, id ASC LIMIT ? OFFSET ?"
	args = append(args, limit, filter.Offset)

	rows, err := r.db.QueryContext(ctx, querySQL, args...)
	if err != nil {
		return nil, fmt.Errorf("list products: %w", err)
	}
	defer rows.Close()
	products := make([]Product, 0)
	for rows.Next() {
		product, err := scanProduct(rows)
		if err != nil {
			return nil, fmt.Errorf("scan product: %w", err)
		}
		products = append(products, *product)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate products: %w", err)
	}
	return products, nil
}

// UpdateProductLocal updates only locally editable fields, preserving created_at and sync fields.
func (r *Repository) UpdateProductLocal(ctx context.Context, id, title string, priceMinor int64) (*Product, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("id", id); err != nil {
		return nil, err
	}
	if err := requireField("title", title); err != nil {
		return nil, err
	}
	if priceMinor < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "priceMinor must be >= 0")
	}
	updatedAt := nowUTC()
	result, err := r.db.ExecContext(ctx, `
		UPDATE ops_products
		SET title = ?,
			price_minor = CASE WHEN ? > 0 THEN ? ELSE price_minor END,
			updated_at = ?
		WHERE id = ?
	`, title, priceMinor, priceMinor, updatedAt, id)
	if err != nil {
		return nil, fmt.Errorf("update product %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("update product %q: %w", id, err)
	}
	if affected == 0 {
		return nil, apperr.New(apperr.CodeNotFound, "product not found")
	}
	return r.GetProduct(ctx, id)
}
