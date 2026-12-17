package secrets

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/files"
)

// KeyBytes is the required AES-256 master key length.
const KeyBytes = 32

// MasterKeyProvider supplies the AES-256 master key used by Store.
type MasterKeyProvider interface {
	Key(ctx context.Context) ([]byte, error)
	IsAvailable() bool
}

// SecretKeyFilePath returns the legacy key file path for a data directory.
func SecretKeyFilePath(dataDir string) string {
	return filepath.Join(dataDir, "daemon", "secrets.key")
}

func errInvalidKey() error {
	return apperr.New(apperr.CodeInternal, "Unable to load encryption key")
}

func generateKey() ([]byte, error) {
	key := make([]byte, KeyBytes)
	if _, err := rand.Read(key); err != nil {
		return nil, errInvalidKey()
	}
	return key, nil
}

func decodeKey(raw string) ([]byte, error) {
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(raw))
	if err != nil || len(decoded) != KeyBytes {
		return nil, errInvalidKey()
	}
	return decoded, nil
}

func cloneKey(key []byte) []byte {
	out := make([]byte, len(key))
	copy(out, key)
	return out
}

func writeKeyFile(path string, key []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return apperr.New(apperr.CodeInternal, "Unable to store encryption key")
	}
	data := []byte(base64.StdEncoding.EncodeToString(key))
	if err := files.WriteAtomic(path, data, 0o600); err != nil {
		return apperr.New(apperr.CodeInternal, "Unable to store encryption key")
	}
	return nil
}

// FileKeyProvider reads (or creates on first use) the legacy 0600 master key
// file at <dataDir>/daemon/secrets.key. A corrupt existing key file is an error
// and is never overwritten.
type FileKeyProvider struct {
	path string
	mu   sync.Mutex
	key  []byte
}

// NewFileKeyProvider returns a provider backed by <dataDir>/daemon/secrets.key.
func NewFileKeyProvider(dataDir string) *FileKeyProvider {
	return &FileKeyProvider{path: SecretKeyFilePath(dataDir)}
}

// NewFileKeyProviderAtPath returns a provider backed by an explicit key path.
func NewFileKeyProviderAtPath(path string) *FileKeyProvider {
	return &FileKeyProvider{path: path}
}

// KeyPath returns the key file path.
func (p *FileKeyProvider) KeyPath() string { return p.path }

func (p *FileKeyProvider) IsAvailable() bool { return true }

func (p *FileKeyProvider) Key(ctx context.Context) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	if p.key != nil {
		return cloneKey(p.key), nil
	}

	raw, err := os.ReadFile(p.path)
	if err == nil {
		key, decodeErr := decodeKey(string(raw))
		if decodeErr != nil {
			return nil, decodeErr
		}
		p.key = key
		return cloneKey(key), nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, errInvalidKey()
	}

	key, err := generateKey()
	if err != nil {
		return nil, err
	}
	if err := writeKeyFile(p.path, key); err != nil {
		return nil, err
	}
	p.key = key
	return cloneKey(key), nil
}
