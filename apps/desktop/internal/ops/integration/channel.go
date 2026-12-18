package integration

import (
	"context"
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
	OrdersRead       bool `json:"ordersRead"`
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

// ConnectionCredential holds the per-connection secrets needed by a channel
// adapter. Secrets must never be logged or returned to the UI.
type ConnectionCredential struct {
	ShopID      string
	APIKey      string
	AccessToken string
}

// Listing is a normalized platform listing.
type Listing struct {
	ExternalID string
	Title      string
	Status     string
	PriceMinor int64
	Currency   string
	ShopID     string
	URL        string
	Quantity   int
}

// ListingPage is one page of normalized listings.
type ListingPage struct {
	Listings   []Listing
	NextCursor string
}

// ListingUpdate describes a partial listing update. Empty string fields and
// non-positive price/quantity are omitted from the upstream request.
type ListingUpdate struct {
	ExternalID  string
	Title       string
	Description string
	Status      string
	PriceMinor  int64
	Currency    string
	Quantity    int
}

// OrderItem is a normalized order line.
type OrderItem struct {
	ExternalLineID string
	Title          string
	SKU            string
	Quantity       int
	UnitPriceMinor int64
}

// ShippingAddress is the minimal shipping destination kept for an order.
type ShippingAddress struct {
	Name       string
	Line1      string
	Line2      string
	City       string
	State      string
	PostalCode string
	Country    string
}

// Order is a normalized platform order.
type Order struct {
	ExternalID      string
	Status          string
	Currency        string
	SubtotalMinor   int64
	ShippingMinor   int64
	TaxMinor        int64
	TotalMinor      int64
	BuyerName       string
	ShippingAddress ShippingAddress
	PlacedAt        string
	Items           []OrderItem
}

// OrderPage is one page of normalized orders.
type OrderPage struct {
	Orders     []Order
	NextCursor string
}

// ExternalOrderRef identifies an order in the platform's namespace.
type ExternalOrderRef struct {
	ExternalOrderID string
}

// Shipment carries fulfillment details pushed back to a channel.
type Shipment struct {
	ID                 string
	OrderID            string
	QuoteID            string
	Carrier            string
	TrackingNumber     string
	Status             string
	ShippedAt          string
	ExternalSyncStatus string
	IdempotencyKey     string
	LastError          string
}

// ChannelAdapter is the official-API contract implemented by platform adapters.
type ChannelAdapter interface {
	Platform() string
	Capabilities() Capabilities
	ListListings(ctx context.Context, cred ConnectionCredential, cursor string) (ListingPage, error)
	UpdateListing(ctx context.Context, cred ConnectionCredential, update ListingUpdate) error
	ListOrders(ctx context.Context, cred ConnectionCredential, since time.Time, cursor string) (OrderPage, error)
	PushFulfillment(ctx context.Context, cred ConnectionCredential, order ExternalOrderRef, shipment Shipment) error
}
