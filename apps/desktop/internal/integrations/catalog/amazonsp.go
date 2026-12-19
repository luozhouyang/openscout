package catalog

import (
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

const AmazonSPDefaultBaseURL = "https://sellingpartnerapi-na.amazon.com"

func amazonSPProvider() Provider {
	return Provider{
		ID:     "amazon_sp",
		Name:   "Amazon Selling Partner API",
		Vendor: "Amazon",
		Description: "通过 SP-API 访问亚马逊卖家订单、商品目录、Listing、卖家站点、价格、财务与报表；" +
			"使用 LWA 令牌与 AWS SigV4 签名认证。",
		Icon:       "amazon_sp",
		WebsiteURL: "https://developer-docs.amazon.com/sp-api/",
		DocsURL:    "https://developer-docs.amazon.com/sp-api/docs",
		Categories: []string{"ecommerce"},
		Capabilities: []Capability{
			{ID: "amazon_sp.sellers", Name: "卖家与站点", CategoryID: "ecommerce"},
			{ID: "amazon_sp.orders", Name: "订单", CategoryID: "ecommerce"},
			{ID: "amazon_sp.catalog", Name: "商品目录", CategoryID: "ecommerce"},
			{ID: "amazon_sp.listings", Name: "Listing", CategoryID: "ecommerce"},
			{ID: "amazon_sp.pricing", Name: "价格", CategoryID: "ecommerce"},
			{ID: "amazon_sp.finances", Name: "财务", CategoryID: "ecommerce"},
			{ID: "amazon_sp.reports", Name: "报表", CategoryID: "ecommerce"},
		},
		Pricing: Pricing{
			Model:  "free",
			Label:  "免费（由 Amazon 直接提供）",
			Detail: "SP-API 本身不向卖家收费；需自行准备 LWA 应用、IAM Role 与 AWS 凭证，使用受 Amazon 开发者条款约束",
		},
		Auth: Auth{
			Type: "credentials",
			Fields: []AuthField{
				{
					Key: "clientId", Label: "LWA Client ID", Placeholder: "amzn1.application-oa2-client....",
					Hint: "Seller Central 开发者应用中的 Login with Amazon Client ID", Required: true,
				},
				{
					Key: "clientSecret", Label: "LWA Client Secret", Placeholder: "输入 Client Secret",
					Hint: "Login with Amazon Client Secret，会加密保存在本机", Required: true, Secret: true,
				},
				{
					Key: "refreshToken", Label: "Refresh Token", Placeholder: "Atzr|...",
					Hint: "卖家授权后获得的 SP-API Refresh Token，会加密保存在本机", Required: true, Secret: true,
				},
				{
					Key: "roleArn", Label: "IAM Role ARN", Placeholder: "arn:aws:iam::123456789012:role/...",
					Hint: "卖家授权的 IAM Role ARN；留空时直接使用下方 AWS 凭证签名", Required: false,
				},
				{
					Key: "accessKeyId", Label: "AWS Access Key ID", Placeholder: "AKIA...",
					Hint: "用于 STS AssumeRole 或直接签名的 AWS Access Key ID", Required: true,
				},
				{
					Key: "secretAccessKey", Label: "AWS Secret Access Key", Placeholder: "输入 AWS Secret Access Key",
					Hint: "AWS Secret Access Key，会加密保存在本机", Required: true, Secret: true,
				},
				{
					Key: "region", Label: "区域", Placeholder: "na",
					Hint: "na（北美）、eu（欧洲）或 fe（远东）；留空默认 na", Required: false,
				},
			},
		},
		Status: "stable", CatalogVersion: 1,
		DefaultBaseURL: AmazonSPDefaultBaseURL,
		CategoryPolicies: map[string]cache.Policy{
			"ecommerce": {Cacheable: true, Class: cache.TTLShort, TTL: 15 * time.Minute},
		},
		SKUPolicies:   map[string]cache.Policy{},
		DefaultPolicy: cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: 15 * time.Minute},
	}
}
