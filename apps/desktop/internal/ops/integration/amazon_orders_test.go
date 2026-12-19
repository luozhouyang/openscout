package integration

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func newAmzOrdTestFixture(t *testing.T, api http.HandlerFunc) (*AmazonAdapter, ConnectionCredential, *atomic.Int32) {
	t.Helper()
	var apiRequests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && (r.URL.Path == "/" || r.URL.Path == "/auth/o2/token") {
			amzOrdWriteJSON(w, map[string]any{
				"access_token": "amz-orders-test-token",
				"expires_in":   3600,
				"token_type":   "bearer",
			})
			return
		}
		apiRequests.Add(1)
		api(w, r)
	}))
	t.Cleanup(server.Close)
	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	cred := ConnectionCredential{
		Platform:    amazonPlatform,
		ShopID:      "SELLER-1",
		Marketplace: "ATVPDKIKX0DER",
		Credentials: map[string]string{
			"sellerId":        "SELLER-1",
			"clientId":        "amz-orders-client",
			"clientSecret":    "amz-orders-secret",
			"refreshToken":    "amz-orders-refresh",
			"accessKeyId":     "AKIAAMZORDERS",
			"secretAccessKey": "amz-orders-access-secret",
			"region":          "na",
			"marketplaceId":   "ATVPDKIKX0DER",
		},
	}
	return adapter, cred, &apiRequests
}

func amzOrdWriteJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		panic(err)
	}
}

func amzOrdWriteRawJSON(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, body)
}

func requireAmzOrdErrCode(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %q, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error with code %q, got %T: %v", want, err, err)
	}
	if appErr.Code != want {
		t.Fatalf("expected error code %q, got %q (%s)", want, appErr.Code, appErr.Message)
	}
	return appErr
}

func amzOrdQueryValues(q url.Values, key string) []string {
	out := make([]string, 0)
	for _, raw := range q[key] {
		for _, part := range strings.Split(raw, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				out = append(out, trimmed)
			}
		}
	}
	sort.Strings(out)
	return out
}

func amzOrdIdentifiersContain(identifiers []Identifier, idType, value string) bool {
	for _, identifier := range identifiers {
		if identifier.Type == idType && identifier.Value == value {
			return true
		}
	}
	return false
}

