package integration

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/amazon-sp-go/api/ordersv0"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// ListOrders implements ChannelAdapter using Amazon SP-API Orders v0
// GetOrders (GET /orders/v0/orders).
func (a *AmazonAdapter) ListOrders(ctx context.Context, cred ConnectionCredential, q OrderQuery) (OrderPage, error) {
	creds, err := amazonCredentialsFromCredential(cred)
	if err != nil {
		return OrderPage{}, err
	}
	marketplaceID := amazonOrdersMarketplaceID(cred, creds)
	if marketplaceID == "" {
		return OrderPage{}, apperr.New(apperr.CodeInvalidInput, "amazon marketplace id is required", apperr.WithRetryable(false))
	}
	statuses, err := amazonOrderStatuses(q.Status)
	if err != nil {
		return OrderPage{}, err
	}
	client, err := a.newClient(creds)
	if err != nil {
		return OrderPage{}, err
	}

	since := q.Since
	if since.IsZero() {
		since = amazonOrdersNow(a).AddDate(0, 0, -30)
	}
	createdAfter := since.UTC().Format(time.RFC3339)
	limit := amazonPageLimit(q.Limit)
	params := &ordersv0.GetOrdersParams{
		CreatedAfter:      &createdAfter,
		MarketplaceIds:    []string{marketplaceID},
		OrderStatuses:     statuses,
		MaxResultsPerPage: &limit,
	}
	if cursor := strings.TrimSpace(q.Cursor); cursor != "" {
		params.NextToken = &cursor
	}

	resp, err := client.OrdersV0.GetOrdersWithResponse(ctx, params)
	if err != nil {
		return OrderPage{}, wrapAmazonTransportError(err)
	}
	if resp == nil {
		return OrderPage{}, decodeError("amazon orders", errors.New("empty response"))
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return OrderPage{}, err
	}
	if resp.JSON200 == nil || resp.JSON200.Payload == nil {
		return OrderPage{}, decodeError("amazon orders", errors.New("empty response body"))
	}

	payload := resp.JSON200.Payload
	orders := make([]Order, 0, len(payload.Orders))
	for _, raw := range payload.Orders {
		orders = append(orders, amazonOrdersNormalizeOrder(raw))
	}
	nextCursor := ""
	if payload.NextToken != nil {
		nextCursor = strings.TrimSpace(*payload.NextToken)
	}
	return OrderPage{Orders: orders, NextCursor: nextCursor}, nil
}

