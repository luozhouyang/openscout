package connections

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

type Record struct {
	ID            string
	ProviderID    string
	Label         string
	Enabled       bool
	CacheEnabled  bool
	ConfigJSON    string
	LastTestedAt  *time.Time
	LastTestOK    *bool
	LastLatencyMs *int64
	LastError     string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

type Repository struct{ db *sql.DB }

func NewRepository(db *sql.DB) *Repository { return &Repository{db: db} }

func requireDB(r *Repository) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("integration connections repository: database is nil")
	}
	return nil
}

func formatTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }
func formatNullableTime(t *time.Time) any {
	if t == nil {
		return nil
	}
	return formatTime(*t)
}
func formatNullableBool(v *bool) any {
	if v == nil {
		return nil
	}
	if *v {
		return 1
	}
	return 0
}
func formatNullableInt(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}
func parseTime(raw string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, raw)
	return t.UTC()
}
func parseNullableTime(raw sql.NullString) *time.Time {
	if !raw.Valid || raw.String == "" {
		return nil
	}
	t := parseTime(raw.String)
	return &t
}
func parseNullableBool(raw sql.NullInt64) *bool {
	if !raw.Valid {
		return nil
	}
	v := raw.Int64 != 0
	return &v
}
func parseNullableInt(raw sql.NullInt64) *int64 {
	if !raw.Valid {
		return nil
	}
	v := raw.Int64
	return &v
}
func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

const selectColumns = `id, provider_id, label, enabled, cache_enabled, config_json,
	last_tested_at, last_test_ok, last_latency_ms, last_error, created_at, updated_at`

func scanRecord(scanner interface{ Scan(...any) error }) (*Record, error) {
	var (
		rec                   Record
		enabled, cacheEnabled int
		lastTestedAt          sql.NullString
		lastTestOKInt         sql.NullInt64
		lastLatencyInt        sql.NullInt64
		createdAt, updatedAt  string
	)
	err := scanner.Scan(&rec.ID, &rec.ProviderID, &rec.Label, &enabled, &cacheEnabled,
		&rec.ConfigJSON, &lastTestedAt, &lastTestOKInt, &lastLatencyInt, &rec.LastError,
		&createdAt, &updatedAt)
	if err != nil {
		return nil, err
	}
	rec.Enabled = enabled != 0
	rec.CacheEnabled = cacheEnabled != 0
	rec.ConfigJSON = defaultConfig(rec.ConfigJSON)
	rec.LastTestedAt = parseNullableTime(lastTestedAt)
	rec.LastTestOK = parseNullableBool(lastTestOKInt)
	rec.LastLatencyMs = parseNullableInt(lastLatencyInt)
	rec.CreatedAt = parseTime(createdAt)
	rec.UpdatedAt = parseTime(updatedAt)
	return &rec, nil
}

func defaultConfig(raw string) string {
	if raw == "" {
		return "{}"
	}
	return raw
}

func (r *Repository) List(ctx context.Context) ([]Record, error) {
	if err := requireDB(r); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `SELECT `+selectColumns+` FROM integration_connections ORDER BY created_at ASC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list integration connections: %w", err)
	}
	defer rows.Close()
	out := make([]Record, 0)
	for rows.Next() {
		rec, err := scanRecord(rows)
		if err != nil {
			return nil, fmt.Errorf("scan integration connection: %w", err)
		}
		out = append(out, *rec)
	}
	return out, rows.Err()
}

func (r *Repository) Get(ctx context.Context, id string) (*Record, error) {
	if err := requireDB(r); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx, `SELECT `+selectColumns+` FROM integration_connections WHERE id = ?`, id)
	rec, err := scanRecord(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get integration connection %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get integration connection %q: %w", id, err)
	}
	return rec, nil
}

func (r *Repository) Create(ctx context.Context, rec Record) error {
	if err := requireDB(r); err != nil {
		return err
	}
	_, err := r.db.ExecContext(ctx, `INSERT INTO integration_connections
		(id, provider_id, label, enabled, cache_enabled, config_json, last_error, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.ProviderID, rec.Label, boolInt(rec.Enabled), boolInt(rec.CacheEnabled),
		defaultConfig(rec.ConfigJSON), rec.LastError, formatTime(rec.CreatedAt), formatTime(rec.UpdatedAt))
	return err
}

func (r *Repository) Update(ctx context.Context, rec Record) error {
	if err := requireDB(r); err != nil {
		return err
	}
	res, err := r.db.ExecContext(ctx, `UPDATE integration_connections SET
		provider_id = ?, label = ?, enabled = ?, cache_enabled = ?, config_json = ?, updated_at = ?
		WHERE id = ?`,
		rec.ProviderID, rec.Label, boolInt(rec.Enabled), boolInt(rec.CacheEnabled),
		defaultConfig(rec.ConfigJSON), formatTime(rec.UpdatedAt), rec.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (r *Repository) UpdateTest(ctx context.Context, id string, testedAt time.Time, ok bool, latencyMs int64, lastError string) error {
	if err := requireDB(r); err != nil {
		return err
	}
	res, err := r.db.ExecContext(ctx, `UPDATE integration_connections SET
		last_tested_at = ?, last_test_ok = ?, last_latency_ms = ?, last_error = ?
		WHERE id = ?`, formatTime(testedAt), boolInt(ok), latencyMs, lastError, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (r *Repository) SetEnabled(ctx context.Context, id string, enabled bool, updatedAt time.Time) error {
	return r.setFlag(ctx, "enabled", id, enabled, updatedAt)
}

func (r *Repository) SetCacheEnabled(ctx context.Context, id string, enabled bool, updatedAt time.Time) error {
	return r.setFlag(ctx, "cache_enabled", id, enabled, updatedAt)
}

func (r *Repository) setFlag(ctx context.Context, column, id string, enabled bool, updatedAt time.Time) error {
	if err := requireDB(r); err != nil {
		return err
	}
	query := fmt.Sprintf("UPDATE integration_connections SET %s = ?, updated_at = ? WHERE id = ?", column)
	res, err := r.db.ExecContext(ctx, query, boolInt(enabled), formatTime(updatedAt), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (r *Repository) Delete(ctx context.Context, id string) (bool, error) {
	if err := requireDB(r); err != nil {
		return false, err
	}
	res, err := r.db.ExecContext(ctx, `DELETE FROM integration_connections WHERE id = ?`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}
