package settings

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"github.com/go-playground/validator/v10"
	"github.com/google/renameio/v2"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	fileMode = 0o600
	dirMode  = 0o700
)

// JSONStore is a generic, concurrency-safe, atomic JSON file store with
// struct validation via validator/v10.
type JSONStore[T any] struct {
	path     string
	validate *validator.Validate
	mu       sync.Mutex
}

// NewJSONStore creates a store backed by path.
func NewJSONStore[T any](path string) *JSONStore[T] {
	return &JSONStore[T]{path: path, validate: validator.New()}
}

// Path returns the backing file path.
func (s *JSONStore[T]) Path() string { return s.path }

// Load reads and decodes the document. A missing file returns the zero value
// and no error. Corrupt JSON returns an INTERNAL_ERROR and is never overwritten.
func (s *JSONStore[T]) Load(ctx context.Context) (T, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked(ctx)
}

func (s *JSONStore[T]) loadLocked(ctx context.Context) (T, error) {
	var zero T
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
	}
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return zero, nil
	}
	if err != nil {
		return zero, errRead()
	}
	var value T
	if err := json.Unmarshal(raw, &value); err != nil {
		return zero, errRead()
	}
	return value, nil
}

// Save validates and atomically writes value with mode 0600.
func (s *JSONStore[T]) Save(ctx context.Context, value T) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked(ctx, value)
}

func (s *JSONStore[T]) saveLocked(ctx context.Context, value T) error {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	if err := s.validate.Struct(value); err != nil {
		return apperr.New(apperr.CodeInvalidInput, err.Error())
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return apperr.New(apperr.CodeInternal, "Unable to encode settings")
	}
	if err := os.MkdirAll(filepath.Dir(s.path), dirMode); err != nil {
		return apperr.New(apperr.CodeInternal, "Unable to write settings")
	}
	if err := atomicWrite(s.path, data, fileMode); err != nil {
		return apperr.New(apperr.CodeInternal, "Unable to write settings")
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

// Update atomically applies mutate to the current document. If mutate or
// validation fails, the persisted file is left unchanged.
func (s *JSONStore[T]) Update(ctx context.Context, mutate func(*T) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	current, err := s.loadLocked(ctx)
	if err != nil {
		return err
	}
	if err := mutate(&current); err != nil {
		return err
	}
	return s.saveLocked(ctx, current)
}

func errRead() error {
	return apperr.New(apperr.CodeInternal, "Unable to read settings")
}
