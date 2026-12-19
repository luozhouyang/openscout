package anyapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	anyapiservice "github.com/luozhouyang/anyapi-go"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
)

const (
	ProviderID     = "anyapi"
	AdapterVersion = "2"
	DefaultBaseURL = anyapiservice.DefaultBaseURL
	defaultTimeout = 15 * time.Second
)

type Adapter struct {
	client  *http.Client
	baseURL string
	now     func() time.Time
}

// NewAdapter builds the AnyAPI provider adapter backed by anyapi-go.
func NewAdapter(client *http.Client, baseURL string) *Adapter {
	if client == nil {
		client = &http.Client{Timeout: defaultTimeout}
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Adapter{client: client, baseURL: baseURL, now: time.Now}
}

func (a *Adapter) ProviderID() string     { return ProviderID }
func (a *Adapter) AdapterVersion() string { return AdapterVersion }

func (a *Adapter) newClient(apiKey string) (*anyapiservice.Client, error) {
	client, err := anyapiservice.NewClient(
		anyapiservice.WithAPIKey(strings.TrimSpace(apiKey)),
		anyapiservice.WithBaseURL(a.baseURL),
		anyapiservice.WithHTTPClient(a.client),
	)
	if err != nil {
		return nil, mapAnyAPIError(err)
	}
	return client, nil
}

func (a *Adapter) TestConnection(ctx context.Context, req integrations.TestConnectionRequest) (integrations.TestConnectionResult, error) {
	if strings.TrimSpace(req.Credential) == "" {
		return integrations.TestConnectionResult{}, apperr.New(integrations.CodeCredentialMissing, "integration API key is missing")
	}
	client, err := a.newClient(req.Credential)
	if err != nil {
		return integrations.TestConnectionResult{}, err
	}
	if _, err := client.Balance(ctx); err != nil {
		return integrations.TestConnectionResult{}, mapAnyAPIError(err)
	}
	return integrations.TestConnectionResult{}, nil
}

func (a *Adapter) Invoke(ctx context.Context, req integrations.ProviderCallRequest) (integrations.ProviderCallResponse, error) {
	credential := strings.TrimSpace(req.Credential)
	if credential == "" && req.Credentials != nil {
		credential = strings.TrimSpace(req.Credentials["apiKey"])
	}
	if credential == "" {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeCredentialMissing, "integration API key is missing")
	}
	target := strings.TrimSpace(req.Target)
	if target == "" {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "AnyAPI target is required")
	}
	client, err := a.newClient(credential)
	if err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	switch req.Operation {
	case "schema":
		entry, err := client.Describe(ctx, target)
		if err != nil {
			return integrations.ProviderCallResponse{}, mapAnyAPIError(err)
		}
		payload, err := json.Marshal(entry)
		if err != nil {
			return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInternal, "failed to encode response")
		}
		return integrations.ProviderCallResponse{Payload: payload, CostUSD: 0, FetchedAt: a.now().UTC()}, nil
	case "run":
		input := req.Input
		if input == nil {
			input = map[string]any{}
		}
		result, err := client.Run(ctx, target, input)
		if err != nil {
			return integrations.ProviderCallResponse{}, mapAnyAPIError(err)
		}
		if result == nil || result.Output == nil {
			return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeUpstreamError, "AnyAPI returned malformed response")
		}
		normalized, err := json.Marshal(map[string]any{
			"output": result.Output, "provider": result.Provider,
			"costUsd": result.CostUSD, "items": result.Items,
		})
		if err != nil {
			return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInternal, "failed to encode response")
		}
		return integrations.ProviderCallResponse{
			Payload: json.RawMessage(normalized), CostUSD: result.CostUSD, FetchedAt: a.now().UTC(),
		}, nil
	default:
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "unsupported AnyAPI operation")
	}
}

func mapAnyAPIError(err error) error {
	if err == nil {
		return nil
	}
	var (
		rateErr    *anyapiservice.RateLimitedError
		connErr    *anyapiservice.ConnectionError
		timeoutErr *anyapiservice.TimeoutError
		base       *anyapiservice.AnyAPIError
	)
	status := 0
	if errors.As(err, &base) {
		status = base.Status
	}
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return apperr.New(integrations.CodeAuthFailed, "AnyAPI rejected the API key", apperr.WithRetryable(false))
	case status == http.StatusPaymentRequired:
		return apperr.New(integrations.CodePaymentRequired, "AnyAPI key limit or balance is insufficient", apperr.WithRetryable(false))
	case errors.As(err, &rateErr):
		ctx := map[string]any{}
		if rateErr.RetryAfter > 0 {
			if seconds := int(rateErr.RetryAfter / time.Second); seconds > 0 {
				ctx["retryAfterSeconds"] = seconds
			}
		}
		return apperr.New(integrations.CodeRateLimited, "AnyAPI rate limit reached", apperr.WithRetryable(true), apperr.WithContext(ctx))
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		return apperr.New(integrations.CodeInvalidInput, "AnyAPI rejected the request", apperr.WithRetryable(false))
	case errors.As(err, &connErr) || errors.As(err, &timeoutErr):
		return apperr.New(integrations.CodeNetworkError, "Unable to reach AnyAPI")
	case status == http.StatusOK:
		return apperr.New(integrations.CodeUpstreamError, "AnyAPI returned malformed response", apperr.WithRetryable(false))
	default:
		if status > 0 {
			return apperr.New(integrations.CodeUpstreamError, fmt.Sprintf("AnyAPI request failed with status %d", status), apperr.WithRetryable(status >= 500))
		}
		return apperr.New(integrations.CodeUpstreamError, "AnyAPI request failed")
	}
}
