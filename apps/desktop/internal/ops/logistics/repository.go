package logistics

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// Repository provides SQL access to shipping quote requests, quotes and shipments.
type Repository struct {
	db  *sql.DB
	now func() time.Time
}

// New creates a logistics repository backed by db.
func New(db *sql.DB) *Repository {
	return &Repository{db: db, now: time.Now}
}

const quoteRequestColumns = `id, order_id, origin_json, destination_json, weight_grams,
	dimensions_json, requirements_json, status, requested_at`

const quoteColumns = `id, request_id, provider, service_code, carrier_name, currency,
	total_minor, breakdown_json, eta_min_days, eta_max_days, valid_until, raw_json,
	status, created_at`

const shipmentColumns = `id, order_id, quote_id, carrier, tracking_number, status,
	shipped_at, external_sync_status, idempotency_key, last_error, created_at, updated_at`

type rowScanner interface {
	Scan(dest ...any) error
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func (r *Repository) currentTime() time.Time {
	if r != nil && r.now != nil {
		return r.now()
	}
	return time.Now()
}

func requireDB(db *sql.DB) error {
	if db == nil {
		return fmt.Errorf("ops logistics repository: database is nil")
	}
	return nil
}

func nullableString(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}

func scanQuoteRequest(row rowScanner) (*QuoteRequest, error) {
	var out QuoteRequest
	if err := row.Scan(
		&out.ID, &out.OrderID, &out.OriginJSON, &out.DestinationJSON,
		&out.WeightGrams, &out.DimensionsJSON, &out.RequirementsJSON,
		&out.Status, &out.RequestedAt,
	); err != nil {
		return nil, err
	}
	return &out, nil
}

func scanQuote(row rowScanner) (*Quote, error) {
	var (
		out    Quote
		etaMin sql.NullInt64
		etaMax sql.NullInt64
	)
	if err := row.Scan(
		&out.ID, &out.RequestID, &out.Provider, &out.ServiceCode,
		&out.CarrierName, &out.Currency, &out.TotalMinor, &out.BreakdownJSON,
		&etaMin, &etaMax, &out.ValidUntil, &out.RawJSON, &out.Status,
		&out.CreatedAt,
	); err != nil {
		return nil, err
	}
	if etaMin.Valid {
		v := int(etaMin.Int64)
		out.ETAMinDays = &v
	}
	if etaMax.Valid {
		v := int(etaMax.Int64)
		out.ETAMaxDays = &v
	}
	return &out, nil
}

func scanShipment(row rowScanner) (*Shipment, error) {
	var (
		out       Shipment
		quoteID   sql.NullString
		shippedAt sql.NullString
		lastError sql.NullString
	)
	if err := row.Scan(
		&out.ID, &out.OrderID, &quoteID, &out.Carrier, &out.TrackingNumber,
		&out.Status, &shippedAt, &out.ExternalSyncStatus, &out.IdempotencyKey,
		&lastError, &out.CreatedAt, &out.UpdatedAt,
	); err != nil {
		return nil, err
	}
	if quoteID.Valid {
		out.QuoteID = quoteID.String
	}
	if shippedAt.Valid {
		out.ShippedAt = shippedAt.String
	}
	if lastError.Valid {
		out.LastError = lastError.String
	}
	return &out, nil
}

func recordAudit(ctx context.Context, exec execer, aggregateType, aggregateID, action string, payload map[string]any, now time.Time) error {
	if payload == nil {
		payload = map[string]any{}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte("{}")
	}
	_, err = exec.ExecContext(ctx, `
		INSERT INTO audit_events (id, workspace, aggregate_type, aggregate_id, action, payload_json, created_at)
		VALUES (?, 'ops', ?, ?, ?, ?, ?)`,
		newID("audit"), aggregateType, aggregateID, action, string(raw), now.UTC().Format(time.RFC3339),
	)
	if err != nil {
		return fmt.Errorf("record audit %s/%s %s: %w", aggregateType, aggregateID, action, err)
	}
	return nil
}

// CreateRequest inserts a shipping quote request and records an audit event.
func (r *Repository) CreateRequest(ctx context.Context, input QuoteRequest) (*QuoteRequest, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.OrderID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId is required")
	}
	if input.WeightGrams <= 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "weightGrams must be greater than 0", apperr.WithContext(map[string]any{"weightGrams": input.WeightGrams}))
	}
	now := r.currentTime().UTC()
	input.ID = strings.TrimSpace(input.ID)
	if input.ID == "" {
		input.ID = newID("qreq")
	}
	input.OriginJSON = jsonOrEmpty(input.OriginJSON)
	input.DestinationJSON = jsonOrEmpty(input.DestinationJSON)
	input.DimensionsJSON = jsonOrEmpty(input.DimensionsJSON)
	input.RequirementsJSON = jsonOrEmpty(input.RequirementsJSON)
	if strings.TrimSpace(input.Status) == "" {
		input.Status = RequestStatusPending
	}
	if strings.TrimSpace(input.RequestedAt) == "" {
		input.RequestedAt = now.Format(time.RFC3339)
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("create quote request: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO shipping_quote_requests (
			id, order_id, origin_json, destination_json, weight_grams,
			dimensions_json, requirements_json, status, requested_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		input.ID, input.OrderID, input.OriginJSON, input.DestinationJSON,
		input.WeightGrams, input.DimensionsJSON, input.RequirementsJSON,
		input.Status, input.RequestedAt,
	); err != nil {
		return nil, fmt.Errorf("insert quote request %q: %w", input.ID, err)
	}
	if err := recordAudit(ctx, tx, "shipping_quote_request", input.ID, "request.created", map[string]any{
		"orderId":     input.OrderID,
		"weightGrams": input.WeightGrams,
		"status":      input.Status,
	}, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("create quote request %q: commit: %w", input.ID, err)
	}
	return &input, nil
}

