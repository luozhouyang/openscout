package order

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/supplier"
)

// OrderSupplierLink is shared with the supplier repository so both packages
// accept the exact same link type.
type OrderSupplierLink = supplier.OrderSupplierLink

// Order mirrors the orders table columns.
type Order struct {
	ID                  string      `json:"id"`
	ConnectionID        string      `json:"connectionId"`
	ExternalOrderID     string      `json:"externalOrderId"`
	Status              string      `json:"status"`
	Currency            string      `json:"currency"`
	SubtotalMinor       int64       `json:"subtotalMinor"`
	ShippingMinor       int64       `json:"shippingMinor"`
	TaxMinor            int64       `json:"taxMinor"`
	TotalMinor          int64       `json:"totalMinor"`
	BuyerName           string      `json:"buyerName"`
	ShippingAddressJSON string      `json:"shippingAddressJson"`
	PlacedAt            string      `json:"placedAt"`
	SyncedAt            string      `json:"syncedAt"`
	CreatedAt           string      `json:"createdAt"`
	UpdatedAt           string      `json:"updatedAt"`
	Items               []OrderItem `json:"items"`
}

// OrderItem mirrors the order_items table columns.
type OrderItem struct {
	ID             string  `json:"id"`
	OrderID        string  `json:"orderId"`
	ExternalLineID string  `json:"externalLineId"`
	OpsProductID   *string `json:"opsProductId"`
	Title          string  `json:"title"`
	SKU            *string `json:"sku"`
	Quantity       int     `json:"quantity"`
	UnitPriceMinor int64   `json:"unitPriceMinor"`
	CostMinor      *int64  `json:"costMinor"`
}

// OrderFilter narrows order listing. Zero values mean no filter.
type OrderFilter struct {
	ConnectionID string `json:"connectionId"`
	Status       string `json:"status"`
	Query        string `json:"query"`
	Limit        int    `json:"limit"`
	Offset       int    `json:"offset"`
}

// Repository provides SQL access to orders, order items and supplier links.
type Repository struct {
	db *sql.DB
}

// New creates an ops order repository backed by db.
func New(db *sql.DB) *Repository {
	return &Repository{db: db}
}

const orderColumns = `id, connection_id, external_order_id, status, currency,
	subtotal_minor, shipping_minor, tax_minor, total_minor, buyer_name,
	shipping_address_json, placed_at, synced_at, created_at, updated_at`

const orderItemColumns = `id, order_id, external_line_id, ops_product_id,
	title, sku, quantity, unit_price_minor, cost_minor`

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

func nullInt64Value(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func newID(prefix string) string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
	}
	return prefix + "_" + hex.EncodeToString(buf)
}

func normalizeOrder(input Order) Order {
	if strings.TrimSpace(input.Status) == "" {
		input.Status = "paid"
	}
	if strings.TrimSpace(input.Currency) == "" {
		input.Currency = "USD"
	}
	if strings.TrimSpace(input.ShippingAddressJSON) == "" {
		input.ShippingAddressJSON = "{}"
	}
	if strings.TrimSpace(input.UpdatedAt) == "" {
		input.UpdatedAt = normalizeTimestamp("")
	}
	if strings.TrimSpace(input.SyncedAt) == "" {
		input.SyncedAt = normalizationFallback(input.UpdatedAt)
	}
	if strings.TrimSpace(input.PlacedAt) == "" {
		input.PlacedAt = input.SyncedAt
	}
	if strings.TrimSpace(input.CreatedAt) == "" {
		input.CreatedAt = input.UpdatedAt
	}
	return input
}

func normalizationFallback(value string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return normalizeTimestamp("")
}

