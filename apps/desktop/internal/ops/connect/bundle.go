package connect

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

type credentialBundle struct {
	Kind         string            `json:"kind,omitempty"`
	AccessToken  string            `json:"accessToken,omitempty"`
	RefreshToken string            `json:"refreshToken,omitempty"`
	TokenType    string            `json:"tokenType,omitempty"`
	ExpiresAt    int64             `json:"expiresAt,omitempty"`
	Scope        string            `json:"scope,omitempty"`
	APIKey       string            `json:"apiKey,omitempty"`
	BaseURL      string            `json:"baseUrl,omitempty"`
	Region       string            `json:"region,omitempty"`
	Credentials  map[string]string `json:"credentials,omitempty"`
}

var (
	baseURLValueKeys = []string{"baseurl", "base_url", "url", "shopurl", "shop_url", "storeurl", "store_url", "apiurl", "api_url", "siteurl", "site_url", "domain"}
	apiKeyValueKeys  = []string{"apikey", "api_key", "key", "consumerkey", "consumer_key", "accesskey", "access_key"}
	accessTokenKeys  = []string{"accesstoken", "access_token", "admintoken", "adminaccesstoken", "admin_access_token", "token"}
	regionValueKeys  = []string{"region", "country", "countrycode", "country_code"}
)

func lookupCredentialValue(values map[string]string, keys ...string) string {
	for key, value := range values {
		normalizedKey := strings.ToLower(strings.TrimSpace(key))
		for _, candidate := range keys {
			if normalizedKey == candidate {
				if trimmed := strings.TrimSpace(value); trimmed != "" {
					return trimmed
				}
			}
		}
	}
	return ""
}

func copyCredentialValues(values map[string]string) map[string]string {
	if len(values) == 0 {
		return nil
	}
	out := make(map[string]string, len(values))
	for key, value := range values {
		trimmedKey := strings.TrimSpace(key)
		if trimmedKey == "" {
			continue
		}
		trimmedValue := strings.TrimSpace(value)
		if trimmedValue == "" {
			continue
		}
		out[trimmedKey] = trimmedValue
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func buildCredentialsBundle(cred integration.ConnectionCredential, values map[string]string) credentialBundle {
	storedValues := copyCredentialValues(values)
	bundle := credentialBundle{
		Kind:         "credentials",
		AccessToken:  strings.TrimSpace(cred.AccessToken),
		RefreshToken: strings.TrimSpace(cred.RefreshToken),
		ExpiresAt:    cred.ExpiresAt,
		APIKey:       strings.TrimSpace(cred.APIKey),
		BaseURL:      strings.TrimSpace(cred.BaseURL),
		Region:       strings.TrimSpace(cred.Region),
		Credentials:  storedValues,
	}
	if bundle.BaseURL == "" {
		bundle.BaseURL = lookupCredentialValue(storedValues, baseURLValueKeys...)
	}
	if bundle.APIKey == "" {
		bundle.APIKey = lookupCredentialValue(storedValues, apiKeyValueKeys...)
	}
	if bundle.AccessToken == "" {
		bundle.AccessToken = lookupCredentialValue(storedValues, accessTokenKeys...)
	}
	if bundle.Region == "" {
		bundle.Region = lookupCredentialValue(storedValues, regionValueKeys...)
	}
	return bundle
}

func credentialFromBundle(conn store.Connection, bundle credentialBundle, appAPIKey string) integration.ConnectionCredential {
	cred := integration.ConnectionCredential{
		Platform:     strings.TrimSpace(conn.Platform),
		ShopID:       conn.ShopExternalID,
		ShopName:     conn.ShopName,
		Marketplace:  conn.Marketplace,
		Region:       strings.TrimSpace(bundle.Region),
		BaseURL:      strings.TrimSpace(bundle.BaseURL),
		AccessToken:  bundle.AccessToken,
		RefreshToken: bundle.RefreshToken,
		ExpiresAt:    bundle.ExpiresAt,
	}
	if len(bundle.Credentials) > 0 {
		cred.Credentials = copyCredentialValues(bundle.Credentials)
	}
	if bundle.Kind != "oauth" {
		values := bundle.Credentials
		if cred.BaseURL == "" {
			cred.BaseURL = lookupCredentialValue(values, baseURLValueKeys...)
		}
		if cred.Region == "" {
			cred.Region = lookupCredentialValue(values, regionValueKeys...)
		}
		if cred.AccessToken == "" {
			cred.AccessToken = lookupCredentialValue(values, accessTokenKeys...)
		}
	}
	userKey := strings.TrimSpace(bundle.APIKey)
	if userKey == "" && bundle.Kind != "oauth" {
		userKey = lookupCredentialValue(bundle.Credentials, apiKeyValueKeys...)
	}
	if bundle.Kind == "credentials" && userKey != "" {
		cred.APIKey = userKey
	} else if strings.TrimSpace(appAPIKey) != "" {
		cred.APIKey = strings.TrimSpace(appAPIKey)
	} else {
		cred.APIKey = userKey
	}
	return cred
}

func bundleCanRefresh(bundle credentialBundle) bool {
	if bundle.Kind == "oauth" {
		return true
	}
	return bundle.Kind == "" && strings.TrimSpace(bundle.RefreshToken) != ""
}

// Credential loads the encrypted credential bundle for a connection, injects
// application-level API keys, and refreshes expiring OAuth access tokens with
// per-connection single-flight semantics.
func (m *Manager) Credential(ctx context.Context, conn store.Connection) (integration.ConnectionCredential, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	if conn.TokenSecretRef == nil || strings.TrimSpace(*conn.TokenSecretRef) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"connection has no stored credentials",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	ref := strings.TrimSpace(*conn.TokenSecretRef)
	if m.cfg.Secrets == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "secure credential storage is not configured")
	}
	raw, err := m.cfg.Secrets.Get(ctx, ref)
	if err != nil {
		return integration.ConnectionCredential{}, wrapAppError(err)
	}
	if strings.TrimSpace(raw) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"stored connection credentials are missing",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	var bundle credentialBundle
	if err := json.Unmarshal([]byte(raw), &bundle); err != nil {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeInternal,
			"stored connection credentials are invalid",
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	appKey := m.APIKey(conn.Platform)
	cred := credentialFromBundle(conn, bundle, appKey)
	needsRefresh := bundleCanRefresh(bundle) &&
		cred.ExpiresAt > 0 &&
		m.nowUTC().Unix()+60 >= cred.ExpiresAt &&
		strings.TrimSpace(cred.RefreshToken) != ""
	if !needsRefresh {
		return cred, nil
	}
	adapter, ok := m.Adapter(conn.Platform)
	if !ok {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported platform: "+strings.TrimSpace(conn.Platform),
		)
	}
	oauthAdapter, ok := adapter.(integration.OAuthFlowAdapter)
	if !ok {
		return cred, nil
	}
	flightKey := strings.TrimSpace(conn.ID)
	if flightKey == "" {
		flightKey = ref
	}
	m.refreshMu.Lock()
	if m.refreshFlights == nil {
		m.refreshFlights = map[string]*refreshFlight{}
	}
	if existing, ok := m.refreshFlights[flightKey]; ok {
		m.refreshMu.Unlock()
		select {
		case <-existing.done:
			if existing.err != nil {
				return integration.ConnectionCredential{}, existing.err
			}
			return existing.cred, nil
		case <-ctx.Done():
			return integration.ConnectionCredential{}, ctx.Err()
		}
	}
	flight := &refreshFlight{done: make(chan struct{})}
	m.refreshFlights[flightKey] = flight
	m.refreshMu.Unlock()

	refreshed, refreshErr := m.refreshCredentialOnce(ctx, conn, ref, oauthAdapter, appKey)
	flight.cred = refreshed
	flight.err = refreshErr
	m.refreshMu.Lock()
	if m.refreshFlights[flightKey] == flight {
		delete(m.refreshFlights, flightKey)
	}
	m.refreshMu.Unlock()
	close(flight.done)
	return refreshed, refreshErr
}

