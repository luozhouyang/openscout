package services

import (
	"context"
	"database/sql"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/order"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/supplier"
)

// OpsOrderItem mirrors a single order line.
type OpsOrderItem struct {
	ID             string  `json:"id"`
	OrderID        string  `json:"orderId"`
	ExternalLineID string  `json:"externalLineId"`
	OpsProductID   *string `json:"opsProductId"`
	Title          string  `json:"title"`
	SKU            *string `json:"sku"`
	Quantity       int     `json:"quantity"`
	UnitPriceMinor int64   `json:"unitPriceMinor"`
	CostMinor      *int64  `json:"costMinor"`
}

// OpsOrder mirrors a normalized platform order with its items.
type OpsOrder struct {
	ID                  string                `json:"id"`
	ConnectionID        string                `json:"connectionId"`
	ExternalOrderID     string                `json:"externalOrderId"`
	Status              string                `json:"status"`
	Currency            string                `json:"currency"`
	SubtotalMinor       int64                 `json:"subtotalMinor"`
	ShippingMinor       int64                 `json:"shippingMinor"`
	TaxMinor            int64                 `json:"taxMinor"`
	TotalMinor          int64                 `json:"totalMinor"`
	BuyerName           string                `json:"buyerName"`
	ShippingAddressJSON string                `json:"shippingAddressJson"`
	PlacedAt            string                `json:"placedAt"`
	SyncedAt            string                `json:"syncedAt"`
	CreatedAt           string                `json:"createdAt"`
	UpdatedAt           string                `json:"updatedAt"`
	Items               []OpsOrderItem        `json:"items"`
	SupplierLink        *OpsOrderSupplierLink `json:"supplierLink,omitempty"`
}

// OpsOrderListInput filters and paginates orders.
type OpsOrderListInput struct {
	ConnectionID string `json:"connectionId,omitempty"`
	Status       string `json:"status,omitempty"`
	Query        string `json:"query,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Offset       int    `json:"offset,omitempty"`
}

// OpsOrderListResult is the list response for orders.
type OpsOrderListResult struct {
	Orders []OpsOrder `json:"orders"`
}

// OpsOrdersService exposes normalized orders to Wails.
type OpsOrdersService struct {
	repo *order.Repository
	db   *sql.DB
	pii  OpsPIIStore
}

// OpsOrdersServiceOptions configures OpsOrdersService.
type OpsOrdersServiceOptions struct {
	DB       *sql.DB
	PIIStore OpsPIIStore
}

// NewOpsOrdersService creates an orders service with default options.
func NewOpsOrdersService(db *sql.DB) *OpsOrdersService {
	return NewOpsOrdersServiceWithOptions(OpsOrdersServiceOptions{DB: db})
}

// NewOpsOrdersServiceWithOptions creates an orders service.
func NewOpsOrdersServiceWithOptions(opts OpsOrdersServiceOptions) *OpsOrdersService {
	return &OpsOrdersService{repo: order.New(opts.DB), db: opts.DB, pii: opts.PIIStore}
}

func opsToOrderItem(item order.OrderItem) OpsOrderItem {
	return OpsOrderItem{
		ID:             item.ID,
		OrderID:        item.OrderID,
		ExternalLineID: item.ExternalLineID,
		OpsProductID:   item.OpsProductID,
		Title:          item.Title,
		SKU:            item.SKU,
		Quantity:       item.Quantity,
		UnitPriceMinor: item.UnitPriceMinor,
		CostMinor:      item.CostMinor,
	}
}

func opsToOrder(o order.Order) OpsOrder {
	items := make([]OpsOrderItem, 0, len(o.Items))
	for _, item := range o.Items {
		items = append(items, opsToOrderItem(item))
	}
	return OpsOrder{
		ID:                  o.ID,
		ConnectionID:        o.ConnectionID,
		ExternalOrderID:     o.ExternalOrderID,
		Status:              o.Status,
		Currency:            o.Currency,
		SubtotalMinor:       o.SubtotalMinor,
		ShippingMinor:       o.ShippingMinor,
		TaxMinor:            o.TaxMinor,
		TotalMinor:          o.TotalMinor,
		BuyerName:           o.BuyerName,
		ShippingAddressJSON: o.ShippingAddressJSON,
		PlacedAt:            o.PlacedAt,
		SyncedAt:            o.SyncedAt,
		CreatedAt:           o.CreatedAt,
		UpdatedAt:           o.UpdatedAt,
		Items:               items,
	}
}

// ListOrders lists orders matching the supplied filters.
func (s *OpsOrdersService) ListOrders(input OpsOrderListInput) (OpsOrderListResult, error) {
	if s == nil || s.repo == nil {
		return OpsOrderListResult{}, apperr.New(apperr.CodeInternal, "ops orders service is not configured")
	}
	if input.Limit < 0 {
		return OpsOrderListResult{}, invalidInput("limit must be >= 0")
	}
	if input.Offset < 0 {
		return OpsOrderListResult{}, invalidInput("offset must be >= 0")
	}
	orders, err := s.repo.ListOrders(context.Background(), order.OrderFilter{
		ConnectionID: input.ConnectionID,
		Status:       input.Status,
		Query:        input.Query,
		Limit:        input.Limit,
		Offset:       input.Offset,
	})
	if err != nil {
		return OpsOrderListResult{}, opsWrapError(err)
	}
	result := OpsOrderListResult{Orders: make([]OpsOrder, 0, len(orders))}
	for _, o := range orders {
		o.Items = nil
		out := opsToOrder(o)
		// List responses never expose full buyer PII or shipping addresses.
		out.BuyerName = opsMaskBuyerName(o.BuyerName)
		out.ShippingAddressJSON = "{}"
		link, err := s.orderSupplierLink(context.Background(), o.ID)
		if err != nil {
			return OpsOrderListResult{}, err
		}
		out.SupplierLink = link
		result.Orders = append(result.Orders, out)
	}
	return result, nil
}

func (s *OpsOrdersService) orderSupplierLink(ctx context.Context, orderID string) (*OpsOrderSupplierLink, error) {
	if s.db == nil {
		return nil, nil
	}
	link, err := supplier.New(s.db).GetOrderLink(ctx, orderID)
	if err != nil {
		if isOpsNotFound(err) {
			return nil, nil
		}
		return nil, opsWrapError(err)
	}
	converted := opsToOrderSupplierLink(*link)
	return &converted, nil
}

// GetOrder returns an order with its line items.
func (s *OpsOrdersService) GetOrder(input OpsIDInput) (OpsOrder, error) {
	if s == nil || s.repo == nil {
		return OpsOrder{}, apperr.New(apperr.CodeInternal, "ops orders service is not configured")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsOrder{}, invalidInput("id is required")
	}
	ctx := context.Background()
	o, err := s.repo.GetOrder(ctx, id)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsOrder{}, apperr.New(apperr.CodeNotFound, "order not found", apperr.WithContext(map[string]any{"id": id}))
		}
		return OpsOrder{}, opsWrapError(err)
	}
	address, err := opsDecryptShippingAddress(ctx, s.pii, o.ID, o.ShippingAddressJSON)
	if err != nil {
		return OpsOrder{}, err
	}
	o.ShippingAddressJSON = address
	out := opsToOrder(*o)
	link, err := s.orderSupplierLink(ctx, o.ID)
	if err != nil {
		return OpsOrder{}, err
	}
	out.SupplierLink = link
	return out, nil
}
