package integration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/amazon-sp-go/api/sellers"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/shopspring/decimal"
)

const (
	amazonPlatform    = "amazon"
	amazonDisplayName = "Amazon"
)

// amazonEndpointOptions overrides Amazon SP-API endpoints. Empty endpoint
// overrides fall back to the official Amazon endpoints.
type amazonEndpointOptions struct {
	TokenURL         string
	STSEndpoint      string
	EndpointOverride string
}

// AmazonOption configures optional Amazon adapter behavior.
type AmazonOption func(*AmazonAdapter)

// WithAmazonEndpoints overrides the Amazon LWA token endpoint, AWS STS endpoint
// and SP-API endpoint. Empty values leave the corresponding default in place.
// Tests can point these at an httptest server.
func WithAmazonEndpoints(tokenURL, stsEndpoint, endpointOverride string) AmazonOption {
	return func(a *AmazonAdapter) {
		if trimmed := strings.TrimSpace(tokenURL); trimmed != "" {
			a.options.TokenURL = trimmed
		}
		if trimmed := strings.TrimSpace(stsEndpoint); trimmed != "" {
			a.options.STSEndpoint = trimmed
		}
		if trimmed := strings.TrimSpace(endpointOverride); trimmed != "" {
			a.options.EndpointOverride = trimmed
		}
	}
}

// AmazonAdapter implements ChannelAdapter against Amazon Selling Partner API.
type AmazonAdapter struct {
	httpClient *http.Client
	options    amazonEndpointOptions
	now        func() time.Time
}

// NewAmazonAdapter creates an adapter for Amazon Selling Partner API. If
// httpClient is nil, a default client with a bounded timeout is used.
func NewAmazonAdapter(httpClient *http.Client, opts ...AmazonOption) *AmazonAdapter {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	adapter := &AmazonAdapter{
		httpClient: httpClient,
		options: amazonEndpointOptions{
			TokenURL:    spapi.DefaultTokenURL,
			STSEndpoint: spapi.DefaultSTSEndpoint,
		},
		now: time.Now,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(adapter)
		}
	}
	return adapter
}

// Platform implements ChannelAdapter.
func (a *AmazonAdapter) Platform() string { return amazonPlatform }

// DisplayName implements ChannelAdapter.
func (a *AmazonAdapter) DisplayName() string { return amazonDisplayName }

// Capabilities implements ChannelAdapter. Amazon ads are not supported yet.
func (a *AmazonAdapter) Capabilities() Capabilities {
	return Capabilities{
		ProductsRead:     true,
		ProductsWrite:    true,
		ProductsCreate:   true,
		OrdersRead:       true,
		OrdersDetail:     true,
		FulfillmentWrite: true,
		AdsRead:          false,
	}
}

// Readiness implements ChannelAdapter. Amazon connections use per-shop
// credentials entered in the connection wizard, so no server config is needed.
func (a *AmazonAdapter) Readiness(_ AuthConfig) (bool, string) { return true, "" }

// AuthMethods implements ChannelAdapter.
func (a *AmazonAdapter) AuthMethods() []AuthMethodDescriptor {
	return []AuthMethodDescriptor{{
		ID:    "credentials",
		Label: "Amazon SP-API credentials",
		Kind:  "credentials",
		Fields: []AuthField{
			{Key: "sellerId", Label: "Seller ID", Type: "text", Required: true, Placeholder: "A1EXAMPLE123"},
			{Key: "clientId", Label: "LWA Client ID", Type: "text", Required: true},
			{Key: "clientSecret", Label: "LWA Client Secret", Type: "password", Required: true, Secret: true},
			{Key: "refreshToken", Label: "LWA Refresh Token", Type: "password", Required: true, Secret: true},
			{Key: "roleArn", Label: "IAM Role ARN", Type: "text", Required: false, Placeholder: "arn:aws:iam::123456789012:role/sp-api"},
			{Key: "accessKeyId", Label: "AWS Access Key ID", Type: "text", Required: true},
			{Key: "secretAccessKey", Label: "AWS Secret Access Key", Type: "password", Required: true, Secret: true},
			{Key: "sessionToken", Label: "AWS Session Token", Type: "password", Required: false, Secret: true},
			{
				Key:      "region",
				Label:    "Region",
				Type:     "select",
				Required: false,
				Options: []AuthOption{
					{Value: "na", Label: "North America (na)"},
					{Value: "eu", Label: "Europe (eu)"},
					{Value: "fe", Label: "Far East (fe)"},
				},
			},
			{Key: "marketplaceId", Label: "Marketplace ID", Type: "text", Required: false, Placeholder: "ATVPDKIKX0DER"},
		},
		HelpText: "Enter Selling Partner API credentials. Access keys are used with STS AssumeRole when a role ARN is provided, or directly for SigV4 signing otherwise.",
	}}
}