func (m *Manager) refreshCredentialOnce(ctx context.Context, conn store.Connection, ref string, oauthAdapter integration.OAuthFlowAdapter, appKey string) (integration.ConnectionCredential, error) {
	// Re-read inside the single-flight so concurrent callers observe the token
	// refreshed by the first caller, including when that refresh just completed.
	latestRaw, getErr := m.cfg.Secrets.Get(ctx, ref)
	if getErr != nil {
		return integration.ConnectionCredential{}, wrapAppError(getErr)
	}
	if strings.TrimSpace(latestRaw) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"stored connection credentials are missing",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	var latest credentialBundle
	if err := json.Unmarshal([]byte(latestRaw), &latest); err != nil {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeInternal,
			"stored connection credentials are invalid",
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	latestCred := credentialFromBundle(conn, latest, appKey)
	latestNeedsRefresh := bundleCanRefresh(latest) &&
		latestCred.ExpiresAt > 0 &&
		m.nowUTC().Unix()+60 >= latestCred.ExpiresAt &&
		strings.TrimSpace(latestCred.RefreshToken) != ""
	if !latestNeedsRefresh {
		return latestCred, nil
	}

	token, err := oauthAdapter.RefreshOAuthToken(ctx, appKey, latestCred.RefreshToken)
	if err != nil {
		msg := redactMessage(userMessage(err), latestCred.RefreshToken, latestCred.AccessToken, appKey)
		if strings.TrimSpace(msg) == "" {
			msg = "oauth token refresh failed"
		}
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"oauth token refresh failed; reauthorization required: "+msg,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": conn.Platform, "connectionId": conn.ID}),
		)
	}
	if strings.TrimSpace(token.AccessToken) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"oauth token refresh returned an empty access token; reauthorization required",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": conn.Platform, "connectionId": conn.ID}),
		)
	}
	newBundle := latest
	newBundle.Kind = "oauth"
	newBundle.APIKey = ""
	newBundle.Credentials = nil
	newBundle.BaseURL = ""
	newBundle.Region = ""
	newBundle.AccessToken = token.AccessToken
	if strings.TrimSpace(token.RefreshToken) != "" {
		newBundle.RefreshToken = token.RefreshToken
	}
	if strings.TrimSpace(token.TokenType) != "" {
		newBundle.TokenType = token.TokenType
	}
	if strings.TrimSpace(token.Scope) != "" {
		newBundle.Scope = token.Scope
	}
	if token.ExpiresIn > 0 {
		newBundle.ExpiresAt = m.nowUTC().Add(time.Duration(token.ExpiresIn) * time.Second).Unix()
	} else {
		newBundle.ExpiresAt = 0
	}
	encoded, err := marshalBundle(newBundle)
	if err != nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "failed to encode refreshed credentials")
	}
	if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "failed to store refreshed credentials")
	}
	if err := m.syncRefreshedCapabilities(ctx, conn, oauthAdapter, newBundle); err != nil {
		return integration.ConnectionCredential{}, err
	}
	return credentialFromBundle(conn, newBundle, appKey), nil
}
