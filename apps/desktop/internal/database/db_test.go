package database

import (
	"os"
	"path/filepath"
	"testing"
)

func TestOpenEnablesFTS5(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Exec(`
		CREATE VIRTUAL TABLE fts_demo USING fts5(title, description);
		INSERT INTO fts_demo(title, description) VALUES ('wall art', 'canvas poster');
	`); err != nil {
		t.Fatalf("fts5 create/insert failed: %v", err)
	}

	var count int
	if err := db.QueryRow(`SELECT count(*) FROM fts_demo WHERE fts_demo MATCH 'canvas'`).Scan(&count); err != nil {
		t.Fatalf("fts5 query failed: %v", err)
	}
	if count != 1 {
		t.Fatalf("got %d want 1", count)
	}
}

func TestOpenPragmasAndEscapedPath(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "db with space's #1.db")
	db, err := Open(path)
	if err != nil {
		t.Fatalf("open escaped path: %v", err)
	}
	defer db.Close()

	if got := db.Stats().MaxOpenConnections; got != 1 {
		t.Fatalf("MaxOpenConnections = %d, want 1", got)
	}

	var journalMode string
	if err := db.QueryRow(`PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		t.Fatal(err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journalMode)
	}

	var busyTimeout int
	if err := db.QueryRow(`PRAGMA busy_timeout`).Scan(&busyTimeout); err != nil {
		t.Fatal(err)
	}
	if busyTimeout != 5000 {
		t.Fatalf("busy_timeout = %d, want 5000", busyTimeout)
	}

	var foreignKeys int
	if err := db.QueryRow(`PRAGMA foreign_keys`).Scan(&foreignKeys); err != nil {
		t.Fatal(err)
	}
	if foreignKeys != 1 {
		t.Fatalf("foreign_keys = %d, want 1", foreignKeys)
	}

	if _, err := db.Exec(`CREATE TABLE demo (id integer primary key, name text); INSERT INTO demo(name) VALUES ('ok')`); err != nil {
		t.Fatalf("write through escaped path: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("database file not created at expected path %q: %v", path, err)
	}
}

func TestOpenEnforcesForeignKeys(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "fk.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Exec(`
		CREATE TABLE parent (id TEXT PRIMARY KEY NOT NULL);
		CREATE TABLE child (
			id TEXT PRIMARY KEY NOT NULL,
			parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE
		);
	`); err != nil {
		t.Fatalf("create tables: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO child (id, parent_id) VALUES ('c1', 'missing')`); err == nil {
		t.Fatal("expected foreign key violation for missing parent")
	}
	if _, err := db.Exec(`
		INSERT INTO parent (id) VALUES ('p1');
		INSERT INTO child (id, parent_id) VALUES ('c1', 'p1');
	`); err != nil {
		t.Fatalf("insert valid rows: %v", err)
	}
	if _, err := db.Exec(`DELETE FROM parent WHERE id = 'p1'`); err != nil {
		t.Fatalf("delete parent: %v", err)
	}
	var children int
	if err := db.QueryRow(`SELECT count(*) FROM child`).Scan(&children); err != nil {
		t.Fatal(err)
	}
	if children != 0 {
		t.Fatalf("children after cascade delete = %d, want 0", children)
	}
}

func TestOpenRejectsEmptyPath(t *testing.T) {
	if _, err := Open("   "); err == nil {
		t.Fatal("expected error for empty path")
	}
}