// amazonCredentials is the normalized credential bundle used to construct an
// SP-API client.
type amazonCredentials struct {
	SellerID        string
	ClientID        string
	ClientSecret    string
	RefreshToken    string
	RoleARN         string
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
	Region          string
	MarketplaceID   string
}

func amazonCredentialsFromValues(values map[string]string) (amazonCredentials, error) {
	get := func(key string) string {
		return strings.TrimSpace(values[key])
	}
	creds := amazonCredentials{
		SellerID:        get("sellerId"),
		ClientID:        get("clientId"),
		ClientSecret:    get("clientSecret"),
		RefreshToken:    get("refreshToken"),
		RoleARN:         get("roleArn"),
		AccessKeyID:     get("accessKeyId"),
		SecretAccessKey: get("secretAccessKey"),
		SessionToken:    get("sessionToken"),
		MarketplaceID:   get("marketplaceId"),
	}
	required := []struct {
		key   string
		value string
	}{
		{"sellerId", creds.SellerID},
		{"clientId", creds.ClientID},
		{"clientSecret", creds.ClientSecret},
		{"refreshToken", creds.RefreshToken},
		{"accessKeyId", creds.AccessKeyID},
		{"secretAccessKey", creds.SecretAccessKey},
	}
	for _, field := range required {
		if field.value == "" {
			return amazonCredentials{}, apperr.New(
				apperr.CodeInvalidInput,
				"amazon credential field "+field.key+" is required",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"field": field.key}),
			)
		}
	}
	rawRegion := get("region")
	region := strings.ToLower(rawRegion)
	if region == "" {
		region = "na"
	}
	switch region {
	case "na", "eu", "fe":
	default:
		return amazonCredentials{}, apperr.New(
			apperr.CodeInvalidInput,
			"amazon region must be one of na, eu, fe",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"region": rawRegion}),
		)
	}
	creds.Region = region
	return creds, nil
}

func amazonCredentialsFromCredential(cred ConnectionCredential) (amazonCredentials, error) {
	values := copyAmazonStringMap(cred.Credentials)
	if strings.TrimSpace(values["sellerId"]) == "" {
		values["sellerId"] = cred.ShopID
	}
	if strings.TrimSpace(values["marketplaceId"]) == "" {
		values["marketplaceId"] = cred.Marketplace
	}
	if strings.TrimSpace(values["region"]) == "" {
		values["region"] = cred.Region
	}
	return amazonCredentialsFromValues(values)
}

