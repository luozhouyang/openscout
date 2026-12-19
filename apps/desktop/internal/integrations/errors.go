package integrations

import (
	"errors"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	CodeInvalidInput      = "invalid_input"
	CodeNotFound          = "not_found"
	CodeProviderNotFound  = "provider_not_found"
	CodeCredentialMissing = "credential_missing"
	CodeAuthFailed        = "auth_failed"
	CodePaymentRequired   = "payment_required"
	CodeRateLimited       = "rate_limited"
	CodeUpstreamError     = "upstream_error"
	CodeNetworkError      = "network_error"
	CodeInternal          = "internal"
)

func invalidInput(message string) error {
	return apperr.New(CodeInvalidInput, message)
}

func errorMessage(err error) string {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return appErr.Message
	}
	if err != nil {
		return err.Error()
	}
	return ""
}
