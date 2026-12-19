package amazonsp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
)

const (
	ProviderID     = "amazon_sp"
	AdapterVersion = "1"
	defaultTimeout = 30 * time.Second
)

// Options allows tests and proxies to override the SP-API, LWA and STS endpoints.
type Options struct {
	TokenURL         string
	STSEndpoint      string
	EndpointOverride string
}

type Adapter struct {
	httpClient *http.Client
	options    Options
	now        func() time.Time
}

func NewAdapter(client *http.Client) *Adapter {
	return NewAdapterWithOptions(client, Options{})
}

func NewAdapterWithOptions(client *http.Client, options Options) *Adapter {
	if client == nil {
		client = &http.Client{Timeout: defaultTimeout}
	}
	return &Adapter{httpClient: client, options: options, now: time.Now}
}

func (a *Adapter) ProviderID() string     { return ProviderID }
func (a *Adapter) AdapterVersion() string { return AdapterVersion }

type credentials struct {
	ClientID        string `json:"clientId"`
	ClientSecret    string `json:"clientSecret"`
	RefreshToken    string `json:"refreshToken"`
	RoleARN         string `json:"roleArn"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
	Region          string `json:"region"`
}

func parseCredentials(input map[string]string, legacy string) (credentials, error) {
	var raw []byte
	if len(input) == 0 && strings.TrimSpace(legacy) != "" {
		raw = []byte(legacy)
	} else {
		var err error
		raw, err = json.Marshal(input)
		if err != nil {
			return credentials{}, apperr.New(integrations.CodeInvalidInput, "Amazon SP-API credentials are invalid", apperr.WithRetryable(false))
		}
	}
	var creds credentials
	if err := json.Unmarshal(raw, &creds); err != nil {
		return credentials{}, apperr.New(integrations.CodeInvalidInput, "Amazon SP-API credentials are malformed", apperr.WithRetryable(false))
	}
	creds.ClientID = strings.TrimSpace(creds.ClientID)
	creds.ClientSecret = strings.TrimSpace(creds.ClientSecret)
	creds.RefreshToken = strings.TrimSpace(creds.RefreshToken)
	creds.RoleARN = strings.TrimSpace(creds.RoleARN)
	creds.AccessKeyID = strings.TrimSpace(creds.AccessKeyID)
	creds.SecretAccessKey = strings.TrimSpace(creds.SecretAccessKey)
	creds.Region = strings.ToLower(strings.TrimSpace(creds.Region))
	if creds.Region == "" {
		creds.Region = string(spapi.RegionNA)
	}
	missing := make([]string, 0, 5)
	if creds.ClientID == "" {
		missing = append(missing, "clientId")
	}
	if creds.ClientSecret == "" {
		missing = append(missing, "clientSecret")
	}
	if creds.RefreshToken == "" {
		missing = append(missing, "refreshToken")
	}
	if creds.AccessKeyID == "" {
		missing = append(missing, "accessKeyId")
	}
	if creds.SecretAccessKey == "" {
		missing = append(missing, "secretAccessKey")
	}
	if len(missing) > 0 {
		return credentials{}, apperr.New(integrations.CodeCredentialMissing, "Amazon SP-API credentials are missing: "+strings.Join(missing, ", "), apperr.WithRetryable(false))
	}
	switch spapi.Region(creds.Region) {
	case spapi.RegionNA, spapi.RegionEU, spapi.RegionFE:
	default:
		return credentials{}, apperr.New(integrations.CodeInvalidInput, "Amazon SP-API region must be na, eu or fe", apperr.WithRetryable(false))
	}
	return creds, nil
}

func (a *Adapter) newClient(creds credentials) (*spapi.Client, error) {
	client, err := spapi.NewClient(spapi.Config{
		ClientID:         creds.ClientID,
		ClientSecret:     creds.ClientSecret,
		RefreshToken:     creds.RefreshToken,
		RoleARN:          creds.RoleARN,
		AccessKeyID:      creds.AccessKeyID,
		SecretAccessKey:  creds.SecretAccessKey,
		Region:           spapi.Region(creds.Region),
		TokenURL:         a.options.TokenURL,
		STSEndpoint:      a.options.STSEndpoint,
		EndpointOverride: a.options.EndpointOverride,
		HTTPClient:       a.httpClient,
	})
	if err != nil {
		return nil, mapSPAPIError(err)
	}
	return client, nil
}

func (a *Adapter) TestConnection(ctx context.Context, req integrations.TestConnectionRequest) (integrations.TestConnectionResult, error) {
	creds, err := parseCredentials(req.Credentials, req.Credential)
	if err != nil {
		return integrations.TestConnectionResult{}, err
	}
	client, err := a.newClient(creds)
	if err != nil {
		return integrations.TestConnectionResult{}, err
	}
	resp, err := client.Sellers.GetMarketplaceParticipationsWithResponse(ctx)
	if resp == nil {
		return integrations.TestConnectionResult{}, mapSPAPIError(err)
	}
	if _, err := a.handleResponse(resp.HTTPResponse, resp.Body, err); err != nil {
		return integrations.TestConnectionResult{}, err
	}
	return integrations.TestConnectionResult{}, nil
}

func (a *Adapter) Invoke(ctx context.Context, req integrations.ProviderCallRequest) (integrations.ProviderCallResponse, error) {
	target := strings.TrimSpace(req.Target)
	if target == "" {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "Amazon SP-API target is required", apperr.WithRetryable(false))
	}
	switch req.Operation {
	case "schema":
		return a.schemaResponse(target)
	case "run":
		creds, err := parseCredentials(req.Credentials, req.Credential)
		if err != nil {
			return integrations.ProviderCallResponse{}, err
		}
		client, err := a.newClient(creds)
		if err != nil {
			return integrations.ProviderCallResponse{}, err
		}
		return a.runOperation(ctx, client, target, req.Input)
	default:
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "unsupported Amazon SP-API operation", apperr.WithRetryable(false))
	}
}

func (a *Adapter) handleResponse(resp *http.Response, body []byte, err error) (integrations.ProviderCallResponse, error) {
	if err != nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	if resp == nil {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeUpstreamError, "Amazon SP-API returned an empty response", apperr.WithRetryable(false))
	}
	if resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices {
		if len(body) == 0 || !json.Valid(body) {
			return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeUpstreamError, "Amazon SP-API returned malformed response", apperr.WithRetryable(false))
		}
		return integrations.ProviderCallResponse{
			Payload: json.RawMessage(append([]byte(nil), body...)), FetchedAt: a.now().UTC(),
		}, nil
	}
	return integrations.ProviderCallResponse{}, mapHTTPStatus(resp.StatusCode, resp.Header.Get("Retry-After"))
}

func mapHTTPStatus(status int, retryAfter string) error {
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return apperr.New(integrations.CodeAuthFailed, "Amazon SP-API rejected the credentials", apperr.WithRetryable(false))
	case status == http.StatusPaymentRequired:
		return apperr.New(integrations.CodePaymentRequired, "Amazon SP-API payment is required", apperr.WithRetryable(false))
	case status == http.StatusTooManyRequests:
		ctx := map[string]any{}
		if seconds, err := strconv.Atoi(strings.TrimSpace(retryAfter)); err == nil && seconds > 0 {
			ctx["retryAfterSeconds"] = seconds
		}
		return apperr.New(integrations.CodeRateLimited, "Amazon SP-API rate limit reached", apperr.WithRetryable(true), apperr.WithContext(ctx))
	case status == http.StatusBadRequest || status == http.StatusNotFound || status == http.StatusConflict ||
		status == http.StatusRequestEntityTooLarge || status == http.StatusUnsupportedMediaType ||
		status == http.StatusUnprocessableEntity:
		return apperr.New(integrations.CodeInvalidInput, "Amazon SP-API rejected the request", apperr.WithRetryable(false))
	default:
		return apperr.New(integrations.CodeUpstreamError, fmt.Sprintf("Amazon SP-API request failed with status %d", status), apperr.WithRetryable(status >= http.StatusInternalServerError))
	}
}

func mapSPAPIError(err error) error {
	if err == nil {
		return nil
	}
	var authErr *spapi.AuthError
	if errors.As(err, &authErr) {
		return apperr.New(integrations.CodeAuthFailed, "Amazon SP-API authentication failed", apperr.WithRetryable(false))
	}
	var spErr *spapi.Error
	if errors.As(err, &spErr) {
		if spErr.Status > 0 {
			return mapHTTPStatus(spErr.Status, "")
		}
		return apperr.New(integrations.CodeInvalidInput, "Amazon SP-API request configuration is invalid", apperr.WithRetryable(false))
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return apperr.New(integrations.CodeNetworkError, "Unable to reach Amazon SP-API")
	}
	var urlErr *url.Error
	var netErr net.Error
	if errors.As(err, &urlErr) || errors.As(err, &netErr) {
		return apperr.New(integrations.CodeNetworkError, "Unable to reach Amazon SP-API")
	}
	return apperr.New(integrations.CodeUpstreamError, "Amazon SP-API request failed", apperr.WithRetryable(false))
}
