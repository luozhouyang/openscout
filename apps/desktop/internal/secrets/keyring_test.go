package secrets

import (
	"context"
	"encoding/base64"
	"errors"
	"sync"
	"testing"

	"github.com/zalando/go-keyring"
)

type fakeKeyring struct {
	mu       sync.Mutex
	data     map[string]string
	getErr   error
	setErr   error
	setCalls int
}

func newFakeKeyring() *fakeKeyring {
	return &fakeKeyring{data: map[string]string{}}
}

func (f *fakeKeyring) key(service, user string) string { return service + "/" + user }

func (f *fakeKeyring) Get(service, user string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.getErr != nil {
		return "", f.getErr
	}
	v, ok := f.data[f.key(service, user)]
	if !ok {
		return "", keyring.ErrNotFound
	}
	return v, nil
}

func (f *fakeKeyring) Set(service, user, password string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.setErr != nil {
		return f.setErr
	}
	f.setCalls++
	f.data[f.key(service, user)] = password
	return nil
}

func (f *fakeKeyring) Delete(service, user string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.data, f.key(service, user))
	return nil
}

func TestKeyringProviderCreatesAndReusesKey(t *testing.T) {
	kr := newFakeKeyring()
	p1 := NewKeyringProvider(kr)
	if !p1.IsAvailable() {
		t.Fatal("fake keyring should be available")
	}
	key1, err := p1.Key(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(key1) != KeyBytes {
		t.Fatalf("key length = %d", len(key1))
	}
	stored, ok := kr.data[KeyringService+"/"+KeyringUser]
	if !ok {
		t.Fatal("master key not stored in keyring")
	}
	raw, err := base64.StdEncoding.DecodeString(stored)
	if err != nil || len(raw) != KeyBytes {
		t.Fatalf("stored key invalid: %v len=%d", err, len(raw))
	}

	p2 := NewKeyringProvider(kr)
	key2, err := p2.Key(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if string(key1) != string(key2) {
		t.Fatal("second provider returned a different key")
	}
	if kr.setCalls != 1 {
		t.Fatalf("set calls = %d", kr.setCalls)
	}
}

func TestKeyringProviderUnavailable(t *testing.T) {
	kr := newFakeKeyring()
	kr.getErr = errors.New("keyring unavailable")
	p := NewKeyringProvider(kr)
	if p.IsAvailable() {
		t.Fatal("provider should be unavailable")
	}
	if _, err := p.Key(context.Background()); err == nil {
		t.Fatal("expected error")
	}
	if kr.setCalls != 0 {
		t.Fatal("must not write to unavailable keyring")
	}
}

func TestKeyringProviderSetFailure(t *testing.T) {
	kr := newFakeKeyring()
	kr.setErr = errors.New("denied")
	p := NewKeyringProvider(kr)
	if _, err := p.Key(context.Background()); err == nil {
		t.Fatal("expected error")
	}
	if len(p.key) != 0 {
		t.Fatal("must not cache key on set failure")
	}
}

func TestKeyringProviderRejectsCorruptStoredKey(t *testing.T) {
	kr := newFakeKeyring()
	kr.data[KeyringService+"/"+KeyringUser] = "bm90LWEta2V5"
	p := NewKeyringProvider(kr)
	if _, err := p.Key(context.Background()); err == nil {
		t.Fatal("expected error for corrupt stored key")
	}
}