// GetOrder implements ChannelAdapter using Amazon SP-API Orders v0
// GetOrder/GetOrderItems/GetOrderBuyerInfo/GetOrderAddress.
func (a *AmazonAdapter) GetOrder(ctx context.Context, cred ConnectionCredential, externalOrderID string) (OrderDetail, error) {
	orderID := strings.TrimSpace(externalOrderID)
	if orderID == "" {
		return Order{}, apperr.New(apperr.CodeInvalidInput, "amazon order id is required", apperr.WithRetryable(false))
	}
	creds, err := amazonCredentialsFromCredential(cred)
	if err != nil {
		return Order{}, err
	}
	client, err := a.newClient(creds)
	if err != nil {
		return Order{}, err
	}

	orderResp, err := client.OrdersV0.GetOrderWithResponse(ctx, orderID)
	if err != nil {
		return Order{}, wrapAmazonTransportError(err)
	}
	if orderResp == nil {
		return Order{}, decodeError("amazon order", errors.New("empty response"))
	}
	if err := ensureAmazonResponse(orderResp.HTTPResponse, orderResp.Body); err != nil {
		return Order{}, err
	}
	if orderResp.JSON200 == nil || orderResp.JSON200.Payload == nil {
		return Order{}, decodeError("amazon order", errors.New("empty response body"))
	}
	rawOrder := orderResp.JSON200.Payload

	rawItems, err := amazonOrdersFetchItems(ctx, client, orderID)
	if err != nil {
		return Order{}, err
	}

	buyerName := ""
	if rawOrder.BuyerInfo != nil {
		buyerName = amazonOrdersString(rawOrder.BuyerInfo.BuyerName)
	}
	if rawOrder.BuyerInfo == nil || buyerName == "" {
		buyerResp, err := client.OrdersV0.GetOrderBuyerInfoWithResponse(ctx, orderID)
		if err != nil {
			return Order{}, wrapAmazonTransportError(err)
		}
		if buyerResp == nil {
			return Order{}, decodeError("amazon order buyer info", errors.New("empty response"))
		}
		if err := ensureAmazonResponse(buyerResp.HTTPResponse, buyerResp.Body); err != nil {
			if !amazonOrdersSupplementalDegradable(buyerResp.HTTPResponse, err) {
				return Order{}, err
			}
		} else if buyerResp.JSON200 != nil && buyerResp.JSON200.Payload != nil {
			buyerName = amazonOrdersString(buyerResp.JSON200.Payload.BuyerName)
		}
	}

	address := amazonOrdersMapAddress(rawOrder.ShippingAddress)
	if rawOrder.ShippingAddress == nil {
		addressResp, err := client.OrdersV0.GetOrderAddressWithResponse(ctx, orderID)
		if err != nil {
			return Order{}, wrapAmazonTransportError(err)
		}
		if addressResp == nil {
			return Order{}, decodeError("amazon order address", errors.New("empty response"))
		}
		if err := ensureAmazonResponse(addressResp.HTTPResponse, addressResp.Body); err != nil {
			if !amazonOrdersSupplementalDegradable(addressResp.HTTPResponse, err) {
				return Order{}, err
			}
		} else if addressResp.JSON200 != nil && addressResp.JSON200.Payload != nil && addressResp.JSON200.Payload.ShippingAddress != nil {
			address = amazonOrdersMapAddress(addressResp.JSON200.Payload.ShippingAddress)
		}
	}

	order := amazonOrdersNormalizeOrder(*rawOrder)
	if buyerName != "" {
		order.BuyerName = buyerName
	} else if order.ShippingAddress.Name != "" {
		order.BuyerName = order.ShippingAddress.Name
	}
	order.ShippingAddress = address

	items := make([]OrderItem, 0, len(rawItems))
	for _, rawItem := range rawItems {
		items = append(items, amazonOrdersMapItem(rawItem, order.Currency))
	}
	if order.Currency == "" {
		for _, item := range items {
			if strings.TrimSpace(item.Currency) != "" {
				order.Currency = item.Currency
				break
			}
		}
	}
	orderCurrency := strings.ToUpper(strings.TrimSpace(order.Currency))
	var subtotalMinor, shippingMinor, taxMinor int64
	for _, item := range items {
		itemCurrency := strings.ToUpper(strings.TrimSpace(item.Currency))
		if orderCurrency != "" && itemCurrency != "" && itemCurrency != orderCurrency {
			continue
		}
		if item.Quantity > 0 && item.UnitPriceMinor > 0 {
			subtotalMinor += item.UnitPriceMinor * int64(item.Quantity)
		}
		attrs := item.Attributes
		if shippingCurrency, _ := attrs["shippingPriceCurrency"].(string); amazonOrdersCurrencyMatches(shippingCurrency, orderCurrency) {
			if value, ok := amazonOrdersAttributeMinor(attrs, "shippingPriceMinor"); ok && value > 0 {
				shippingMinor += value
			}
		}
		if taxCurrency, _ := attrs["itemTaxCurrency"].(string); amazonOrdersCurrencyMatches(taxCurrency, orderCurrency) {
			if value, ok := amazonOrdersAttributeMinor(attrs, "itemTaxMinor"); ok && value > 0 {
				taxMinor += value
			}
		}
	}
	order.SubtotalMinor = subtotalMinor
	order.ShippingMinor = shippingMinor
	order.TaxMinor = taxMinor
	order.Items = items
	return order, nil
}

