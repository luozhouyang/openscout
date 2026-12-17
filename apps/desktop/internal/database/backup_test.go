package database

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestEscapeSQLString(t *testing.T) {
	got := escapeSQLString("it's a 'test'")
	want := "it''s a ''test''"
	if got != want {
		t.Fatalf("escapeSQLString = %q, want %q", got, want)
	}
}

func TestBackup(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "source.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES ('p1', 'etsy', 'Etsy', 1, '2026-01-01T00:00:00.000Z');
		INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at)
		VALUES ('prod-1', 'Canvas Wall Art', 'unknown', '{}', 'active', 'undecided', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
	`); err != nil {
		t.Fatal(err)
	}

	backupPath := filepath.Join(dir, "back ups", "o'reilly's backup.db")
	if err := Backup(context.Background(), db, backupPath); err != nil {
		t.Fatalf("Backup: %v", err)
	}
	info, err := os.Stat(backupPath)
	if err != nil {
		t.Fatalf("backup file missing: %v", err)
	}
	if info.Size() == 0 {
		t.Fatal("backup file is empty")
	}

	reopened, err := Open(backupPath)
	if err != nil {
		t.Fatalf("open backup: %v", err)
	}
	defer reopened.Close()

	var name string
	if err := reopened.QueryRow(`SELECT canonical_name FROM products WHERE id = 'prod-1'`).Scan(&name); err != nil {
		t.Fatalf("query backup: %v", err)
	}
	if name != "Canvas Wall Art" {
		t.Fatalf("backup product name = %q", name)
	}

	var integrity string
	if err := reopened.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		t.Fatal(err)
	}
	if integrity != "ok" {
		t.Fatalf("backup integrity_check = %q", integrity)
	}
}

func TestBackupExistingTarget(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "source.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	target := filepath.Join(t.TempDir(), "existing.db")
	if err := os.WriteFile(target, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	err = Backup(context.Background(), db, target)
	if err == nil {
		t.Fatal("expected error when target exists")
	}
	var pathErr *os.PathError
	if errors.As(err, &pathErr) {
		t.Fatalf("unexpected path error: %v", err)
	}
	if _, statErr := os.Stat(target); statErr != nil {
		t.Fatal(statErr)
	}
}

func TestBackupLegacyFixtureData(t *testing.T) {
	db, err := Open(copyLegacyFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "legacy-backup.db")
	if err := Backup(context.Background(), db, target); err != nil {
		t.Fatal(err)
	}
	backup, err := Open(target)
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	var count int
	if err := backup.QueryRow(`SELECT count(*) FROM products`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("backup products = %d, want 2", count)
	}
}
