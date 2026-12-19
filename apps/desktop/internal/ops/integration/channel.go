package integration

import (
	"context"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	// CodeCapabilityUnavailable is returned when a platform does not support a
	// requested capability or the upstream API rejects the required scope.
	CodeCapabilityUnavailable = "capability_unavailable"
)

// Capabilities describes which operations a channel adapter supports.
type Capabilities struct {
	ProductsRead     bool `json:"productsRead"`
	ProductsWrite    bool `json:"productsWrite"`
	ProductsCreate   bool `json:"productsCreate"`
	OrdersRead       bool `json:"ordersRead"`
	OrdersDetail     bool `json:"ordersDetail"`
	FulfillmentWrite bool `json:"fulfillmentWrite"`
	AdsRead          bool `json:"adsRead"`
}

// CapabilityUnavailableError returns a recognizable error for unsupported
// channel capabilities.
func CapabilityUnavailableError(capability string) error {
	return apperr.New(
		CodeCapabilityUnavailable,
		"capability unavailable: "+capability,
		apperr.WithRetryable(false),
		apperr.WithContext(map[string]any{"capability": capability}),
	)
}

// AuthOption is one selectable value for a credential form field.
type AuthOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// AuthField describes one credential input rendered by the connection wizard.
type AuthField struct {
	Key         string       `json:"key"`
	Label       string       `json:"label"`
	Type        string       `json:"type"`
	Required    bool         `json:"required"`
	Secret      bool         `json:"secret"`
	Placeholder string       `json:"placeholder,omitempty"`
	Options     []AuthOption `json:"options,omitempty"`
}

// AuthMethodDescriptor describes one way a platform connection can be
// authorized (OAuth browser flow or direct credential form).
type AuthMethodDescriptor struct {
	ID       string      `json:"id"`
	Label    string      `json:"label"`
	Kind     string      `json:"kind"` // oauth | credentials
	Fields   []AuthField `json:"fields,omitempty"`
	Scopes   []string    `json:"scopes,omitempty"`
	HelpText string      `json:"helpText,omitempty"`
}

// AuthConfig holds server-side application configuration needed to decide
// whether a platform adapter is ready to start a connection flow.
type AuthConfig struct {
	APIKey string `json:"-"`
}

// Identifier is a platform-native identifier attached to an item or order
// line (listing_id, product_id, sku, variation, asin, fnsku, ...).
type Identifier struct {
	Type  string `json:"type"`
	Value string `json:"value"`
}

// Listing is the platform-native listing view. It is an in-memory DTO and is
// never persisted locally.
type Listing struct {
	ExternalListingID string         `json:"externalListingId"`
	Title             string         `json:"title"`
	Status            string         `json:"status"`
	PriceMinor        int64          `json:"priceMinor"`
	Currency          string         `json:"currency"`
	URL               string         `json:"url"`
	Attributes        map[string]any `json:"attributes,omitempty"`
}

// ListingItem is one sellable inventory item/variation beneath a listing.
type ListingItem struct {
	ExternalItemID string         `json:"externalItemId"`
	ParentItemID   string         `json:"parentItemId,omitempty"`
	ItemType       string         `json:"itemType"`
	Title          string         `json:"title"`
	SellerSKU      string         `json:"sellerSku"`
	Identifiers    []Identifier   `json:"identifiers,omitempty"`
	PriceMinor     int64          `json:"priceMinor"`
	Currency       string         `json:"currency"`
	Status         string         `json:"status"`
	Attributes     map[string]any `json:"attributes,omitempty"`
}

// ListingDetail is a listing together with its native item hierarchy.
type ListingDetail struct {
	Listing
	Items []ListingItem `json:"items"`
}

// ListingPage is one page of normalized listings.
type ListingPage struct {
	Items      []Listing `json:"items"`
	NextCursor string    `json:"nextCursor,omitempty"`
}

