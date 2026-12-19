package amazonsp

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/amazon-sp-go/api/catalogitems20220401"
	"github.com/luozhouyang/amazon-sp-go/api/financesv0"
	"github.com/luozhouyang/amazon-sp-go/api/listingsitems20210801"
	"github.com/luozhouyang/amazon-sp-go/api/ordersv0"
	"github.com/luozhouyang/amazon-sp-go/api/productpricingv0"
	"github.com/luozhouyang/amazon-sp-go/api/reports20210630"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
)

var operationSchemas = map[string]map[string]any{
	"sellers.getMarketplaceParticipations": {
		"type": "object", "properties": map[string]any{},
	},
	"sellers.getAccount": {
		"type": "object", "properties": map[string]any{},
	},
	"orders.getOrders": {
		"type": "object",
		"properties": map[string]any{
			"marketplaceIds":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"createdAfter":      map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"createdBefore":     map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"lastUpdatedAfter":  map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"lastUpdatedBefore": map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"orderStatuses":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"nextToken":         map[string]any{"type": "string"},
			"maxResultsPerPage": map[string]any{"type": "integer"},
		},
		"required": []string{"marketplaceIds"},
	},
	"orders.getOrder": {
		"type":       "object",
		"properties": map[string]any{"orderId": map[string]any{"type": "string"}},
		"required":   []string{"orderId"},
	},
	"orders.getOrderItems": {
		"type": "object",
		"properties": map[string]any{
			"orderId":   map[string]any{"type": "string"},
			"nextToken": map[string]any{"type": "string"},
		},
		"required": []string{"orderId"},
	},
	"orders.getOrderAddress": {
		"type":       "object",
		"properties": map[string]any{"orderId": map[string]any{"type": "string"}},
		"required":   []string{"orderId"},
	},
	"orders.getOrderBuyerInfo": {
		"type":       "object",
		"properties": map[string]any{"orderId": map[string]any{"type": "string"}},
		"required":   []string{"orderId"},
	},
	"catalog.searchCatalogItems": {
		"type": "object",
		"properties": map[string]any{
			"marketplaceIds": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"identifiers":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"keywords":       map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"pageToken":      map[string]any{"type": "string"},
			"pageSize":       map[string]any{"type": "integer"},
		},
		"required": []string{"marketplaceIds"},
	},
	"catalog.getCatalogItem": {
		"type": "object",
		"properties": map[string]any{
			"asin":           map[string]any{"type": "string"},
			"marketplaceIds": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
		},
		"required": []string{"asin", "marketplaceIds"},
	},
	"listings.getListingsItem": {
		"type": "object",
		"properties": map[string]any{
			"sellerId":       map[string]any{"type": "string"},
			"sku":            map[string]any{"type": "string"},
			"marketplaceIds": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
		},
		"required": []string{"sellerId", "sku", "marketplaceIds"},
	},
	"reports.getReports": {
		"type": "object",
		"properties": map[string]any{
			"reportTypes":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"marketplaceIds": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"nextToken":      map[string]any{"type": "string"},
		},
	},
	"pricing.getItemOffers": {
		"type": "object",
		"properties": map[string]any{
			"asin":          map[string]any{"type": "string"},
			"marketplaceId": map[string]any{"type": "string"},
			"itemCondition": map[string]any{"type": "string", "default": "New"},
		},
		"required": []string{"asin", "marketplaceId"},
	},
	"finances.listFinancialEvents": {
		"type": "object",
		"properties": map[string]any{
			"postedAfter":  map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"postedBefore": map[string]any{"type": "string", "description": "ISO 8601 timestamp"},
			"nextToken":    map[string]any{"type": "string"},
		},
	},
}

