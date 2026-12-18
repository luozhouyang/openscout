package services

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type fakeAISecrets struct {
	values map[string]string
}

func (f *fakeAISecrets) Get(_ context.Context, id string) (string, error) {
	return f.values[id], nil
}

func (f *fakeAISecrets) Has(_ context.Context, id string) (bool, error) {
	_, ok := f.values[id]
	return ok, nil
}

func (f *fakeAISecrets) Set(_ context.Context, id, value string) error {
	if f.values == nil {
		f.values = map[string]string{}
	}
	f.values[id] = value
	return nil
}

func (f *fakeAISecrets) Delete(_ context.Context, id string) error {
	delete(f.values, id)
	return nil
}

func boolPtr(value bool) *bool       { return &value }
func stringPtr(value string) *string { return &value }

func TestAIProviderServiceStorageAndSecrets(t *testing.T) {
	path := t.TempDir() + "/ai-providers.json"
	store := &fakeAISecrets{values: map[string]string{}}
	svc := NewAIProviderServiceWithOptions(AIProviderServiceOptions{
		MetadataPath: path,
		Secrets:      store,
		Now:          func() time.Time { return time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC) },
	})
	created, err := svc.SaveProvider(AiProviderUpsert{
		Name:    "OpenAI",
		Kind:    "openai",
		Model:   "gpt-test",
		ApiKey:  stringPtr("secret-key"),
		Enabled: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || !created.HasApiKey || created.HasApiKey == false {
		t.Fatalf("created provider = %+v", created)
	}
	providers, err := svc.ListProviders()
	if err != nil || len(providers) != 1 || !providers[0].HasApiKey {
		t.Fatalf("providers = %+v, err=%v", providers, err)
	}
	raw, err := json.Marshal(providers)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "secret-key") {
		t.Fatalf("provider list leaked API key: %s", raw)
	}
	// Updating without a new key preserves the stored secret.
	updated, err := svc.SaveProvider(AiProviderUpsert{
		ID:      created.ID,
		Name:    "OpenAI Renamed",
		Kind:    "openai",
		Model:   "gpt-test-2",
		Enabled: boolPtr(false),
	})
	if err != nil || !updated.HasApiKey || updated.Name != "OpenAI Renamed" || updated.Enabled {
		t.Fatalf("updated provider = %+v, err=%v", updated, err)
	}
	if svc.enabled(context.Background()) {
		t.Fatal("disabled provider should not be enabled")
	}
	if err := svc.DeleteProvider(AiProviderIdInput{ProviderID: created.ID}); err != nil {
		t.Fatal(err)
	}
	if providers, err := svc.ListProviders(); err != nil || len(providers) != 0 {
		t.Fatalf("providers after delete = %+v, err=%v", providers, err)
	}
	if _, ok := store.values["ai-provider:"+created.ID]; ok {
		t.Fatal("secret was not deleted")
	}
}

func TestAIProviderServiceValidation(t *testing.T) {
	svc := NewAIProviderServiceWithOptions(AIProviderServiceOptions{
		MetadataPath: t.TempDir() + "/ai-providers.json",
		Secrets:      &fakeAISecrets{values: map[string]string{}},
	})
	cases := []AiProviderUpsert{
		{Name: "", Kind: "openai", Model: "m"},
		{Name: "x", Kind: "unknown", Model: "m"},
		{Name: "x", Kind: "openai", Model: ""},
		{Name: "x", Kind: "openai_compatible", Model: "m"},
		{Name: "x", Kind: "openai", Model: "m", BaseURL: stringPtr("ftp://bad")},
	}
	for i, input := range cases {
		if _, err := svc.SaveProvider(input); err == nil {
			t.Fatalf("case %d expected validation error", i)
		}
	}
	if _, err := svc.TestProvider(AiTestProviderInput{ProviderID: "missing"}); err == nil {
		t.Fatal("expected missing provider error")
	}
}

