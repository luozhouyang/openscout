package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// DataSourceRecord mirrors a row in the data_sources table.
type DataSourceRecord struct {
	ID         string
	Name       string
	SourceType string
	Enabled    bool
	ConfigJSON string
	CreatedAt  string
}

// DataSources provides SQL access to the data_sources table.
type DataSources struct {
	db *sql.DB
}

// DataSourceRepository is an alias for DataSources.
type DataSourceRepository = DataSources

// NewDataSources creates a data sources repository backed by db.
func NewDataSources(db *sql.DB) *DataSources {
	return &DataSources{db: db}
}

// NewDataSourceRepository creates a data sources repository backed by db.
func NewDataSourceRepository(db *sql.DB) *DataSources {
	return NewDataSources(db)
}

func (r *DataSources) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("data sources repository: database is nil")
	}
	return nil
}

func scanDataSource(scanner interface{ Scan(...any) error }) (*DataSourceRecord, error) {
	var (
		rec        DataSourceRecord
		enabled    int
		configJSON sql.NullString
		createdAt  sql.NullString
	)
	if err := scanner.Scan(&rec.ID, &rec.Name, &rec.SourceType, &enabled, &configJSON, &createdAt); err != nil {
		return nil, err
	}
	rec.Enabled = enabled != 0
	rec.ConfigJSON = configJSON.String
	if rec.ConfigJSON == "" {
		rec.ConfigJSON = "{}"
	}
	rec.CreatedAt = createdAt.String
	return &rec, nil
}

// List returns all data sources ordered by name then id.
func (r *DataSources) List(ctx context.Context) ([]DataSourceRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, "SELECT id, name, source_type, enabled, config_json, created_at FROM data_sources ORDER BY name ASC, id ASC")
	if err != nil {
		return nil, fmt.Errorf("list data sources: %w", err)
	}
	defer rows.Close()
	records := make([]DataSourceRecord, 0)
	for rows.Next() {
		rec, err := scanDataSource(rows)
		if err != nil {
			return nil, fmt.Errorf("scan data source: %w", err)
		}
		records = append(records, *rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list data sources: %w", err)
	}
	return records, nil
}

// Get loads one data source by id.
func (r *DataSources) Get(ctx context.Context, id string) (*DataSourceRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx, "SELECT id, name, source_type, enabled, config_json, created_at FROM data_sources WHERE id = ?", id)
	rec, err := scanDataSource(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get data source %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get data source %q: %w", id, err)
	}
	return rec, nil
}

func dataSourceEnabledInt(enabled bool) int {
	if enabled {
		return 1
	}
	return 0
}

// Create inserts a data source row.
func (r *DataSources) Create(ctx context.Context, rec DataSourceRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if rec.ConfigJSON == "" {
		rec.ConfigJSON = "{}"
	}
	_, err := r.db.ExecContext(ctx, "INSERT INTO data_sources (id, name, source_type, enabled, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
		rec.ID, rec.Name, rec.SourceType, dataSourceEnabledInt(rec.Enabled), rec.ConfigJSON, rec.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("create data source %q: %w", rec.ID, err)
	}
	return nil
}

// Update overwrites mutable fields for rec.ID.
func (r *DataSources) Update(ctx context.Context, rec DataSourceRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if rec.ConfigJSON == "" {
		rec.ConfigJSON = "{}"
	}
	res, err := r.db.ExecContext(ctx, "UPDATE data_sources SET name = ?, source_type = ?, enabled = ?, config_json = ? WHERE id = ?",
		rec.Name, rec.SourceType, dataSourceEnabledInt(rec.Enabled), rec.ConfigJSON, rec.ID,
	)
	if err != nil {
		return fmt.Errorf("update data source %q: %w", rec.ID, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update data source %q: %w", rec.ID, err)
	}
	if n == 0 {
		return fmt.Errorf("update data source %q: %w", rec.ID, sql.ErrNoRows)
	}
	return nil
}

// Upsert inserts or updates a data source by id and returns the stored row.
func (r *DataSources) Upsert(ctx context.Context, rec DataSourceRecord) (*DataSourceRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if rec.ConfigJSON == "" {
		rec.ConfigJSON = "{}"
	}
	if rec.CreatedAt == "" {
		rec.CreatedAt = researchNowISO()
	}
	_, err := r.db.ExecContext(ctx, `INSERT INTO data_sources (id, name, source_type, enabled, config_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			source_type = excluded.source_type,
			enabled = excluded.enabled,
			config_json = excluded.config_json`,
		rec.ID, rec.Name, rec.SourceType, dataSourceEnabledInt(rec.Enabled), rec.ConfigJSON, rec.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert data source %q: %w", rec.ID, err)
	}
	return r.Get(ctx, rec.ID)
}

// Save is an alias for Upsert.
func (r *DataSources) Save(ctx context.Context, rec DataSourceRecord) (*DataSourceRecord, error) {
	return r.Upsert(ctx, rec)
}

// Delete removes a data source; it reports false when the id is unknown.
func (r *DataSources) Delete(ctx context.Context, id string) (bool, error) {
	if err := r.requireDB(); err != nil {
		return false, err
	}
	res, err := r.db.ExecContext(ctx, "DELETE FROM data_sources WHERE id = ?", id)
	if err != nil {
		return false, fmt.Errorf("delete data source %q: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete data source %q: %w", id, err)
	}
	return n > 0, nil
}