func (a *AmazonAdapter) newClient(creds amazonCredentials) (*spapi.Client, error) {
	httpClient := a.httpClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	tokenURL := a.options.TokenURL
	if tokenURL != "" {
		tokenURL = normalizeAmazonTokenURL(tokenURL)
	}
	cfg := spapi.Config{
		ClientID:         creds.ClientID,
		ClientSecret:     creds.ClientSecret,
		RefreshToken:     creds.RefreshToken,
		RoleARN:          creds.RoleARN,
		AccessKeyID:      creds.AccessKeyID,
		SecretAccessKey:  creds.SecretAccessKey,
		SessionToken:     creds.SessionToken,
		Region:           spapi.Region(creds.Region),
		HTTPClient:       httpClient,
		TokenURL:         tokenURL,
		STSEndpoint:      a.options.STSEndpoint,
		EndpointOverride: a.options.EndpointOverride,
	}
	client, err := spapi.NewClient(cfg)
	if err != nil {
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"configure amazon client: "+err.Error(),
			apperr.WithRetryable(false),
		)
	}
	return client, nil
}

// normalizeAmazonTokenURL treats a bare base URL (for example an httptest
// server URL) as the LWA token endpoint by appending the standard path.
func normalizeAmazonTokenURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return trimmed
	}
	if parsed.Path == "" || parsed.Path == "/" {
		parsed.Path = "/auth/o2/token"
		return parsed.String()
	}
	return trimmed
}

// VerifyCredentials implements CredentialVerifier by listing the seller's
// marketplace participations and selecting the requested marketplace or the
// first participating marketplace.
func (a *AmazonAdapter) VerifyCredentials(ctx context.Context, _ string, values map[string]string) (ConnectionCredential, ShopIdentity, error) {
	creds, err := amazonCredentialsFromValues(values)
	if err != nil {
		return ConnectionCredential{}, ShopIdentity{}, err
	}
	participation, err := a.fetchAmazonMarketplaceParticipation(ctx, creds)
	if err != nil {
		return ConnectionCredential{}, ShopIdentity{}, err
	}
	marketplace := participation.Marketplace
	cred := ConnectionCredential{
		Platform:    amazonPlatform,
		ShopID:      creds.SellerID,
		ShopName:    marketplace.Name,
		Marketplace: marketplace.ID,
		Region:      creds.Region,
		Credentials: copyAmazonStringMap(values),
	}
	identity := ShopIdentity{
		ShopExternalID: creds.SellerID,
		ShopName:       marketplace.Name,
		Marketplace:    marketplace.ID,
		Region:         creds.Region,
		Currency:       marketplace.DefaultCurrencyCode,
	}
	return cred, identity, nil
}

// VerifyConnection implements the connect.StoredCredentialVerifier contract by
// re-fetching the seller's marketplace participations with stored credentials.
func (a *AmazonAdapter) VerifyConnection(ctx context.Context, cred ConnectionCredential) error {
	creds, err := amazonCredentialsFromCredential(cred)
	if err != nil {
		return err
	}
	_, err = a.fetchAmazonMarketplaceParticipation(ctx, creds)
	return err
}