func (a *Adapter) schemaResponse(target string) (integrations.ProviderCallResponse, error) {
	schema, ok := operationSchemas[target]
	if !ok {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "unsupported Amazon SP-API target", apperr.WithRetryable(false))
	}
	payload, err := json.Marshal(map[string]any{
		"target": target, "inputSchema": schema, "provider": "amazon_sp",
	})
	if err != nil {
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInternal, "failed to encode response")
	}
	return integrations.ProviderCallResponse{Payload: payload, FetchedAt: a.now().UTC()}, nil
}

func decodeInput(input map[string]any, dst any) error {
	if input == nil {
		input = map[string]any{}
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return apperr.New(integrations.CodeInvalidInput, "Amazon SP-API input is invalid", apperr.WithRetryable(false))
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return apperr.New(integrations.CodeInvalidInput, "Amazon SP-API input is invalid", apperr.WithRetryable(false))
	}
	return nil
}

func invalidInput(message string) error {
	return apperr.New(integrations.CodeInvalidInput, message, apperr.WithRetryable(false))
}

func requireString(value, name string) error {
	if strings.TrimSpace(value) == "" {
		return invalidInput(name + " is required")
	}
	return nil
}

func requireStrings(values []string, name string) error {
	if len(values) == 0 {
		return invalidInput(name + " is required")
	}
	return nil
}

func enumSlice[T ~string](values []string) *[]T {
	if len(values) == 0 {
		return nil
	}
	out := make([]T, len(values))
	for i, value := range values {
		out[i] = T(strings.TrimSpace(value))
	}
	return &out
}

func optionalEnum[T ~string](value *string) *T {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil
	}
	out := T(strings.TrimSpace(*value))
	return &out
}

func parseOptionalTime(value *string, name string) (*time.Time, error) {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(*value))
	if err != nil {
		return nil, invalidInput(name + " must be an RFC3339 timestamp")
	}
	return &parsed, nil
}

func (a *Adapter) runOperation(ctx context.Context, client *spapi.Client, target string, input map[string]any) (integrations.ProviderCallResponse, error) {
	switch target {
	case "sellers.getMarketplaceParticipations":
		resp, err := client.Sellers.GetMarketplaceParticipationsWithResponse(ctx)
		if resp == nil {
			return integrations.ProviderCallResponse{}, mapSPAPIError(err)
		}
		return a.handleResponse(resp.HTTPResponse, resp.Body, err)
	case "sellers.getAccount":
		resp, err := client.Sellers.GetAccountWithResponse(ctx)
		if resp == nil {
			return integrations.ProviderCallResponse{}, mapSPAPIError(err)
		}
		return a.handleResponse(resp.HTTPResponse, resp.Body, err)
	case "orders.getOrders":
		return a.getOrders(ctx, client, input)
	case "orders.getOrder":
		return a.getOrder(ctx, client, input)
	case "orders.getOrderItems":
		return a.getOrderItems(ctx, client, input)
	case "orders.getOrderAddress":
		return a.getOrderAddress(ctx, client, input)
	case "orders.getOrderBuyerInfo":
		return a.getOrderBuyerInfo(ctx, client, input)
	case "catalog.searchCatalogItems":
		return a.searchCatalogItems(ctx, client, input)
	case "catalog.getCatalogItem":
		return a.getCatalogItem(ctx, client, input)
	case "listings.getListingsItem":
		return a.getListingsItem(ctx, client, input)
	case "reports.getReports":
		return a.getReports(ctx, client, input)
	case "pricing.getItemOffers":
		return a.getItemOffers(ctx, client, input)
	case "finances.listFinancialEvents":
		return a.listFinancialEvents(ctx, client, input)
	default:
		return integrations.ProviderCallResponse{}, apperr.New(integrations.CodeInvalidInput, "unsupported Amazon SP-API target", apperr.WithRetryable(false))
	}
}