func TestAmazonOrdersListOrders(t *testing.T) {
	t.Run("query pagination status filter and normalization", func(t *testing.T) {
		var captured url.Values
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/orders/v0/orders" {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
				return
			}
			captured = r.URL.Query()
			amzOrdWriteRawJSON(w, `{
				"payload": {
					"Orders": [
						{
							"AmazonOrderId": "111-0000001-0000001",
							"PurchaseDate": "2026-12-01T10:00:00Z",
							"OrderStatus": "Unshipped",
							"OrderTotal": {"Amount": "12.34", "CurrencyCode": "USD"}
						},
						{
							"AmazonOrderId": "111-0000002-0000002",
							"PurchaseDate": "2026-12-02T11:30:00Z",
							"OrderStatus": "Shipped",
							"OrderTotal": {"Amount": "50.00", "CurrencyCode": "USD"}
						}
					],
					"NextToken": "next-page-token"
				}
			}`)
		})
		since := time.Date(2026, 12, 1, 8, 30, 0, 0, time.FixedZone("CST", 8*3600))
		page, err := adapter.ListOrders(context.Background(), cred, OrderQuery{
			Status: "processing",
			Cursor: "cursor-1",
			Limit:  17,
			Since:  since,
		})
		if err != nil {
			t.Fatalf("ListOrders returned error: %v", err)
		}
		if got := amzOrdQueryValues(captured, "MarketplaceIds"); !reflect.DeepEqual(got, []string{"ATVPDKIKX0DER"}) {
			t.Fatalf("unexpected MarketplaceIds: %v (all=%v)", got, captured)
		}
		if got := captured.Get("CreatedAfter"); got != "2026-12-01T00:30:00Z" {
			t.Fatalf("unexpected CreatedAfter: %q", got)
		}
		if got := captured.Get("MaxResultsPerPage"); got != "17" {
			t.Fatalf("unexpected MaxResultsPerPage: %q", got)
		}
		if got := captured.Get("NextToken"); got != "cursor-1" {
			t.Fatalf("unexpected NextToken: %q", got)
		}
		wantStatuses := []string{"InvoiceUnconfirmed", "Unfulfilled", "Unshipped"}
		sort.Strings(wantStatuses)
		if got := amzOrdQueryValues(captured, "OrderStatuses"); !reflect.DeepEqual(got, wantStatuses) {
			t.Fatalf("unexpected OrderStatuses: got %v want %v (all=%v)", got, wantStatuses, captured)
		}

		if len(page.Orders) != 2 {
			t.Fatalf("expected 2 orders, got %d", len(page.Orders))
		}
		if page.Orders[0].ID != "111-0000001-0000001" || page.Orders[0].ExternalOrderID != "111-0000001-0000001" {
			t.Fatalf("unexpected first order id: %+v", page.Orders[0])
		}
		if page.Orders[0].Status != "processing" {
			t.Fatalf("expected Unshipped normalized to processing, got %q", page.Orders[0].Status)
		}
		if page.Orders[0].TotalMinor != 1234 || page.Orders[0].Currency != "USD" {
			t.Fatalf("unexpected first order total: %+v", page.Orders[0])
		}
		if page.Orders[0].PlacedAt != "2026-12-01T10:00:00Z" {
			t.Fatalf("unexpected PlacedAt: %q", page.Orders[0].PlacedAt)
		}
		if page.Orders[1].Status != "shipped" || page.Orders[1].TotalMinor != 5000 {
			t.Fatalf("unexpected second order: %+v", page.Orders[1])
		}
		if page.NextCursor != "next-page-token" {
			t.Fatalf("unexpected NextCursor: %q", page.NextCursor)
		}
	})

	t.Run("refunded and unknown status rejected", func(t *testing.T) {
		adapter, cred, requests := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("unexpected API request: %s %s", r.Method, r.URL.Path)
			http.Error(w, "unexpected", http.StatusInternalServerError)
		})
		_, err := adapter.ListOrders(context.Background(), cred, OrderQuery{Status: "refunded"})
		requireAmzOrdErrCode(t, err, apperr.CodeInvalidInput)
		_, err = adapter.ListOrders(context.Background(), cred, OrderQuery{Status: "mystery"})
		requireAmzOrdErrCode(t, err, apperr.CodeInvalidInput)
		if got := requests.Load(); got != 0 {
			t.Fatalf("expected no API requests for invalid status, got %d", got)
		}
	})

	t.Run("defaults since to last 30 days and uses marketplaceId credential", func(t *testing.T) {
		fixedNow := time.Date(2026, 12, 19, 15, 0, 0, 0, time.UTC)
		var captured url.Values
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/orders/v0/orders" {
				t.Errorf("unexpected path: %s", r.URL.Path)
			}
			captured = r.URL.Query()
			amzOrdWriteRawJSON(w, `{"payload":{"Orders":[]}}`)
		})
		adapter.now = func() time.Time { return fixedNow }
		cred.Marketplace = ""
		page, err := adapter.ListOrders(context.Background(), cred, OrderQuery{Status: "pending"})
		if err != nil {
			t.Fatalf("ListOrders returned error: %v", err)
		}
		if len(page.Orders) != 0 || page.NextCursor != "" {
			t.Fatalf("unexpected empty page: %+v", page)
		}
		wantCreatedAfter := fixedNow.AddDate(0, 0, -30).UTC().Format(time.RFC3339)
		if got := captured.Get("CreatedAfter"); got != wantCreatedAfter {
			t.Fatalf("unexpected default CreatedAfter: got %q want %q", got, wantCreatedAfter)
		}
		if got := amzOrdQueryValues(captured, "MarketplaceIds"); !reflect.DeepEqual(got, []string{"ATVPDKIKX0DER"}) {
			t.Fatalf("unexpected marketplace ids from credential: %v", got)
		}
		wantStatuses := []string{"Pending", "PendingAvailability"}
		sort.Strings(wantStatuses)
		if got := amzOrdQueryValues(captured, "OrderStatuses"); !reflect.DeepEqual(got, wantStatuses) {
			t.Fatalf("unexpected pending statuses: got %v want %v", got, wantStatuses)
		}
		if got := captured.Get("MaxResultsPerPage"); got != "20" {
			t.Fatalf("unexpected default page limit: %q", got)
		}
		if got := captured.Get("NextToken"); got != "" {
			t.Fatalf("did not expect NextToken, got %q", got)
		}
	})
}