func (a *AmazonAdapter) fetchAmazonMarketplaceParticipation(ctx context.Context, creds amazonCredentials) (sellers.MarketplaceParticipation, error) {
	client, err := a.newClient(creds)
	if err != nil {
		return sellers.MarketplaceParticipation{}, err
	}
	resp, err := client.Sellers.GetMarketplaceParticipationsWithResponse(ctx)
	if err != nil {
		return sellers.MarketplaceParticipation{}, wrapAmazonTransportError(err)
	}
	if resp == nil {
		return sellers.MarketplaceParticipation{}, amazonEmptyResponseError()
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return sellers.MarketplaceParticipation{}, err
	}
	payloadResp := resp.JSON200
	if payloadResp == nil {
		if strings.TrimSpace(string(resp.Body)) == "" {
			return sellers.MarketplaceParticipation{}, amazonEmptyResponseError()
		}
		var decoded sellers.GetMarketplaceParticipationsResponse
		if err := json.Unmarshal(resp.Body, &decoded); err != nil {
			return sellers.MarketplaceParticipation{}, amazonDecodeError("amazon marketplace participations", err)
		}
		payloadResp = &decoded
	}
	if payloadResp.Payload == nil || len(*payloadResp.Payload) == 0 {
		return sellers.MarketplaceParticipation{}, apperr.New(
			apperr.CodeInvalidInput,
			"amazon seller has no marketplace participations",
			apperr.WithRetryable(false),
		)
	}
	participations := *payloadResp.Payload
	requested := strings.TrimSpace(creds.MarketplaceID)
	if requested != "" {
		for _, participation := range participations {
			if strings.TrimSpace(participation.Marketplace.ID) != requested {
				continue
			}
			if !participation.Participation.IsParticipating {
				return sellers.MarketplaceParticipation{}, apperr.New(
					apperr.CodeInvalidInput,
					"amazon marketplace "+requested+" is not active for this seller",
					apperr.WithRetryable(false),
					apperr.WithContext(map[string]any{"marketplaceId": requested}),
				)
			}
			return participation, nil
		}
		return sellers.MarketplaceParticipation{}, apperr.New(
			apperr.CodeInvalidInput,
			"amazon marketplace "+requested+" is not available for this seller",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"marketplaceId": requested}),
		)
	}
	for _, participation := range participations {
		if participation.Participation.IsParticipating {
			return participation, nil
		}
	}
	return sellers.MarketplaceParticipation{}, apperr.New(
		apperr.CodeInvalidInput,
		"amazon seller has no participating marketplace",
		apperr.WithRetryable(false),
	)
}

func copyAmazonStringMap(values map[string]string) map[string]string {
	copied := make(map[string]string, len(values))
	for key, value := range values {
		copied[key] = value
	}
	return copied
}

func amazonEmptyResponseError() error {
	return apperr.New(apperr.CodeInternal, "amazon response is missing", apperr.WithRetryable(false))
}

func amazonDecodeError(resource string, err error) error {
	return apperr.New(apperr.CodeInternal, "decode "+resource+" response: "+err.Error())
}

func wrapAmazonTransportError(err error) error {
	if err == nil {
		return nil
	}
	var spErr *spapi.Error
	if errors.As(err, &spErr) {
		status := spErr.Status
		message := strings.TrimSpace(spErr.Message)
		if message == "" {
			message = "amazon request failed"
		}
		context := map[string]any{}
		if spErr.Code != "" {
			context["code"] = spErr.Code
		}
		if status != 0 {
			context["status"] = status
		}
		switch {
		case status == http.StatusUnauthorized:
			return apperr.New(apperr.CodeUnauthorized, message, apperr.WithRetryable(false), apperr.WithContext(context))
		case status == http.StatusForbidden:
			return apperr.New(CodeCapabilityUnavailable, message, apperr.WithRetryable(false), apperr.WithContext(context))
		case status == http.StatusTooManyRequests:
			return apperr.New(apperr.CodeRateLimited, message, apperr.WithRetryable(true), apperr.WithContext(context))
		case status >= http.StatusInternalServerError:
			return apperr.New(apperr.CodeInternal, message, apperr.WithRetryable(true), apperr.WithContext(context))
		default:
			var authErr *spapi.AuthError
			if errors.As(err, &authErr) || status == 0 {
				return apperr.New(apperr.CodeUnauthorized, message, apperr.WithRetryable(false), apperr.WithContext(context))
			}
			return apperr.New(apperr.CodeInvalidInput, message, apperr.WithRetryable(false), apperr.WithContext(context))
		}
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return apperr.New(
			apperr.CodeInternal,
			"amazon request failed: "+err.Error(),
			apperr.WithRetryable(true),
		)
	}
	return apperr.New(apperr.CodeInternal, "amazon request failed: "+err.Error())
}

func ensureAmazonResponse(resp *http.Response, body []byte) error {
	if resp == nil {
		return amazonEmptyResponseError()
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return amazonHTTPError(resp, body)
	}
	return nil
}

