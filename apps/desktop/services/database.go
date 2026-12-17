package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
)

const defaultDatabaseFile = "openscout.db"

// DatabaseInfo mirrors DatabaseInfoSchema in packages/contracts.
type DatabaseInfo struct {
	Path          string `json:"path"`
	SizeBytes     int64  `json:"sizeBytes"`
	SchemaVersion string `json:"schemaVersion"`
	WALMode       bool   `json:"walMode"`
}

// DatabaseBackupInput mirrors DatabaseBackupInputSchema in packages/contracts.
type DatabaseBackupInput struct {
	DestinationPath string `json:"destinationPath,omitempty"`
}

// DatabaseBackupResult mirrors DatabaseBackupResultSchema in packages/contracts.
type DatabaseBackupResult struct {
	FilePath  string `json:"filePath"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
}

// DatabaseServiceOptions configures DatabaseService.
type DatabaseServiceOptions struct {
	DB         *sql.DB
	Paths      paths.Paths
	DBPath     string
	BackupsDir string
	Now        func() time.Time
}

// DatabaseService exposes database diagnostics and backup bindings.
type DatabaseService struct {
	db         *sql.DB
	paths      paths.Paths
	dbPath     string
	backupsDir string
	now        func() time.Time
	mu         sync.Mutex
}

// NewDatabaseService creates a DatabaseService using the standard app paths
// (<paths.Database>/openscout.db and <paths.Database>/backups).
func NewDatabaseService(db *sql.DB, p paths.Paths) *DatabaseService {
	return NewDatabaseServiceWithOptions(DatabaseServiceOptions{DB: db, Paths: p})
}

// NewDatabaseServiceWithOptions creates a DatabaseService with injected
// dependencies; useful for tests or non-standard database locations.
func NewDatabaseServiceWithOptions(opts DatabaseServiceOptions) *DatabaseService {
	svc := &DatabaseService{
		db:         opts.DB,
		paths:      opts.Paths,
		dbPath:     opts.DBPath,
		backupsDir: opts.BackupsDir,
		now:        opts.Now,
	}
	if svc.dbPath == "" && opts.Paths.Database != "" {
		svc.dbPath = filepath.Join(opts.Paths.Database, defaultDatabaseFile)
	}
	if svc.backupsDir == "" {
		switch {
		case opts.Paths.Database != "":
			svc.backupsDir = filepath.Join(opts.Paths.Database, "backups")
		case svc.dbPath != "" && svc.dbPath != ":memory:":
			svc.backupsDir = filepath.Join(filepath.Dir(svc.dbPath), "backups")
		}
	}
	if svc.now == nil {
		svc.now = time.Now
	}
	return svc
}

// GetInfo reports the live database path, file size, schema version and WAL
// mode.
func (s *DatabaseService) GetInfo() (DatabaseInfo, error) {
	if s == nil || s.db == nil {
		return DatabaseInfo{}, apperr.New(apperr.CodeInternal, "database is not configured")
	}
	dbPath, err := s.resolveDatabasePath()
	if err != nil {
		return DatabaseInfo{}, err
	}
	sizeBytes, err := databaseFileSize(dbPath)
	if err != nil {
		return DatabaseInfo{}, apperr.New(apperr.CodeInternal, "inspect database file: "+err.Error(), apperr.WithContext(map[string]any{"path": dbPath}))
	}
	walMode, err := s.readWALMode()
	if err != nil {
		return DatabaseInfo{}, apperr.New(apperr.CodeInternal, "read database journal mode: "+err.Error())
	}
	schemaVersion, err := s.readSchemaVersion()
	if err != nil {
		return DatabaseInfo{}, apperr.New(apperr.CodeInternal, "read database schema version: "+err.Error())
	}
	return DatabaseInfo{
		Path:          dbPath,
		SizeBytes:     sizeBytes,
		SchemaVersion: schemaVersion,
		WALMode:       walMode,
	}, nil
}

// Backup creates a consistent SQLite snapshot. Without an explicit
// destinationPath it writes to <databaseDir>/backups/<timestamp>.db with a
// unique, filename-safe name. The backup is written to a temporary file and
// renamed into place so a failure cannot corrupt an existing destination.
func (s *DatabaseService) Backup(input DatabaseBackupInput) (DatabaseBackupResult, error) {
	if s == nil || s.db == nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "database is not configured")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	createdAt := s.now().UTC()
	destination, err := s.resolveBackupDestination(input.DestinationPath, createdAt)
	if err != nil {
		return DatabaseBackupResult{}, err
	}
	if err := s.refuseLiveDatabase(destination); err != nil {
		return DatabaseBackupResult{}, err
	}

	dir := filepath.Dir(destination)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "create backup directory: "+err.Error(), apperr.WithContext(map[string]any{"path": dir}))
	}
	tempPath, err := uniquePath(filepath.Join(dir, fmt.Sprintf(".backup-%s-%d.tmp", safeTimestamp(createdAt), os.Getpid())))
	if err != nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "prepare backup destination: "+err.Error())
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tempPath)
		}
	}()

	if err := database.Backup(context.Background(), s.db, tempPath); err != nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "database backup failed: "+err.Error(), apperr.WithContext(map[string]any{"destination": destination}))
	}
	if err := os.Rename(tempPath, destination); err != nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "finalize database backup: "+err.Error(), apperr.WithContext(map[string]any{"destination": destination}))
	}
	cleanup = false
	info, err := os.Stat(destination)
	if err != nil {
		return DatabaseBackupResult{}, apperr.New(apperr.CodeInternal, "inspect database backup: "+err.Error(), apperr.WithContext(map[string]any{"path": destination}))
	}
	return DatabaseBackupResult{
		FilePath:  destination,
		SizeBytes: info.Size(),
		CreatedAt: formatISOTime(createdAt),
	}, nil
}

func (s *DatabaseService) resolveDatabasePath() (string, error) {
	if s.dbPath != "" {
		return normalizePath(s.dbPath), nil
	}
	rows, err := s.db.Query(`PRAGMA database_list`)
	if err != nil {
		return "", apperr.New(apperr.CodeInternal, "resolve database path: "+err.Error())
	}
	defer rows.Close()
	for rows.Next() {
		var seq int
		var name string
		var file string
		if err := rows.Scan(&seq, &name, &file); err != nil {
			return "", apperr.New(apperr.CodeInternal, "resolve database path: "+err.Error())
		}
		if name == "main" && strings.TrimSpace(file) != "" {
			return normalizePath(file), nil
		}
	}
	if err := rows.Err(); err != nil {
		return "", apperr.New(apperr.CodeInternal, "resolve database path: "+err.Error())
	}
	return ":memory:", nil
}

func (s *DatabaseService) readWALMode() (bool, error) {
	var journalMode string
	if err := s.db.QueryRow(`PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		return false, err
	}
	return strings.EqualFold(strings.TrimSpace(journalMode), "wal"), nil
}