func TestAmazonGetOrder(t *testing.T) {
	var itemTokens []string
	var buyerRequested, addressRequested bool
	adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s %s", r.Method, r.URL.Path)
		}
		switch r.URL.Path {
		case "/orders/v0/orders/ORDER-1":
			amzOrdWriteRawJSON(w, `{
				"payload": {
					"AmazonOrderId": "ORDER-1",
					"PurchaseDate": "2026-12-01T10:00:00Z",
					"OrderStatus": "PartiallyShipped",
					"OrderTotal": {"Amount": "30.00", "CurrencyCode": "USD"}
				}
			}`)
		case "/orders/v0/orders/ORDER-1/orderItems":
			token := r.URL.Query().Get("NextToken")
			itemTokens = append(itemTokens, token)
			if token == "" {
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-1",
						"NextToken": "items-page-2",
						"OrderItems": [
							{
								"OrderItemId": "ITEM-1",
								"ASIN": "B000TEST",
								"SellerSKU": "SKU-1",
								"Title": "Item One",
								"QuantityOrdered": 2,
								"ItemPrice": {"Amount": "10.00", "CurrencyCode": "USD"},
								"ItemTax": {"Amount": "0.80", "CurrencyCode": "USD"},
								"ShippingPrice": {"Amount": "2.50", "CurrencyCode": "USD"},
								"PromotionDiscount": {"Amount": "1.00", "CurrencyCode": "USD"}
							},
							{
								"OrderItemId": "ITEM-2",
								"ASIN": "B000TEST2",
								"SellerSKU": "SKU-2",
								"Title": "Item Two",
								"QuantityOrdered": 1,
								"ItemPrice": {"Amount": "15.00", "CurrencyCode": "USD"},
								"ItemTax": {"Amount": "1.20", "CurrencyCode": "USD"}
							}
						]
					}
				}`)
				return
			}
			if token != "items-page-2" {
				t.Errorf("unexpected items page token: %q", token)
			}
			amzOrdWriteRawJSON(w, `{
				"payload": {
					"AmazonOrderId": "ORDER-1",
					"OrderItems": [
						{
							"OrderItemId": "ITEM-3",
							"ASIN": "B000BAD",
							"SellerSKU": "SKU-3",
							"Title": "Item Three",
							"QuantityOrdered": 1,
							"ItemPrice": {"Amount": "bad-money", "CurrencyCode": "USD"}
						}
					]
				}
			}`)
		case "/orders/v0/orders/ORDER-1/buyerInfo":
			buyerRequested = true
			amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-1","BuyerName":"Jane Buyer"}}`)
		case "/orders/v0/orders/ORDER-1/address":
			addressRequested = true
			amzOrdWriteRawJSON(w, `{
				"payload": {
					"AmazonOrderId": "ORDER-1",
					"ShippingAddress": {
						"Name": "Jane Buyer",
						"AddressLine1": "1 Main St",
						"AddressLine2": "Apt 2",
						"City": "Seattle",
						"StateOrRegion": "WA",
						"PostalCode": "98101",
						"CountryCode": "US"
					}
				}
			}`)
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			http.Error(w, "not found", http.StatusNotFound)
		}
	})

	order, err := adapter.GetOrder(context.Background(), cred, "ORDER-1")
	if err != nil {
		t.Fatalf("GetOrder returned error: %v", err)
	}
	if !buyerRequested || !addressRequested {
		t.Fatalf("expected buyerInfo and address calls, buyer=%v address=%v", buyerRequested, addressRequested)
	}
	if len(itemTokens) != 2 || itemTokens[0] != "" || itemTokens[1] != "items-page-2" {
		t.Fatalf("unexpected item page tokens: %v", itemTokens)
	}
	if order.ID != "ORDER-1" || order.ExternalOrderID != "ORDER-1" {
		t.Fatalf("unexpected order ids: %+v", order)
	}
	if order.Status != "shipped" {
		t.Fatalf("expected PartiallyShipped normalized to shipped, got %q", order.Status)
	}
	if order.PlacedAt != "2026-12-01T10:00:00Z" {
		t.Fatalf("unexpected placedAt: %q", order.PlacedAt)
	}
	if order.Currency != "USD" || order.TotalMinor != 3000 {
		t.Fatalf("unexpected total: currency=%q total=%d", order.Currency, order.TotalMinor)
	}
	if order.SubtotalMinor != 3500 {
		t.Fatalf("expected subtotal 3500 (2*1000+1500+0), got %d", order.SubtotalMinor)
	}
	if order.ShippingMinor != 250 {
		t.Fatalf("expected shipping 250, got %d", order.ShippingMinor)
	}
	if order.TaxMinor != 200 {
		t.Fatalf("expected tax 200 (80+120), got %d", order.TaxMinor)
	}
	if order.BuyerName != "Jane Buyer" {
		t.Fatalf("unexpected buyer name: %q", order.BuyerName)
	}
	wantAddress := ShippingAddress{
		Name:       "Jane Buyer",
		Line1:      "1 Main St",
		Line2:      "Apt 2",
		City:       "Seattle",
		State:      "WA",
		PostalCode: "98101",
		Country:    "US",
	}
	if order.ShippingAddress != wantAddress {
		t.Fatalf("unexpected shipping address: got %+v want %+v", order.ShippingAddress, wantAddress)
	}
	if len(order.Items) != 3 {
		t.Fatalf("expected 3 items across 2 pages, got %d", len(order.Items))
	}
	first := order.Items[0]
	if first.ExternalLineID != "ITEM-1" || first.Title != "Item One" || first.SellerSKU != "SKU-1" || first.Quantity != 2 {
		t.Fatalf("unexpected first item: %+v", first)
	}
	if first.UnitPriceMinor != 1000 || first.Currency != "USD" {
		t.Fatalf("unexpected first item price: %+v", first)
	}
	if !amzOrdIdentifiersContain(first.Identifiers, "asin", "B000TEST") || !amzOrdIdentifiersContain(first.Identifiers, "sku", "SKU-1") {
		t.Fatalf("missing item identifiers: %+v", first.Identifiers)
	}
	if first.Attributes["itemTax"] != "0.80" || first.Attributes["shippingPrice"] != "2.50" || first.Attributes["promotionDiscount"] != "1.00" {
		t.Fatalf("unexpected first item raw money attributes: %+v", first.Attributes)
	}
	if first.Attributes["itemTaxMinor"] != int64(80) || first.Attributes["shippingPriceMinor"] != int64(250) || first.Attributes["promotionDiscountMinor"] != int64(100) {
		t.Fatalf("unexpected first item minor money attributes: %+v", first.Attributes)
	}
	third := order.Items[2]
	if third.UnitPriceMinor != 0 {
		t.Fatalf("expected unparsable price to stay 0, got %d", third.UnitPriceMinor)
	}
	if third.Attributes["itemPrice"] != "bad-money" {
		t.Fatalf("expected raw invalid amount in attributes, got %+v", third.Attributes)
	}
}