// PushFulfillment implements ChannelAdapter using Amazon SP-API Orders v0
// ConfirmShipment (POST /orders/v0/orders/{orderId}/shipmentConfirmation).
func (a *AmazonAdapter) PushFulfillment(ctx context.Context, cred ConnectionCredential, externalOrderID string, input FulfillmentInput) error {
	orderID := strings.TrimSpace(externalOrderID)
	if orderID == "" {
		return apperr.New(apperr.CodeInvalidInput, "amazon order id is required", apperr.WithRetryable(false))
	}
	carrier := strings.TrimSpace(input.Carrier)
	if carrier == "" {
		return apperr.New(apperr.CodeInvalidInput, "carrier is required", apperr.WithRetryable(false))
	}
	trackingNumber := strings.TrimSpace(input.TrackingNumber)
	if trackingNumber == "" {
		return apperr.New(apperr.CodeInvalidInput, "tracking number is required", apperr.WithRetryable(false))
	}
	creds, err := amazonCredentialsFromCredential(cred)
	if err != nil {
		return err
	}
	marketplaceID := amazonOrdersMarketplaceID(cred, creds)
	if marketplaceID == "" {
		return apperr.New(apperr.CodeInvalidInput, "amazon marketplace id is required", apperr.WithRetryable(false))
	}
	client, err := a.newClient(creds)
	if err != nil {
		return err
	}

	rawItems, err := amazonOrdersFetchItems(ctx, client, orderID)
	if err != nil {
		return err
	}
	if len(rawItems) == 0 {
		return apperr.New(
			apperr.CodeInvalidInput,
			"amazon order has no items to confirm shipment",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"orderId": orderID}),
		)
	}
	confirmItems := make(ordersv0.ConfirmShipmentOrderItemsList, 0, len(rawItems))
	for _, item := range rawItems {
		confirmItems = append(confirmItems, ordersv0.ConfirmShipmentOrderItem{
			OrderItemID: item.OrderItemID,
			Quantity:    item.QuantityOrdered,
		})
	}
	body := ordersv0.ConfirmShipmentRequest{
		MarketplaceID: marketplaceID,
		PackageDetail: ordersv0.PackageDetail{
			CarrierCode:        amazonCarrierCode(carrier),
			CarrierName:        amazonCarrierName(carrier),
			OrderItems:         confirmItems,
			PackageReferenceID: "1",
			ShipDate:           amazonOrdersNow(a),
			TrackingNumber:     trackingNumber,
		},
	}
	resp, err := client.OrdersV0.ConfirmShipmentWithResponse(ctx, orderID, body)
	if err != nil {
		return wrapAmazonTransportError(err)
	}
	if resp == nil {
		return decodeError("amazon confirm shipment", errors.New("empty response"))
	}
	return ensureAmazonResponse(resp.HTTPResponse, resp.Body)
}

// GetAdMetrics returns capability unavailable because Amazon ads access is not
// enabled for this integration.
func (a *AmazonAdapter) GetAdMetrics(ctx context.Context, cred ConnectionCredential, q AdMetricsQuery) (AdMetricsResult, error) {
	return AdMetricsResult{}, CapabilityUnavailableError("adsRead")
}

func amazonOrdersNow(a *AmazonAdapter) time.Time {
	if a != nil && a.now != nil {
		return a.now().UTC()
	}
	return time.Now().UTC()
}

func amazonOrdersMarketplaceID(cred ConnectionCredential, creds amazonCredentials) string {
	if marketplaceID := strings.TrimSpace(cred.Marketplace); marketplaceID != "" {
		return marketplaceID
	}
	if marketplaceID := strings.TrimSpace(cred.Credentials["marketplaceId"]); marketplaceID != "" {
		return marketplaceID
	}
	return strings.TrimSpace(creds.MarketplaceID)
}

func amazonOrderStatuses(status string) (*[]string, error) {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "":
		return nil, nil
	case "pending":
		values := []string{string(ordersv0.OrderOrderStatusPending), string(ordersv0.OrderOrderStatusPendingAvailability)}
		return &values, nil
	case "paid", "processing":
		values := []string{
			string(ordersv0.OrderOrderStatusUnshipped),
			"Unfulfilled",
			string(ordersv0.OrderOrderStatusInvoiceUnconfirmed),
		}
		return &values, nil
	case "shipped", "delivered":
		values := []string{string(ordersv0.OrderOrderStatusShipped), string(ordersv0.OrderOrderStatusPartiallyShipped)}
		return &values, nil
	case "cancelled", "canceled":
		values := []string{string(ordersv0.OrderOrderStatusCanceled)}
		return &values, nil
	case "refunded":
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"amazon orders v0 does not support refunded status filtering",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"status": status}),
		)
	default:
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported amazon order status: "+strings.TrimSpace(status),
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"status": status}),
		)
	}
}

func normalizeAmazonOrderStatus(status string) string {
	switch strings.TrimSpace(status) {
	case "Pending", "PendingAvailability":
		return "pending"
	case "Unshipped", "Unfulfilled", "InvoiceUnconfirmed":
		return "processing"
	case "PartiallyShipped", "Shipped":
		return "shipped"
	case "Canceled":
		return "cancelled"
	default:
		return strings.ToLower(strings.TrimSpace(status))
	}
}