// SaveQuotes stores quote snapshots atomically. Existing quote ids are never
// overwritten so historical quote and breakdown snapshots remain immutable.
func (r *Repository) SaveQuotes(ctx context.Context, quotes []Quote) error {
	if r == nil {
		return requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return err
	}
	if len(quotes) == 0 {
		return nil
	}
	now := r.currentTime().UTC()
	normalized := make([]Quote, 0, len(quotes))
	for _, quote := range quotes {
		if strings.TrimSpace(quote.RequestID) == "" {
			return apperr.New(apperr.CodeInvalidInput, "quote requestId is required", apperr.WithContext(map[string]any{"quoteId": quote.ID}))
		}
		if strings.TrimSpace(quote.Status) == "" {
			quote.Status = QuoteStatusAvailable
		}
		if err := ValidateQuote(quote); err != nil {
			return err
		}
		if strings.TrimSpace(quote.ID) == "" {
			quote.ID = newID("quote")
		}
		if strings.TrimSpace(quote.Currency) == "" {
			quote.Currency = "USD"
		}
		quote.BreakdownJSON = jsonOrEmpty(quote.BreakdownJSON)
		if strings.TrimSpace(quote.RawJSON) == "" {
			if strings.TrimSpace(quote.Warning) != "" {
				raw, _ := json.Marshal(map[string]string{"warning": quote.Warning})
				quote.RawJSON = string(raw)
			} else {
				quote.RawJSON = "{}"
			}
		}
		if strings.TrimSpace(quote.CreatedAt) == "" {
			quote.CreatedAt = now.Format(time.RFC3339)
		}
		normalized = append(normalized, quote)
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("save quotes: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, quote := range normalized {
		result, err := tx.ExecContext(ctx, `
			INSERT INTO shipping_quotes (
				id, request_id, provider, service_code, carrier_name, currency,
				total_minor, breakdown_json, eta_min_days, eta_max_days,
				valid_until, raw_json, status, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO NOTHING`,
			quote.ID, quote.RequestID, quote.Provider, quote.ServiceCode,
			quote.CarrierName, quote.Currency, quote.TotalMinor, quote.BreakdownJSON,
			nullableInt(quote.ETAMinDays), nullableInt(quote.ETAMaxDays),
			quote.ValidUntil, quote.RawJSON, quote.Status, quote.CreatedAt,
		)
		if err != nil {
			return fmt.Errorf("insert quote %q: %w", quote.ID, err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("insert quote %q rows affected: %w", quote.ID, err)
		}
		if affected == 0 {
			continue
		}
		if err := recordAudit(ctx, tx, "shipping_quote", quote.ID, "quote.saved", map[string]any{
			"requestId":  quote.RequestID,
			"provider":   quote.Provider,
			"totalMinor": quote.TotalMinor,
			"currency":   quote.Currency,
			"status":     quote.Status,
		}, now); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("save quotes: commit: %w", err)
	}
	return nil
}

func nullableInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

// ListQuotes returns quotes for a request ordered by total_minor ascending,
// with failed quotes last.
func (r *Repository) ListQuotes(ctx context.Context, requestID string) ([]Quote, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(requestID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "requestId is required")
	}
	rows, err := r.db.QueryContext(ctx, `SELECT `+quoteColumns+`
		FROM shipping_quotes
		WHERE request_id = ?
		ORDER BY CASE WHEN status = 'failed' THEN 1 ELSE 0 END ASC,
			total_minor ASC, created_at ASC, id ASC`, requestID)
	if err != nil {
		return nil, fmt.Errorf("list quotes for request %q: %w", requestID, err)
	}
	defer func() { _ = rows.Close() }()
	out := make([]Quote, 0)
	for rows.Next() {
		quote, err := scanQuote(rows)
		if err != nil {
			return nil, fmt.Errorf("scan quote for request %q: %w", requestID, err)
		}
		out = append(out, *quote)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list quotes for request %q: %w", requestID, err)
	}
	return out, nil
}

// GetLatestRequestForOrder returns the newest quote request for an order.
func (r *Repository) GetLatestRequestForOrder(ctx context.Context, orderID string) (*QuoteRequest, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(orderID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId is required")
	}
	row := r.db.QueryRowContext(ctx, `SELECT `+quoteRequestColumns+`
		FROM shipping_quote_requests
		WHERE order_id = ?
		ORDER BY requested_at DESC, rowid DESC
		LIMIT 1`, orderID)
	out, err := scanQuoteRequest(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, sql.ErrNoRows
		}
		return nil, fmt.Errorf("get latest quote request for order %q: %w", orderID, err)
	}
	return out, nil
}