// ListingQuery carries list filters and cursor pagination for listings.
type ListingQuery struct {
	Query  string `json:"query,omitempty"`
	Status string `json:"status,omitempty"`
	Cursor string `json:"cursor,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

// ListingUpdate describes a partial listing update supported by channel APIs.
// Empty Title and nil PriceMinor are omitted from the upstream request.
type ListingUpdate struct {
	Title      string `json:"title,omitempty"`
	PriceMinor *int64 `json:"priceMinor,omitempty"`
}

// ListingCreate describes a new listing created through a channel API. Platform
// adapters validate and use only the fields relevant to their platform.
type ListingCreate struct {
	Title             string         `json:"title"`
	Description       string         `json:"description,omitempty"`
	PriceMinor        int64          `json:"priceMinor"`
	Currency          string         `json:"currency,omitempty"`
	Quantity          int            `json:"quantity,omitempty"`
	Tags              []string       `json:"tags,omitempty"`
	Materials         []string       `json:"materials,omitempty"`
	TaxonomyID        int64          `json:"taxonomyId,omitempty"`
	WhoMade           string         `json:"whoMade,omitempty"`
	WhenMade          string         `json:"whenMade,omitempty"`
	ShippingProfileID int64          `json:"shippingProfileId,omitempty"`
	ReturnPolicyID    int64          `json:"returnPolicyId,omitempty"`
	Type              string         `json:"type,omitempty"`
	SKU               string         `json:"sku,omitempty"`
	ProductType       string         `json:"productType,omitempty"`
	Attributes        map[string]any `json:"attributes,omitempty"`
}

// ListingCreator is optionally implemented by adapters that can create listings.
type ListingCreator interface {
	CreateListing(ctx context.Context, cred ConnectionCredential, input ListingCreate) (Listing, error)
}

// OrderItem is a normalized order line snapshot from the platform response.
type OrderItem struct {
	ExternalLineID    string         `json:"externalLineId"`
	ExternalListingID string         `json:"externalListingId"`
	ExternalItemID    string         `json:"externalItemId"`
	Title             string         `json:"title"`
	SellerSKU         string         `json:"sellerSku"`
	Identifiers       []Identifier   `json:"identifiers,omitempty"`
	Quantity          int            `json:"quantity"`
	UnitPriceMinor    int64          `json:"unitPriceMinor"`
	Currency          string         `json:"currency"`
	Attributes        map[string]any `json:"attributes,omitempty"`
}

// ShippingAddress is the shipping destination returned in memory only.
type ShippingAddress struct {
	Name       string `json:"name"`
	Line1      string `json:"line1"`
	Line2      string `json:"line2,omitempty"`
	City       string `json:"city"`
	State      string `json:"state,omitempty"`
	PostalCode string `json:"postalCode"`
	Country    string `json:"country"`
}

// Order is a normalized platform order view. It is never persisted locally.
type Order struct {
	ID              string          `json:"id"`
	ExternalOrderID string          `json:"externalOrderId"`
	Status          string          `json:"status"`
	Currency        string          `json:"currency"`
	SubtotalMinor   int64           `json:"subtotalMinor"`
	ShippingMinor   int64           `json:"shippingMinor"`
	TaxMinor        int64           `json:"taxMinor"`
	TotalMinor      int64           `json:"totalMinor"`
	BuyerName       string          `json:"buyerName"`
	ShippingAddress ShippingAddress `json:"shippingAddress"`
	PlacedAt        string          `json:"placedAt"`
	Items           []OrderItem     `json:"items"`
}

// OrderDetail is the order detail response shape. Adapters currently return
// the same native fields for list and detail views.
type OrderDetail = Order

// OrderPage is one page of normalized orders.
type OrderPage struct {
	Orders     []Order `json:"orders"`
	NextCursor string  `json:"nextCursor,omitempty"`
}

// OrderQuery carries order list filters, time window, and cursor pagination.
type OrderQuery struct {
	Status string    `json:"status,omitempty"`
	Cursor string    `json:"cursor,omitempty"`
	Limit  int       `json:"limit,omitempty"`
	Since  time.Time `json:"since,omitempty"`
}

// FulfillmentInput carries the shipment details pushed back to a channel.
type FulfillmentInput struct {
	Carrier        string `json:"carrier"`
	TrackingNumber string `json:"trackingNumber"`
	IdempotencyKey string `json:"idempotencyKey,omitempty"`
}

// AdMetric is one platform-reported advertising metric row.
type AdMetric struct {
	CampaignID   string `json:"campaignId"`
	CampaignName string `json:"campaignName"`
	Date         string `json:"date"`
	Impressions  int64  `json:"impressions"`
	Clicks       int64  `json:"clicks"`
	SpendMinor   int64  `json:"spendMinor"`
	RevenueMinor int64  `json:"revenueMinor"`
	Currency     string `json:"currency"`
}

// AdMetricsQuery describes the date window and aggregation level for ads.
type AdMetricsQuery struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Level string `json:"level,omitempty"`
	Limit int    `json:"limit,omitempty"`
}

// AdMetricsResult is the in-memory result of an ads metrics query.
type AdMetricsResult struct {
	Metrics []AdMetric `json:"metrics"`
}

// ShopIdentity is the platform-side shop discovered for a connection.
type ShopIdentity struct {
	ShopExternalID string `json:"shopExternalId"`
	ShopName       string `json:"shopName"`
	Marketplace    string `json:"marketplace,omitempty"`
	Region         string `json:"region,omitempty"`
	Currency       string `json:"currency,omitempty"`
}

// OAuthToken is the token payload exchanged with a platform OAuth server.
type OAuthToken struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token,omitempty"`
	TokenType    string `json:"token_type,omitempty"`
	ExpiresIn    int64  `json:"expires_in,omitempty"`
	Scope        string `json:"scope,omitempty"`
}