type getOrdersInput struct {
	MarketplaceIds                  []string `json:"marketplaceIds"`
	CreatedAfter                    *string  `json:"createdAfter"`
	CreatedBefore                   *string  `json:"createdBefore"`
	LastUpdatedAfter                *string  `json:"lastUpdatedAfter"`
	LastUpdatedBefore               *string  `json:"lastUpdatedBefore"`
	OrderStatuses                   []string `json:"orderStatuses"`
	FulfillmentChannels             []string `json:"fulfillmentChannels"`
	PaymentMethods                  []string `json:"paymentMethods"`
	BuyerEmail                      *string  `json:"buyerEmail"`
	SellerOrderId                   *string  `json:"sellerOrderId"`
	MaxResultsPerPage               *int     `json:"maxResultsPerPage"`
	EasyShipShipmentStatuses        []string `json:"easyShipShipmentStatuses"`
	ElectronicInvoiceStatuses       []string `json:"electronicInvoiceStatuses"`
	NextToken                       *string  `json:"nextToken"`
	AmazonOrderIds                  []string `json:"amazonOrderIds"`
	ActualFulfillmentSupplySourceId *string  `json:"actualFulfillmentSupplySourceId"`
	IsISPU                          *bool    `json:"isIspu"`
	StoreChainStoreId               *string  `json:"storeChainStoreId"`
	EarliestDeliveryDateBefore      *string  `json:"earliestDeliveryDateBefore"`
	EarliestDeliveryDateAfter       *string  `json:"earliestDeliveryDateAfter"`
	LatestDeliveryDateBefore        *string  `json:"latestDeliveryDateBefore"`
	LatestDeliveryDateAfter         *string  `json:"latestDeliveryDateAfter"`
}

