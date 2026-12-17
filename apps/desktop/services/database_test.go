package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
)

func newTestDatabaseService(t *testing.T, now func() time.Time) (*DatabaseService, string, string, string) {
	t.Helper()
	root := t.TempDir()
	p := paths.Paths{UserData: root, Database: filepath.Join(root, "database")}
	if err := os.MkdirAll(p.Database, 0o700); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(p.Database, "openscout.db")
	db, err := database.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE backup_probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO backup_probe (id, name) VALUES (1, 'kept')`); err != nil {
		t.Fatal(err)
	}
	svc := NewDatabaseServiceWithOptions(DatabaseServiceOptions{
		DB:    db,
		Paths: p,
		Now:   now,
	})
	return svc, root, dbPath, filepath.Join(p.Database, "backups")
}

func TestDatabaseServiceGetInfo(t *testing.T) {
	svc, _, dbPath, _ := newTestDatabaseService(t, nil)
	info, err := svc.GetInfo()
	if err != nil {
		t.Fatal(err)
	}
	if info.Path != dbPath {
		t.Fatalf("path = %q, want %q", info.Path, dbPath)
	}
	if info.SizeBytes <= 0 {
		t.Fatalf("expected positive size, got %d", info.SizeBytes)
	}
	if !info.WALMode {
		t.Fatalf("expected WAL mode: %#v", info)
	}
	var expectedVersion int64
	if err := svc.db.QueryRow(`SELECT MAX(version_id) FROM goose_db_version WHERE version_id > 0`).Scan(&expectedVersion); err != nil {
		t.Fatal(err)
	}
	if expectedVersion <= 0 {
		t.Fatalf("expected migrated schema version, got %d", expectedVersion)
	}
	if info.SchemaVersion != strconv.FormatInt(expectedVersion, 10) {
		t.Fatalf("schemaVersion = %q, want %q", info.SchemaVersion, strconv.FormatInt(expectedVersion, 10))
	}
	raw, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields) != 4 {
		t.Fatalf("unexpected JSON fields: %s", raw)
	}
	for _, key := range []string{"path", "sizeBytes", "schemaVersion", "walMode"} {
		if _, ok := fields[key]; !ok {
			t.Fatalf("missing JSON field %q in %s", key, raw)
		}
	}
}

func TestDatabaseServiceBackupAndRestore(t *testing.T) {
	fixed := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	svc, _, _, backupsDir := newTestDatabaseService(t, func() time.Time { return fixed })
	result, err := svc.Backup(DatabaseBackupInput{})
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(result.FilePath) != backupsDir {
		t.Fatalf("backup dir = %q, want %q", filepath.Dir(result.FilePath), backupsDir)
	}
	base := filepath.Base(result.FilePath)
	if !strings.HasSuffix(base, ".db") {
		t.Fatalf("backup file name = %q, want .db suffix", base)
	}
	if !regexp.MustCompile(`^[A-Za-z0-9._-]+$`).MatchString(base) {
		t.Fatalf("backup file name contains unsafe characters: %q", base)
	}
	if result.CreatedAt != "2026-12-07T00:00:00.000Z" {
		t.Fatalf("createdAt = %q", result.CreatedAt)
	}
	if result.SizeBytes <= 0 {
		t.Fatalf("expected positive backup size, got %d", result.SizeBytes)
	}
	info, err := os.Stat(result.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() != result.SizeBytes {
		t.Fatalf("backup size = %d, result size = %d", info.Size(), result.SizeBytes)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields) != 3 {
		t.Fatalf("unexpected JSON fields: %s", raw)
	}
	for _, key := range []string{"filePath", "sizeBytes", "createdAt"} {
		if _, ok := fields[key]; !ok {
			t.Fatalf("missing JSON field %q in %s", key, raw)
		}
	}

	restored, err := database.Open(result.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	var name string
	if err := restored.QueryRow(`SELECT name FROM backup_probe WHERE id = 1`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "kept" {
		t.Fatalf("restored name = %q, want kept", name)
	}
}

func TestDatabaseServiceBackupUsesUniqueFileNames(t *testing.T) {
	fixed := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	svc, _, _, backupsDir := newTestDatabaseService(t, func() time.Time { return fixed })
	first, err := svc.Backup(DatabaseBackupInput{})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.Backup(DatabaseBackupInput{})
	if err != nil {
		t.Fatal(err)
	}
	if first.FilePath == second.FilePath {
		t.Fatalf("backups collided at %q", first.FilePath)
	}
	for _, path := range []string{first.FilePath, second.FilePath} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("missing backup %s: %v", path, err)
		}
	}
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected only two backup files, got %d", len(entries))
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".backup-") || strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("leftover temporary backup file: %s", entry.Name())
		}
	}
}

func TestDatabaseServiceBackupExplicitDestination(t *testing.T) {
	svc, root, _, _ := newTestDatabaseService(t, nil)
	destination := filepath.Join(root, "exports", "manual.db")
	result, err := svc.Backup(DatabaseBackupInput{DestinationPath: destination})
	if err != nil {
		t.Fatal(err)
	}
	if result.FilePath != destination {
		t.Fatalf("filePath = %q, want %q", result.FilePath, destination)
	}
	if info, err := os.Stat(destination); err != nil || info.Size() != result.SizeBytes {
		t.Fatalf("unexpected backup file: info=%v err=%v", info, err)
	}

	dirDestination := filepath.Join(root, "manual-dir")
	if err := os.MkdirAll(dirDestination, 0o700); err != nil {
		t.Fatal(err)
	}
	result, err = svc.Backup(DatabaseBackupInput{DestinationPath: dirDestination})
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(result.FilePath) != dirDestination {
		t.Fatalf("expected backup inside directory, got %q", result.FilePath)
	}
}

func TestDatabaseServiceRefusesLiveDatabaseDestination(t *testing.T) {
	svc, root, dbPath, _ := newTestDatabaseService(t, nil)
	_, err := svc.Backup(DatabaseBackupInput{DestinationPath: dbPath})
	assertServiceAppErr(t, err, apperr.CodeInvalidInput)
	var name string
	if queryErr := svc.db.QueryRow(`SELECT name FROM backup_probe WHERE id = 1`).Scan(&name); queryErr != nil || name != "kept" {
		t.Fatalf("live database was damaged: name=%q err=%v", name, queryErr)
	}

	link := filepath.Join(root, "live-link.db")
	if err := os.Symlink(dbPath, link); err == nil {
		_, err = svc.Backup(DatabaseBackupInput{DestinationPath: link})
		assertServiceAppErr(t, err, apperr.CodeInvalidInput)
	}
}

func TestDatabaseServiceBackupFailurePreservesExistingDestination(t *testing.T) {
	root := t.TempDir()
	p := paths.Paths{UserData: root, Database: filepath.Join(root, "database")}
	if err := os.MkdirAll(p.Database, 0o700); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(p.Database, "openscout.db")
	db, err := database.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	svc := NewDatabaseService(db, p)
	destination := filepath.Join(root, "existing.db")
	original := []byte("keep-me")
	if err := os.WriteFile(destination, original, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = svc.Backup(DatabaseBackupInput{DestinationPath: destination})
	assertServiceAppErr(t, err, apperr.CodeInternal)
	got, readErr := os.ReadFile(destination)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(got) != string(original) {
		t.Fatalf("existing destination changed to %q", got)
	}
}

func TestDatabaseServiceErrorsUseAppErr(t *testing.T) {
	svc := NewDatabaseServiceWithOptions(DatabaseServiceOptions{})
	if _, err := svc.GetInfo(); err == nil {
		t.Fatal("expected GetInfo error")
	} else {
		assertServiceAppErr(t, err, apperr.CodeInternal)
	}
	if _, err := svc.Backup(DatabaseBackupInput{}); err == nil {
		t.Fatal("expected Backup error")
	} else {
		assertServiceAppErr(t, err, apperr.CodeInternal)
	}

	root := t.TempDir()
	p := paths.Paths{UserData: root, Database: filepath.Join(root, "database")}
	if err := os.MkdirAll(p.Database, 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := database.Open(filepath.Join(p.Database, "openscout.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	closedSvc := NewDatabaseService(db, p)
	if _, err := closedSvc.GetInfo(); err == nil {
		t.Fatal("expected closed database error")
	} else {
		assertServiceAppErr(t, err, apperr.CodeInternal)
	}
}

func TestDatabaseServiceGetInfoWithoutMigrations(t *testing.T) {
	root := t.TempDir()
	p := paths.Paths{UserData: root, Database: filepath.Join(root, "database")}
	if err := os.MkdirAll(p.Database, 0o700); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(p.Database, "openscout.db")
	db, err := database.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewDatabaseService(db, p)
	info, err := svc.GetInfo()
	if err != nil {
		t.Fatal(err)
	}
	if info.Path != dbPath || info.SchemaVersion != "0" || !info.WALMode {
		t.Fatalf("unexpected info: %#v", info)
	}
}
