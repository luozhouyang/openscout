package secrets

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

type staticKeyProvider struct {
	key       []byte
	available bool
	keyErr    error
}

func (p *staticKeyProvider) Key(ctx context.Context) ([]byte, error) {
	if p.keyErr != nil {
		return nil, p.keyErr
	}
	return p.key, nil
}

func (p *staticKeyProvider) IsAvailable() bool { return p.available }

func newStaticKeyProvider(key []byte) *staticKeyProvider {
	return &staticKeyProvider{key: key, available: true}
}

func wantCode(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %s, got nil", code)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if ae.Code != code {
		t.Fatalf("code = %s, want %s (%v)", ae.Code, code, err)
	}
	return ae
}

func TestDecryptsLegacyFormat(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	// AES-GCM ciphertext in legacy storage order: IV(12) || TAG(16) || cipher.
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, 12)
	sealed := gcm.Seal(nil, nonce, []byte("sk-test-secret"), nil)
	tag := sealed[len(sealed)-16:]
	ciphertext := sealed[:len(sealed)-16]
	combined := append(append(append([]byte{}, nonce...), tag...), ciphertext...)

	dir := t.TempDir()
	secretsPath := filepath.Join(dir, "secrets.json")
	doc := `{"version":1,"secrets":{"k1":"` + base64.StdEncoding.EncodeToString(combined) + `"}}`
	if err := os.WriteFile(secretsPath, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}

	store := NewStore(secretsPath, newStaticKeyProvider(key))
	got, err := store.Get(context.Background(), "k1")
	if err != nil {
		t.Fatal(err)
	}
	if got != "sk-test-secret" {
		t.Fatalf("got %q", got)
	}
}

func TestRoundTripAndPermissions(t *testing.T) {
	dataDir := t.TempDir()
	secretsPath := filepath.Join(dataDir, "secrets.json")
	store := NewStore(secretsPath, NewFileKeyProvider(dataDir))
	ctx := context.Background()

	if got, err := store.Get(ctx, "missing"); err != nil || got != "" {
		t.Fatalf("missing get = %q, %v", got, err)
	}
	if ok, err := store.Has(ctx, "missing"); err != nil || ok {
		t.Fatalf("missing has = %v, %v", ok, err)
	}
	if err := store.Set(ctx, "provider:openai:apiKey", "sk-live-value"); err != nil {
		t.Fatal(err)
	}
	if err := store.Set(ctx, "provider:other:apiKey", "other-value"); err != nil {
		t.Fatal(err)
	}
	got, err := store.Get(ctx, "provider:openai:apiKey")
	if err != nil || got != "sk-live-value" {
		t.Fatalf("get = %q, %v", got, err)
	}
	if ok, err := store.Has(ctx, "provider:openai:apiKey"); err != nil || !ok {
		t.Fatalf("has = %v, %v", ok, err)
	}

	keyPath := filepath.Join(dataDir, "daemon", "secrets.key")
	keyInfo, err := os.Stat(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if keyInfo.Mode().Perm() != 0o600 {
		t.Fatalf("key mode = %o", keyInfo.Mode().Perm())
	}
	rawKey, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	decodedKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(rawKey)))
	if err != nil || len(decodedKey) != 32 {
		t.Fatalf("invalid key file: %v len=%d", err, len(decodedKey))
	}

	info, err := os.Stat(secretsPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("secrets mode = %o", info.Mode().Perm())
	}
	var rawDoc struct {
		Version int               `json:"version"`
		Secrets map[string]string `json:"secrets"`
	}
	raw, _ := os.ReadFile(secretsPath)
	if err := json.Unmarshal(raw, &rawDoc); err != nil {
		t.Fatal(err)
	}
	if rawDoc.Version != 1 || len(rawDoc.Secrets) != 2 {
		t.Fatalf("unexpected document: %+v", rawDoc)
	}
	combined, err := base64.StdEncoding.DecodeString(rawDoc.Secrets["provider:openai:apiKey"])
	if err != nil || len(combined) < 28 {
		t.Fatalf("stored ciphertext invalid: %v len=%d", err, len(combined))
	}
	// Stored ordering is IV || TAG || ciphertext.
	decoded, err := decrypt(decodedKey, rawDoc.Secrets["provider:openai:apiKey"])
	if err != nil || decoded != "sk-live-value" {
		t.Fatalf("decrypt = %q, %v", decoded, err)
	}

	if err := store.Delete(ctx, "provider:openai:apiKey"); err != nil {
		t.Fatal(err)
	}
	if got, err := store.Get(ctx, "provider:openai:apiKey"); err != nil || got != "" {
		t.Fatalf("after delete get = %q, %v", got, err)
	}
	if got, err := store.Get(ctx, "provider:other:apiKey"); err != nil || got != "other-value" {
		t.Fatalf("other secret = %q, %v", got, err)
	}
	if err := store.Delete(ctx, "does-not-exist"); err != nil {
		t.Fatalf("delete missing: %v", err)
	}
}

