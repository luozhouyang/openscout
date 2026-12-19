package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

type Store struct{ db *sql.DB }

func NewStore(db *sql.DB) *Store { return &Store{db: db} }

func requireDB(store *Store) error {
	if store == nil || store.db == nil {
		return fmt.Errorf("integration cache store: database is nil")
	}
	return nil
}

func formatTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }
func formatNullable(t *time.Time) any {
	if t == nil {
		return nil
	}
	return formatTime(*t)
}
func parseTime(raw string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, raw)
	return t.UTC()
}
func parseNullable(raw sql.NullString) *time.Time {
	if !raw.Valid || raw.String == "" {
		return nil
	}
	t := parseTime(raw.String)
	return &t
}

func (s *Store) Get(ctx context.Context, key string, now time.Time) (*cache.Entry, error) {
	if err := requireDB(s); err != nil {
		return nil, err
	}
	row := s.db.QueryRowContext(ctx, `SELECT cache_key, provider_id, connection_id, credential_scope,
		operation, target, schema_version, response_json, ttl_class, stored_at, expires_at,
		cost_usd, size_bytes, hit_count, last_hit_at
		FROM integration_response_cache
		WHERE cache_key = ? AND (expires_at IS NULL OR expires_at > ?)`, key, formatTime(now))
	var (
		e         cache.Entry
		storedAt  string
		expiresAt sql.NullString
		lastHitAt sql.NullString
	)
	err := row.Scan(&e.CacheKey, &e.ProviderID, &e.ConnectionID, &e.CredentialScope,
		&e.Operation, &e.Target, &e.SchemaVersion, &e.ResponseJSON, &e.TTLClass, &storedAt,
		&expiresAt, &e.CostUSD, &e.SizeBytes, &e.HitCount, &lastHitAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, cache.ErrCacheMiss
	}
	if err != nil {
		return nil, fmt.Errorf("get cache entry: %w", err)
	}
	e.StoredAt = parseTime(storedAt)
	e.ExpiresAt = parseNullable(expiresAt)
	e.LastHitAt = parseNullable(lastHitAt)
	return &e, nil
}

func (s *Store) Upsert(ctx context.Context, e cache.Entry) error {
	if err := requireDB(s); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO integration_response_cache
		(cache_key, provider_id, connection_id, credential_scope, operation, target, schema_version,
		 response_json, ttl_class, stored_at, expires_at, cost_usd, size_bytes, hit_count, last_hit_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
		ON CONFLICT(cache_key) DO UPDATE SET
			provider_id = excluded.provider_id, connection_id = excluded.connection_id,
			credential_scope = excluded.credential_scope, operation = excluded.operation,
			target = excluded.target, schema_version = excluded.schema_version,
			response_json = excluded.response_json, ttl_class = excluded.ttl_class,
			stored_at = excluded.stored_at, expires_at = excluded.expires_at,
			cost_usd = excluded.cost_usd, size_bytes = excluded.size_bytes,
			hit_count = 0, last_hit_at = NULL`,
		e.CacheKey, e.ProviderID, e.ConnectionID, e.CredentialScope, e.Operation, e.Target,
		e.SchemaVersion, e.ResponseJSON, string(e.TTLClass), formatTime(e.StoredAt),
		formatNullable(e.ExpiresAt), e.CostUSD, e.SizeBytes)
	if err != nil {
		return fmt.Errorf("upsert cache entry: %w", err)
	}
	return nil
}

func (s *Store) RecordHit(ctx context.Context, key string, hitAt time.Time) error {
	if err := requireDB(s); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `UPDATE integration_response_cache
		SET hit_count = hit_count + 1, last_hit_at = ? WHERE cache_key = ?`, formatTime(hitAt), key)
	return err
}

func (s *Store) Delete(ctx context.Context, key string) (bool, error) {
	if err := requireDB(s); err != nil {
		return false, err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM integration_response_cache WHERE cache_key = ?`, key)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *Store) DeleteByConnection(ctx context.Context, connectionID string) (int64, error) {
	return s.deleteWhere(ctx, "DELETE FROM integration_response_cache WHERE connection_id = ?", connectionID)
}
func (s *Store) DeleteByProvider(ctx context.Context, providerID string) (int64, error) {
	return s.deleteWhere(ctx, "DELETE FROM integration_response_cache WHERE provider_id = ?", providerID)
}
func (s *Store) DeleteAll(ctx context.Context) (int64, error) {
	return s.deleteWhere(ctx, "DELETE FROM integration_response_cache")
}
func (s *Store) deleteWhere(ctx context.Context, query string, args ...any) (int64, error) {
	if err := requireDB(s); err != nil {
		return 0, err
	}
	res, err := s.db.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (s *Store) PurgeExpired(ctx context.Context, now time.Time) (int64, error) {
	return s.deleteWhere(ctx, `DELETE FROM integration_response_cache WHERE expires_at IS NOT NULL AND expires_at <= ?`, formatTime(now))
}

func (s *Store) EvictToCapacity(ctx context.Context, maxBytes int64) (int64, error) {
	if err := requireDB(s); err != nil {
		return 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	var total int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(size_bytes), 0) FROM integration_response_cache`).Scan(&total); err != nil {
		return 0, err
	}
	if total <= maxBytes {
		return 0, tx.Commit()
	}
	rows, err := tx.QueryContext(ctx, `SELECT cache_key, size_bytes FROM integration_response_cache
		ORDER BY COALESCE(last_hit_at, stored_at) ASC, stored_at ASC`)
	if err != nil {
		return 0, err
	}
	type victim struct {
		key  string
		size int64
	}
	var victims []victim
	for rows.Next() && total > maxBytes {
		var v victim
		if err := rows.Scan(&v.key, &v.size); err != nil {
			rows.Close()
			return 0, err
		}
		victims = append(victims, v)
		total -= v.size
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	for _, v := range victims {
		if _, err := tx.ExecContext(ctx, `DELETE FROM integration_response_cache WHERE cache_key = ?`, v.key); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return int64(len(victims)), nil
}

func (s *Store) Stats(ctx context.Context, filter cache.StatsFilter) (cache.Stats, error) {
	if err := requireDB(s); err != nil {
		return cache.Stats{}, err
	}
	query := `SELECT COUNT(*), COALESCE(SUM(size_bytes), 0), COALESCE(SUM(hit_count), 0),
		COALESCE(SUM(cost_usd * hit_count), 0), MAX(last_hit_at) FROM integration_response_cache WHERE 1=1`
	args := make([]any, 0, 2)
	if filter.ConnectionID != "" {
		query += " AND connection_id = ?"
		args = append(args, filter.ConnectionID)
	}
	if filter.ProviderID != "" {
		query += " AND provider_id = ?"
		args = append(args, filter.ProviderID)
	}
	var (
		stats   cache.Stats
		lastHit sql.NullString
	)
	if err := s.db.QueryRowContext(ctx, query, args...).Scan(&stats.Entries, &stats.TotalBytes, &stats.Hits, &stats.SavedUSD, &lastHit); err != nil {
		return cache.Stats{}, err
	}
	stats.LastHitAt = parseNullable(lastHit)
	return stats, nil
}
