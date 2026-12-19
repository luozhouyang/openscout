package catalog

import (
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

func TestBuiltinCatalogContainsAnyAPI(t *testing.T) {
	cat, err := NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	provider, ok := cat.Provider("anyapi")
	if !ok {
		t.Fatal("anyapi provider missing")
	}
	if provider.DefaultBaseURL != "https://api.getanyapi.com" || provider.Auth.Type != "api_key" {
		t.Fatalf("provider = %+v", provider)
	}
	if len(provider.Categories) != 9 || len(provider.Capabilities) != 9 {
		t.Fatalf("categories/capabilities = %d/%d", len(provider.Categories), len(provider.Capabilities))
	}
	if len(provider.Auth.Fields) != 1 || !provider.Auth.Fields[0].Required || !provider.Auth.Fields[0].Secret {
		t.Fatalf("auth fields = %+v", provider.Auth.Fields)
	}
	if len(cat.Categories()) != 9 {
		t.Fatalf("categories = %v", cat.Categories())
	}
}

func TestBuiltinCatalogContainsAmazonSPAPI(t *testing.T) {
	cat, err := NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	provider, ok := cat.Provider("amazon_sp")
	if !ok {
		t.Fatal("amazon_sp provider missing")
	}
	if provider.Auth.Type != "credentials" || len(provider.Auth.Fields) != 7 {
		t.Fatalf("provider auth = %+v", provider.Auth)
	}
	if len(provider.Categories) != 1 || provider.Categories[0] != "ecommerce" {
		t.Fatalf("provider categories = %v", provider.Categories)
	}
	required := map[string]bool{}
	secret := map[string]bool{}
	for _, field := range provider.Auth.Fields {
		if field.Required {
			required[field.Key] = true
		}
		if field.Secret {
			secret[field.Key] = true
		}
	}
	for _, key := range []string{"clientId", "clientSecret", "refreshToken", "accessKeyId", "secretAccessKey"} {
		if !required[key] {
			t.Errorf("field %s should be required", key)
		}
	}
	for _, key := range []string{"clientSecret", "refreshToken", "secretAccessKey"} {
		if !secret[key] {
			t.Errorf("field %s should be secret", key)
		}
	}
	write := cat.ResolvePolicy(cache.PolicyRequest{ProviderID: "amazon_sp", Operation: "schema", Target: "orders.getOrders"})
	if !write.Cacheable || !write.NoExpire {
		t.Fatalf("schema policy = %+v", write)
	}
}

func TestCatalogPolicyResolution(t *testing.T) {
	cat, err := NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	schema := cat.ResolvePolicy(cache.PolicyRequest{ProviderID: "anyapi", Operation: "schema", Target: "tiktok.profile"})
	if !schema.Cacheable || !schema.NoExpire || schema.Class != cache.TTLReference {
		t.Fatalf("schema policy = %+v", schema)
	}
	finance := cat.ResolvePolicy(cache.PolicyRequest{ProviderID: "anyapi", CategoryID: "finance_crypto", Operation: "run", Target: "x"})
	if finance.Class != cache.TTLRealtime || finance.TTL != 2*time.Minute {
		t.Fatalf("finance policy = %+v", finance)
	}
	fallback := cat.ResolvePolicy(cache.PolicyRequest{ProviderID: "anyapi", Operation: "run", Target: "unknown"})
	if fallback.Class != cache.TTLShort || fallback.TTL != time.Hour {
		t.Fatalf("fallback policy = %+v", fallback)
	}
	write := cat.ResolvePolicy(cache.PolicyRequest{ProviderID: "anyapi", Operation: "write", Target: "x"})
	if write.Cacheable {
		t.Fatalf("write operation must not be cacheable: %+v", write)
	}
}

func TestCatalogRejectsInvalidProvider(t *testing.T) {
	_, err := newCatalog([]Provider{{ID: "bad", Name: "Bad", Vendor: "V", Categories: []string{"unknown"}, DefaultBaseURL: "https://x"}})
	if err == nil {
		t.Fatal("expected validation error for unknown category")
	}
}
