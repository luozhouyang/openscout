package catalog

import (
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

const AnyAPIDefaultBaseURL = "https://api.getanyapi.com"

func anyAPIProvider() Provider {
	categories := []string{
		"social", "search_seo", "enrichment", "knowledge_data", "ecommerce",
		"travel", "finance_crypto", "video", "music_audio",
	}
	names := map[string]string{
		"social": "Social", "search_seo": "Search & SEO", "enrichment": "Enrichment",
		"knowledge_data": "Knowledge & Data", "ecommerce": "E-commerce", "travel": "Travel",
		"finance_crypto": "Finance & Crypto", "video": "Video", "music_audio": "Music & Audio",
	}
	capabilities := make([]Capability, 0, len(categories))
	for _, category := range categories {
		capabilities = append(capabilities, Capability{
			ID: "anyapi." + category, Name: names[category], CategoryID: category,
		})
	}
	categoryPolicies := map[string]cache.Policy{
		"social":         {Cacheable: true, Class: cache.TTLShort, TTL: time.Hour},
		"search_seo":     {Cacheable: true, Class: cache.TTLShort, TTL: 6 * time.Hour},
		"enrichment":     {Cacheable: true, Class: cache.TTLLong, TTL: 30 * 24 * time.Hour},
		"knowledge_data": {Cacheable: true, Class: cache.TTLLong, TTL: 14 * 24 * time.Hour},
		"ecommerce":      {Cacheable: true, Class: cache.TTLMedium, TTL: 6 * time.Hour},
		"travel":         {Cacheable: true, Class: cache.TTLShort, TTL: time.Hour},
		"finance_crypto": {Cacheable: true, Class: cache.TTLRealtime, TTL: 2 * time.Minute},
		"video":          {Cacheable: true, Class: cache.TTLMedium, TTL: 24 * time.Hour},
		"music_audio":    {Cacheable: true, Class: cache.TTLMedium, TTL: 24 * time.Hour},
	}
	return Provider{
		ID: "anyapi", Name: "AnyAPI", Vendor: "AnyAPI",
		Description:  "统一网关访问 623 个抓取与数据 API，覆盖 107 个平台；一次配置，按调用从 AnyAPI 钱包扣费。",
		Icon:         "anyapi",
		WebsiteURL:   "https://getanyapi.com/catalog",
		DocsURL:      "https://getanyapi.com/docs",
		Categories:   categories,
		Capabilities: capabilities,
		Pricing: Pricing{
			Model: "freemium", Label: "免费试用 + 按量付费",
			Detail: "新账号约 100 次免费请求；之后按每次调用从预付费 USD 钱包扣费，无订阅，费用由 AnyAPI 向你的账号收取",
		},
		Auth: Auth{
			Type: "api_key",
			Fields: []AuthField{{
				Key: "apiKey", Label: "API Key", Placeholder: "aa_live_...",
				Hint:     "在 AnyAPI dashboard 的 API Keys 页面创建；Key 只展示一次",
				Required: true, Secret: true,
			}},
		},
		Status: "stable", CatalogVersion: 1,
		DefaultBaseURL:   AnyAPIDefaultBaseURL,
		CategoryPolicies: categoryPolicies,
		SKUPolicies:      map[string]cache.Policy{},
		DefaultPolicy:    cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: time.Hour},
	}
}