func TestInvalidInput(t *testing.T) {
	dir := t.TempDir()
	store := NewStore(filepath.Join(dir, "secrets.json"), newStaticKeyProvider(make([]byte, 32)))
	ctx := context.Background()
	wantCode(t, store.Set(ctx, "  ", "v"), apperr.CodeInvalidInput)
	wantCode(t, store.Set(ctx, "k", ""), apperr.CodeInvalidInput)
}

func TestWrongKeyIsSanitizedError(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secrets.json")
	key1 := make([]byte, 32)
	key2 := make([]byte, 32)
	key2[0] = 1
	ctx := context.Background()

	store1 := NewStore(path, newStaticKeyProvider(key1))
	if err := store1.Set(ctx, "k", "super-secret-plaintext"); err != nil {
		t.Fatal(err)
	}
	rawBefore, _ := os.ReadFile(path)

	store2 := NewStore(path, newStaticKeyProvider(key2))
	_, err := store2.Get(ctx, "k")
	ae := wantCode(t, err, apperr.CodeInternal)
	if strings.Contains(ae.Message, "super-secret-plaintext") {
		t.Fatalf("plaintext leaked: %s", ae.Message)
	}
	rawAfter, _ := os.ReadFile(path)
	if string(rawBefore) != string(rawAfter) {
		t.Fatal("wrong key read modified file")
	}
	if ok, err := store2.Has(ctx, "k"); err != nil || !ok {
		t.Fatalf("has = %v, %v", ok, err)
	}
}

func TestCorruptFileDoesNotOverwrite(t *testing.T) {
	cases := []struct {
		name    string
		content string
	}{
		{"invalid json", "{not-json"},
		{"wrong version", `{"version":2,"secrets":{}}`},
		{"null secrets", `{"version":1,"secrets":null}`},
		{"missing secrets", `{"version":1}`},
		{"non-string value", `{"version":1,"secrets":{"k":1}}`},
		{"trailing data", `{"version":1,"secrets":{}} garbage`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "secrets.json")
			if err := os.WriteFile(path, []byte(tc.content), 0o600); err != nil {
				t.Fatal(err)
			}
			store := NewStore(path, newStaticKeyProvider(make([]byte, 32)))
			ctx := context.Background()

			_, err := store.Get(ctx, "k")
			wantCode(t, err, apperr.CodeInternal)
			wantCode(t, store.Set(ctx, "k", "v"), apperr.CodeInternal)
			wantCode(t, store.Delete(ctx, "k"), apperr.CodeInternal)
			_, err = store.Has(ctx, "k")
			wantCode(t, err, apperr.CodeInternal)

			raw, _ := os.ReadFile(path)
			if string(raw) != tc.content {
				t.Fatalf("corrupt file was overwritten: %q", string(raw))
			}
		})
	}
}

func TestUnavailableProviderRefusesMutation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secrets.json")
	provider := &staticKeyProvider{key: make([]byte, 32), available: false}
	store := NewStore(path, provider)
	wantCode(t, store.Set(context.Background(), "k", "v"), apperr.CodeInternal)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("file should not exist: %v", err)
	}
}

func TestConcurrentSetDoesNotLoseUpdates(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secrets.json")
	store := NewStore(path, newStaticKeyProvider(make([]byte, 32)))
	ctx := context.Background()

	const n = 24
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if err := store.Set(ctx, fmt.Sprintf("k%d", i), fmt.Sprintf("v%d", i)); err != nil {
				t.Errorf("set %d: %v", i, err)
			}
		}(i)
	}
	wg.Wait()
	for i := 0; i < n; i++ {
		got, err := store.Get(ctx, fmt.Sprintf("k%d", i))
		if err != nil || got != fmt.Sprintf("v%d", i) {
			t.Fatalf("k%d = %q, %v", i, got, err)
		}
	}
}

func TestPermissionsTightenedOnRewrite(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secrets.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"secrets":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	store := NewStore(path, newStaticKeyProvider(make([]byte, 32)))
	if err := store.Set(context.Background(), "k", "v"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
}

func TestWriteDocumentAtomicMode(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "secrets.json")
	if err := writeDocument(path, &document{Version: 1, Secrets: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
}
