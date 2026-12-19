package anyapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
)

func TestTestConnectionSuccessAndAuthHeader(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/balance" || r.Header.Get("Authorization") != "Bearer aa_live_secret" {
			t.Errorf("unexpected request path=%q auth=%q", r.URL.Path, r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance":10}`))
	}))
	defer server.Close()
	adapter := NewAdapter(server.Client(), server.URL)
	if _, err := adapter.TestConnection(context.Background(), integrations.TestConnectionRequest{Credential: "aa_live_secret"}); err != nil {
		t.Fatalf("test connection: %v", err)
	}
}

func TestAdapterErrorMapping(t *testing.T) {
	cases := []struct {
		status int
		header map[string]string
		body   string
		code   string
	}{
		{401, nil, `{"code":"unauthorized"}`, integrations.CodeAuthFailed},
		{403, nil, `{"code":"forbidden"}`, integrations.CodeAuthFailed},
		{402, nil, `{"code":"trial_cap_reached"}`, integrations.CodePaymentRequired},
		{429, map[string]string{"Retry-After": "23"}, `{"code":"rate_limited"}`, integrations.CodeRateLimited},
		{500, nil, `{"error":"boom"}`, integrations.CodeUpstreamError},
		{200, nil, `not-json`, integrations.CodeUpstreamError},
	}
	for _, tc := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			for k, v := range tc.header {
				w.Header().Set(k, v)
			}
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(tc.body))
		}))
		adapter := NewAdapter(server.Client(), server.URL)
		_, err := adapter.TestConnection(context.Background(), integrations.TestConnectionRequest{Credential: "aa_live_secret"})
		server.Close()
		var appErr *apperr.Error
		if err == nil || !strings.Contains(err.Error(), tc.code) || strings.Contains(err.Error(), "aa_live_secret") {
			t.Fatalf("status %d err=%v want code %s", tc.status, err, tc.code)
		}
		if !errors.As(err, &appErr) || appErr.Code != tc.code {
			t.Fatalf("status %d err=%v is not apperr code %s", tc.status, err, tc.code)
		}
		if tc.status == http.StatusTooManyRequests && !appErr.Retryable {
			t.Fatalf("429 should be retryable: %+v", appErr)
		}
		if strings.Contains(err.Error(), tc.body) && tc.status >= 400 {
			t.Fatalf("raw upstream body leaked: %v", err)
		}
	}
}

func TestInvokeRunNormalizesEnvelope(t *testing.T) {
	fixed := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/run/tiktok.profile" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["handle"] != "cristiano" {
			t.Errorf("body = %v err=%v", body, err)
		}
		_, _ = w.Write([]byte(`{"output":{"found":true,"data":{"handle":"cristiano"}},"provider":"AnyAPI","costUsd":0.002,"items":1}`))
	}))
	defer server.Close()
	adapter := NewAdapter(server.Client(), server.URL)
	adapter.now = func() time.Time { return fixed }
	resp, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{
		Credential: "aa_live_secret", Operation: "run", Target: "tiktok.profile",
		Input: map[string]any{"handle": "cristiano"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.CostUSD != 0.002 || !resp.FetchedAt.Equal(fixed) {
		t.Fatalf("response = %+v", resp)
	}
	var envelope map[string]any
	if err := json.Unmarshal(resp.Payload, &envelope); err != nil || envelope["output"] == nil || envelope["costUsd"] != 0.002 {
		t.Fatalf("payload = %s err=%v", resp.Payload, err)
	}
}

func TestInvokeSchemaAndUnsupportedOperation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/apis/tiktok.profile" {
			t.Errorf("path = %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{
			"id":"tiktok.profile","slug":"tiktok.profile","name":"TikTok Profile","category":"social",
			"description":"Profile lookup.","method":"POST","path":"/v1/run/tiktok.profile",
			"execution":{"mode":"sync"},"provider":"AnyAPI",
			"pricing":{"from":{"model":"flat","unit":"request","maxUsd":0.01,"maxPer1kUsd":10},"failoverMaxUsd":0.02,"failoverMaxPer1kUsd":20},
			"lanes":[{"pricing":{"model":"flat","unit":"request","maxUsd":0.01,"maxPer1kUsd":10},"source":{"id":"src","name":"Source","kind":"brand","artworkKey":"src"},"health":{"window":"30d","uptimePct":99.5,"latencyP50Ms":1200,"uptimeSample":10,"latencySample":20,"requests":30,"servedRequests":29}}],
			"heavy":false,"tryEligible":true,"tryMaxItems":3,"failover":true,"excludesCallerDelay":false,
			"inputSchema":{"type":"object"},"outputSchema":{"type":"object"},
			"latency":{"window":"30d","p50Ms":1100,"p95Ms":2200,"p99Ms":3000,"sample":50,"basis":"service_time_excludes_caller_requested_delay"}
		}`))
	}))
	defer server.Close()
	adapter := NewAdapter(server.Client(), server.URL)
	resp, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{
		Credential: "k", Operation: "schema", Target: "tiktok.profile",
	})
	if err != nil || !json.Valid(resp.Payload) || resp.CostUSD != 0 {
		t.Fatalf("schema = %+v err=%v", resp, err)
	}
	if _, err := adapter.Invoke(context.Background(), integrations.ProviderCallRequest{
		Credential: "k", Operation: "write", Target: "x",
	}); err == nil || !strings.Contains(err.Error(), integrations.CodeInvalidInput) {
		t.Fatalf("unsupported operation err = %v", err)
	}
}
