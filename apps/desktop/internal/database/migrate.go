package database

import (
	"context"
	"database/sql"
	"embed"
	"errors"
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

const (
	gooseVersionTable = "goose_db_version"
	schemaMetaTable   = "schema_meta"
	schemaEpochKey    = "schema_epoch"
	schemaEpochValue  = "2"
)

// Migrate applies the embedded clean-slate goose migrations to db.
//
// Before running migrations it verifies that db is not an older pre-clean-
// baseline database. Databases created before the clean baseline (or with
// goose history newer than the embedded baseline) are rejected with an
// explicit error instead of being modified or having data deleted.
func Migrate(db *sql.DB) error {
	if db == nil {
		return fmt.Errorf("database.Migrate: db is nil")
	}
	ctx := context.Background()

	if err := checkSchemaEpoch(ctx, db); err != nil {
		return err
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

// checkSchemaEpoch guards clean-slate migrations against legacy databases.
// A database stamped with the current schema epoch is always accepted (and
// remains idempotent). A database without the stamp is rejected if it contains
// legacy tables or a goose history beyond the embedded baseline.
func checkSchemaEpoch(ctx context.Context, db *sql.DB) error {
	hasMeta, err := tableExists(ctx, db, schemaMetaTable)
	if err != nil {
		return fmt.Errorf("inspect %s: %w", schemaMetaTable, err)
	}
	if hasMeta {
		var epoch string
		err := db.QueryRowContext(ctx,
			`SELECT value FROM `+schemaMetaTable+` WHERE key = ?`,
			schemaEpochKey,
		).Scan(&epoch)
		switch {
		case err == nil:
			if epoch == schemaEpochValue {
				return nil
			}
			return legacySchemaError(fmt.Sprintf("database records schema_epoch=%q but this build requires %q", epoch, schemaEpochValue))
		case !errors.Is(err, sql.ErrNoRows):
			return fmt.Errorf("read schema epoch: %w", err)
		}
	}

	maxVersion, err := embeddedMigrationCount()
	if err != nil {
		return err
	}

	legacyTables := []string{
		"platform_listings",
		"listing_fts",
		"task_jobs",
		"research_runs",
		"agent_sessions",
		"__drizzle_migrations",
	}
	for _, table := range legacyTables {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return fmt.Errorf("inspect legacy table %s: %w", table, err)
		}
		if exists {
			return legacySchemaError(fmt.Sprintf("legacy table %q is present without %s=%s", table, schemaEpochKey, schemaEpochValue))
		}
	}

	hasGoose, err := tableExists(ctx, db, gooseVersionTable)
	if err != nil {
		return fmt.Errorf("inspect %s: %w", gooseVersionTable, err)
	}
	if hasGoose {
		var version int
		if err := db.QueryRowContext(ctx,
			`SELECT COALESCE(MAX(version_id), 0) FROM `+gooseVersionTable,
		).Scan(&version); err != nil {
			return fmt.Errorf("read goose version: %w", err)
		}
		if version > maxVersion {
			return legacySchemaError(fmt.Sprintf(
				"goose schema version %d is newer than the clean baseline version %d and %s=%s is missing",
				version, maxVersion, schemaEpochKey, schemaEpochValue,
			))
		}
	}
	return nil
}

func legacySchemaError(reason string) error {
	return fmt.Errorf(
		"database.Migrate: legacy or incompatible database rejected (%s): this build requires clean-slate schema_epoch=%s. "+
			"Back up the existing database (for example with VACUUM INTO) and recreate the local database file; "+
			"migration was aborted without modifying data",
		reason, schemaEpochValue,
	)
}

func tableExists(ctx context.Context, db *sql.DB, table string) (bool, error) {
	var n int
	err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?`,
		table,
	).Scan(&n)
	if err != nil {
		return false, err
	}
	return n > 0, nil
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
