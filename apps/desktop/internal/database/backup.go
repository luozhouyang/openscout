package database

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Backup writes a consistent snapshot of db to targetPath using VACUUM INTO.
// The target must not already exist; parent directories are created if needed.
func Backup(ctx context.Context, db *sql.DB, targetPath string) error {
	if db == nil {
		return fmt.Errorf("database.Backup: db is nil")
	}
	if strings.TrimSpace(targetPath) == "" {
		return fmt.Errorf("database.Backup: target path is empty")
	}
	if err := os.MkdirAll(filepath.Dir(targetPath), 0o755); err != nil {
		return fmt.Errorf("database.Backup: create target directory: %w", err)
	}
	if _, err := os.Stat(targetPath); err == nil {
		return fmt.Errorf("database.Backup: target already exists: %s", targetPath)
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("database.Backup: inspect target: %w", err)
	}

	// VACUUM INTO takes a string literal, not a bound parameter, so escape
	// single quotes by doubling them.
	stmt := "VACUUM INTO '" + escapeSQLString(targetPath) + "'"
	if _, err := db.ExecContext(ctx, stmt); err != nil {
		return fmt.Errorf("database.Backup: vacuum into %q: %w", targetPath, err)
	}
	return nil
}

func escapeSQLString(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}
