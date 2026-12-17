package files_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/files"
)

func TestWriteAtomicCreatesAndSetsPermissions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "deeper", "settings.json")
	data := []byte(`{"theme":"dark"}`)

	if err := files.WriteAtomic(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(data) {
		t.Fatalf("content = %q, want %q", got, data)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %o, want 600", info.Mode().Perm())
	}
}

func TestWriteAtomicReplacesExistingFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	if err := os.WriteFile(path, []byte("old-content-longer"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := files.WriteAtomic(path, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "new" {
		t.Fatalf("content = %q, want new", got)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %o, want 600", info.Mode().Perm())
	}
}

func TestWriteAtomicErrorsWhenTargetIsDirectory(t *testing.T) {
	dir := t.TempDir()
	if err := files.WriteAtomic(dir, []byte("x"), 0o600); err == nil {
		t.Fatal("expected error when target is a directory")
	}
}
