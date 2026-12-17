package secrets

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func writeLegacyDataDir(t *testing.T, dataDir string) []byte {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(200 - i)
	}
	keyPath := SecretKeyFilePath(dataDir)
	if err := os.MkdirAll(filepath.Dir(keyPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, []byte(base64.StdEncoding.EncodeToString(key)), 0o600); err != nil {
		t.Fatal(err)
	}
	doc := &document{Version: 1, Secrets: map[string]string{}}
	for id, value := range map[string]string{
		"provider:openai:apiKey": "sk-legacy-one",
		"channel:token":          "channel-secret",
	} {
		enc, err := encrypt(key, []byte(value))
		if err != nil {
			t.Fatal(err)
		}
		doc.Secrets[id] = enc
	}
	secretsPath := filepath.Join(dataDir, "secrets.json")
	if err := writeDocument(secretsPath, doc); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(secretsPath)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestMigrateLegacyDataDirWithKeyring(t *testing.T) {
	dataDir := t.TempDir()
	legacyRaw := writeLegacyDataDir(t, dataDir)
	kr := newFakeKeyring()

	if err := MigrateLegacyDataDirWithKeyring(dataDir, kr); err != nil {
		t.Fatal(err)
	}
	secretsPath := filepath.Join(dataDir, "secrets.json")
	migratedRaw, err := os.ReadFile(secretsPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(migratedRaw) == string(legacyRaw) {
		t.Fatal("secrets file was not re-encrypted")
	}
	info, err := os.Stat(secretsPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("migrated mode = %o", info.Mode().Perm())
	}

	store := NewStore(secretsPath, NewKeyringProvider(kr))
	got, err := store.Get(context.Background(), "provider:openai:apiKey")
	if err != nil || got != "sk-legacy-one" {
		t.Fatalf("get = %q, %v", got, err)
	}
	got, err = store.Get(context.Background(), "channel:token")
	if err != nil || got != "channel-secret" {
		t.Fatalf("get = %q, %v", got, err)
	}

	// Idempotent second run leaves the file byte-for-byte identical.
	if err := MigrateLegacyDataDirWithKeyring(dataDir, kr); err != nil {
		t.Fatal(err)
	}
	again, _ := os.ReadFile(secretsPath)
	if string(again) != string(migratedRaw) {
		t.Fatal("migration is not idempotent")
	}
}

func TestMigrateLegacyDataDirUnavailableKeyring(t *testing.T) {
	dataDir := t.TempDir()
	legacyRaw := writeLegacyDataDir(t, dataDir)
	kr := newFakeKeyring()
	kr.getErr = errors.New("no keyring")
	secretsPath := filepath.Join(dataDir, "secrets.json")

	err := MigrateLegacyDataDirWithKeyring(dataDir, kr)
	wantCode(t, err, apperr.CodeInternal)
	raw, _ := os.ReadFile(secretsPath)
	if string(raw) != string(legacyRaw) {
		t.Fatal("legacy file was modified while keyring unavailable")
	}
	if kr.setCalls != 0 {
		t.Fatal("must not write keyring when unavailable")
	}
}

func TestMigrateLegacyDataDirCorruptSecretsNotOverwritten(t *testing.T) {
	dataDir := t.TempDir()
	writeLegacyDataDir(t, dataDir)
	secretsPath := filepath.Join(dataDir, "secrets.json")
	corrupt := []byte("{broken")
	if err := os.WriteFile(secretsPath, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	kr := newFakeKeyring()
	err := MigrateLegacyDataDirWithKeyring(dataDir, kr)
	wantCode(t, err, apperr.CodeInternal)
	raw, _ := os.ReadFile(secretsPath)
	if string(raw) != string(corrupt) {
		t.Fatal("corrupt file was overwritten")
	}
}

func TestMigrateLegacyDataDirCorruptKeyNotOverwritten(t *testing.T) {
	dataDir := t.TempDir()
	writeLegacyDataDir(t, dataDir)
	keyPath := SecretKeyFilePath(dataDir)
	if err := os.WriteFile(keyPath, []byte("bad-key"), 0o600); err != nil {
		t.Fatal(err)
	}
	secretsPath := filepath.Join(dataDir, "secrets.json")
	before, _ := os.ReadFile(secretsPath)
	kr := newFakeKeyring()
	err := MigrateLegacyDataDirWithKeyring(dataDir, kr)
	wantCode(t, err, apperr.CodeInternal)
	after, _ := os.ReadFile(secretsPath)
	if string(before) != string(after) {
		t.Fatal("secrets overwritten after corrupt key")
	}
}

func TestMigrateLegacyDataDirMissingFileIsNoop(t *testing.T) {
	dataDir := t.TempDir()
	kr := newFakeKeyring()
	if err := MigrateLegacyDataDirWithKeyring(dataDir, kr); err != nil {
		t.Fatal(err)
	}
	if kr.setCalls != 0 {
		t.Fatal("should not create keyring key when no secrets exist")
	}
}

func TestFileKeyProviderCreatesAndReloads(t *testing.T) {
	dataDir := t.TempDir()
	p1 := NewFileKeyProvider(dataDir)
	key1, err := p1.Key(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(key1) != KeyBytes {
		t.Fatalf("key len = %d", len(key1))
	}
	info, err := os.Stat(SecretKeyFilePath(dataDir))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("key file mode = %o", info.Mode().Perm())
	}
	p2 := NewFileKeyProvider(dataDir)
	key2, err := p2.Key(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if string(key1) != string(key2) {
		t.Fatal("reloaded key differs")
	}

	// Mutating a returned key must not affect the cached key.
	key1[0] ^= 0xff
	key3, _ := p1.Key(context.Background())
	if string(key3) == string(key1) {
		t.Fatal("provider returned aliased key slice")
	}
}

func TestFileKeyProviderCorruptKeyDoesNotOverwrite(t *testing.T) {
	dataDir := t.TempDir()
	keyPath := SecretKeyFilePath(dataDir)
	if err := os.MkdirAll(filepath.Dir(keyPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, []byte("not-valid-base64!!!"), 0o600); err != nil {
		t.Fatal(err)
	}
	p := NewFileKeyProvider(dataDir)
	if _, err := p.Key(context.Background()); err == nil {
		t.Fatal("expected error for corrupt key file")
	}
	raw, _ := os.ReadFile(keyPath)
	if string(raw) != "not-valid-base64!!!" {
		t.Fatal("corrupt key file was overwritten")
	}
}

func TestMigrateLegacyDataDirWithSystemKeyringRequiresAvailability(t *testing.T) {
	// Only verify the production wrapper rejects a nil keyring; real OS
	// keyring access is intentionally avoided in unit tests.
	if err := MigrateLegacyDataDirWithKeyring(t.TempDir(), nil); err == nil {
		t.Fatal("expected error for nil keyring")
	}
}
