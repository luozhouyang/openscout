package secrets

import (
	"context"
	"encoding/base64"
	"errors"
	"sync"

	"github.com/zalando/go-keyring"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	// KeyringService is the service name used for the master key.
	KeyringService = "OpenScout"
	// KeyringUser is the keyring entry name used for the master key.
	KeyringUser = "master-key"
)

// Keyring is the subset of zalando/go-keyring used by KeyringProvider.
type Keyring interface {
	Get(service, user string) (string, error)
	Set(service, user, password string) error
	Delete(service, user string) error
}

// SystemKeyring adapts zalando/go-keyring to Keyring.
type SystemKeyring struct{}

func (SystemKeyring) Get(service, user string) (string, error) {
	return keyring.Get(service, user)
}

func (SystemKeyring) Set(service, user, password string) error {
	return keyring.Set(service, user, password)
}

func (SystemKeyring) Delete(service, user string) error {
	return keyring.Delete(service, user)
}

func errKeyringUnavailable() error {
	return apperr.New(apperr.CodeInternal, "Secure storage is not available on this system")
}

// KeyringProvider stores the base64-encoded 32-byte master key in the OS
// keyring. It never falls back to plaintext or a file key.
type KeyringProvider struct {
	kr      Keyring
	service string
	user    string
	mu      sync.Mutex
	key     []byte
}

// NewKeyringProvider returns a provider using KeyringService/KeyringUser.
func NewKeyringProvider(kr Keyring) *KeyringProvider {
	return NewKeyringProviderFor(kr, KeyringService, KeyringUser)
}

// NewKeyringProviderFor returns a provider using an explicit keyring entry.
func NewKeyringProviderFor(kr Keyring, service, user string) *KeyringProvider {
	if kr == nil {
		kr = SystemKeyring{}
	}
	return &KeyringProvider{kr: kr, service: service, user: user}
}

func (p *KeyringProvider) IsAvailable() bool {
	if p == nil || p.kr == nil {
		return false
	}
	_, err := p.kr.Get(p.service, p.user)
	return err == nil || errors.Is(err, keyring.ErrNotFound)
}

func (p *KeyringProvider) Key(ctx context.Context) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	if p.key != nil {
		return cloneKey(p.key), nil
	}

	encoded, err := p.kr.Get(p.service, p.user)
	if err == nil {
		key, decodeErr := decodeKey(encoded)
		if decodeErr != nil {
			return nil, decodeErr
		}
		p.key = key
		return cloneKey(key), nil
	}
	if !errors.Is(err, keyring.ErrNotFound) {
		return nil, errKeyringUnavailable()
	}

	key, err := generateKey()
	if err != nil {
		return nil, err
	}
	if err := p.kr.Set(p.service, p.user, base64.StdEncoding.EncodeToString(key)); err != nil {
		return nil, errKeyringUnavailable()
	}
	p.key = key
	return cloneKey(key), nil
}
