package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// Connection mirrors a row in ops_channel_connections.
type Connection struct {
	ID               string  `json:"id"`
	Platform         string  `json:"platform"`
	ShopExternalID   string  `json:"shopExternalId"`
	ShopName         string  `json:"shopName"`
	Status           string  `json:"status"`
	ScopesJSON       string  `json:"scopesJson"`
	CapabilitiesJSON string  `json:"capabilitiesJson"`
	TokenSecretRef   *string `json:"tokenSecretRef,omitempty"`
	LastSyncedAt     *string `json:"lastSyncedAt,omitempty"`
	LastError        *string `json:"lastError,omitempty"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

// ConnectionFilter filters and paginates ListConnections.
type ConnectionFilter struct {
	Platform string `json:"platform,omitempty"`
	Status   string `json:"status,omitempty"`
	Query    string `json:"query,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// Cursor mirrors a row in ops_sync_cursors.
type Cursor struct {
	ConnectionID  string  `json:"connectionId"`
	Resource      string  `json:"resource"`
	Cursor        *string `json:"cursor,omitempty"`
	Watermark     *string `json:"watermark,omitempty"`
	LastSuccessAt *string `json:"lastSuccessAt,omitempty"`
	LastError     *string `json:"lastError,omitempty"`
	UpdatedAt     string  `json:"updatedAt"`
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

func normalizeJSONPointer(field string, value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	s, err := normalizeJSON(field, *value, "")
	if err != nil {
		return nil, err
	}
	if s == "" {
		return nil, nil
	}
	return &s, nil
}

func normalizeTimePointer(field string, value *string) (*string, error) {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil, nil
	}
	s, err := normalizeTime(field, *value)
	if err != nil {
		return nil, err
	}
	if s == "" {
		return nil, nil
	}
	return &s, nil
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
		return fmt.Errorf("store repository: database is nil")
	}
	return nil
}

const connectionColumns = `id, platform, shop_external_id, shop_name, status, scopes_json,
	capabilities_json, token_secret_ref, last_synced_at, last_error, created_at, updated_at`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanConnection(row rowScanner) (*Connection, error) {
	var c Connection
	var tokenRef, lastSynced, lastError sql.NullString
	if err := row.Scan(
		&c.ID, &c.Platform, &c.ShopExternalID, &c.ShopName, &c.Status,
		&c.ScopesJSON, &c.CapabilitiesJSON, &tokenRef, &lastSynced, &lastError,
		&c.CreatedAt, &c.UpdatedAt,
	); err != nil {
		return nil, err
	}
	c.TokenSecretRef = stringPointerFromNull(tokenRef)
	c.LastSyncedAt = stringPointerFromNull(lastSynced)
	c.LastError = stringPointerFromNull(lastError)
	return &c, nil
}

