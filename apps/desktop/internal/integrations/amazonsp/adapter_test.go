package amazonsp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
)

func testCredentials() map[string]string {
	return map[string]string{
		"clientId":        "client-1",
		"clientSecret":    "client-secret",
		"refreshToken":    "refresh-token",
		"accessKeyId":     "AKIATEST",
		"secretAccessKey": "aws-secret",
		"region":          "na",
	}
}

func TestTestConnectionAndSignedRequest(t *testing.T) {
	var gotPath, gotAuth, gotToken string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotToken = r.Header.Get("x-amz-access-token")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"payload":[{"marketplace":{"id":"ATVPDKIKX0DER","name":"Amazon.com"}}]}`))
	}))
	defer server.Close()
	tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.PostForm.Get("grant_type") != "refresh_token" || r.PostForm.Get("refresh_token") != "refresh-token" {
			t.Errorf("unexpected LWA form: %v", r.PostForm)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"lwa-token","expires_in":3600,"token_type":"bearer"}`))
	}))
	defer tokenServer.Close()

	adapter := NewAdapterWithOptions(server.Client(), Options{
		EndpointOverride: server.URL,
		TokenURL:         tokenServer.URL,
	})
	if _, err := adapter.TestConnection(context.Background(), integrations.TestConnectionRequest{Credentials: testCredentials()}); err != nil {
		t.Fatalf("TestConnection: %v", err)
	}
	if gotPath != "/sellers/v1/marketplaceParticipations" {
		t.Fatalf("path = %q", gotPath)
	}
	if !strings.HasPrefix(gotAuth, "AWS4-") {
		t.Fatalf("missing SigV4 Authorization header: %q", gotAuth)
	}
	if gotToken != "lwa-token" {
		t.Fatalf("x-amz-access-token = %q", gotToken)
	}
}

func TestInvokeOrdersOperation(t *testing.T) {
	var gotPath, gotQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"payload":{"Orders":[{"AmazonOrderId":"111-2222222-3333333"}]}}`))
	}))
	defer server.Close()
	tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"lwa-token","expires_in":3600,"token_type":"bearer"}`))
	}))
	defer tokenServer.Close()

	adapter := NewAdapterWithOptions(server.Client(), Options{
		EndpointOverride: server.URL,
		TokenURL:         tokenServer.URL,
	})
	resp, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{
		Operation: "run", Target: "orders.getOrders", Credentials: testCredentials(),
		Input: map[string]any{"marketplaceIds": []string{"ATVPDKIKX0DER"}},
	})
	if err != nil {
		t.Fatalf("Invoke: %v", err)
	}
	if gotPath != "/orders/v0/orders" || !strings.Contains(gotQuery, "MarketplaceIds=ATVPDKIKX0DER") {
		t.Fatalf("request = %s?%s", gotPath, gotQuery)
	}
	var payload map[string]any
	if err := json.Unmarshal(resp.Payload, &payload); err != nil || payload["payload"] == nil {
		t.Fatalf("payload = %s err=%v", resp.Payload, err)
	}
}

func TestInvokeSchemaAndValidation(t *testing.T) {
	adapter := NewAdapter(nil)
	resp, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{Operation: "schema", Target: "orders.getOrder"})
	if err != nil || !json.Valid(resp.Payload) {
		t.Fatalf("schema = %+v err=%v", resp, err)
	}
	if _, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{Operation: "run", Target: "orders.getOrder", Credentials: testCredentials()}); err == nil || !strings.Contains(err.Error(), integrations.CodeInvalidInput) {
		t.Fatalf("missing orderId err = %v", err)
	}
	if _, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{Operation: "write", Target: "orders.getOrder"}); err == nil || !strings.Contains(err.Error(), integrations.CodeInvalidInput) {
		t.Fatalf("unsupported operation err = %v", err)
	}
	if _, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{Operation: "run", Target: "orders.getOrder", Credentials: map[string]string{"clientId": "only"}}); err == nil || !strings.Contains(err.Error(), integrations.CodeCredentialMissing) {
		t.Fatalf("incomplete credentials err = %v", err)
	}
}

func TestErrorMapping(t *testing.T) {
	cases := []struct {
		status int
		header map[string]string
		body   string
		code   string
	}{
		{403, nil, `{"errors":[{"code":"Unauthorized","message":"secret details"}]}`, integrations.CodeAuthFailed},
		{400, nil, `{"errors":[{"code":"InvalidInput"}]}`, integrations.CodeInvalidInput},
		{429, map[string]string{"Retry-After": "9"}, `{"errors":[]}`, integrations.CodeRateLimited},
		{500, nil, `{"errors":[]}`, integrations.CodeUpstreamError},
	}
	for _, tc := range cases {
		apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			for k, v := range tc.header {
				w.Header().Set(k, v)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(tc.body))
		}))
		tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"lwa-token","expires_in":3600,"token_type":"bearer"}`))
		}))
		adapter := NewAdapterWithOptions(apiServer.Client(), Options{EndpointOverride: apiServer.URL, TokenURL: tokenServer.URL})
		_, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{
			Operation: "run", Target: "sellers.getAccount", Credentials: testCredentials(),
		})
		apiServer.Close()
		tokenServer.Close()
		if err == nil || !strings.Contains(err.Error(), tc.code) {
			t.Fatalf("status %d err=%v want code %s", tc.status, err, tc.code)
		}
		if strings.Contains(err.Error(), "secret details") {
			t.Fatalf("upstream body leaked: %v", err)
		}
	}
}