func TestAmazonGetOrderSupplementalFallback(t *testing.T) {
	t.Run("skips supplemental calls when order already has buyer and address", func(t *testing.T) {
		var buyerRequested, addressRequested atomic.Bool
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-2":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-2",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "5.00", "CurrencyCode": "USD"},
						"BuyerInfo": {"BuyerName": "Order Buyer"},
						"ShippingAddress": {"Name": "Order Buyer", "AddressLine1": "2 Main St", "City": "Portland", "StateOrRegion": "OR", "PostalCode": "97201", "CountryCode": "US"}
					}
				}`)
			case "/orders/v0/orders/ORDER-2/orderItems":
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-2","OrderItems":[{"OrderItemId":"ITEM-1","QuantityOrdered":1,"ItemPrice":{"Amount":"5.00","CurrencyCode":"USD"}}]}}`)
			case "/orders/v0/orders/ORDER-2/buyerInfo":
				buyerRequested.Store(true)
				http.Error(w, "unexpected buyer info request", http.StatusInternalServerError)
			case "/orders/v0/orders/ORDER-2/address":
				addressRequested.Store(true)
				http.Error(w, "unexpected address request", http.StatusInternalServerError)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		order, err := adapter.GetOrder(context.Background(), cred, "ORDER-2")
		if err != nil {
			t.Fatalf("GetOrder returned error: %v", err)
		}
		if buyerRequested.Load() || addressRequested.Load() {
			t.Fatalf("expected supplemental calls to be skipped, buyer=%v address=%v", buyerRequested.Load(), addressRequested.Load())
		}
		if order.BuyerName != "Order Buyer" || order.ShippingAddress.Line1 != "2 Main St" || order.ShippingAddress.City != "Portland" {
			t.Fatalf("unexpected order fields: %+v", order)
		}
	})

	t.Run("falls back to order shipping name when buyer info is forbidden", func(t *testing.T) {
		var buyerRequested, addressRequested atomic.Bool
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-3":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-3",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "8.00", "CurrencyCode": "USD"},
						"ShippingAddress": {"Name": "Fallback Recipient", "AddressLine1": "9 Fallback St", "City": "Austin", "StateOrRegion": "TX", "PostalCode": "73301", "CountryCode": "US"}
					}
				}`)
			case "/orders/v0/orders/ORDER-3/orderItems":
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-3","OrderItems":[{"OrderItemId":"ITEM-1","QuantityOrdered":1,"ItemPrice":{"Amount":"8.00","CurrencyCode":"USD"}}]}}`)
			case "/orders/v0/orders/ORDER-3/buyerInfo":
				buyerRequested.Store(true)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusForbidden)
				_, _ = io.WriteString(w, `{"errors":[{"code":"Unauthorized","message":"buyer info forbidden"}]}`)
			case "/orders/v0/orders/ORDER-3/address":
				addressRequested.Store(true)
				http.Error(w, "unexpected address request", http.StatusInternalServerError)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		order, err := adapter.GetOrder(context.Background(), cred, "ORDER-3")
		if err != nil {
			t.Fatalf("GetOrder returned error: %v", err)
		}
		if !buyerRequested.Load() || addressRequested.Load() {
			t.Fatalf("unexpected supplemental calls: buyer=%v address=%v", buyerRequested.Load(), addressRequested.Load())
		}
		if order.BuyerName != "Fallback Recipient" || order.ShippingAddress.Line1 != "9 Fallback St" {
			t.Fatalf("expected fallback buyer/address from raw order, got %+v", order)
		}
	})

	t.Run("degrades when address lookup returns not found", func(t *testing.T) {
		var buyerRequested, addressRequested atomic.Bool
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-4":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-4",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "6.00", "CurrencyCode": "USD"},
						"BuyerInfo": {"BuyerName": "Existing Buyer"}
					}
				}`)
			case "/orders/v0/orders/ORDER-4/orderItems":
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-4","OrderItems":[{"OrderItemId":"ITEM-1","QuantityOrdered":1,"ItemPrice":{"Amount":"6.00","CurrencyCode":"USD"}}]}}`)
			case "/orders/v0/orders/ORDER-4/buyerInfo":
				buyerRequested.Store(true)
				http.Error(w, "unexpected buyer info request", http.StatusInternalServerError)
			case "/orders/v0/orders/ORDER-4/address":
				addressRequested.Store(true)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusNotFound)
				_, _ = io.WriteString(w, `{"errors":[{"code":"NotFound","message":"address not found"}]}`)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		order, err := adapter.GetOrder(context.Background(), cred, "ORDER-4")
		if err != nil {
			t.Fatalf("GetOrder returned error: %v", err)
		}
		if buyerRequested.Load() || !addressRequested.Load() {
			t.Fatalf("unexpected supplemental calls: buyer=%v address=%v", buyerRequested.Load(), addressRequested.Load())
		}
		if order.BuyerName != "Existing Buyer" || order.ShippingAddress != (ShippingAddress{}) {
			t.Fatalf("expected degraded address with existing buyer, got %+v", order)
		}
	})

	t.Run("returns unauthorized error from supplemental buyer info", func(t *testing.T) {
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-5":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-5",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "4.00", "CurrencyCode": "USD"},
						"ShippingAddress": {"Name": "Existing Recipient", "AddressLine1": "5 Main St", "CountryCode": "US"}
					}
				}`)
			case "/orders/v0/orders/ORDER-5/orderItems":
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-5","OrderItems":[{"OrderItemId":"ITEM-1","QuantityOrdered":1,"ItemPrice":{"Amount":"4.00","CurrencyCode":"USD"}}]}}`)
			case "/orders/v0/orders/ORDER-5/buyerInfo":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = io.WriteString(w, `{"message":"token invalid"}`)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		_, err := adapter.GetOrder(context.Background(), cred, "ORDER-5")
		requireAmzOrdErrCode(t, err, apperr.CodeUnauthorized)
	})

	t.Run("returns server error from supplemental address lookup", func(t *testing.T) {
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-6":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-6",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "4.00", "CurrencyCode": "USD"},
						"BuyerInfo": {"BuyerName": "Existing Buyer"}
					}
				}`)
			case "/orders/v0/orders/ORDER-6/orderItems":
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-6","OrderItems":[{"OrderItemId":"ITEM-1","QuantityOrdered":1,"ItemPrice":{"Amount":"4.00","CurrencyCode":"USD"}}]}}`)
			case "/orders/v0/orders/ORDER-6/address":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = io.WriteString(w, `{"message":"address service down"}`)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		_, err := adapter.GetOrder(context.Background(), cred, "ORDER-6")
		appErr := requireAmzOrdErrCode(t, err, apperr.CodeInternal)
		if !appErr.Retryable {
			t.Fatal("expected server error to be retryable")
		}
	})

	t.Run("aggregates only matching currency items", func(t *testing.T) {
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/orders/v0/orders/ORDER-7":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-7",
						"OrderStatus": "Shipped",
						"OrderTotal": {"Amount": "25.00", "CurrencyCode": "USD"},
						"BuyerInfo": {"BuyerName": "Currency Buyer"},
						"ShippingAddress": {"Name": "Currency Buyer", "AddressLine1": "7 Main St", "CountryCode": "US"}
					}
				}`)
			case "/orders/v0/orders/ORDER-7/orderItems":
				amzOrdWriteRawJSON(w, `{
					"payload": {
						"AmazonOrderId": "ORDER-7",
						"OrderItems": [
							{
								"OrderItemId": "ITEM-USD",
								"QuantityOrdered": 2,
								"ItemPrice": {"Amount": "10.00", "CurrencyCode": "USD"},
								"ItemTax": {"Amount": "0.50", "CurrencyCode": "USD"},
								"ShippingPrice": {"Amount": "1.50", "CurrencyCode": "USD"}
							},
							{
								"OrderItemId": "ITEM-EUR",
								"QuantityOrdered": 1,
								"ItemPrice": {"Amount": "20.00", "CurrencyCode": "EUR"},
								"ItemTax": {"Amount": "2.00", "CurrencyCode": "EUR"},
								"ShippingPrice": {"Amount": "5.00", "CurrencyCode": "EUR"}
							},
							{
								"OrderItemId": "ITEM-DEFAULT",
								"QuantityOrdered": 1,
								"ItemPrice": {"Amount": "2.50", "CurrencyCode": ""},
								"ItemTax": {"Amount": "0.25", "CurrencyCode": ""}
							}
						]
					}
				}`)
			default:
				t.Errorf("unexpected path: %s", r.URL.Path)
				http.Error(w, "not found", http.StatusNotFound)
			}
		})
		order, err := adapter.GetOrder(context.Background(), cred, "ORDER-7")
		if err != nil {
			t.Fatalf("GetOrder returned error: %v", err)
		}
		if order.SubtotalMinor != 2250 {
			t.Fatalf("expected subtotal 2250 (2*1000+250), got %d", order.SubtotalMinor)
		}
		if order.ShippingMinor != 150 {
			t.Fatalf("expected shipping 150 only from USD item, got %d", order.ShippingMinor)
		}
		if order.TaxMinor != 75 {
			t.Fatalf("expected tax 75 (50+25), got %d", order.TaxMinor)
		}
		if len(order.Items) != 3 {
			t.Fatalf("expected all 3 items preserved, got %d", len(order.Items))
		}
		eur := order.Items[1]
		if eur.Currency != "EUR" || eur.UnitPriceMinor != 2000 || eur.Attributes["itemPrice"] != "20.00" {
			t.Fatalf("expected EUR item preserved with attributes, got %+v", eur)
		}
	})
}

func TestAmazonOrdersLWAErrorMapping(t *testing.T) {
	cases := []struct {
		name          string
		status        int
		body          string
		wantCode      string
		wantRetryable bool
		wantDetail    string
	}{
		{
			name:       "lwa unauthorized maps to apperr unauthorized",
			status:     http.StatusUnauthorized,
			body:       `{"error":"invalid_grant","error_description":"bad refresh token"}`,
			wantCode:   apperr.CodeUnauthorized,
			wantDetail: "bad refresh token",
		},
		{
			name:          "lwa server error maps to retryable internal error",
			status:        http.StatusInternalServerError,
			body:          `{"error":"server_error","error_description":"lwa unavailable"}`,
			wantCode:      apperr.CodeInternal,
			wantRetryable: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var tokenCalls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPost && (r.URL.Path == "/" || r.URL.Path == "/auth/o2/token") {
					tokenCalls.Add(1)
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.status)
					_, _ = io.WriteString(w, tc.body)
					return
				}
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusInternalServerError)
			}))
			defer server.Close()

			adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
			cred := ConnectionCredential{
				Platform:    amazonPlatform,
				ShopID:      "SELLER-1",
				Marketplace: "ATVPDKIKX0DER",
				Credentials: map[string]string{
					"sellerId":        "SELLER-1",
					"clientId":        "lwa-client",
					"clientSecret":    "lwa-client-secret",
					"refreshToken":    "lwa-refresh-token",
					"accessKeyId":     "AKIAORDERSLWA",
					"secretAccessKey": "lwa-access-secret",
					"region":          "na",
					"marketplaceId":   "ATVPDKIKX0DER",
				},
			}
			_, err := adapter.ListOrders(context.Background(), cred, OrderQuery{})
			appErr := requireAmzOrdErrCode(t, err, tc.wantCode)
			if appErr.Retryable != tc.wantRetryable {
				t.Fatalf("retryable = %v, want %v", appErr.Retryable, tc.wantRetryable)
			}
			if tc.wantDetail != "" && !strings.Contains(appErr.Message, tc.wantDetail) {
				t.Fatalf("expected detail %q in message %q", tc.wantDetail, appErr.Message)
			}
			if tokenCalls.Load() != 1 {
				t.Fatalf("expected 1 LWA token request, got %d", tokenCalls.Load())
			}
		})
	}
}

func TestAmazonPushFulfillment(t *testing.T) {
	t.Run("validates carrier and tracking before requests", func(t *testing.T) {
		adapter, cred, requests := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("unexpected API request: %s %s", r.Method, r.URL.Path)
			http.Error(w, "unexpected", http.StatusInternalServerError)
		})
		err := adapter.PushFulfillment(context.Background(), cred, "ORDER-9", FulfillmentInput{Carrier: "", TrackingNumber: "TRK-1"})
		requireAmzOrdErrCode(t, err, apperr.CodeInvalidInput)
		err = adapter.PushFulfillment(context.Background(), cred, "ORDER-9", FulfillmentInput{Carrier: "ups", TrackingNumber: "   "})
		requireAmzOrdErrCode(t, err, apperr.CodeInvalidInput)
		if got := requests.Load(); got != 0 {
			t.Fatalf("expected no API requests for invalid input, got %d", got)
		}
	})

	t.Run("rejects order without items", func(t *testing.T) {
		var confirmCalled atomic.Bool
		adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/orders/v0/orders/ORDER-EMPTY/orderItems" {
				amzOrdWriteRawJSON(w, `{"payload":{"AmazonOrderId":"ORDER-EMPTY","OrderItems":[]}}`)
				return
			}
			if strings.Contains(r.URL.Path, "shipment") {
				confirmCalled.Store(true)
			}
			t.Errorf("unexpected path: %s", r.URL.Path)
			http.Error(w, "not found", http.StatusNotFound)
		})
		err := adapter.PushFulfillment(context.Background(), cred, "ORDER-EMPTY", FulfillmentInput{Carrier: "ups", TrackingNumber: "TRK-EMPTY"})
		requireAmzOrdErrCode(t, err, apperr.CodeInvalidInput)
		if confirmCalled.Load() {
			t.Fatal("did not expect ConfirmShipment call for order without items")
		}
	})

	carrierCases := []struct {
		name            string
		carrier         string
		wantCode        string
		wantCarrierName string
	}{
		{name: "ups", carrier: "ups", wantCode: "UPS"},
		{name: "usps", carrier: "USPS", wantCode: "USPS"},
		{name: "fedex", carrier: "FedEx", wantCode: "FedEx"},
		{name: "dhl", carrier: "dhl", wantCode: "DHL"},
		{name: "other", carrier: "Local Courier", wantCode: "Other", wantCarrierName: "Local Courier"},
	}
	for _, tc := range carrierCases {
		t.Run("confirms shipment "+tc.name, func(t *testing.T) {
			fixedNow := time.Date(2026, 12, 19, 15, 30, 0, 0, time.UTC)
			var body map[string]any
			var capturedShipDate string
			var capturedPath string
			var itemPageCalls atomic.Int32
			adapter, cred, _ := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/orders/v0/orders/ORDER-9/orderItems":
					itemPageCalls.Add(1)
					amzOrdWriteRawJSON(w, `{
						"payload": {
							"AmazonOrderId": "ORDER-9",
							"OrderItems": [
								{"OrderItemId": "ITEM-A", "ASIN": "B000A", "SellerSKU": "SKU-A", "Title": "A", "QuantityOrdered": 1},
								{"OrderItemId": "ITEM-B", "ASIN": "B000B", "SellerSKU": "SKU-B", "Title": "B", "QuantityOrdered": 3}
							]
						}
					}`)
				case r.Method == http.MethodPost && r.URL.Path == "/orders/v0/orders/ORDER-9/shipmentConfirmation":
					capturedPath = r.URL.Path
					if !strings.Contains(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
						t.Errorf("expected JSON content type, got %q", r.Header.Get("Content-Type"))
					}
					raw, err := io.ReadAll(r.Body)
					if err != nil {
						t.Errorf("read body: %v", err)
					}
					if err := json.Unmarshal(raw, &body); err != nil {
						t.Errorf("decode body %s: %v", raw, err)
					}
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
					http.Error(w, "not found", http.StatusNotFound)
				}
			})
			adapter.now = func() time.Time { return fixedNow }
			err := adapter.PushFulfillment(context.Background(), cred, "ORDER-9", FulfillmentInput{
				Carrier:        tc.carrier,
				TrackingNumber: "TRK-123",
			})
			if err != nil {
				t.Fatalf("PushFulfillment returned error: %v", err)
			}
			if itemPageCalls.Load() != 1 {
				t.Fatalf("expected 1 order items request, got %d", itemPageCalls.Load())
			}
			if capturedPath != "/orders/v0/orders/ORDER-9/shipmentConfirmation" {
				t.Fatalf("unexpected shipment path: %q", capturedPath)
			}
			if body["marketplaceId"] != "ATVPDKIKX0DER" {
				t.Fatalf("unexpected marketplaceId: %v", body["marketplaceId"])
			}
			detail, ok := body["packageDetail"].(map[string]any)
			if !ok {
				t.Fatalf("missing packageDetail: %v", body)
			}
			if detail["carrierCode"] != tc.wantCode {
				t.Fatalf("unexpected carrierCode: got %v want %q", detail["carrierCode"], tc.wantCode)
			}
			if tc.wantCarrierName == "" {
				if _, exists := detail["carrierName"]; exists {
					t.Fatalf("did not expect carrierName for known carrier: %v", detail["carrierName"])
				}
			} else if detail["carrierName"] != tc.wantCarrierName {
				t.Fatalf("unexpected carrierName: got %v want %q", detail["carrierName"], tc.wantCarrierName)
			}
			if detail["packageReferenceId"] != "1" {
				t.Fatalf("unexpected packageReferenceId: %v", detail["packageReferenceId"])
			}
			if detail["trackingNumber"] != "TRK-123" {
				t.Fatalf("unexpected trackingNumber: %v", detail["trackingNumber"])
			}
			capturedShipDate, _ = detail["shipDate"].(string)
			if capturedShipDate != fixedNow.Format(time.RFC3339) {
				t.Fatalf("unexpected shipDate: got %q want %q", capturedShipDate, fixedNow.Format(time.RFC3339))
			}
			items, ok := detail["orderItems"].([]any)
			if !ok || len(items) != 2 {
				t.Fatalf("unexpected orderItems: %v", detail["orderItems"])
			}
			firstItem, _ := items[0].(map[string]any)
			secondItem, _ := items[1].(map[string]any)
			if firstItem["orderItemId"] != "ITEM-A" || firstItem["quantity"] != float64(1) {
				t.Fatalf("unexpected first confirm item: %v", firstItem)
			}
			if secondItem["orderItemId"] != "ITEM-B" || secondItem["quantity"] != float64(3) {
				t.Fatalf("unexpected second confirm item: %v", secondItem)
			}
		})
	}
}

func TestAmazonAdMetrics(t *testing.T) {
	adapter, cred, requests := newAmzOrdTestFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected API request: %s %s", r.Method, r.URL.Path)
		http.Error(w, "unexpected", http.StatusInternalServerError)
	})
	result, err := adapter.GetAdMetrics(context.Background(), cred, AdMetricsQuery{From: "2026-12-01", To: "2026-12-19"})
	appErr := requireAmzOrdErrCode(t, err, CodeCapabilityUnavailable)
	if appErr.Context["capability"] != "adsRead" {
		t.Fatalf("unexpected capability context: %+v", appErr.Context)
	}
	if len(result.Metrics) != 0 {
		t.Fatalf("expected empty metrics, got %+v", result.Metrics)
	}
	if got := requests.Load(); got != 0 {
		t.Fatalf("expected no API requests, got %d", got)
	}
}