func (s *DatabaseService) readSchemaVersion() (string, error) {
	var tableName string
	err := s.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'goose_db_version'`).Scan(&tableName)
	if errors.Is(err, sql.ErrNoRows) {
		return "0", nil
	}
	if err != nil {
		return "", err
	}
	var maxVersion sql.NullInt64
	if err := s.db.QueryRow(`SELECT MAX(version_id) FROM goose_db_version WHERE version_id > 0`).Scan(&maxVersion); err != nil {
		return "", err
	}
	if !maxVersion.Valid {
		return "0", nil
	}
	return strconv.FormatInt(maxVersion.Int64, 10), nil
}

func (s *DatabaseService) resolveBackupDestination(requested string, createdAt time.Time) (string, error) {
	requested = strings.TrimSpace(requested)
	if requested != "" {
		absolute, err := filepath.Abs(requested)
		if err != nil {
			return "", apperr.New(apperr.CodeInvalidInput, "resolve backup destination: "+err.Error())
		}
		info, statErr := os.Stat(absolute)
		if statErr == nil && info.IsDir() {
			return uniquePath(filepath.Join(absolute, backupFileName(createdAt)))
		}
		if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
			return "", apperr.New(apperr.CodeInternal, "inspect backup destination: "+statErr.Error(), apperr.WithContext(map[string]any{"path": absolute}))
		}
		return absolute, nil
	}
	if strings.TrimSpace(s.backupsDir) == "" {
		return "", apperr.New(apperr.CodeInternal, "database backups directory is not configured")
	}
	dir, err := filepath.Abs(s.backupsDir)
	if err != nil {
		return "", apperr.New(apperr.CodeInternal, "resolve backups directory: "+err.Error())
	}
	return uniquePath(filepath.Join(dir, backupFileName(createdAt)))
}

func (s *DatabaseService) refuseLiveDatabase(destination string) error {
	livePath, err := s.resolveDatabasePath()
	if err != nil {
		return err
	}
	if livePath == ":memory:" {
		return nil
	}
	if canonicalPath(destination) == canonicalPath(livePath) {
		return apperr.New(apperr.CodeInvalidInput, "Refusing to back up the database over the live database", apperr.WithContext(map[string]any{
			"destination":  destination,
			"databasePath": livePath,
		}))
	}
	return nil
}

func databaseFileSize(path string) (int64, error) {
	if path == "" || path == ":memory:" {
		return 0, nil
	}
	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, nil
	}
	if info.Size() < 0 {
		return 0, nil
	}
	return info.Size(), nil
}

func uniquePath(candidate string) (string, error) {
	if _, err := os.Stat(candidate); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return candidate, nil
		}
		return "", err
	}
	ext := filepath.Ext(candidate)
	base := strings.TrimSuffix(candidate, ext)
	for suffix := 2; suffix < 10_000; suffix++ {
		next := fmt.Sprintf("%s-%d%s", base, suffix, ext)
		if _, err := os.Stat(next); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return next, nil
			}
			return "", err
		}
	}
	return "", fmt.Errorf("unable to find a unique path for %s", candidate)
}

func backupFileName(createdAt time.Time) string {
	return safeTimestamp(createdAt) + ".db"
}

func safeTimestamp(t time.Time) string {
	return t.UTC().Format("2006-01-02T15-04-05-000Z")
}

func formatISOTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func normalizePath(path string) string {
	if path == "" || path == ":memory:" {
		return path
	}
	if strings.HasPrefix(path, "file:") {
		return path
	}
	if absolute, err := filepath.Abs(path); err == nil {
		return absolute
	}
	return filepath.Clean(path)
}

func canonicalPath(path string) string {
	absolute := normalizePath(path)
	resolved, err := filepath.EvalSymlinks(absolute)
	if err == nil {
		return filepath.Clean(resolved)
	}
	dir := filepath.Dir(absolute)
	if resolvedDir, dirErr := filepath.EvalSymlinks(dir); dirErr == nil {
		return filepath.Join(resolvedDir, filepath.Base(absolute))
	}
	return filepath.Clean(absolute)
}
