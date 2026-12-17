package database

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/pressly/goose/v3"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

const gooseVersionTable = "goose_db_version"

// Migrate applies embedded goose migrations to db. If db is an existing
// Drizzle-managed database (has __drizzle_migrations and no goose version
// history), it validates the legacy schema and baselines goose to the number of
// Drizzle migrations already applied so existing data is preserved.
func Migrate(db *sql.DB) error {
	if db == nil {
		return fmt.Errorf("database.Migrate: db is nil")
	}
	ctx := context.Background()

	legacy, err := hasDrizzleHistory(ctx, db)
	if err != nil {
		return fmt.Errorf("detect legacy database: %w", err)
	}
	if legacy {
		if err := baselineLegacyDB(ctx, db); err != nil {
			return err
		}
	}

	subFS, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		return fmt.Errorf("load embedded migrations: %w", err)
	}
	provider, err := goose.NewProvider(
		goose.DialectSQLite3,
		db,
		subFS,
		goose.WithDisableGlobalRegistry(true),
		goose.WithLogger(goose.NopLogger()),
	)
	if err != nil {
		return fmt.Errorf("create migration provider: %w", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("migrate database: %w", err)
	}
	return nil
}

func hasDrizzleHistory(ctx context.Context, db *sql.DB) (bool, error) {
	var n int
	err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'`,
	).Scan(&n)
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// baselineLegacyDB records the already-applied Drizzle migrations in goose's
// version table after validating that the legacy schema is present. It is a
// no-op if goose version history already exists with a non-zero version, which
// keeps repeated Migrate calls idempotent.
func baselineLegacyDB(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("baseline legacy db: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := validateLegacySchema(ctx, tx); err != nil {
		return fmt.Errorf("baseline legacy db: %w", err)
	}

	var drizzleCount int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM "__drizzle_migrations"`).Scan(&drizzleCount); err != nil {
		return fmt.Errorf("baseline legacy db: read __drizzle_migrations: %w", err)
	}
	if drizzleCount <= 0 {
		return fmt.Errorf("baseline legacy db: __drizzle_migrations is empty")
	}

	migrationCount, err := embeddedMigrationCount()
	if err != nil {
		return fmt.Errorf("baseline legacy db: %w", err)
	}
	if drizzleCount > migrationCount {
		return fmt.Errorf("baseline legacy db: database records %d Drizzle migrations but only %d goose migrations exist", drizzleCount, migrationCount)
	}

	exists, err := tableExists(ctx, tx, gooseVersionTable)
	if err != nil {
		return fmt.Errorf("baseline legacy db: inspect %s: %w", gooseVersionTable, err)
	}
	if !exists {
		if _, err := tx.ExecContext(ctx, `CREATE TABLE goose_db_version (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			version_id INTEGER NOT NULL,
			is_applied INTEGER NOT NULL,
			tstamp TIMESTAMP DEFAULT (datetime('now'))
		)`); err != nil {
			return fmt.Errorf("baseline legacy db: create %s: %w", gooseVersionTable, err)
		}
	} else {
		var current int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version`).Scan(&current); err != nil {
			return fmt.Errorf("baseline legacy db: read %s: %w", gooseVersionTable, err)
		}
		if current > 0 {
			return tx.Commit()
		}
	}

	// goose's SQLite store probes for its version table by reading version 0,
	// so seed a zero-version record in addition to the baseline marker. This
	// lets the provider detect the table and skip creating it.
	var versionZero int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM goose_db_version WHERE version_id = 0`).Scan(&versionZero); err != nil {
		return fmt.Errorf("baseline legacy db: inspect version zero: %w", err)
	}
	if versionZero == 0 {
		if _, err := tx.ExecContext(ctx, `INSERT INTO goose_db_version (version_id, is_applied) VALUES (0, 1)`); err != nil {
			return fmt.Errorf("baseline legacy db: seed version zero: %w", err)
		}
	}

	// Record every Drizzle migration as applied so goose sees a complete,
	// ordered history rather than an out-of-order gap below the baseline.
	for version := 1; version <= drizzleCount; version++ {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO goose_db_version (version_id, is_applied) VALUES (?, 1)`,
			version,
		); err != nil {
			return fmt.Errorf("baseline legacy db: record version %d: %w", version, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("baseline legacy db: commit: %w", err)
	}
	return nil
}

type queryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func validateLegacySchema(ctx context.Context, q queryer) error {
	requiredTables := []string{
		"platforms",
		"products",
		"platform_listings",
		"reviews",
		"task_jobs",
		"listing_fts",
		"review_fts",
	}
	for _, table := range requiredTables {
		ok, err := tableExists(ctx, q, table)
		if err != nil {
			return fmt.Errorf("inspect table %s: %w", table, err)
		}
		if !ok {
			return fmt.Errorf("legacy schema mismatch: missing table %s", table)
		}
	}

	requiredColumns := map[string][]string{
		"products":          {"id", "canonical_name", "status", "decision", "updated_at"},
		"platforms":         {"id", "name", "display_name", "enabled"},
		"platform_listings": {"id", "platform_id", "external_id", "title", "description"},
		"reviews":           {"id", "listing_id", "content"},
		"task_jobs":         {"id", "kind", "name", "status"},
	}
	tableNames := make([]string, 0, len(requiredColumns))
	for table := range requiredColumns {
		tableNames = append(tableNames, table)
	}
	sort.Strings(tableNames)
	for _, table := range tableNames {
		for _, column := range requiredColumns[table] {
			ok, err := tableHasColumn(ctx, q, table, column)
			if err != nil {
				return fmt.Errorf("inspect column %s.%s: %w", table, column, err)
			}
			if !ok {
				return fmt.Errorf("legacy schema mismatch: missing column %s.%s", table, column)
			}
		}
	}
	return nil
}

func tableExists(ctx context.Context, q queryer, table string) (bool, error) {
	var n int
	err := q.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?`,
		table,
	).Scan(&n)
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func tableHasColumn(ctx context.Context, q queryer, table, column string) (bool, error) {
	if strings.ContainsAny(table, "'\"") {
		return false, fmt.Errorf("invalid table name %q", table)
	}
	rows, err := q.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info('%s')", table))
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			cid       int
			name      string
			colType   string
			notNull   int
			dfltValue sql.NullString
			pk        int
		)
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

func embeddedMigrationCount() (int, error) {
	entries, err := fs.Glob(migrationsFS, "migrations/*.sql")
	if err != nil {
		return 0, fmt.Errorf("list embedded migrations: %w", err)
	}
	if len(entries) == 0 {
		return 0, fmt.Errorf("no embedded migrations found")
	}
	versions := make([]int, 0, len(entries))
	for _, entry := range entries {
		base := filepath.Base(entry)
		idx := strings.IndexByte(base, '_')
		if idx <= 0 {
			return 0, fmt.Errorf("invalid migration filename %q", base)
		}
		v, err := strconv.Atoi(base[:idx])
		if err != nil {
			return 0, fmt.Errorf("invalid migration version in %q: %w", base, err)
		}
		versions = append(versions, v)
	}
	sort.Ints(versions)
	return versions[len(versions)-1], nil
}
