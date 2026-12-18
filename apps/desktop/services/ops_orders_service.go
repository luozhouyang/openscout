package services

import (
	"context"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsOrderItem mirrors an order line snapshot from the platform response.
type OpsOrderItem struct {
	ExternalLineID    string          `json:"externalLineId"`
	ExternalListingID string          `json:"externalListingId"`
	ExternalItemID    string          `json:"externalItemId"`
	Title             string          `json:"title"`
	SellerSKU         string          `json:"sellerSku"`
	Identifiers       []OpsIdentifier `json:"identifiers"`
	Quantity          int             `json:"quantity"`
	UnitPriceMinor    int64           `json:"unitPriceMinor"`
	Currency          string          `json:"currency"`
	Attributes        map[string]any  `json:"attributes"`
}

// OpsShippingAddress is the shipping destination returned in memory only.
type OpsShippingAddress struct {
	Name       string `json:"name"`
	Line1      string `json:"line1"`
	Line2      string `json:"line2"`
	City       string `json:"city"`
	State      string `json:"state"`
	PostalCode string `json:"postalCode"`
	Country    string `json:"country"`
}

// OpsOrder mirrors a platform order view; it is never persisted locally.
type OpsOrder struct {
	ID              string             `json:"id"`
	ExternalOrderID string             `json:"externalOrderId"`
	Status          string             `json:"status"`
	Currency        string             `json:"currency"`
	SubtotalMinor   int64              `json:"subtotalMinor"`
	ShippingMinor   int64              `json:"shippingMinor"`
	TaxMinor        int64              `json:"taxMinor"`
	TotalMinor      int64              `json:"totalMinor"`
	BuyerName       string             `json:"buyerName"`
	ShippingAddress OpsShippingAddress `json:"shippingAddress"`
	PlacedAt        string             `json:"placedAt"`
	Items           []OpsOrderItem     `json:"items"`
}

// OpsOrderPage is one page of live orders for a connection.
type OpsOrderPage struct {
	ConnectionID string     `json:"connectionId"`
	Platform     string     `json:"platform"`
	Orders       []OpsOrder `json:"orders"`
	NextCursor   string     `json:"nextCursor"`
}

// OpsOrderQueryInput carries live order list filters and pagination.
type OpsOrderQueryInput struct {
	ConnectionID string `json:"connectionId"`
	Status       string `json:"status,omitempty"`
	Query        string `json:"query,omitempty"`
	Cursor       string `json:"cursor,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Since        string `json:"since,omitempty"`
}

// OpsGetOrderInput identifies an order on a connection.
type OpsGetOrderInput struct {
	ConnectionID    string `json:"connectionId"`
	ExternalOrderID string `json:"externalOrderId"`
}

// OpsOrdersServiceOptions configures the live orders service.
type OpsOrdersServiceOptions struct {
	OpsChannelOptions
}

// OpsOrdersService reads orders live from platform APIs.
type OpsOrdersService struct {
	rt *opsRuntime
}

// NewOpsOrdersServiceWithOptions creates a live orders service.
func NewOpsOrdersServiceWithOptions(opts OpsOrdersServiceOptions) *OpsOrdersService {
	return &OpsOrdersService{rt: newOpsRuntime(opts.OpsChannelOptions)}
}

// ListOrders lists live orders for a connection.
func (s *OpsOrdersService) ListOrders(input OpsOrderQueryInput) (OpsOrderPage, error) {
	if query := strings.TrimSpace(input.Query); query != "" {
		return OpsOrderPage{}, apperr.New(
			apperr.CodeInvalidInput,
			"platform does not support order search by query",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"query": query}),
		)
	}
	var since time.Time
	if raw := strings.TrimSpace(input.Since); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			return OpsOrderPage{}, apperr.New(
				apperr.CodeInvalidInput,
				"since must be an RFC3339 timestamp",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"since": raw}),
			)
		}
		since = parsed
	}
	ctx := context.Background()
	return opsRTRead(ctx, s.runtime(), input.ConnectionID, "orders", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsOrderPage, error) {
		if !opsRTConnectionCapability(conn, "ordersRead") {
			return OpsOrderPage{}, integration.CapabilityUnavailableError("ordersRead")
		}
		page, err := adapter.ListOrders(callCtx, cred, integration.OrderQuery{
			Status: input.Status,
			Cursor: input.Cursor,
			Limit:  input.Limit,
			Since:  since,
		})
		if err != nil {
			return OpsOrderPage{}, err
		}
		orders := make([]OpsOrder, 0, len(page.Orders))
		for _, order := range page.Orders {
			orders = append(orders, opsRTToOrder(order))
		}
		platform := conn.Platform
		if strings.TrimSpace(platform) == "" {
			platform = adapter.Platform()
		}
		return OpsOrderPage{
			ConnectionID: conn.ID,
			Platform:     platform,
			Orders:       orders,
			NextCursor:   page.NextCursor,
		}, nil
	})
}

// GetOrder fetches one live order with its in-memory line items and address.
func (s *OpsOrdersService) GetOrder(input OpsGetOrderInput) (OpsOrder, error) {
	externalID := strings.TrimSpace(input.ExternalOrderID)
	if externalID == "" {
		return OpsOrder{}, apperr.New(apperr.CodeInvalidInput, "externalOrderId is required", apperr.WithRetryable(false))
	}
	ctx := context.Background()
	return opsRTRead(ctx, s.runtime(), input.ConnectionID, "orders", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsOrder, error) {
		if !opsRTConnectionCapability(conn, "ordersDetail") {
			return OpsOrder{}, integration.CapabilityUnavailableError("ordersDetail")
		}
		order, err := adapter.GetOrder(callCtx, cred, externalID)
		if err != nil {
			return OpsOrder{}, err
		}
		return opsRTToOrder(order), nil
	})
}

func (s *OpsOrdersService) runtime() *opsRuntime {
	if s == nil {
		return nil
	}
	return s.rt
}

func opsRTToOrder(order integration.Order) OpsOrder {
	items := make([]OpsOrderItem, 0, len(order.Items))
	for _, item := range order.Items {
		identifiers := make([]OpsIdentifier, 0, len(item.Identifiers))
		for _, id := range item.Identifiers {
			identifiers = append(identifiers, OpsIdentifier{Type: id.Type, Value: id.Value})
		}
		attrs := item.Attributes
		if attrs == nil {
			attrs = map[string]any{}
		}
		items = append(items, OpsOrderItem{
			ExternalLineID:    item.ExternalLineID,
			ExternalListingID: item.ExternalListingID,
			ExternalItemID:    item.ExternalItemID,
			Title:             item.Title,
			SellerSKU:         item.SellerSKU,
			Identifiers:       identifiers,
			Quantity:          item.Quantity,
			UnitPriceMinor:    item.UnitPriceMinor,
			Currency:          item.Currency,
			Attributes:        attrs,
		})
	}
	addr := order.ShippingAddress
	return OpsOrder{
		ID:              order.ID,
		ExternalOrderID: order.ExternalOrderID,
		Status:          order.Status,
		Currency:        order.Currency,
		SubtotalMinor:   order.SubtotalMinor,
		ShippingMinor:   order.ShippingMinor,
		TaxMinor:        order.TaxMinor,
		TotalMinor:      order.TotalMinor,
		BuyerName:       order.BuyerName,
		ShippingAddress: OpsShippingAddress{
			Name:       addr.Name,
			Line1:      addr.Line1,
			Line2:      addr.Line2,
			City:       addr.City,
			State:      addr.State,
			PostalCode: addr.PostalCode,
			Country:    addr.Country,
		},
		PlacedAt: order.PlacedAt,
		Items:    items,
	}
}