// ConnectionCredential holds the per-connection configuration and secrets
// needed by a channel adapter. Secrets must never be logged or returned to the
// UI.
type ConnectionCredential struct {
	Platform     string `json:"platform"`
	ShopID       string `json:"shopId"`
	ShopName     string `json:"shopName,omitempty"`
	Marketplace  string `json:"marketplace,omitempty"`
	Region       string `json:"region,omitempty"`
	BaseURL      string `json:"baseUrl,omitempty"`
	AccessToken  string `json:"-"`
	RefreshToken string `json:"-"`
	APIKey       string `json:"-"`
	ExpiresAt    int64  `json:"expiresAt,omitempty"`
	// Credentials holds arbitrary credential-form fields for credential-based
	// platforms. It must never be serialized to the UI or logs.
	Credentials map[string]string `json:"-"`
}

// ChannelAdapter is the official-API contract implemented by platform
// adapters. Implementations must not persist business data.
type ChannelAdapter interface {
	Platform() string
	DisplayName() string
	Capabilities() Capabilities
	AuthMethods() []AuthMethodDescriptor
	Readiness(cfg AuthConfig) (bool, string)
	ListListings(ctx context.Context, cred ConnectionCredential, q ListingQuery) (ListingPage, error)
	GetListing(ctx context.Context, cred ConnectionCredential, externalListingID string) (ListingDetail, error)
	UpdateListing(ctx context.Context, cred ConnectionCredential, externalListingID string, update ListingUpdate) error
	ListOrders(ctx context.Context, cred ConnectionCredential, q OrderQuery) (OrderPage, error)
	GetOrder(ctx context.Context, cred ConnectionCredential, externalOrderID string) (OrderDetail, error)
	PushFulfillment(ctx context.Context, cred ConnectionCredential, externalOrderID string, input FulfillmentInput) error
	GetAdMetrics(ctx context.Context, cred ConnectionCredential, q AdMetricsQuery) (AdMetricsResult, error)
}

// OAuthFlowAdapter is implemented by platforms that use a browser OAuth2
// authorization-code flow with PKCE and shop discovery.
type OAuthFlowAdapter interface {
	BuildAuthorizeURL(clientID, redirectURI string, scopes []string, state, codeVerifier string) string
	ExchangeOAuthCode(ctx context.Context, clientID, redirectURI, code, codeVerifier string) (OAuthToken, error)
	RefreshOAuthToken(ctx context.Context, clientID, refreshToken string) (OAuthToken, error)
	DiscoverShops(ctx context.Context, cred ConnectionCredential) ([]ShopIdentity, error)
}

// CredentialVerifier is implemented by API-key/direct-credential platforms.
type CredentialVerifier interface {
	VerifyCredentials(ctx context.Context, methodID string, values map[string]string) (ConnectionCredential, ShopIdentity, error)
}

// ScopeCapabilityResolver is optionally implemented by OAuth adapters that
// narrow effective capabilities based on the granted credential scopes.
type ScopeCapabilityResolver interface {
	EffectiveCapabilities(scope string) Capabilities
}

// ResolveEffectiveCapabilities returns capabilities narrowed by granted scopes
// when the adapter implements ScopeCapabilityResolver. An empty scope falls
// back to fallbackScopes; when both are empty the adapter's static capabilities
// are used.
func ResolveEffectiveCapabilities(adapter ChannelAdapter, scope string, fallbackScopes []string) Capabilities {
	if adapter == nil {
		return Capabilities{}
	}
	resolver, ok := adapter.(ScopeCapabilityResolver)
	if !ok {
		return adapter.Capabilities()
	}
	raw := strings.TrimSpace(scope)
	if raw == "" {
		raw = strings.TrimSpace(strings.Join(fallbackScopes, " "))
	}
	if raw == "" {
		return adapter.Capabilities()
	}
	return resolver.EffectiveCapabilities(raw)
}