func amazonCarrierCode(carrier string) string {
	normalized := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(carrier)), " "))
	switch normalized {
	case "usps", "us postal", "us postal service", "u.s. postal service":
		return "USPS"
	case "ups":
		return "UPS"
	case "fedex", "fed ex":
		return "FedEx"
	case "dhl":
		return "DHL"
	default:
		return "Other"
	}
}

func amazonCarrierName(carrier string) *string {
	if amazonCarrierCode(carrier) != "Other" {
		return nil
	}
	trimmed := strings.TrimSpace(carrier)
	return &trimmed
}

func amazonOrdersFetchItems(ctx context.Context, client *spapi.Client, orderID string) ([]ordersv0.OrderItem, error) {
	var items []ordersv0.OrderItem
	var nextToken *string
	for {
		params := &ordersv0.GetOrderItemsParams{NextToken: nextToken}
		resp, err := client.OrdersV0.GetOrderItemsWithResponse(ctx, orderID, params)
		if err != nil {
			return nil, wrapAmazonTransportError(err)
		}
		if resp == nil {
			return nil, decodeError("amazon order items", errors.New("empty response"))
		}
		if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
			return nil, err
		}
		if resp.JSON200 == nil || resp.JSON200.Payload == nil {
			return nil, decodeError("amazon order items", errors.New("empty response body"))
		}
		payload := resp.JSON200.Payload
		items = append(items, payload.OrderItems...)
		if payload.NextToken == nil || strings.TrimSpace(*payload.NextToken) == "" {
			break
		}
		token := strings.TrimSpace(*payload.NextToken)
		nextToken = &token
	}
	return items, nil
}

func amazonOrdersNormalizeOrder(raw ordersv0.Order) Order {
	orderID := strings.TrimSpace(raw.AmazonOrderID)
	var totalMinor int64
	currency := ""
	if raw.OrderTotal != nil {
		currency = amazonOrdersString(raw.OrderTotal.CurrencyCode)
		if amount := amazonOrdersString(raw.OrderTotal.Amount); amount != "" {
			if parsed, err := parseAmazonAmountMinor(amount); err == nil {
				totalMinor = parsed
			}
		}
	}
	buyerName := ""
	if raw.BuyerInfo != nil {
		buyerName = amazonOrdersString(raw.BuyerInfo.BuyerName)
	}
	return Order{
		ID:              orderID,
		ExternalOrderID: orderID,
		Status:          normalizeAmazonOrderStatus(string(raw.OrderStatus)),
		Currency:        currency,
		TotalMinor:      totalMinor,
		BuyerName:       buyerName,
		ShippingAddress: amazonOrdersMapAddress(raw.ShippingAddress),
		PlacedAt:        strings.TrimSpace(raw.PurchaseDate),
		Items:           []OrderItem{},
	}
}

func amazonOrdersMapAddress(address *ordersv0.Address) ShippingAddress {
	if address == nil {
		return ShippingAddress{}
	}
	return ShippingAddress{
		Name:       amazonOrdersString(address.Name),
		Line1:      amazonOrdersString(address.AddressLine1),
		Line2:      amazonOrdersString(address.AddressLine2),
		City:       amazonOrdersString(address.City),
		State:      amazonOrdersString(address.StateOrRegion),
		PostalCode: amazonOrdersString(address.PostalCode),
		Country:    amazonOrdersString(address.CountryCode),
	}
}

