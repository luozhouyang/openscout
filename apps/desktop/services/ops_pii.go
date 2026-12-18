package services

import (
	"context"
	"errors"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// OpsPIIStore is the encrypted storage surface used for order PII at rest.
// *secrets.Store satisfies it in production; tests inject a temporary store.
type OpsPIIStore interface {
	Get(ctx context.Context, id string) (string, error)
	Set(ctx context.Context, id, value string) error
	Delete(ctx context.Context, id string) error
}

const (
	opsOrderAddressMarker     = `{"encrypted":true}`
	opsOrderAddressSecretPref = "ops:pii:order-address:"
)

func opsOrderAddressSecretID(orderID string) string {
	return opsOrderAddressSecretPref + strings.TrimSpace(orderID)
}

func opsPIIError(action string, err error) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) {
		return apperr.New(
			ae.Code,
			"cannot "+action+": "+ae.Message,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"operation": action}),
		)
	}
	return apperr.New(
		apperr.CodeInternal,
		"cannot "+action+": secure storage is not available",
		apperr.WithRetryable(false),
		apperr.WithContext(map[string]any{"operation": action}),
	)
}

func opsEncryptShippingAddress(ctx context.Context, store OpsPIIStore, orderID, addressJSON string) (string, error) {
	if store == nil {
		return "", apperr.New(apperr.CodeInternal, "cannot encrypt order shipping address: secure storage is not available")
	}
	value := strings.TrimSpace(addressJSON)
	if value == "" {
		value = "{}"
	}
	if err := store.Set(ctx, opsOrderAddressSecretID(orderID), value); err != nil {
		return "", opsPIIError("encrypt order shipping address", err)
	}
	return opsOrderAddressMarker, nil
}

func opsDecryptShippingAddress(ctx context.Context, store OpsPIIStore, orderID, storedJSON string) (string, error) {
	if strings.TrimSpace(storedJSON) != opsOrderAddressMarker {
		if strings.TrimSpace(storedJSON) == "" {
			return "{}", nil
		}
		return storedJSON, nil
	}
	if store == nil {
		return "", apperr.New(apperr.CodeInternal, "cannot decrypt order shipping address: secure storage is not available")
	}
	plain, err := store.Get(ctx, opsOrderAddressSecretID(orderID))
	if err != nil {
		return "", opsPIIError("decrypt order shipping address", err)
	}
	if strings.TrimSpace(plain) == "" {
		return "", apperr.New(
			apperr.CodeInternal,
			"cannot decrypt order shipping address: secure storage is unavailable or encrypted address is missing",
			apperr.WithRetryable(false),
		)
	}
	return plain, nil
}

func opsMaskBuyerName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= 1 {
		return "*"
	}
	return string(runes[:1]) + strings.Repeat("*", len(runes)-1)
}
