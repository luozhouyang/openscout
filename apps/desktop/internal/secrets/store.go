package secrets

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/google/renameio/v2"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	ivBytes     = 12
	tagBytes    = 16
	fileVersion = 1
	fileMode    = 0o600
	dirMode     = 0o700
)

type document struct {
	Version int               `json:"version"`
	Secrets map[string]string `json:"secrets"`
}

func errUnreadable() error {
	return apperr.New(apperr.CodeInternal, "Unable to read stored credentials")
}

func errUnwritable() error {
	return apperr.New(apperr.CodeInternal, "Unable to store credentials")
}

func errUnavailable() error {
	return apperr.New(apperr.CodeInternal, "Secure storage is not available on this system")
}

// Store is an encrypted secret store compatible with the legacy secrets.json format.
type Store struct {
	path string
	key  MasterKeyProvider
	mu   sync.Mutex
}

// NewStore creates a store at filePath (usually <dataDir>/secrets.json).
func NewStore(filePath string, key MasterKeyProvider) *Store {
	return &Store{path: filePath, key: key}
}

// Path returns the backing secrets.json path.
func (s *Store) Path() string { return s.path }

func (s *Store) keyFor(ctx context.Context) ([]byte, error) {
	if s.key == nil || !s.key.IsAvailable() {
		return nil, errUnavailable()
	}
	key, err := s.key.Key(ctx)
	if err != nil || len(key) != KeyBytes {
		return nil, errUnreadable()
	}
	return key, nil
}

// Get decrypts the secret stored under id. A missing id returns ("", nil).
func (s *Store) Get(ctx context.Context, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	doc, err := loadDocument(s.path)
	if err != nil {
		return "", err
	}
	encoded, ok := doc.Secrets[id]
	if !ok {
		return "", nil
	}
	key, err := s.keyFor(ctx)
	if err != nil {
		return "", err
	}
	plain, err := decrypt(key, encoded)
	if err != nil {
		return "", errUnreadable()
	}
	return plain, nil
}

// Has reports whether a secret entry exists without decrypting it.
func (s *Store) Has(ctx context.Context, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	doc, err := loadDocument(s.path)
	if err != nil {
		return false, err
	}
	_, ok := doc.Secrets[id]
	return ok, nil
}

// Set encrypts and persists value under id.
func (s *Store) Set(ctx context.Context, id, value string) error {
	if strings.TrimSpace(id) == "" {
		return apperr.New(apperr.CodeInvalidInput, "Secret key is required")
	}
	if value == "" {
		return apperr.New(apperr.CodeInvalidInput, "Secret value is required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.key == nil || !s.key.IsAvailable() {
		return errUnavailable()
	}
	key, err := s.key.Key(ctx)
	if err != nil || len(key) != KeyBytes {
		return errUnavailable()
	}
	encoded, err := encrypt(key, []byte(value))
	if err != nil {
		return errUnwritable()
	}

	// Load first so a corrupt document is never replaced by a fresh one.
	doc, err := loadDocument(s.path)
	if err != nil {
		return err
	}
	doc.Secrets[id] = encoded
	return writeDocument(s.path, doc)
}

// Delete removes a secret. Deleting a missing id is a no-op.
func (s *Store) Delete(ctx context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	doc, err := loadDocument(s.path)
	if err != nil {
		return err
	}
	if _, ok := doc.Secrets[id]; !ok {
		return nil
	}
	delete(doc.Secrets, id)
	return writeDocument(s.path, doc)
}

func loadDocument(path string) (*document, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return &document{Version: fileVersion, Secrets: map[string]string{}}, nil
	}
	if err != nil {
		return nil, errUnreadable()
	}
	return parseDocument(raw)
}

func parseDocument(raw []byte) (*document, error) {
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, errUnreadable()
	}
	if doc.Version != fileVersion || doc.Secrets == nil {
		return nil, errUnreadable()
	}
	return &doc, nil
}

func writeDocument(path string, doc *document) error {
	if doc.Secrets == nil {
		doc.Secrets = map[string]string{}
	}
	data, err := json.Marshal(doc)
	if err != nil {
		return errUnwritable()
	}
	if err := os.MkdirAll(filepath.Dir(path), dirMode); err != nil {
		return errUnwritable()
	}
	if err := atomicWrite(path, data, fileMode); err != nil {
		return errUnwritable()
	}
	return nil
}

func atomicWrite(path string, data []byte, perm os.FileMode) error {
	f, err := renameio.TempFile(filepath.Dir(path), path)
	if err != nil {
		return err
	}
	defer f.Cleanup()
	if perm != fileMode {
		if err := f.Chmod(perm); err != nil {
			return err
		}
	}
	if _, err := f.Write(data); err != nil {
		return err
	}
	return f.CloseAtomicallyReplace()
}

func encrypt(key, plaintext []byte) (string, error) {
	if len(key) != KeyBytes {
		return "", errors.New("invalid key length")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(iv); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, iv, plaintext, nil)
	tag := sealed[len(sealed)-gcm.Overhead():]
	ciphertext := sealed[:len(sealed)-gcm.Overhead()]
	combined := make([]byte, 0, len(iv)+len(tag)+len(ciphertext))
	combined = append(combined, iv...)
	combined = append(combined, tag...)
	combined = append(combined, ciphertext...)
	return base64.StdEncoding.EncodeToString(combined), nil
}

func decrypt(key []byte, encoded string) (string, error) {
	if len(key) != KeyBytes {
		return "", errors.New("invalid key length")
	}
	buf, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		return "", err
	}
	if len(buf) < ivBytes+tagBytes {
		return "", errors.New("ciphertext too short")
	}
	iv := buf[:ivBytes]
	tag := buf[ivBytes : ivBytes+tagBytes]
	ciphertext := buf[ivBytes+tagBytes:]

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	sealed := make([]byte, 0, len(ciphertext)+len(tag))
	sealed = append(sealed, ciphertext...)
	sealed = append(sealed, tag...)
	plain, err := gcm.Open(nil, iv, sealed, nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}
