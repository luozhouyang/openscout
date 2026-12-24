package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// Connection mirrors a row in ops_channel_connections. It stores connection
// configuration and a secret reference only; raw tokens are never persisted.
type Connection struct {
	ID             string          `json:"id"`
	Platform       string          `json:"platform"`
	AuthMethod     string          `json:"authMethod"`
	ShopExternalID string          `json:"shopExternalId"`
	ShopName       string          `json:"shopName"`
	Marketplace    string          `json:"marketplace"`
	Currency       string          `json:"currency"`
	Status         string          `json:"status"`
	Scopes         []string        `json:"scopes"`
	Capabilities   map[string]bool `json:"capabilities"`
	TokenSecretRef *string         `json:"tokenSecretRef,omitempty"`
	LastVerifiedAt *string         `json:"lastVerifiedAt,omitempty"`
	LastError      *string         `json:"lastError,omitempty"`
	CreatedAt      string          `json:"createdAt"`
	UpdatedAt      string          `json:"updatedAt"`
}

// ConnectionFilter filters and paginates ListConnections.
type ConnectionFilter struct {
	Platform string `json:"platform,omitempty"`
	Status   string `json:"status,omitempty"`
	Query    string `json:"query,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// AuditEvent mirrors a row in audit_events.
type AuditEvent struct {
	ID            string `json:"id"`
	Workspace     string `json:"workspace"`
	AggregateType string `json:"aggregateType"`
	AggregateID   string `json:"aggregateId"`
	Action        string `json:"action"`
	PayloadJSON   string `json:"payloadJson"`
	CreatedAt     string `json:"createdAt"`
}

// Repository provides SQL access to operations store tables.
type Repository struct {
	db *sql.DB
}

// New creates an operations store repository.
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

func normalizeTimePointer(field string, value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	normalized, err := normalizeTime(field, *value)
	if err != nil {
		return nil, err
	}
	if normalized == "" {
		return nil, nil
	}
	return &normalized, nil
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
	v := ns.String
	return &v
}

func (r *Repository) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("ops store repository: database is nil")
	}
	return nil
}

func encodeScopes(scopes []string) (string, error) {
	if scopes == nil {
		scopes = []string{}
	}
	data, err := json.Marshal(scopes)
	if err != nil {
		return "", apperr.New(apperr.CodeInvalidInput, "scopes must be JSON serializable")
	}
	return string(data), nil
}

func decodeScopes(raw string) []string {
	var scopes []string
	if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &scopes) != nil || scopes == nil {
		return []string{}
	}
	return scopes
}

func encodeCapabilities(capabilities map[string]bool) (string, error) {
	if capabilities == nil {
		capabilities = map[string]bool{}
	}
	data, err := json.Marshal(capabilities)
	if err != nil {
		return "", apperr.New(apperr.CodeInvalidInput, "capabilities must be JSON serializable")
	}
	return string(data), nil
}

func decodeCapabilities(raw string) map[string]bool {
	var capabilities map[string]bool
	if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &capabilities) != nil || capabilities == nil {
		return map[string]bool{}
	}
	return capabilities
}

const connectionColumns = `id, platform_id, auth_method, shop_external_id, shop_name, marketplace,
	currency, status, scopes_json, capabilities_json, token_secret_ref,
	last_verified_at, last_error, created_at, updated_at`

type rowScanner interface {
	Scan(dest ...any) error
}

type sqlExecer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func scanConnection(row rowScanner) (*Connection, error) {
	var (
		out            Connection
		scopesJSON     string
		capabilities   string
		tokenSecretRef sql.NullString
		lastVerifiedAt sql.NullString
		lastError      sql.NullString
	)
	if err := row.Scan(
		&out.ID, &out.Platform, &out.AuthMethod, &out.ShopExternalID,
		&out.ShopName, &out.Marketplace, &out.Currency, &out.Status,
		&scopesJSON, &capabilities, &tokenSecretRef, &lastVerifiedAt,
		&lastError, &out.CreatedAt, &out.UpdatedAt,
	); err != nil {
		return nil, err
	}
	out.Scopes = decodeScopes(scopesJSON)
	out.Capabilities = decodeCapabilities(capabilities)
	out.TokenSecretRef = stringPointerFromNull(tokenSecretRef)
	out.LastVerifiedAt = stringPointerFromNull(lastVerifiedAt)
	out.LastError = stringPointerFromNull(lastError)
	return &out, nil
}

func (r *Repository) UpsertConnection(ctx context.Context, conn Connection) (*Connection, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("id", conn.ID); err != nil {
		return nil, err
	}
	if err := requireField("platform", conn.Platform); err != nil {
		return nil, err
	}
	if err := requireField("shopExternalId", conn.ShopExternalID); err != nil {
		return nil, err
	}
	conn.Platform = strings.TrimSpace(conn.Platform)
	conn.ShopExternalID = strings.TrimSpace(conn.ShopExternalID)
	conn.Marketplace = strings.TrimSpace(conn.Marketplace)
	if strings.TrimSpace(conn.AuthMethod) == "" {
		conn.AuthMethod = "oauth2"
	}
	if strings.TrimSpace(conn.Currency) == "" {
		conn.Currency = "USD"
	}
	if strings.TrimSpace(conn.Status) == "" {
		conn.Status = "disconnected"
	}
	scopesJSON, err := encodeScopes(conn.Scopes)
	if err != nil {
		return nil, err
	}
	capabilitiesJSON, err := encodeCapabilities(conn.Capabilities)
	if err != nil {
		return nil, err
	}
	createdAt, err := normalizeTime("createdAt", conn.CreatedAt)
	if err != nil {
		return nil, err
	}
	if createdAt == "" {
		createdAt = nowUTC()
	}
	updatedAt, err := normalizeTime("updatedAt", conn.UpdatedAt)
	if err != nil {
		return nil, err
	}
	if updatedAt == "" {
		updatedAt = nowUTC()
	}
	lastVerifiedAt, err := normalizeTimePointer("lastVerifiedAt", conn.LastVerifiedAt)
	if err != nil {
		return nil, err
	}

	if _, err := r.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO platforms (id, name, display_name, enabled, created_at)
		VALUES (?, ?, ?, 1, ?)`,
		conn.Platform, conn.Platform, conn.Platform, createdAt,
	); err != nil {
		return nil, fmt.Errorf("ensure platform %q: %w", conn.Platform, err)
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO ops_channel_connections (
			id, platform_id, auth_method, shop_external_id, shop_name, marketplace,
			currency, status, scopes_json, capabilities_json, token_secret_ref,
			last_verified_at, last_error, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(platform_id, shop_external_id, marketplace) DO UPDATE SET
			auth_method = excluded.auth_method,
			shop_name = excluded.shop_name,
			currency = excluded.currency,
			status = excluded.status,
			scopes_json = excluded.scopes_json,
			capabilities_json = excluded.capabilities_json,
			token_secret_ref = excluded.token_secret_ref,
			last_verified_at = excluded.last_verified_at,
			last_error = excluded.last_error,
			updated_at = excluded.updated_at
	`,
		conn.ID, conn.Platform, conn.AuthMethod, conn.ShopExternalID, conn.ShopName,
		conn.Marketplace, conn.Currency, conn.Status, scopesJSON, capabilitiesJSON,
		nullString(conn.TokenSecretRef), nullString(lastVerifiedAt), nullString(conn.LastError),
		createdAt, updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert connection %q: %w", conn.ID, err)
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+connectionColumns+" FROM ops_channel_connections WHERE platform_id = ? AND shop_external_id = ? AND marketplace = ?",
		conn.Platform, conn.ShopExternalID, conn.Marketplace,
	)
	saved, err := scanConnection(row)
	if err != nil {
		return nil, fmt.Errorf("read upserted connection %q: %w", conn.ID, err)
	}
	if err := r.recordAutoAudit(ctx, r.db, "connection", saved.ID, "connection.upserted", map[string]any{
		"platform":       saved.Platform,
		"authMethod":     saved.AuthMethod,
		"shopExternalId": saved.ShopExternalID,
		"shopName":       saved.ShopName,
		"marketplace":    saved.Marketplace,
		"currency":       saved.Currency,
		"status":         saved.Status,
	}, saved.UpdatedAt); err != nil {
		return nil, err
	}
	return saved, nil
}

func (r *Repository) GetConnection(ctx context.Context, id string) (*Connection, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("id", id); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+connectionColumns+" FROM ops_channel_connections WHERE id = ?", id,
	)
	conn, err := scanConnection(row)
	if err == sql.ErrNoRows {
		return nil, apperr.New(apperr.CodeNotFound, "connection not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get connection %q: %w", id, err)
	}
	return conn, nil
}

// GetConnectionByNaturalKey looks up a connection by its unique
// (platform, shopExternalId, marketplace) natural key.
func (r *Repository) GetConnectionByNaturalKey(ctx context.Context, platform, shopExternalID, marketplace string) (*Connection, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("platform", platform); err != nil {
		return nil, err
	}
	if err := requireField("shopExternalId", shopExternalID); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+connectionColumns+" FROM ops_channel_connections WHERE platform_id = ? AND shop_external_id = ? AND marketplace = ?",
		strings.TrimSpace(platform), strings.TrimSpace(shopExternalID), strings.TrimSpace(marketplace),
	)
	conn, err := scanConnection(row)
	if err == sql.ErrNoRows {
		return nil, apperr.New(apperr.CodeNotFound, "connection not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get connection by natural key: %w", err)
	}
	return conn, nil
}

// connectionWhere builds the shared WHERE clause and arguments used by
// ListConnections and CountConnections. It returns a clause beginning with
// " WHERE " when filters are present, or an empty string otherwise.
func connectionWhere(filter ConnectionFilter) (string, []any) {
	where := make([]string, 0, 3)
	args := make([]any, 0, 4)
	if platform := strings.TrimSpace(filter.Platform); platform != "" {
		where = append(where, "platform_id = ?")
		args = append(args, platform)
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		where = append(where, "status = ?")
		args = append(args, status)
	}
	if query := strings.ToLower(strings.TrimSpace(filter.Query)); query != "" {
		where = append(where, "(lower(shop_name) LIKE ? OR lower(platform_id) LIKE ? OR lower(shop_external_id) LIKE ? OR lower(marketplace) LIKE ?)")
		pattern := "%" + query + "%"
		args = append(args, pattern, pattern, pattern, pattern)
	}
	if len(where) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

func (r *Repository) ListConnections(ctx context.Context, filter ConnectionFilter) ([]Connection, error) {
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

	whereSQL, args := connectionWhere(filter)
	querySQL := "SELECT " + connectionColumns + " FROM ops_channel_connections" + whereSQL
	querySQL += " ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?"
	args = append(args, limit, filter.Offset)

	rows, err := r.db.QueryContext(ctx, querySQL, args...)
	if err != nil {
		return nil, fmt.Errorf("list connections: %w", err)
	}
	defer rows.Close()
	connections := make([]Connection, 0)
	for rows.Next() {
		conn, err := scanConnection(rows)
		if err != nil {
			return nil, fmt.Errorf("scan connection: %w", err)
		}
		connections = append(connections, *conn)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate connections: %w", err)
	}
	return connections, nil
}

// CountConnections returns the total number of connections matching the
// filter, ignoring Limit and Offset.
func (r *Repository) CountConnections(ctx context.Context, filter ConnectionFilter) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	whereSQL, args := connectionWhere(filter)
	querySQL := "SELECT COUNT(*) FROM ops_channel_connections" + whereSQL
	var total int
	if err := r.db.QueryRowContext(ctx, querySQL, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("count connections: %w", err)
	}
	return total, nil
}

func (r *Repository) DeleteConnection(ctx context.Context, id string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if err := requireField("id", id); err != nil {
		return err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin delete connection %q: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, "DELETE FROM ops_order_supplier_links WHERE connection_id = ?", id); err != nil {
		return fmt.Errorf("delete connection supplier links %q: %w", id, err)
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM ops_channel_connections WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete connection %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("delete connection %q: %w", id, err)
	}
	if affected > 0 {
		if err := r.recordAutoAudit(ctx, tx, "connection", id, "connection.deleted", map[string]any{"id": id}, nowUTC()); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit delete connection %q: %w", id, err)
	}
	return nil
}

// UpdateConnectionStatus updates the connection lifecycle state. A nil
// lastVerifiedAt preserves the previous verification timestamp; an empty
// lastError clears the error column.
func (r *Repository) UpdateConnectionStatus(ctx context.Context, id, status, lastError string, lastVerifiedAt *string, at string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if err := requireField("id", id); err != nil {
		return err
	}
	if err := requireField("status", status); err != nil {
		return err
	}
	normalizedAt, err := normalizeTime("at", at)
	if err != nil {
		return err
	}
	if normalizedAt == "" {
		normalizedAt = nowUTC()
	}
	normalizedVerified, err := normalizeTimePointer("lastVerifiedAt", lastVerifiedAt)
	if err != nil {
		return err
	}
	var lastErrValue any
	if strings.TrimSpace(lastError) != "" {
		lastErrValue = lastError
	}
	result, err := r.db.ExecContext(ctx, `
		UPDATE ops_channel_connections
		SET status = ?, last_error = ?, last_verified_at = COALESCE(?, last_verified_at), updated_at = ?
		WHERE id = ?
	`, status, lastErrValue, nullString(normalizedVerified), normalizedAt, id)
	if err != nil {
		return fmt.Errorf("update connection status %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("update connection status %q: %w", id, err)
	}
	if affected == 0 {
		return apperr.New(apperr.CodeNotFound, "connection not found")
	}
	return r.recordAutoAudit(ctx, r.db, "connection", id, "connection.status_updated", map[string]any{
		"status":         status,
		"lastError":      lastError,
		"lastVerifiedAt": normalizedVerified,
	}, normalizedAt)
}

func newAuditID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err == nil {
		return "audit-" + hex.EncodeToString(buf)
	}
	return fmt.Sprintf("audit-%d", time.Now().UnixNano())
}

func insertAuditEvent(ctx context.Context, exec sqlExecer, event AuditEvent) error {
	_, err := exec.ExecContext(ctx, `
		INSERT INTO audit_events (id, workspace, aggregate_type, aggregate_id, action, payload_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, event.ID, event.Workspace, event.AggregateType, event.AggregateID, event.Action, event.PayloadJSON, event.CreatedAt)
	if err != nil {
		return fmt.Errorf("record audit %q: %w", event.ID, err)
	}
	return nil
}

func (r *Repository) recordAutoAudit(ctx context.Context, exec sqlExecer, aggregateType, aggregateID, action string, payload any, at string) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode audit payload: %w", err)
	}
	createdAt, err := normalizeTime("createdAt", at)
	if err != nil {
		return err
	}
	if createdAt == "" {
		createdAt = nowUTC()
	}
	return insertAuditEvent(ctx, exec, AuditEvent{
		ID:            newAuditID(),
		Workspace:     "ops",
		AggregateType: aggregateType,
		AggregateID:   aggregateID,
		Action:        action,
		PayloadJSON:   string(encoded),
		CreatedAt:     createdAt,
	})
}