// GetShipmentByOrder returns the single shipment for an order.
func (r *Repository) GetShipmentByOrder(ctx context.Context, orderID string) (*Shipment, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(orderID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId is required")
	}
	row := r.db.QueryRowContext(ctx, `SELECT `+shipmentColumns+`
		FROM shipments WHERE order_id = ?`, orderID)
	out, err := scanShipment(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, sql.ErrNoRows
		}
		return nil, fmt.Errorf("get shipment for order %q: %w", orderID, err)
	}
	return out, nil
}

// SelectQuoteInput describes selecting a quote and creating/updating its order shipment.
type SelectQuoteInput struct {
	QuoteID        string
	OrderID        string
	Carrier        string
	TrackingNumber string
	ShippedAt      string
}

func upsertShipmentTx(ctx context.Context, tx *sql.Tx, input Shipment, now time.Time) (*Shipment, error) {
	if strings.TrimSpace(input.OrderID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId is required")
	}
	existing, err := scanShipment(tx.QueryRowContext(ctx, `SELECT `+shipmentColumns+`
		FROM shipments WHERE order_id = ?`, input.OrderID))
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("lookup shipment for order %q: %w", input.OrderID, err)
	}
	var saved Shipment
	if existing != nil {
		saved = *existing
		if strings.TrimSpace(input.QuoteID) != "" {
			saved.QuoteID = input.QuoteID
		}
		if strings.TrimSpace(input.Carrier) != "" {
			saved.Carrier = input.Carrier
		}
		if strings.TrimSpace(input.TrackingNumber) != "" {
			saved.TrackingNumber = input.TrackingNumber
		}
		if strings.TrimSpace(input.Status) != "" {
			saved.Status = input.Status
		}
		if strings.TrimSpace(input.ShippedAt) != "" {
			saved.ShippedAt = input.ShippedAt
		}
		if strings.TrimSpace(input.ExternalSyncStatus) != "" {
			saved.ExternalSyncStatus = input.ExternalSyncStatus
		}
		if strings.TrimSpace(input.IdempotencyKey) != "" {
			saved.IdempotencyKey = input.IdempotencyKey
		}
		saved.LastError = input.LastError
		if strings.TrimSpace(input.UpdatedAt) != "" {
			saved.UpdatedAt = input.UpdatedAt
		} else {
			saved.UpdatedAt = now.Format(time.RFC3339)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE shipments SET
				quote_id = ?, carrier = ?, tracking_number = ?, status = ?,
				shipped_at = ?, external_sync_status = ?, idempotency_key = ?,
				last_error = ?, updated_at = ?
			WHERE id = ?`,
			nullableString(saved.QuoteID), saved.Carrier, saved.TrackingNumber,
			saved.Status, nullableString(saved.ShippedAt), saved.ExternalSyncStatus,
			saved.IdempotencyKey, nullableString(saved.LastError), saved.UpdatedAt,
			saved.ID,
		); err != nil {
			return nil, fmt.Errorf("update shipment %q: %w", saved.ID, err)
		}
	} else {
		saved = input
		if strings.TrimSpace(saved.ID) == "" {
			saved.ID = newID("ship")
		}
		if strings.TrimSpace(saved.Status) == "" {
			saved.Status = ShipmentStatusPending
		}
		if strings.TrimSpace(saved.ExternalSyncStatus) == "" {
			saved.ExternalSyncStatus = ShipmentSyncNotSynced
		}
		if strings.TrimSpace(saved.IdempotencyKey) == "" {
			saved.IdempotencyKey = "shipment:" + saved.ID
		}
		if strings.TrimSpace(saved.CreatedAt) == "" {
			saved.CreatedAt = now.Format(time.RFC3339)
		}
		if strings.TrimSpace(saved.UpdatedAt) == "" {
			saved.UpdatedAt = saved.CreatedAt
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO shipments (
				id, order_id, quote_id, carrier, tracking_number, status,
				shipped_at, external_sync_status, idempotency_key, last_error,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			saved.ID, saved.OrderID, nullableString(saved.QuoteID), saved.Carrier,
			saved.TrackingNumber, saved.Status, nullableString(saved.ShippedAt),
			saved.ExternalSyncStatus, saved.IdempotencyKey, nullableString(saved.LastError),
			saved.CreatedAt, saved.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("insert shipment for order %q: %w", saved.OrderID, err)
		}
	}
	if err := recordAudit(ctx, tx, "shipment", saved.ID, "shipment.saved", map[string]any{
		"orderId":            saved.OrderID,
		"quoteId":            saved.QuoteID,
		"carrier":            saved.Carrier,
		"status":             saved.Status,
		"externalSyncStatus": saved.ExternalSyncStatus,
	}, now); err != nil {
		return nil, err
	}
	return &saved, nil
}

// UpsertShipment creates or updates the single shipment for an order. The
// existing shipment id, created_at and idempotency key are preserved on update
// unless a new idempotency key is explicitly supplied.
func (r *Repository) UpsertShipment(ctx context.Context, input Shipment) (*Shipment, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.OrderID) == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId is required")
	}
	now := r.currentTime().UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("upsert shipment: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := upsertShipmentTx(ctx, tx, input, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("upsert shipment for order %q: commit: %w", input.OrderID, err)
	}
	return r.GetShipmentByOrder(ctx, input.OrderID)
}

// SelectQuote atomically validates that a quote belongs to the expected order
// and is selectable, replaces any prior selected quote for the order, upserts
// the order shipment, and records audit events in one transaction. Any failure
// rolls the whole selection back.
func (r *Repository) SelectQuote(ctx context.Context, input SelectQuoteInput) (*Shipment, error) {
	if r == nil {
		return nil, requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return nil, err
	}
	quoteID := strings.TrimSpace(input.QuoteID)
	if quoteID == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "quoteId is required")
	}
	now := r.currentTime().UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("select quote: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		quoteStatus  string
		validUntil   string
		requestID    string
		quoteOrderID string
		carrierName  string
		serviceCode  string
	)
	err = tx.QueryRowContext(ctx, `
		SELECT q.status, q.valid_until, q.request_id, r.order_id, q.carrier_name, q.service_code
		FROM shipping_quotes q
		JOIN shipping_quote_requests r ON r.id = q.request_id
		WHERE q.id = ?`, quoteID,
	).Scan(&quoteStatus, &validUntil, &requestID, &quoteOrderID, &carrierName, &serviceCode)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, apperr.New(apperr.CodeNotFound, "quote not found", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if err != nil {
		return nil, fmt.Errorf("lookup quote %q for selection: %w", quoteID, err)
	}
	if providedOrderID := strings.TrimSpace(input.OrderID); providedOrderID != "" && providedOrderID != quoteOrderID {
		return nil, apperr.New(apperr.CodeInvalidInput, "orderId does not match quote", apperr.WithContext(map[string]any{"orderId": providedOrderID, "quoteId": quoteID}))
	}
	if quoteStatus == QuoteStatusFailed {
		return nil, apperr.New(apperr.CodeInvalidInput, "failed quote cannot be selected", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if quoteStatus == QuoteStatusExpired || IsExpired(now, validUntil) {
		if quoteStatus != QuoteStatusExpired {
			if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusExpired, quoteID); err != nil {
				return nil, fmt.Errorf("mark quote %q expired: %w", quoteID, err)
			}
		}
		if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.expired", map[string]any{
			"previousStatus": quoteStatus,
			"status":         QuoteStatusExpired,
			"reason":         "expired_selection_rejected",
		}, now); err != nil {
			return nil, err
		}
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("reject expired selection %q: commit: %w", quoteID, err)
		}
		return nil, apperr.New(apperr.CodeConflict, "quote is expired; request new quotes or confirm explicitly", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}

	// Deselect any previous selection across all quote requests for this order.
	oldRows, err := tx.QueryContext(ctx, `
		SELECT q.id FROM shipping_quotes q
		JOIN shipping_quote_requests r ON r.id = q.request_id
		WHERE r.order_id = ? AND q.status = ? AND q.id <> ?`, quoteOrderID, QuoteStatusSelected, quoteID)
	if err != nil {
		return nil, fmt.Errorf("list previous selected quotes for order %q: %w", quoteOrderID, err)
	}
	oldSelected := make([]string, 0)
	for oldRows.Next() {
		var oldID string
		if err := oldRows.Scan(&oldID); err != nil {
			_ = oldRows.Close()
			return nil, fmt.Errorf("scan previous selected quote for order %q: %w", quoteOrderID, err)
		}
		oldSelected = append(oldSelected, oldID)
	}
	if err := oldRows.Err(); err != nil {
		_ = oldRows.Close()
		return nil, fmt.Errorf("list previous selected quotes for order %q: %w", quoteOrderID, err)
	}
	if err := oldRows.Close(); err != nil {
		return nil, fmt.Errorf("close previous selected quotes for order %q: %w", quoteOrderID, err)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE status = ? AND id <> ? AND request_id IN (SELECT id FROM shipping_quote_requests WHERE order_id = ?)",
		QuoteStatusAvailable, QuoteStatusSelected, quoteID, quoteOrderID); err != nil {
		return nil, fmt.Errorf("deselect previous quotes for order %q: %w", quoteOrderID, err)
	}
	for _, oldID := range oldSelected {
		if err := recordAudit(ctx, tx, "shipping_quote", oldID, "quote.deselected", map[string]any{
			"previousStatus": QuoteStatusSelected,
			"status":         QuoteStatusAvailable,
			"reason":         "replaced",
			"orderId":        quoteOrderID,
			"replacedBy":     quoteID,
		}, now); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusSelected, quoteID); err != nil {
		return nil, fmt.Errorf("mark quote %q selected: %w", quoteID, err)
	}
	if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.selected", map[string]any{
		"previousStatus": quoteStatus,
		"status":         QuoteStatusSelected,
		"requestId":      requestID,
		"orderId":        quoteOrderID,
	}, now); err != nil {
		return nil, err
	}

	carrier := strings.TrimSpace(input.Carrier)
	if carrier == "" {
		carrier = strings.TrimSpace(carrierName)
	}
	if carrier == "" {
		carrier = strings.TrimSpace(serviceCode)
	}
	if _, err := upsertShipmentTx(ctx, tx, Shipment{
		OrderID:        quoteOrderID,
		QuoteID:        quoteID,
		Carrier:        carrier,
		TrackingNumber: strings.TrimSpace(input.TrackingNumber),
		ShippedAt:      strings.TrimSpace(input.ShippedAt),
	}, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("select quote %q: commit: %w", quoteID, err)
	}
	return r.GetShipmentByOrder(ctx, quoteOrderID)
}

// MarkQuoteExpired marks a quote as expired and records an audit event.
func (r *Repository) MarkQuoteExpired(ctx context.Context, quoteID string) error {
	if r == nil {
		return requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return err
	}
	if strings.TrimSpace(quoteID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "quoteId is required")
	}
	now := r.currentTime().UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("mark quote expired: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var status string
	if err := tx.QueryRowContext(ctx, "SELECT status FROM shipping_quotes WHERE id = ?", quoteID).Scan(&status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.CodeNotFound, "quote not found", apperr.WithContext(map[string]any{"quoteId": quoteID}))
		}
		return fmt.Errorf("lookup quote %q: %w", quoteID, err)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusExpired, quoteID); err != nil {
		return fmt.Errorf("mark quote %q expired: %w", quoteID, err)
	}
	if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.expired", map[string]any{
		"previousStatus": status,
		"status":         QuoteStatusExpired,
	}, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("mark quote %q expired: commit: %w", quoteID, err)
	}
	return nil
}

// RejectExpiredSelection verifies that a quote can still be selected. Expired
// quotes are marked expired and rejected with a conflict error.
func (r *Repository) RejectExpiredSelection(ctx context.Context, quoteID string) error {
	if r == nil {
		return requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return err
	}
	if strings.TrimSpace(quoteID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "quoteId is required")
	}
	now := r.currentTime().UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("reject expired selection: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var status, validUntil string
	if err := tx.QueryRowContext(ctx, "SELECT status, valid_until FROM shipping_quotes WHERE id = ?", quoteID).Scan(&status, &validUntil); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.CodeNotFound, "quote not found", apperr.WithContext(map[string]any{"quoteId": quoteID}))
		}
		return fmt.Errorf("lookup quote %q: %w", quoteID, err)
	}
	if status == QuoteStatusFailed {
		return apperr.New(apperr.CodeInvalidInput, "failed quote cannot be selected", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if status == QuoteStatusExpired || IsExpired(now, validUntil) {
		if status != QuoteStatusExpired {
			if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusExpired, quoteID); err != nil {
				return fmt.Errorf("mark quote %q expired: %w", quoteID, err)
			}
		}
		if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.expired", map[string]any{
			"previousStatus": status,
			"status":         QuoteStatusExpired,
			"reason":         "expired_selection_rejected",
		}, now); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("reject expired selection %q: commit: %w", quoteID, err)
		}
		return apperr.New(apperr.CodeConflict, "quote is expired; request new quotes or confirm explicitly", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("reject expired selection %q: commit: %w", quoteID, err)
	}
	return nil
}

// MarkQuoteSelected marks a non-expired quote as selected. Expired quotes are
// rejected and transitioned to the expired status instead.
func (r *Repository) MarkQuoteSelected(ctx context.Context, quoteID string) error {
	if r == nil {
		return requireDB(nil)
	}
	if err := requireDB(r.db); err != nil {
		return err
	}
	if strings.TrimSpace(quoteID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "quoteId is required")
	}
	now := r.currentTime().UTC()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("mark quote selected: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var status, validUntil string
	if err := tx.QueryRowContext(ctx, "SELECT status, valid_until FROM shipping_quotes WHERE id = ?", quoteID).Scan(&status, &validUntil); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.CodeNotFound, "quote not found", apperr.WithContext(map[string]any{"quoteId": quoteID}))
		}
		return fmt.Errorf("lookup quote %q: %w", quoteID, err)
	}
	if status == QuoteStatusFailed {
		return apperr.New(apperr.CodeInvalidInput, "failed quote cannot be selected", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if status == QuoteStatusExpired || IsExpired(now, validUntil) {
		if status != QuoteStatusExpired {
			if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusExpired, quoteID); err != nil {
				return fmt.Errorf("mark quote %q expired: %w", quoteID, err)
			}
		}
		if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.expired", map[string]any{
			"previousStatus": status,
			"status":         QuoteStatusExpired,
			"reason":         "expired_selection_rejected",
		}, now); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("mark expired selection %q: commit: %w", quoteID, err)
		}
		return apperr.New(apperr.CodeConflict, "quote is expired; request new quotes or confirm explicitly", apperr.WithContext(map[string]any{"quoteId": quoteID}))
	}
	if _, err := tx.ExecContext(ctx, "UPDATE shipping_quotes SET status = ? WHERE id = ?", QuoteStatusSelected, quoteID); err != nil {
		return fmt.Errorf("mark quote %q selected: %w", quoteID, err)
	}
	if err := recordAudit(ctx, tx, "shipping_quote", quoteID, "quote.selected", map[string]any{
		"previousStatus": status,
		"status":         QuoteStatusSelected,
	}, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("mark quote %q selected: commit: %w", quoteID, err)
	}
	return nil
}
