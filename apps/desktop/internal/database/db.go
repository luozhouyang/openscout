package database

import (
	"database/sql"
	"fmt"
	"net/url"
	"strings"

	_ "modernc.org/sqlite"
)

// dsnPragmas configures the connection parameters required by the data layer.
const dsnPragmas = "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"

// Open opens a SQLite database at path using modernc.org/sqlite.
// The connection is configured with busy_timeout(5000), journal_mode(WAL) and
// foreign_keys(1), and restricted to a single open connection for predictable
// single-writer behavior.
func Open(path string) (*sql.DB, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("database.Open: path is empty")
	}

	var dsn string
	if path == ":memory:" {
		dsn = "file::memory:" + dsnPragmas
	} else {
		// url.PathEscape percent-encodes spaces, '#', '?' and other URI
		// metacharacters so the SQLite URI filename parser sees the original
		// filesystem path.
		dsn = "file:" + url.PathEscape(path) + dsnPragmas
	}

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("database.Open %q: %w", path, err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("database.Open %q: %w", path, err)
	}
	return db, nil
}