func TestAIProviderServiceOpenAICompatibleAndAnthropicRequests(t *testing.T) {
	var openAiCalls, anthropicCalls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			openAiCalls++
			if r.Header.Get("Authorization") != "Bearer openai-key" {
				t.Errorf("authorization = %q", r.Header.Get("Authorization"))
			}
			var body struct {
				Model    string `json:"model"`
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode openai body: %v", err)
			}
			if body.Model != "gpt-test" || len(body.Messages) != 2 || body.Messages[0].Role != "system" {
				t.Errorf("openai body = %+v", body)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"ok\":true}"}}]}`))
		case "/v1/messages":
			anthropicCalls++
			if r.Header.Get("x-api-key") != "anthropic-key" || r.Header.Get("anthropic-version") != "2023-06-01" {
				t.Errorf("anthropic headers = %#v", r.Header)
			}
			var body struct {
				Model  string `json:"model"`
				System string `json:"system"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode anthropic body: %v", err)
			}
			if body.Model != "claude-test" || body.System == "" {
				t.Errorf("anthropic body = %+v", body)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"{\"ok\":true}"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	secrets := &fakeAISecrets{values: map[string]string{}}
	svc := NewAIProviderServiceWithOptions(AIProviderServiceOptions{
		MetadataPath: t.TempDir() + "/ai-providers.json",
		Secrets:      secrets,
		HTTPClient:   server.Client(),
	})
	openai, err := svc.SaveProvider(AiProviderUpsert{
		Name:    "OpenAI",
		Kind:    "openai_compatible",
		BaseURL: stringPtr(server.URL + "/v1"),
		Model:   "gpt-test",
		ApiKey:  stringPtr("openai-key"),
		Enabled: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if result, err := svc.TestProvider(AiTestProviderInput{ProviderID: openai.ID}); err != nil || !result.Ok {
		t.Fatalf("test openai = %+v, err=%v", result, err)
	}
	text, model, err := svc.completeJSON(context.Background(), "system", "user")
	if err != nil || model != "gpt-test" || !strings.Contains(text, "ok") {
		t.Fatalf("complete openai = %q, model=%q, err=%v", text, model, err)
	}
	// Disable OpenAI and add Anthropic as default.
	_, _ = svc.SaveProvider(AiProviderUpsert{
		ID: openai.ID, Name: "OpenAI", Kind: "openai_compatible",
		BaseURL: stringPtr(server.URL + "/v1"), Model: "gpt-test", Enabled: boolPtr(false),
	})
	anthropic, err := svc.SaveProvider(AiProviderUpsert{
		Name:    "Anthropic",
		Kind:    "anthropic",
		BaseURL: stringPtr(server.URL + "/v1"),
		Model:   "claude-test",
		ApiKey:  stringPtr("anthropic-key"),
		Enabled: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if result, err := svc.TestProvider(AiTestProviderInput{ProviderID: anthropic.ID}); err != nil || !result.Ok {
		t.Fatalf("test anthropic = %+v, err=%v", result, err)
	}
	text, model, err = svc.completeJSON(context.Background(), "system", "user")
	if err != nil || model != "claude-test" || !strings.Contains(text, "ok") {
		t.Fatalf("complete anthropic = %q, model=%q, err=%v", text, model, err)
	}
	if openAiCalls < 2 || anthropicCalls < 2 {
		t.Fatalf("calls openai=%d anthropic=%d", openAiCalls, anthropicCalls)
	}
}

func TestAIProviderServiceAuthErrorRedactsKey(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"invalid key secret-123"}}`))
	}))
	defer server.Close()
	secretStore := &fakeAISecrets{values: map[string]string{}}
	svc := NewAIProviderServiceWithOptions(AIProviderServiceOptions{
		MetadataPath: t.TempDir() + "/ai-providers.json",
		Secrets:      secretStore,
		HTTPClient:   server.Client(),
	})
	provider, err := svc.SaveProvider(AiProviderUpsert{
		Name: "Local", Kind: "openai_compatible", BaseURL: stringPtr(server.URL + "/v1"),
		Model: "m", ApiKey: stringPtr("secret-123"), Enabled: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.TestProvider(AiTestProviderInput{ProviderID: provider.ID})
	if err != nil {
		t.Fatal(err)
	}
	if result.Ok || strings.Contains(result.Error, "secret-123") {
		t.Fatalf("test result = %+v", result)
	}
	_, _, completeErr := svc.completeJSON(context.Background(), "s", "u")
	if completeErr == nil || !errors.Is(completeErr, errAiProviderAuth) {
		t.Fatalf("complete error = %v, want auth sentinel", completeErr)
	}
}
