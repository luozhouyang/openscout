package catalog

import (
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

type Pricing struct {
	Model  string `json:"model"`
	Label  string `json:"label"`
	Detail string `json:"detail"`
}

type AuthField struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Placeholder string `json:"placeholder"`
	Hint        string `json:"hint"`
	Required    bool   `json:"required"`
	Secret      bool   `json:"secret"`
}

type Auth struct {
	Type   string      `json:"type"`
	Fields []AuthField `json:"fields"`
}

type Capability struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CategoryID string `json:"categoryId"`
}

type Provider struct {
	ID               string                  `json:"id"`
	Name             string                  `json:"name"`
	Vendor           string                  `json:"vendor"`
	Description      string                  `json:"description"`
	Icon             string                  `json:"icon"`
	WebsiteURL       string                  `json:"websiteUrl"`
	DocsURL          string                  `json:"docsUrl"`
	Categories       []string                `json:"categories"`
	Capabilities     []Capability            `json:"capabilities"`
	Pricing          Pricing                 `json:"pricing"`
	Auth             Auth                    `json:"auth"`
	Status           string                  `json:"status"`
	CatalogVersion   int                     `json:"catalogVersion"`
	DefaultBaseURL   string                  `json:"-"`
	CategoryPolicies map[string]cache.Policy `json:"-"`
	SKUPolicies      map[string]cache.Policy `json:"-"`
	DefaultPolicy    cache.Policy            `json:"-"`
}

type Catalog struct {
	providers  []Provider
	byID       map[string]Provider
	categories []string
}

var builtinCategories = []string{
	"social", "search_seo", "enrichment", "knowledge_data", "ecommerce",
	"travel", "finance_crypto", "video", "music_audio",
}

func builtinCategorySet() map[string]bool {
	set := make(map[string]bool, len(builtinCategories))
	for _, id := range builtinCategories {
		set[id] = true
	}
	return set
}

func NewBuiltin() (*Catalog, error) {
	return newCatalog([]Provider{anyAPIProvider(), amazonSPProvider()})
}

func newCatalog(providers []Provider) (*Catalog, error) {
	known := builtinCategorySet()
	byID := make(map[string]Provider, len(providers))
	copied := make([]Provider, 0, len(providers))
	for _, provider := range providers {
		if strings.TrimSpace(provider.ID) == "" || strings.TrimSpace(provider.Name) == "" || strings.TrimSpace(provider.Vendor) == "" {
			return nil, fmt.Errorf("catalog: provider missing id/name/vendor")
		}
		if _, exists := byID[provider.ID]; exists {
			return nil, fmt.Errorf("catalog: duplicate provider %q", provider.ID)
		}
		if len(provider.Categories) == 0 {
			return nil, fmt.Errorf("catalog: provider %q has no categories", provider.ID)
		}
		for _, category := range provider.Categories {
			if !known[category] {
				return nil, fmt.Errorf("catalog: provider %q references unknown category %q", provider.ID, category)
			}
		}
		if provider.Auth.Type != "api_key" && provider.Auth.Type != "credentials" {
			return nil, fmt.Errorf("catalog: provider %q has unsupported auth type %q", provider.ID, provider.Auth.Type)
		}
		if len(provider.Auth.Fields) == 0 {
			return nil, fmt.Errorf("catalog: provider %q must declare auth fields", provider.ID)
		}
		seenFields := make(map[string]bool, len(provider.Auth.Fields))
		for _, field := range provider.Auth.Fields {
			if strings.TrimSpace(field.Key) == "" {
				return nil, fmt.Errorf("catalog: provider %q has an auth field with empty key", provider.ID)
			}
			if seenFields[field.Key] {
				return nil, fmt.Errorf("catalog: provider %q has duplicate auth field %q", provider.ID, field.Key)
			}
			seenFields[field.Key] = true
		}
		if provider.Pricing.Model != "free" && provider.Pricing.Model != "freemium" && provider.Pricing.Model != "paid" {
			return nil, fmt.Errorf("catalog: provider %q has invalid pricing model %q", provider.ID, provider.Pricing.Model)
		}
		provider.Categories = append([]string(nil), provider.Categories...)
		provider.Capabilities = append([]Capability(nil), provider.Capabilities...)
		provider.Auth.Fields = append([]AuthField(nil), provider.Auth.Fields...)
		byID[provider.ID] = provider
		copied = append(copied, provider)
	}
	return &Catalog{providers: copied, byID: byID, categories: append([]string(nil), builtinCategories...)}, nil
}

func (c *Catalog) Providers() []Provider { return append([]Provider(nil), c.providers...) }
func (c *Catalog) Categories() []string  { return append([]string(nil), c.categories...) }

func (c *Catalog) Provider(id string) (Provider, bool) {
	if c == nil {
		return Provider{}, false
	}
	provider, ok := c.byID[id]
	return provider, ok
}

func (c *Catalog) ResolvePolicy(req cache.PolicyRequest) cache.Policy {
	provider, ok := c.Provider(req.ProviderID)
	if !ok {
		return cache.Policy{Cacheable: false}
	}
	switch req.Operation {
	case "schema", "catalog_search":
		return cache.Policy{Cacheable: true, Class: cache.TTLReference, NoExpire: true}
	case "run":
		if policy, ok := provider.SKUPolicies[req.Target]; ok {
			return policy
		}
		if policy, ok := provider.CategoryPolicies[req.CategoryID]; ok {
			return policy
		}
		if provider.DefaultPolicy.Cacheable {
			return provider.DefaultPolicy
		}
		return cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: time.Hour}
	default:
		return cache.Policy{Cacheable: false}
	}
}