func amazonOrdersMapItem(raw ordersv0.OrderItem, orderCurrency string) OrderItem {
	asin := strings.TrimSpace(raw.ASIN)
	sku := amazonOrdersString(raw.SellerSKU)
	title := amazonOrdersString(raw.Title)
	identifiers := make([]Identifier, 0, 2)
	if asin != "" {
		identifiers = append(identifiers, Identifier{Type: "asin", Value: asin})
	}
	if sku != "" {
		identifiers = append(identifiers, Identifier{Type: "sku", Value: sku})
	}
	attributes := map[string]any{}
	if raw.OrderItemID != "" {
		attributes["orderItemId"] = raw.OrderItemID
	}
	if asin != "" {
		attributes["asin"] = asin
	}
	if sku != "" {
		attributes["sku"] = sku
	}
	if title != "" {
		attributes["title"] = title
	}
	attributes["quantityOrdered"] = raw.QuantityOrdered

	currency := strings.TrimSpace(orderCurrency)
	unitPriceMinor := int64(0)
	itemPriceMinor, itemPriceRaw, itemPriceCurrency, itemPriceOK := amazonOrdersMoney(raw.ItemPrice)
	if itemPriceCurrency != "" {
		currency = itemPriceCurrency
	}
	if itemPriceRaw != "" {
		attributes["itemPrice"] = itemPriceRaw
	}
	if itemPriceOK {
		unitPriceMinor = itemPriceMinor
		attributes["itemPriceMinor"] = itemPriceMinor
	}

	if taxMinor, taxRaw, taxCurrency, ok := amazonOrdersMoney(raw.ItemTax); taxRaw != "" {
		attributes["itemTax"] = taxRaw
		if taxCurrency != "" {
			attributes["itemTaxCurrency"] = taxCurrency
		}
		if ok {
			attributes["itemTaxMinor"] = taxMinor
		}
	}
	if shippingMinor, shippingRaw, shippingCurrency, ok := amazonOrdersMoney(raw.ShippingPrice); shippingRaw != "" {
		attributes["shippingPrice"] = shippingRaw
		if shippingCurrency != "" {
			attributes["shippingPriceCurrency"] = shippingCurrency
		}
		if ok {
			attributes["shippingPriceMinor"] = shippingMinor
		}
	}
	if discountMinor, discountRaw, discountCurrency, ok := amazonOrdersMoney(raw.PromotionDiscount); discountRaw != "" {
		attributes["promotionDiscount"] = discountRaw
		if discountCurrency != "" {
			attributes["promotionDiscountCurrency"] = discountCurrency
		}
		if ok {
			attributes["promotionDiscountMinor"] = discountMinor
		}
	}
	externalListingID := asin
	externalItemID := asin
	if externalListingID == "" {
		externalListingID = sku
	}
	if externalItemID == "" {
		externalItemID = sku
	}
	return OrderItem{
		ExternalLineID:    strings.TrimSpace(raw.OrderItemID),
		ExternalListingID: externalListingID,
		ExternalItemID:    externalItemID,
		Title:             title,
		SellerSKU:         sku,
		Identifiers:       identifiers,
		Quantity:          raw.QuantityOrdered,
		UnitPriceMinor:    unitPriceMinor,
		Currency:          currency,
		Attributes:        attributes,
	}
}

func amazonOrdersMoney(money *ordersv0.Money) (int64, string, string, bool) {
	if money == nil {
		return 0, "", "", false
	}
	rawAmount := amazonOrdersString(money.Amount)
	currency := amazonOrdersString(money.CurrencyCode)
	if rawAmount == "" {
		return 0, "", currency, false
	}
	minor, err := parseAmazonAmountMinor(rawAmount)
	if err != nil {
		return 0, rawAmount, currency, false
	}
	return minor, rawAmount, currency, true
}

func amazonOrdersString(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}

func amazonOrdersAttributeMinor(attrs map[string]any, key string) (int64, bool) {
	if attrs == nil {
		return 0, false
	}
	value, ok := attrs[key]
	if !ok {
		return 0, false
	}
	minor, ok := value.(int64)
	return minor, ok
}

func amazonOrdersSupplementalDegradable(resp *http.Response, err error) bool {
	if resp != nil && (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound) {
		return true
	}
	var appErr *apperr.Error
	if errors.As(err, &appErr) && appErr.Context != nil {
		for _, key := range []string{"status"} {
			switch status := appErr.Context[key].(type) {
			case int:
				if status == http.StatusForbidden || status == http.StatusNotFound {
					return true
				}
			case int64:
				if status == http.StatusForbidden || status == http.StatusNotFound {
					return true
				}
			case float64:
				if int(status) == http.StatusForbidden || int(status) == http.StatusNotFound {
					return true
				}
			}
		}
	}
	return false
}

func amazonOrdersCurrencyMatches(currency, orderCurrency string) bool {
	normalized := strings.ToUpper(strings.TrimSpace(currency))
	if normalized == "" || orderCurrency == "" {
		return true
	}
	return normalized == orderCurrency
}