func (r *Repository) RecordAudit(ctx context.Context, event AuditEvent) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if err := requireField("id", event.ID); err != nil {
		return err
	}
	if err := requireField("aggregateType", event.AggregateType); err != nil {
		return err
	}
	if err := requireField("aggregateId", event.AggregateID); err != nil {
		return err
	}
	if err := requireField("action", event.Action); err != nil {
		return err
	}
	if strings.TrimSpace(event.Workspace) == "" {
		event.Workspace = "ops"
	}
	payload := strings.TrimSpace(event.PayloadJSON)
	if payload == "" {
		payload = "{}"
	}
	if !json.Valid([]byte(payload)) {
		return apperr.New(apperr.CodeInvalidInput, "payloadJson must be valid JSON")
	}
	event.PayloadJSON = payload
	createdAt, err := normalizeTime("createdAt", event.CreatedAt)
	if err != nil {
		return err
	}
	if createdAt == "" {
		createdAt = nowUTC()
	}
	event.CreatedAt = createdAt
	return insertAuditEvent(ctx, r.db, event)
}

func (r *Repository) ListAudit(ctx context.Context, aggregateID string, limit int) ([]AuditEvent, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("aggregateId", aggregateID); err != nil {
		return nil, err
	}
	if limit < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "limit must be >= 0")
	}
	if limit == 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, workspace, aggregate_type, aggregate_id, action, payload_json, created_at
		FROM audit_events
		WHERE aggregate_id = ?
		ORDER BY created_at DESC, id DESC
		LIMIT ?
	`, aggregateID, limit)
	if err != nil {
		return nil, fmt.Errorf("list audit %q: %w", aggregateID, err)
	}
	defer rows.Close()
	events := make([]AuditEvent, 0)
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.ID, &e.Workspace, &e.AggregateType, &e.AggregateID, &e.Action, &e.PayloadJSON, &e.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan audit: %w", err)
		}
		events = append(events, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate audit: %w", err)
	}
	return events, nil
}