func scanOrder(row rowScanner) (*Order, error) {
	var out Order
	if err := row.Scan(
		&out.ID, &out.ConnectionID, &out.ExternalOrderID, &out.Status,
		&out.Currency, &out.SubtotalMinor, &out.ShippingMinor, &out.TaxMinor,
		&out.TotalMinor, &out.BuyerName, &out.ShippingAddressJSON,
		&out.PlacedAt, &out.SyncedAt, &out.CreatedAt, &out.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &out, nil
}

func scanOrderItem(row rowScanner) (*OrderItem, error) {
	var (
		out       OrderItem
		productID sql.NullString
		sku       sql.NullString
		costMinor sql.NullInt64
	)
	if err := row.Scan(
		&out.ID, &out.OrderID, &out.ExternalLineID, &productID,
		&out.Title, &sku, &out.Quantity, &out.UnitPriceMinor, &costMinor,
	); err != nil {
		return nil, err
	}
	if productID.Valid {
		v := productID.String
		out.OpsProductID = &v
	}
	if sku.Valid {
		v := sku.String
		out.SKU = &v
	}
	if costMinor.Valid {
		v := costMinor.Int64
		out.CostMinor = &v
	}
	return &out, nil
}

// UpsertOrder upserts an order by (connection_id, external_order_id) and syncs
// its items atomically. A nil items slice leaves existing items untouched; a
// non-nil slice replaces the item set while retaining local cost/product links
// on matching external lines. Local supplier links are never modified.
func (r *Repository) UpsertOrder(ctx context.Context, input Order, items []OrderItem) (*Order, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops order repository: database is nil")
	}
	if strings.TrimSpace(input.ConnectionID) == "" {
		return nil, fmt.Errorf("upsert order: connection_id is required")
	}
	if strings.TrimSpace(input.ExternalOrderID) == "" {
		return nil, fmt.Errorf("upsert order: external_order_id is required")
	}
	input = normalizeOrder(input)

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("upsert order %q: begin: %w", input.ExternalOrderID, err)
	}
	defer func() { _ = tx.Rollback() }()

	var existingID string
	err = tx.QueryRowContext(ctx,
		`SELECT id FROM orders WHERE connection_id = ? AND external_order_id = ?`,
		input.ConnectionID, input.ExternalOrderID,
	).Scan(&existingID)

	orderID := input.ID
	if errors.Is(err, sql.ErrNoRows) {
		if strings.TrimSpace(orderID) == "" {
			orderID = newID("ord")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO orders (
				id, connection_id, external_order_id, status, currency,
				subtotal_minor, shipping_minor, tax_minor, total_minor,
				buyer_name, shipping_address_json, placed_at, synced_at,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			orderID, input.ConnectionID, input.ExternalOrderID, input.Status, input.Currency,
			input.SubtotalMinor, input.ShippingMinor, input.TaxMinor, input.TotalMinor,
			input.BuyerName, input.ShippingAddressJSON, input.PlacedAt, input.SyncedAt,
			input.CreatedAt, input.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("insert order %q: %w", input.ExternalOrderID, err)
		}
	} else if err != nil {
		return nil, fmt.Errorf("lookup order %q: %w", input.ExternalOrderID, err)
	} else {
		orderID = existingID
		if _, err := tx.ExecContext(ctx, `
			UPDATE orders SET
				status = ?, currency = ?, subtotal_minor = ?, shipping_minor = ?,
				tax_minor = ?, total_minor = ?, buyer_name = ?,
				shipping_address_json = ?, placed_at = ?, synced_at = ?,
				updated_at = ?
			WHERE id = ?`,
			input.Status, input.Currency, input.SubtotalMinor, input.ShippingMinor,
			input.TaxMinor, input.TotalMinor, input.BuyerName,
			input.ShippingAddressJSON, input.PlacedAt, input.SyncedAt,
			input.UpdatedAt, orderID,
		); err != nil {
			return nil, fmt.Errorf("update order %q: %w", input.ExternalOrderID, err)
		}
	}

	if items != nil {
		if err := syncOrderItems(ctx, tx, orderID, items); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("upsert order %q: commit: %w", input.ExternalOrderID, err)
	}
	return r.GetOrder(ctx, orderID)
}