// UpsertConnection inserts or updates a connection keyed by (platform, shop_external_id).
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
	if strings.TrimSpace(conn.Status) == "" {
		conn.Status = "disconnected"
	}
	scopes, err := normalizeJSON("scopesJson", conn.ScopesJSON, "[]")
	if err != nil {
		return nil, err
	}
	capabilities, err := normalizeJSON("capabilitiesJson", conn.CapabilitiesJSON, "{}")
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
	lastSyncedAt, err := normalizeTimePointer("lastSyncedAt", conn.LastSyncedAt)
	if err != nil {
		return nil, err
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO ops_channel_connections (
			id, platform, shop_external_id, shop_name, status, scopes_json,
			capabilities_json, token_secret_ref, last_synced_at, last_error, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(platform, shop_external_id) DO UPDATE SET
			shop_name = excluded.shop_name,
			status = excluded.status,
			scopes_json = excluded.scopes_json,
			capabilities_json = excluded.capabilities_json,
			token_secret_ref = excluded.token_secret_ref,
			last_synced_at = excluded.last_synced_at,
			last_error = excluded.last_error,
			updated_at = excluded.updated_at
	`,
		conn.ID, conn.Platform, conn.ShopExternalID, conn.ShopName, conn.Status,
		scopes, capabilities, nullString(conn.TokenSecretRef), nullString(lastSyncedAt),
		nullString(conn.LastError), createdAt, updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert connection %q: %w", conn.ID, err)
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+connectionColumns+" FROM ops_channel_connections WHERE platform = ? AND shop_external_id = ?",
		conn.Platform, conn.ShopExternalID,
	)
	saved, err := scanConnection(row)
	if err != nil {
		return nil, fmt.Errorf("read upserted connection %q: %w", conn.ID, err)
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

	where := make([]string, 0, 3)
	args := make([]any, 0, 4)
	if platform := strings.TrimSpace(filter.Platform); platform != "" {
		where = append(where, "platform = ?")
		args = append(args, platform)
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		where = append(where, "status = ?")
		args = append(args, status)
	}
	if query := strings.ToLower(strings.TrimSpace(filter.Query)); query != "" {
		where = append(where, "(lower(shop_name) LIKE ? OR lower(platform) LIKE ? OR lower(shop_external_id) LIKE ?)")
		pattern := "%" + query + "%"
		args = append(args, pattern, pattern, pattern)
	}
	querySQL := "SELECT " + connectionColumns + " FROM ops_channel_connections"
	if len(where) > 0 {
		querySQL += " WHERE " + strings.Join(where, " AND ")
	}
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

func (r *Repository) DeleteConnection(ctx context.Context, id string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if err := requireField("id", id); err != nil {
		return err
	}
	if _, err := r.db.ExecContext(ctx, "DELETE FROM ops_channel_connections WHERE id = ?", id); err != nil {
		return fmt.Errorf("delete connection %q: %w", id, err)
	}
	return nil
}

// UpdateConnectionSyncSuccess records a successful sync, advancing
// last_synced_at and clearing last_error.
func (r *Repository) UpdateConnectionSyncSuccess(ctx context.Context, id, status, at string) error {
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
	result, err := r.db.ExecContext(ctx, `
		UPDATE ops_channel_connections
		SET status = ?, last_error = NULL, last_synced_at = ?, updated_at = ?
		WHERE id = ?
	`, status, normalizedAt, normalizedAt, id)
	if err != nil {
		return fmt.Errorf("update connection sync success %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("update connection sync success %q: %w", id, err)
	}
	if affected == 0 {
		return apperr.New(apperr.CodeNotFound, "connection not found")
	}
	return nil
}

// UpdateConnectionSyncFailure records a failed sync while preserving the last
// successful sync timestamp.
func (r *Repository) UpdateConnectionSyncFailure(ctx context.Context, id, status, lastError, at string) error {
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
	var lastErrValue any
	if strings.TrimSpace(lastError) != "" {
		lastErrValue = lastError
	}
	result, err := r.db.ExecContext(ctx, `
		UPDATE ops_channel_connections
		SET status = ?, last_error = ?, updated_at = ?
		WHERE id = ?
	`, status, lastErrValue, normalizedAt, id)
	if err != nil {
		return fmt.Errorf("update connection sync failure %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("update connection sync failure %q: %w", id, err)
	}
	if affected == 0 {
		return apperr.New(apperr.CodeNotFound, "connection not found")
	}
	return nil
}

// UpdateConnectionSync is retained for compatibility; failures preserve the
// last successful sync timestamp while successes advance it.
func (r *Repository) UpdateConnectionSync(ctx context.Context, id, status, lastError, at string) error {
	if strings.TrimSpace(lastError) != "" || strings.EqualFold(strings.TrimSpace(status), "error") || strings.EqualFold(strings.TrimSpace(status), "failed") {
		return r.UpdateConnectionSyncFailure(ctx, id, status, lastError, at)
	}
	return r.UpdateConnectionSyncSuccess(ctx, id, status, at)
}

const cursorColumns = `connection_id, resource, cursor, watermark, last_success_at, last_error, updated_at`

func scanCursor(row rowScanner) (*Cursor, error) {
	var c Cursor
	var cursor, watermark, lastSuccess, lastError sql.NullString
	if err := row.Scan(
		&c.ConnectionID, &c.Resource, &cursor, &watermark, &lastSuccess, &lastError, &c.UpdatedAt,
	); err != nil {
		return nil, err
	}
	c.Cursor = stringPointerFromNull(cursor)
	c.Watermark = stringPointerFromNull(watermark)
	c.LastSuccessAt = stringPointerFromNull(lastSuccess)
	c.LastError = stringPointerFromNull(lastError)
	return &c, nil
}

func (r *Repository) UpsertCursor(ctx context.Context, cursor Cursor) (*Cursor, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("connectionId", cursor.ConnectionID); err != nil {
		return nil, err
	}
	if err := requireField("resource", cursor.Resource); err != nil {
		return nil, err
	}
	lastSuccess, err := normalizeTimePointer("lastSuccessAt", cursor.LastSuccessAt)
	if err != nil {
		return nil, err
	}
	updatedAt, err := normalizeTime("updatedAt", cursor.UpdatedAt)
	if err != nil {
		return nil, err
	}
	if updatedAt == "" {
		updatedAt = nowUTC()
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO ops_sync_cursors (connection_id, resource, cursor, watermark, last_success_at, last_error, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(connection_id, resource) DO UPDATE SET
			cursor = excluded.cursor,
			watermark = excluded.watermark,
			last_success_at = excluded.last_success_at,
			last_error = excluded.last_error,
			updated_at = excluded.updated_at
	`,
		cursor.ConnectionID, cursor.Resource, nullString(cursor.Cursor), nullString(cursor.Watermark),
		nullString(lastSuccess), nullString(cursor.LastError), updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert cursor %q/%q: %w", cursor.ConnectionID, cursor.Resource, err)
	}
	return r.GetCursor(ctx, cursor.ConnectionID, cursor.Resource)
}

func (r *Repository) GetCursor(ctx context.Context, connectionID, resource string) (*Cursor, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("connectionId", connectionID); err != nil {
		return nil, err
	}
	if err := requireField("resource", resource); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+cursorColumns+" FROM ops_sync_cursors WHERE connection_id = ? AND resource = ?",
		connectionID, resource,
	)
	cursor, err := scanCursor(row)
	if err == sql.ErrNoRows {
		return nil, apperr.New(apperr.CodeNotFound, "sync cursor not found")
	}
	if err != nil {
		return nil, fmt.Errorf("get cursor %q/%q: %w", connectionID, resource, err)
	}
	return cursor, nil
}

// RecordAudit appends an audit event.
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
	payload, err := normalizeJSON("payloadJson", event.PayloadJSON, "{}")
	if err != nil {
		return err
	}
	createdAt, err := normalizeTime("createdAt", event.CreatedAt)
	if err != nil {
		return err
	}
	if createdAt == "" {
		createdAt = nowUTC()
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO audit_events (id, workspace, aggregate_type, aggregate_id, action, payload_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, event.ID, event.Workspace, event.AggregateType, event.AggregateID, event.Action, payload, createdAt)
	if err != nil {
		return fmt.Errorf("record audit %q: %w", event.ID, err)
	}
	return nil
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
