package credentials

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

type SecretStore interface {
	Get(ctx context.Context, id string) (string, error)
	Has(ctx context.Context, id string) (bool, error)
	Set(ctx context.Context, id, value string) error
	Delete(ctx context.Context, id string) error
}

type Service struct {
	store SecretStore
	rand  func([]byte) (int, error)
}

func NewService(store SecretStore) *Service {
	return &Service{store: store, rand: rand.Read}
}

const fingerprintKeyID = "integration:fingerprint-key"

func SecretID(connectionID, field string) string {
	return "integration:" + connectionID + ":" + field
}

func validateTarget(connectionID, field string) error {
	if strings.TrimSpace(connectionID) == "" || strings.TrimSpace(field) == "" {
		return apperr.New(apperr.CodeInvalidInput, "connection id and credential field are required")
	}
	return nil
}

func (s *Service) Has(ctx context.Context, connectionID, field string) (bool, error) {
	if err := validateTarget(connectionID, field); err != nil {
		return false, err
	}
	return s.store.Has(ctx, SecretID(connectionID, field))
}

func (s *Service) Get(ctx context.Context, connectionID, field string) (string, error) {
	if err := validateTarget(connectionID, field); err != nil {
		return "", err
	}
	return s.store.Get(ctx, SecretID(connectionID, field))
}

func (s *Service) Set(ctx context.Context, connectionID, field, value string) error {
	if err := validateTarget(connectionID, field); err != nil {
		return err
	}
	if strings.TrimSpace(value) == "" {
		return apperr.New(apperr.CodeInvalidInput, "credential value is required")
	}
	return s.store.Set(ctx, SecretID(connectionID, field), value)
}

func (s *Service) Delete(ctx context.Context, connectionID, field string) error {
	if err := validateTarget(connectionID, field); err != nil {
		return err
	}
	return s.store.Delete(ctx, SecretID(connectionID, field))
}

func (s *Service) fingerprintKey(ctx context.Context) ([]byte, error) {
	encoded, err := s.store.Get(ctx, fingerprintKeyID)
	if err != nil {
		return nil, err
	}
	if encoded != "" {
		key, err := base64.RawStdEncoding.DecodeString(encoded)
		if err != nil || len(key) != 32 {
			return nil, apperr.New(apperr.CodeInternal, "stored fingerprint key is invalid")
		}
		return key, nil
	}
	raw := make([]byte, 32)
	if _, err := s.rand(raw); err != nil {
		return nil, fmt.Errorf("generate fingerprint key: %w", err)
	}
	if err := s.store.Set(ctx, fingerprintKeyID, base64.RawStdEncoding.EncodeToString(raw)); err != nil {
		return nil, err
	}
	return raw, nil
}

func (s *Service) Fingerprint(ctx context.Context, providerID, credential string) (string, error) {
	if strings.TrimSpace(providerID) == "" || credential == "" {
		return "", apperr.New(apperr.CodeInvalidInput, "provider id and credential are required")
	}
	key, err := s.fingerprintKey(ctx)
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(providerID))
	mac.Write([]byte{0})
	mac.Write([]byte(credential))
	return hex.EncodeToString(mac.Sum(nil)), nil
}