func (a *Adapter) getOrders(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in getOrdersInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireStrings(in.MarketplaceIds, "marketplaceIds"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &ordersv0.GetOrdersParams{
		MarketplaceIds:                  in.MarketplaceIds,
		CreatedAfter:                    in.CreatedAfter,
		CreatedBefore:                   in.CreatedBefore,
		LastUpdatedAfter:                in.LastUpdatedAfter,
		LastUpdatedBefore:               in.LastUpdatedBefore,
		OrderStatuses:                   enumSlice[string](in.OrderStatuses),
		FulfillmentChannels:             enumSlice[string](in.FulfillmentChannels),
		PaymentMethods:                  enumSlice[string](in.PaymentMethods),
		BuyerEmail:                      in.BuyerEmail,
		SellerOrderID:                   in.SellerOrderId,
		MaxResultsPerPage:               in.MaxResultsPerPage,
		EasyShipShipmentStatuses:        enumSlice[string](in.EasyShipShipmentStatuses),
		ElectronicInvoiceStatuses:       enumSlice[string](in.ElectronicInvoiceStatuses),
		NextToken:                       in.NextToken,
		AmazonOrderIds:                  enumSlice[string](in.AmazonOrderIds),
		ActualFulfillmentSupplySourceID: in.ActualFulfillmentSupplySourceId,
		IsISPU:                          in.IsISPU,
		StoreChainStoreID:               in.StoreChainStoreId,
		EarliestDeliveryDateBefore:      in.EarliestDeliveryDateBefore,
		EarliestDeliveryDateAfter:       in.EarliestDeliveryDateAfter,
		LatestDeliveryDateBefore:        in.LatestDeliveryDateBefore,
		LatestDeliveryDateAfter:         in.LatestDeliveryDateAfter,
	}
	resp, err := client.OrdersV0.GetOrdersWithResponse(ctx, params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type orderIDInput struct {
	OrderID   string  `json:"orderId"`
	NextToken *string `json:"nextToken"`
}

func (a *Adapter) getOrder(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in orderIDInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.OrderID, "orderId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	resp, err := client.OrdersV0.GetOrderWithResponse(ctx, strings.TrimSpace(in.OrderID))
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

func (a *Adapter) getOrderItems(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in orderIDInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.OrderID, "orderId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	resp, err := client.OrdersV0.GetOrderItemsWithResponse(ctx, strings.TrimSpace(in.OrderID), &ordersv0.GetOrderItemsParams{NextToken: in.NextToken})
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

func (a *Adapter) getOrderAddress(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in orderIDInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.OrderID, "orderId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	resp, err := client.OrdersV0.GetOrderAddressWithResponse(ctx, strings.TrimSpace(in.OrderID))
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

func (a *Adapter) getOrderBuyerInfo(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in orderIDInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.OrderID, "orderId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	resp, err := client.OrdersV0.GetOrderBuyerInfoWithResponse(ctx, strings.TrimSpace(in.OrderID))
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type searchCatalogItemsInput struct {
	MarketplaceIds    []string `json:"marketplaceIds"`
	Identifiers       []string `json:"identifiers"`
	IdentifiersType   *string  `json:"identifiersType"`
	IncludedData      []string `json:"includedData"`
	Locale            *string  `json:"locale"`
	SellerId          *string  `json:"sellerId"`
	Keywords          []string `json:"keywords"`
	BrandNames        []string `json:"brandNames"`
	ClassificationIds []string `json:"classificationIds"`
	PageSize          *int     `json:"pageSize"`
	PageToken         *string  `json:"pageToken"`
	KeywordsLocale    *string  `json:"keywordsLocale"`
}

func (a *Adapter) searchCatalogItems(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in searchCatalogItemsInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireStrings(in.MarketplaceIds, "marketplaceIds"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &catalogitems20220401.SearchCatalogItemsParams{
		MarketplaceIds:    in.MarketplaceIds,
		Identifiers:       enumSlice[string](in.Identifiers),
		IdentifiersType:   optionalEnum[catalogitems20220401.SearchCatalogItemsParamsIdentifiersType](in.IdentifiersType),
		IncludedData:      enumSlice[catalogitems20220401.SearchCatalogItemsParamsIncludedData](in.IncludedData),
		Locale:            in.Locale,
		SellerID:          in.SellerId,
		Keywords:          enumSlice[string](in.Keywords),
		BrandNames:        enumSlice[string](in.BrandNames),
		ClassificationIds: enumSlice[string](in.ClassificationIds),
		PageSize:          in.PageSize,
		PageToken:         in.PageToken,
		KeywordsLocale:    in.KeywordsLocale,
	}
	resp, err := client.CatalogItems20220401.SearchCatalogItemsWithResponse(ctx, params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type getCatalogItemInput struct {
	ASIN           string   `json:"asin"`
	MarketplaceIds []string `json:"marketplaceIds"`
	IncludedData   []string `json:"includedData"`
	Locale         *string  `json:"locale"`
}

func (a *Adapter) getCatalogItem(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in getCatalogItemInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.ASIN, "asin"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireStrings(in.MarketplaceIds, "marketplaceIds"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &catalogitems20220401.GetCatalogItemParams{
		MarketplaceIds: in.MarketplaceIds,
		IncludedData:   enumSlice[catalogitems20220401.GetCatalogItemParamsIncludedData](in.IncludedData),
		Locale:         in.Locale,
	}
	resp, err := client.CatalogItems20220401.GetCatalogItemWithResponse(ctx, strings.TrimSpace(in.ASIN), params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type getListingsItemInput struct {
	SellerId       string   `json:"sellerId"`
	SKU            string   `json:"sku"`
	MarketplaceIds []string `json:"marketplaceIds"`
	IncludedData   []string `json:"includedData"`
	IssueLocale    *string  `json:"issueLocale"`
}

func (a *Adapter) getListingsItem(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in getListingsItemInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.SellerId, "sellerId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.SKU, "sku"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireStrings(in.MarketplaceIds, "marketplaceIds"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &listingsitems20210801.GetListingsItemParams{
		MarketplaceIds: in.MarketplaceIds,
		IssueLocale:    in.IssueLocale,
		IncludedData:   enumSlice[listingsitems20210801.GetListingsItemParamsIncludedData](in.IncludedData),
	}
	resp, err := client.ListingsItems20210801.GetListingsItemWithResponse(ctx, strings.TrimSpace(in.SellerId), strings.TrimSpace(in.SKU), params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type getReportsInput struct {
	ReportTypes        []string `json:"reportTypes"`
	ProcessingStatuses []string `json:"processingStatuses"`
	MarketplaceIds     []string `json:"marketplaceIds"`
	PageSize           *int     `json:"pageSize"`
	CreatedSince       *string  `json:"createdSince"`
	CreatedUntil       *string  `json:"createdUntil"`
	NextToken          *string  `json:"nextToken"`
}

func (a *Adapter) getReports(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in getReportsInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	createdSince, err := parseOptionalTime(in.CreatedSince, "createdSince")
	if err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	createdUntil, err := parseOptionalTime(in.CreatedUntil, "createdUntil")
	if err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &reports20210630.GetReportsParams{
		ReportTypes:        enumSlice[string](in.ReportTypes),
		ProcessingStatuses: enumSlice[reports20210630.GetReportsParamsProcessingStatuses](in.ProcessingStatuses),
		MarketplaceIds:     enumSlice[string](in.MarketplaceIds),
		PageSize:           in.PageSize,
		CreatedSince:       createdSince,
		CreatedUntil:       createdUntil,
		NextToken:          in.NextToken,
	}
	resp, err := client.Reports20210630.GetReportsWithResponse(ctx, params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type getItemOffersInput struct {
	ASIN          string  `json:"asin"`
	MarketplaceId string  `json:"marketplaceId"`
	ItemCondition *string `json:"itemCondition"`
	CustomerType  *string `json:"customerType"`
}

func (a *Adapter) getItemOffers(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in getItemOffersInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.ASIN, "asin"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	if err := requireString(in.MarketplaceId, "marketplaceId"); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	condition := "New"
	if in.ItemCondition != nil && strings.TrimSpace(*in.ItemCondition) != "" {
		condition = strings.TrimSpace(*in.ItemCondition)
	}
	params := &productpricingv0.GetItemOffersParams{
		MarketplaceID: strings.TrimSpace(in.MarketplaceId),
		ItemCondition: productpricingv0.GetItemOffersParamsItemCondition(condition),
		CustomerType:  optionalEnum[productpricingv0.GetItemOffersParamsCustomerType](in.CustomerType),
	}
	resp, err := client.ProductPricingV0.GetItemOffersWithResponse(ctx, strings.TrimSpace(in.ASIN), params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}

type listFinancialEventsInput struct {
	MaxResultsPerPage *int32  `json:"maxResultsPerPage"`
	PostedAfter       *string `json:"postedAfter"`
	PostedBefore      *string `json:"postedBefore"`
	NextToken         *string `json:"nextToken"`
}

func (a *Adapter) listFinancialEvents(ctx context.Context, client *spapi.Client, input map[string]any) (integrations.ProviderCallResponse, error) {
	var in listFinancialEventsInput
	if err := decodeInput(input, &in); err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	postedAfter, err := parseOptionalTime(in.PostedAfter, "postedAfter")
	if err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	postedBefore, err := parseOptionalTime(in.PostedBefore, "postedBefore")
	if err != nil {
		return integrations.ProviderCallResponse{}, err
	}
	params := &financesv0.ListFinancialEventsParams{
		MaxResultsPerPage: in.MaxResultsPerPage,
		PostedAfter:       postedAfter,
		PostedBefore:      postedBefore,
		NextToken:         in.NextToken,
	}
	resp, err := client.FinancesV0.ListFinancialEventsWithResponse(ctx, params)
	if resp == nil {
		return integrations.ProviderCallResponse{}, mapSPAPIError(err)
	}
	return a.handleResponse(resp.HTTPResponse, resp.Body, err)
}