func syncOrderItems(ctx context.Context, tx *sql.Tx, orderID string, items []OrderItem) error {
	existing := make(map[string]OrderItem)
	rows, err := tx.QueryContext(ctx, "SELECT "+orderItemColumns+" FROM order_items WHERE order_id = ?", orderID)
	if err != nil {
		return fmt.Errorf("load order items for %q: %w", orderID, err)
	}
	for rows.Next() {
		item, err := scanOrderItem(rows)
		if err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan order item for %q: %w", orderID, err)
		}
		existing[item.ExternalLineID] = *item
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("load order items for %q: %w", orderID, err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close order items for %q: %w", orderID, err)
	}

	seen := make(map[string]struct{}, len(items))
	lineIDs := make([]any, 0, len(items))
	for _, item := range items {
		lineID := strings.TrimSpace(item.ExternalLineID)
		if lineID == "" {
			return fmt.Errorf("upsert order %q: external_line_id is required", orderID)
		}
		if _, dup := seen[lineID]; dup {
			return fmt.Errorf("upsert order %q: duplicate external_line_id %q", orderID, lineID)
		}
		seen[lineID] = struct{}{}
		lineIDs = append(lineIDs, lineID)

		quantity := item.Quantity
		if quantity <= 0 {
			quantity = 1
		}
		opsProductID := item.OpsProductID
		costMinor := item.CostMinor
		itemID := item.ID
		if prev, ok := existing[lineID]; ok {
			if strings.TrimSpace(itemID) == "" {
				itemID = prev.ID
			}
			if opsProductID == nil || strings.TrimSpace(*opsProductID) == "" {
				opsProductID = prev.OpsProductID
			}
			if costMinor == nil {
				costMinor = prev.CostMinor
			}
		}
		if strings.TrimSpace(itemID) == "" {
			itemID = orderID + ":" + lineID
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO order_items (
				id, order_id, external_line_id, ops_product_id, title, sku,
				quantity, unit_price_minor, cost_minor
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(order_id, external_line_id) DO UPDATE SET
				ops_product_id = excluded.ops_product_id,
				title = excluded.title,
				sku = excluded.sku,
				quantity = excluded.quantity,
				unit_price_minor = excluded.unit_price_minor,
				cost_minor = excluded.cost_minor`,
			itemID, orderID, lineID, nullStringValue(opsProductID), item.Title,
			nullStringValue(item.SKU), quantity, item.UnitPriceMinor, nullInt64Value(costMinor),
		); err != nil {
			return fmt.Errorf("upsert order item %q: %w", lineID, err)
		}
	}

	if len(lineIDs) == 0 {
		if _, err := tx.ExecContext(ctx, "DELETE FROM order_items WHERE order_id = ?", orderID); err != nil {
			return fmt.Errorf("clear order items for %q: %w", orderID, err)
		}
		return nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(lineIDs)), ",")
	deleteArgs := make([]any, 0, len(lineIDs)+1)
	deleteArgs = append(deleteArgs, orderID)
	deleteArgs = append(deleteArgs, lineIDs...)
	if _, err := tx.ExecContext(ctx,
		"DELETE FROM order_items WHERE order_id = ? AND external_line_id NOT IN ("+placeholders+")",
		deleteArgs...,
	); err != nil {
		return fmt.Errorf("prune order items for %q: %w", orderID, err)
	}
	return nil
}

// GetOrder returns an order with its items.
func (r *Repository) GetOrder(ctx context.Context, id string) (*Order, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops order repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+orderColumns+" FROM orders WHERE id = ?", id,
	)
	out, err := scanOrder(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get order %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get order %q: %w", id, err)
	}
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+orderItemColumns+" FROM order_items WHERE order_id = ? ORDER BY external_line_id ASC",
		id,
	)
	if err != nil {
		return nil, fmt.Errorf("list order items for %q: %w", id, err)
	}
	defer rows.Close()
	out.Items = make([]OrderItem, 0)
	for rows.Next() {
		item, err := scanOrderItem(rows)
		if err != nil {
			return nil, fmt.Errorf("scan order item for %q: %w", id, err)
		}
		out.Items = append(out.Items, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list order items for %q: %w", id, err)
	}
	return out, nil
}

// ListOrders lists orders matching filter ordered by placed_at descending.
func (r *Repository) ListOrders(ctx context.Context, filter OrderFilter) ([]Order, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops order repository: database is nil")
	}
	query := "SELECT " + orderColumns + " FROM orders WHERE 1 = 1"
	args := make([]any, 0, 8)
	if connectionID := strings.TrimSpace(filter.ConnectionID); connectionID != "" {
		query += " AND connection_id = ?"
		args = append(args, connectionID)
	}
	if status := strings.ToLower(strings.TrimSpace(filter.Status)); status != "" {
		query += " AND lower(status) = ?"
		args = append(args, status)
	}
	if q := strings.ToLower(strings.TrimSpace(filter.Query)); q != "" {
		like := "%" + q + "%"
		query += " AND (lower(external_order_id) LIKE ? OR lower(buyer_name) LIKE ? OR lower(id) LIKE ?)"
		args = append(args, like, like, like)
	}
	query += " ORDER BY placed_at DESC, created_at DESC, id ASC"
	if filter.Limit > 0 {
		query += " LIMIT ? OFFSET ?"
		args = append(args, filter.Limit, filter.Offset)
	} else if filter.Offset > 0 {
		query += " LIMIT -1 OFFSET ?"
		args = append(args, filter.Offset)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list orders: %w", err)
	}
	defer rows.Close()
	out := make([]Order, 0)
	for rows.Next() {
		item, err := scanOrder(rows)
		if err != nil {
			return nil, fmt.Errorf("scan order: %w", err)
		}
		out = append(out, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list orders: %w", err)
	}
	return out, nil
}

// LinkSupplier creates or replaces the local supplier link for an order.
func (r *Repository) LinkSupplier(ctx context.Context, link OrderSupplierLink) (*OrderSupplierLink, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("ops order repository: database is nil")
	}
	return supplier.New(r.db).SetOrderLink(ctx, link)
}
