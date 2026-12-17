package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Platform mirrors the platforms table columns.
type Platform struct {
	ID          string
	Name        string
	DisplayName string
	Enabled     bool
	CreatedAt   string
}

// Platforms provides basic SQL access to the platforms table.
type Platforms struct {
	db *sql.DB
}

func NewPlatforms(db *sql.DB) *Platforms {
	return &Platforms{db: db}
}

func (r *Platforms) List(ctx context.Context) ([]Platform, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT id, name, display_name, enabled, created_at
		 FROM platforms
		 ORDER BY name ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list platforms: %w", err)
	}
	defer rows.Close()

	platforms := make([]Platform, 0)
	for rows.Next() {
		var (
			p       Platform
			enabled int
		)
		if err := rows.Scan(&p.ID, &p.Name, &p.DisplayName, &enabled, &p.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan platform: %w", err)
		}
		p.Enabled = enabled != 0
		platforms = append(platforms, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list platforms: %w", err)
	}
	return platforms, nil
}

func (r *Platforms) Get(ctx context.Context, id string) (*Platform, error) {
	var (
		p       Platform
		enabled int
	)
	err := r.db.QueryRowContext(ctx,
		`SELECT id, name, display_name, enabled, created_at FROM platforms WHERE id = ?`, id,
	).Scan(&p.ID, &p.Name, &p.DisplayName, &enabled, &p.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get platform %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get platform %q: %w", id, err)
	}
	p.Enabled = enabled != 0
	return &p, nil
}

func (r *Platforms) Create(ctx context.Context, p Platform) error {
	enabled := 0
	if p.Enabled {
		enabled = 1
	}
	_, err := r.db.ExecContext(ctx,
		`INSERT INTO platforms (id, name, display_name, enabled, created_at)
		 VALUES (?, ?, ?, ?, ?)`,
		p.ID, p.Name, p.DisplayName, enabled, p.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("create platform %q: %w", p.ID, err)
	}
	return nil
}

// UpdateDisplayName renames a platform and returns the updated row.
func (r *Platforms) UpdateDisplayName(ctx context.Context, id, displayName string) (*Platform, error) {
	res, err := r.db.ExecContext(ctx,
		`UPDATE platforms SET display_name = ? WHERE id = ?`, displayName, id,
	)
	if err != nil {
		return nil, fmt.Errorf("update platform %q display name: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("update platform %q display name: %w", id, err)
	}
	if n == 0 {
		return nil, fmt.Errorf("update platform %q display name: %w", id, sql.ErrNoRows)
	}
	return r.Get(ctx, id)
}

// SetEnabled updates a platform's enabled flag and reports whether a row matched.
func (r *Platforms) SetEnabled(ctx context.Context, id string, enabled bool) (bool, error) {
	v := 0
	if enabled {
		v = 1
	}
	res, err := r.db.ExecContext(ctx, `UPDATE platforms SET enabled = ? WHERE id = ?`, v, id)
	if err != nil {
		return false, fmt.Errorf("set platform %q enabled: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("set platform %q enabled: %w", id, err)
	}
	return n > 0, nil
}
