package integration

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func amazonCoreRequireAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %q, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("expected error code %q, got %q (%s)", code, appErr.Code, appErr.Message)
	}
	return appErr
}

func amazonCoreWriteJSON(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(body))
}

func amazonCoreValues() map[string]string {
	return map[string]string{
		"sellerId":        "SELLER-1",
		"clientId":        "test-client-id",
		"clientSecret":    "test-client-secret",
		"refreshToken":    "test-refresh-token",
		"accessKeyId":     "AKIATESTEXAMPLE",
		"secretAccessKey": "test-secret-access-key",
	}
}

func TestAmazonDescriptorAuthAndReadiness(t *testing.T) {
	t.Parallel()

	adapter := NewAmazonAdapter(nil, WithAmazonEndpoints("http://token.test", "http://sts.test", "http://api.test"))
	if adapter.Platform() != "amazon" {
		t.Fatalf("unexpected platform: %q", adapter.Platform())
	}
	if adapter.DisplayName() != "Amazon" {
		t.Fatalf("unexpected display name: %q", adapter.DisplayName())
	}
	wantCaps := Capabilities{
		ProductsRead:     true,
		ProductsWrite:    true,
		ProductsCreate:   true,
		OrdersRead:       true,
		OrdersDetail:     true,
		FulfillmentWrite: true,
		AdsRead:          false,
	}
	if got := adapter.Capabilities(); got != wantCaps {
		t.Fatalf("unexpected capabilities: got %+v want %+v", got, wantCaps)
	}
	if ready, reason := adapter.Readiness(AuthConfig{}); !ready || reason != "" {
		t.Fatalf("expected ready without reason, got ready=%v reason=%q", ready, reason)
	}
	if adapter.options.TokenURL != "http://token.test" || adapter.options.STSEndpoint != "http://sts.test" || adapter.options.EndpointOverride != "http://api.test" {
		t.Fatalf("unexpected endpoint options: %+v", adapter.options)
	}
	if adapter.now == nil {
		t.Fatal("expected now function")
	}
	if adapter.httpClient == nil || adapter.httpClient.Timeout != 30*time.Second {
		t.Fatalf("expected default http client with 30s timeout, got %+v", adapter.httpClient)
	}

	defaultAdapter := NewAmazonAdapter(nil)
	if defaultAdapter.options.TokenURL != spapi.DefaultTokenURL || defaultAdapter.options.STSEndpoint != spapi.DefaultSTSEndpoint || defaultAdapter.options.EndpointOverride != "" {
		t.Fatalf("unexpected default endpoint options: %+v", defaultAdapter.options)
	}

	methods := adapter.AuthMethods()
	if len(methods) != 1 {
		t.Fatalf("expected one auth method, got %+v", methods)
	}
	method := methods[0]
	if method.ID != "credentials" || method.Kind != "credentials" {
		t.Fatalf("unexpected auth method: %+v", method)
	}
	fields := map[string]AuthField{}
	for _, field := range method.Fields {
		fields[field.Key] = field
	}
	required := []string{"sellerId", "clientId", "clientSecret", "refreshToken", "accessKeyId", "secretAccessKey"}
	for _, key := range required {
		field, ok := fields[key]
		if !ok {
			t.Fatalf("missing auth field %q in %+v", key, method.Fields)
		}
		if !field.Required {
			t.Fatalf("expected auth field %q to be required", key)
		}
	}
	for _, key := range []string{"clientSecret", "refreshToken", "secretAccessKey"} {
		if !fields[key].Secret {
			t.Fatalf("expected auth field %q to be secret", key)
		}
	}
	if field := fields["sessionToken"]; !field.Secret || field.Required {
		t.Fatalf("unexpected sessionToken field: %+v", field)
	}
	if field := fields["roleArn"]; field.Required {
		t.Fatalf("expected roleArn to be optional: %+v", field)
	}
	region := fields["region"]
	if region.Type != "select" || len(region.Options) != 3 {
		t.Fatalf("unexpected region field: %+v", region)
	}
	regionValues := map[string]bool{}
	for _, option := range region.Options {
		regionValues[option.Value] = true
	}
	for _, want := range []string{"na", "eu", "fe"} {
		if !regionValues[want] {
			t.Fatalf("expected region option %q in %+v", want, region.Options)
		}
	}
	if _, ok := fields["marketplaceId"]; !ok {
		t.Fatalf("missing marketplaceId field in %+v", method.Fields)
	}
}