func amazonHTTPError(resp *http.Response, body []byte) error {
	detail := parseAmazonHTTPErrorDetail(body)
	message := fmt.Sprintf("amazon request failed with status %d", resp.StatusCode)
	if detail != "" {
		message += ": " + detail
	}
	context := map[string]any{"status": resp.StatusCode}
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return apperr.New(apperr.CodeUnauthorized, message, apperr.WithRetryable(false), apperr.WithContext(context))
	case resp.StatusCode == http.StatusForbidden:
		return apperr.New(CodeCapabilityUnavailable, message, apperr.WithRetryable(false), apperr.WithContext(context))
	case resp.StatusCode == http.StatusTooManyRequests:
		if retryAfter := parseEtsyRetryAfter(resp.Header.Get("Retry-After")); retryAfter > 0 {
			context["retryAfter"] = retryAfter
		}
		return apperr.New(apperr.CodeRateLimited, message, apperr.WithRetryable(true), apperr.WithContext(context))
	case resp.StatusCode >= http.StatusInternalServerError:
		return apperr.New(apperr.CodeInternal, message, apperr.WithRetryable(true), apperr.WithContext(context))
	default:
		return apperr.New(apperr.CodeInvalidInput, message, apperr.WithRetryable(false), apperr.WithContext(context))
	}
}

func parseAmazonHTTPErrorDetail(body []byte) string {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return ""
	}
	var payload struct {
		Errors []struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Details string `json:"details"`
		} `json:"errors"`
		Code             string `json:"code"`
		Message          string `json:"message"`
		Error            string `json:"error"`
		ErrorDescription string `json:"error_description"`
		Details          string `json:"details"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return trimmed
	}
	parts := make([]string, 0, len(payload.Errors)+1)
	for _, item := range payload.Errors {
		part := strings.TrimSpace(item.Message)
		if code := strings.TrimSpace(item.Code); code != "" {
			if part != "" {
				part = code + ": " + part
			} else {
				part = code
			}
		}
		if details := strings.TrimSpace(item.Details); details != "" {
			if part != "" {
				part += " (" + details + ")"
			} else {
				part = details
			}
		}
		if part != "" {
			parts = append(parts, part)
		}
	}
	if len(parts) > 0 {
		return strings.Join(parts, "; ")
	}
	if errValue := strings.TrimSpace(payload.Error); errValue != "" {
		if desc := strings.TrimSpace(payload.ErrorDescription); desc != "" {
			parts = append(parts, errValue+": "+desc)
		} else {
			parts = append(parts, errValue)
		}
	} else if desc := strings.TrimSpace(payload.ErrorDescription); desc != "" {
		parts = append(parts, desc)
	}
	if msg := strings.TrimSpace(payload.Message); msg != "" {
		parts = append(parts, msg)
	} else if msg := strings.TrimSpace(payload.Details); msg != "" {
		parts = append(parts, msg)
	} else if len(parts) == 0 {
		if code := strings.TrimSpace(payload.Code); code != "" {
			parts = append(parts, code)
		}
	}
	if len(parts) == 0 {
		return trimmed
	}
	return strings.Join(parts, ": ")
}

func amazonPageLimit(limit int) int {
	if limit <= 0 {
		return 20
	}
	if limit > 100 {
		return 100
	}
	return limit
}

func parseAmazonAmountMinor(amount string) (int64, error) {
	trimmed := strings.TrimSpace(amount)
	if trimmed == "" {
		return 0, apperr.New(apperr.CodeInvalidInput, "amazon amount is empty", apperr.WithRetryable(false))
	}
	value, err := decimal.NewFromString(trimmed)
	if err != nil {
		return 0, apperr.New(
			apperr.CodeInvalidInput,
			"invalid amazon amount: "+trimmed,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"amount": trimmed}),
		)
	}
	return value.Mul(decimal.NewFromInt(100)).Round(0).IntPart(), nil
}

func formatAmazonAmountMinor(minor int64) string {
	return decimal.NewFromInt(minor).Div(decimal.NewFromInt(100)).StringFixed(2)
}