func TestAmazonVerifyCredentials(t *testing.T) {
	t.Parallel()

	const participationsJSON = `{"payload":[
		{"marketplace":{"id":"ATVPDKIKX0DER","name":"Amazon.com","countryCode":"US","defaultCurrencyCode":"USD","defaultLanguageCode":"en_US","domainName":"amazon.com"},"participation":{"isParticipating":true,"hasSuspendedListings":false},"storeName":"Seller Store"},
		{"marketplace":{"id":"A13V1IB3VIYZZH","name":"Amazon.de","countryCode":"DE","defaultCurrencyCode":"EUR","defaultLanguageCode":"de_DE","domainName":"amazon.de"},"participation":{"isParticipating":true,"hasSuspendedListings":false},"storeName":"Seller Store DE"}
	]}`

	var mu sync.Mutex
	tokenRequests := 0
	sellerRequests := 0
	accessTokenHeader := ""
	authorizationHeader := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/auth/o2/token":
			_ = r.ParseForm()
			if got := r.Form.Get("client_id"); got != "test-client-id" {
				t.Errorf("unexpected client_id: %q", got)
			}
			if got := r.Form.Get("client_secret"); got != "test-client-secret" {
				t.Errorf("unexpected client_secret: %q", got)
			}
			if got := r.Form.Get("refresh_token"); got != "test-refresh-token" {
				t.Errorf("unexpected refresh_token: %q", got)
			}
			if got := r.Form.Get("grant_type"); got != "refresh_token" {
				t.Errorf("unexpected grant_type: %q", got)
			}
			mu.Lock()
			tokenRequests++
			mu.Unlock()
			amazonCoreWriteJSON(w, `{"access_token":"amz-token","expires_in":3600,"token_type":"bearer"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/sellers/v1/marketplaceParticipations":
			mu.Lock()
			sellerRequests++
			accessTokenHeader = r.Header.Get("x-amz-access-token")
			authorizationHeader = r.Header.Get("Authorization")
			mu.Unlock()
			amazonCoreWriteJSON(w, participationsJSON)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	cred, identity, err := adapter.VerifyCredentials(t.Context(), "credentials", amazonCoreValues())
	if err != nil {
		t.Fatalf("VerifyCredentials: %v", err)
	}
	if cred.Platform != "amazon" || cred.ShopID != "SELLER-1" || cred.ShopName != "Amazon.com" || cred.Marketplace != "ATVPDKIKX0DER" || cred.Region != "na" {
		t.Fatalf("unexpected connection credential: %+v", cred)
	}
	if cred.Credentials["clientSecret"] != "test-client-secret" || cred.Credentials["refreshToken"] != "test-refresh-token" {
		t.Fatalf("expected credential values copied, got %+v", cred.Credentials)
	}
	if identity.ShopExternalID != "SELLER-1" || identity.ShopName != "Amazon.com" || identity.Marketplace != "ATVPDKIKX0DER" || identity.Region != "na" || identity.Currency != "USD" {
		t.Fatalf("unexpected shop identity: %+v", identity)
	}

	values := amazonCoreValues()
	values["marketplaceId"] = "A13V1IB3VIYZZH"
	values["region"] = "eu"
	cred, identity, err = adapter.VerifyCredentials(t.Context(), "credentials", values)
	if err != nil {
		t.Fatalf("VerifyCredentials specified marketplace: %v", err)
	}
	if cred.Marketplace != "A13V1IB3VIYZZH" || cred.ShopName != "Amazon.de" || cred.Region != "eu" {
		t.Fatalf("unexpected selected connection credential: %+v", cred)
	}
	if identity.ShopName != "Amazon.de" || identity.Marketplace != "A13V1IB3VIYZZH" || identity.Region != "eu" || identity.Currency != "EUR" {
		t.Fatalf("unexpected selected identity: %+v", identity)
	}

	mu.Lock()
	defer mu.Unlock()
	if tokenRequests != 2 {
		t.Fatalf("expected 2 token requests, got %d", tokenRequests)
	}
	if sellerRequests != 2 {
		t.Fatalf("expected 2 seller participation requests, got %d", sellerRequests)
	}
	if accessTokenHeader != "amz-token" {
		t.Fatalf("expected x-amz-access-token header, got %q", accessTokenHeader)
	}
	if !strings.HasPrefix(authorizationHeader, "AWS4-") || !strings.Contains(authorizationHeader, "Credential=") {
		t.Fatalf("expected SigV4 Authorization header, got %q", authorizationHeader)
	}
}

func TestAmazonVerifyCredentialsValidationAndAuthErrors(t *testing.T) {
	t.Parallel()

	adapter := NewAmazonAdapter(nil)
	for _, field := range []string{"sellerId", "clientId", "clientSecret", "refreshToken", "accessKeyId", "secretAccessKey"} {
		values := amazonCoreValues()
		values[field] = "   "
		_, _, err := adapter.VerifyCredentials(t.Context(), "credentials", values)
		amazonCoreRequireAppErr(t, err, apperr.CodeInvalidInput)
	}
	values := amazonCoreValues()
	values["region"] = "us"
	_, _, err := adapter.VerifyCredentials(t.Context(), "credentials", values)
	amazonCoreRequireAppErr(t, err, apperr.CodeInvalidInput)

	var calls int
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls++
		mu.Unlock()
		if r.Method == http.MethodPost && r.URL.Path == "/auth/o2/token" {
			w.WriteHeader(http.StatusUnauthorized)
			amazonCoreWriteJSON(w, `{"error":"invalid_grant","error_description":"bad refresh token"}`)
			return
		}
		t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	authAdapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	_, _, err = authAdapter.VerifyCredentials(t.Context(), "credentials", amazonCoreValues())
	appErr := amazonCoreRequireAppErr(t, err, apperr.CodeUnauthorized)
	if !strings.Contains(appErr.Message, "bad refresh token") {
		t.Fatalf("expected LWA error detail in message, got %q", appErr.Message)
	}
	if appErr.Retryable {
		t.Fatal("expected unauthorized error to be non-retryable")
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Fatalf("expected 1 LWA token request, got %d", calls)
	}
}

func TestAmazonVerifyConnection(t *testing.T) {
	t.Parallel()

	const participationsJSON = `{"payload":[{"marketplace":{"id":"ATVPDKIKX0DER","name":"Amazon.com","countryCode":"US","defaultCurrencyCode":"USD","defaultLanguageCode":"en_US","domainName":"amazon.com"},"participation":{"isParticipating":true,"hasSuspendedListings":false}}]}`

	var mu sync.Mutex
	sellerRequests := 0
	apiStatus := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/auth/o2/token":
			amazonCoreWriteJSON(w, `{"access_token":"amz-token","expires_in":3600,"token_type":"bearer"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/sellers/v1/marketplaceParticipations":
			mu.Lock()
			sellerRequests++
			status := apiStatus
			mu.Unlock()
			if status != http.StatusOK {
				w.WriteHeader(status)
				amazonCoreWriteJSON(w, `{"errors":[{"code":"Unauthorized","message":"invalid seller"}]}`)
				return
			}
			amazonCoreWriteJSON(w, participationsJSON)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	// Leave sellerId/marketplaceId out of Credentials to verify fallback to
	// ShopID/Marketplace on the stored connection credential.
	values := amazonCoreValues()
	delete(values, "sellerId")
	cred := ConnectionCredential{
		Platform:    "amazon",
		ShopID:      "SELLER-1",
		Marketplace: "ATVPDKIKX0DER",
		Credentials: values,
	}
	if err := adapter.VerifyConnection(t.Context(), cred); err != nil {
		t.Fatalf("VerifyConnection: %v", err)
	}

	mu.Lock()
	if sellerRequests != 1 {
		t.Fatalf("expected 1 seller participation request, got %d", sellerRequests)
	}
	apiStatus = http.StatusUnauthorized
	mu.Unlock()
	err := adapter.VerifyConnection(t.Context(), cred)
	amazonCoreRequireAppErr(t, err, apperr.CodeUnauthorized)

	invalidValues := amazonCoreValues()
	delete(invalidValues, "accessKeyId")
	cred.Credentials = invalidValues
	err = adapter.VerifyConnection(t.Context(), cred)
	amazonCoreRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestAmazonHelpersAndHTTPErrorMapping(t *testing.T) {
	t.Parallel()

	limitCases := []struct {
		in   int
		want int
	}{
		{0, 20}, {-1, 20}, {1, 1}, {20, 20}, {100, 100}, {101, 100},
	}
	for _, tc := range limitCases {
		if got := amazonPageLimit(tc.in); got != tc.want {
			t.Fatalf("amazonPageLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
	for _, tc := range []struct {
		amount string
		want   int64
	}{
		{"19.99", 1999}, {"0.01", 1}, {"25.5", 2550}, {"0", 0},
	} {
		got, err := parseAmazonAmountMinor(tc.amount)
		if err != nil {
			t.Fatalf("parseAmazonAmountMinor(%q): %v", tc.amount, err)
		}
		if got != tc.want {
			t.Fatalf("parseAmazonAmountMinor(%q) = %d, want %d", tc.amount, got, tc.want)
		}
	}
	if _, err := parseAmazonAmountMinor("not-a-price"); err == nil {
		t.Fatal("expected invalid amount error")
	} else {
		amazonCoreRequireAppErr(t, err, apperr.CodeInvalidInput)
	}
	for _, tc := range []struct {
		minor int64
		want  string
	}{
		{2550, "25.50"}, {1, "0.01"}, {0, "0.00"}, {-105, "-1.05"},
	} {
		if got := formatAmazonAmountMinor(tc.minor); got != tc.want {
			t.Fatalf("formatAmazonAmountMinor(%d) = %q, want %q", tc.minor, got, tc.want)
		}
	}

	if err := ensureAmazonResponse(nil, nil); err == nil {
		t.Fatal("expected missing response error")
	} else {
		amazonCoreRequireAppErr(t, err, apperr.CodeInternal)
	}
	if err := ensureAmazonResponse(&http.Response{StatusCode: http.StatusOK}, nil); err != nil {
		t.Fatalf("unexpected 200 error: %v", err)
	}

	cases := []struct {
		name          string
		status        int
		retryAfter    string
		body          string
		wantCode      string
		wantRetryable bool
		wantDetail    string
	}{
		{
			name:       "unauthorized",
			status:     http.StatusUnauthorized,
			body:       `{"error":"invalid_token","error_description":"token expired"}`,
			wantCode:   apperr.CodeUnauthorized,
			wantDetail: "token expired",
		},
		{
			name:       "forbidden maps capability unavailable",
			status:     http.StatusForbidden,
			body:       `{"errors":[{"code":"MissingScope","message":"scope missing"}]}`,
			wantCode:   CodeCapabilityUnavailable,
			wantDetail: "scope missing",
		},
		{
			name:          "rate limited",
			status:        http.StatusTooManyRequests,
			retryAfter:    "12",
			body:          `{"message":"slow down"}`,
			wantCode:      apperr.CodeRateLimited,
			wantRetryable: true,
			wantDetail:    "slow down",
		},
		{
			name:          "server error",
			status:        http.StatusInternalServerError,
			body:          `{"message":"oops"}`,
			wantCode:      apperr.CodeInternal,
			wantRetryable: true,
			wantDetail:    "oops",
		},
		{
			name:       "validation error",
			status:     http.StatusUnprocessableEntity,
			body:       `{"errors":[{"code":"InvalidInput","message":"bad sku"}]}`,
			wantCode:   apperr.CodeInvalidInput,
			wantDetail: "bad sku",
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			resp := &http.Response{StatusCode: tc.status, Header: http.Header{}}
			if tc.retryAfter != "" {
				resp.Header.Set("Retry-After", tc.retryAfter)
			}
			err := ensureAmazonResponse(resp, []byte(tc.body))
			appErr := amazonCoreRequireAppErr(t, err, tc.wantCode)
			if appErr.Retryable != tc.wantRetryable {
				t.Fatalf("retryable = %v, want %v", appErr.Retryable, tc.wantRetryable)
			}
			if tc.wantDetail != "" && !strings.Contains(appErr.Message, tc.wantDetail) {
				t.Fatalf("expected message to contain %q, got %q", tc.wantDetail, appErr.Message)
			}
			if tc.status == http.StatusTooManyRequests {
				wantRetryAfter, _ := time.ParseDuration(tc.retryAfter + "s")
				if appErr.Context["retryAfter"] != wantRetryAfter {
					t.Fatalf("expected retryAfter %v, got %#v", wantRetryAfter, appErr.Context)
				}
			}
		})
	}
}
