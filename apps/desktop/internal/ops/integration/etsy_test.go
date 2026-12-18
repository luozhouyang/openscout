package integration

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const testEtsyShopID = "123456"

func testCredential() ConnectionCredential {
	return ConnectionCredential{
		ShopID:      testEtsyShopID,
		APIKey:      "test-api-key",
		AccessToken: "test-access-token",
	}
}

func requireEtsyAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %q, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("expected error code %q, got %q (%s)", code, appErr.Code, appErr.Message)
	}
	return appErr
}

func TestEtsyListListingsPaginationAndMoney(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/listings/active" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		if got := r.URL.Query().Get("limit"); got == "" {
			t.Errorf("expected limit query parameter")
		}

		mu.Lock()
		requests = append(requests, r.URL.Query().Get("offset"))
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("offset") {
		case "", "0":
			_, _ = io.WriteString(w, `{
				"count": 3,
				"results": [
					{
						"listing_id": 1001,
						"shop_id": 123456,
						"title": "Handmade Mug",
						"state": "active",
						"quantity": 4,
						"url": "https://www.etsy.com/listing/1001",
						"currency_code": "USD",
						"price": {"amount": 2500, "divisor": 100, "currency_code": "USD"}
					},
					{
						"listing_id": 1002,
						"shop_id": 123456,
						"title": "Linen Apron",
						"state": "active",
						"quantity": 2,
						"currency_code": "EUR",
						"price": {"amount": 19950, "divisor": 1000, "currency_code": "EUR"}
					}
				],
				"pagination": {"effective_limit": 2, "effective_offset": 0, "effective_page": 1, "next_offset": 2, "next_page": 2}
			}`)
		case "2":
			_, _ = io.WriteString(w, `{
				"count": 3,
				"results": [
					{
						"listing_id": 1003,
						"shop_id": 123456,
						"title": "Ceramic Bowl",
						"state": "active",
						"quantity": 1,
						"currency_code": "USD",
						"price": {"amount": 1800, "divisor": 100, "currency_code": "USD"}
					}
				],
				"pagination": {"effective_limit": 2, "effective_offset": 2, "effective_page": 2, "next_offset": null, "next_page": null}
			}`)
		default:
			t.Errorf("unexpected offset query: %q", r.URL.Query().Get("offset"))
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	if adapter.Platform() != "etsy" {
		t.Fatalf("unexpected platform: %q", adapter.Platform())
	}

	first, err := adapter.ListListings(t.Context(), testCredential(), "")
	if err != nil {
		t.Fatalf("ListListings first page: %v", err)
	}
	if len(first.Listings) != 2 {
		t.Fatalf("expected 2 listings, got %d", len(first.Listings))
	}
	if first.NextCursor != "2" {
		t.Fatalf("expected next cursor 2, got %q", first.NextCursor)
	}
	if first.Listings[0].ExternalID != "1001" || first.Listings[0].Title != "Handmade Mug" {
		t.Fatalf("unexpected first listing: %+v", first.Listings[0])
	}
	if first.Listings[0].PriceMinor != 2500 || first.Listings[0].Currency != "USD" {
		t.Fatalf("unexpected first listing price: %+v", first.Listings[0])
	}
	if first.Listings[0].Status != "active" || first.Listings[0].Quantity != 4 {
		t.Fatalf("unexpected first listing metadata: %+v", first.Listings[0])
	}
	if first.Listings[1].PriceMinor != 1995 || first.Listings[1].Currency != "EUR" {
		t.Fatalf("unexpected second listing price: %+v", first.Listings[1])
	}

	second, err := adapter.ListListings(t.Context(), testCredential(), first.NextCursor)
	if err != nil {
		t.Fatalf("ListListings second page: %v", err)
	}
	if len(second.Listings) != 1 || second.Listings[0].ExternalID != "1003" {
		t.Fatalf("unexpected second page: %+v", second.Listings)
	}
	if second.NextCursor != "" {
		t.Fatalf("expected empty next cursor, got %q", second.NextCursor)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 2 || requests[0] != "" && requests[0] != "0" || requests[1] != "2" {
		t.Fatalf("unexpected offsets: %#v", requests)
	}
}

func TestEtsyListOrdersParsingAndSinceFilter(t *testing.T) {
	t.Parallel()

	since := time.Date(2026, 12, 1, 8, 30, 0, 0, time.UTC)
	var gotMinCreated string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/receipts" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		gotMinCreated = r.URL.Query().Get("min_created")
		if got := r.URL.Query().Get("offset"); got != "0" && got != "" {
			t.Errorf("unexpected offset: %q", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{
			"count": 1,
			"results": [
				{
					"receipt_id": 9001,
					"name": "Ada Buyer",
					"first_line": "1 Main St",
					"second_line": "Apt 2",
					"city": "Portland",
					"state": "OR",
					"zip": "97201",
					"country_iso": "US",
					"status": "Paid",
					"created_timestamp": 1764576000,
					"currency_code": "USD",
					"subtotal": {"amount": 4000, "divisor": 100, "currency_code": "USD"},
					"total_shipping_cost": {"amount": 1000, "divisor": 100, "currency_code": "USD"},
					"total_tax_cost": {"amount": 250, "divisor": 100, "currency_code": "USD"},
					"grandtotal": {"amount": 5250, "divisor": 100, "currency_code": "USD"},
					"transactions": [
						{
							"transaction_id": 7001,
							"title": "Handmade Mug",
							"sku": "MUG-01",
							"quantity": 2,
							"price": {"amount": 2000, "divisor": 100, "currency_code": "USD"}
						}
					]
				}
			],
			"pagination": {"effective_limit": 25, "effective_offset": 0, "effective_page": 1, "next_offset": null, "next_page": null}
		}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	page, err := adapter.ListOrders(t.Context(), testCredential(), since, "")
	if err != nil {
		t.Fatalf("ListOrders: %v", err)
	}
	if gotMinCreated != "1796113800" {
		t.Fatalf("expected min_created %q, got %q", "1796113800", gotMinCreated)
	}
	if page.NextCursor != "" {
		t.Fatalf("expected empty next cursor, got %q", page.NextCursor)
	}
	if len(page.Orders) != 1 {
		t.Fatalf("expected 1 order, got %d", len(page.Orders))
	}
	order := page.Orders[0]
	if order.ExternalID != "9001" || order.Status != "Paid" || order.Currency != "USD" {
		t.Fatalf("unexpected order identity: %+v", order)
	}
	if order.SubtotalMinor != 4000 || order.ShippingMinor != 1000 || order.TaxMinor != 250 || order.TotalMinor != 5250 {
		t.Fatalf("unexpected order amounts: %+v", order)
	}
	if order.BuyerName != "Ada Buyer" {
		t.Fatalf("unexpected buyer: %q", order.BuyerName)
	}
	if order.ShippingAddress.Line1 != "1 Main St" || order.ShippingAddress.PostalCode != "97201" || order.ShippingAddress.Country != "US" {
		t.Fatalf("unexpected shipping address: %+v", order.ShippingAddress)
	}
	if order.PlacedAt != time.Unix(1764576000, 0).UTC().Format(time.RFC3339) {
		t.Fatalf("unexpected placed_at: %q", order.PlacedAt)
	}
	if len(order.Items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(order.Items))
	}
	item := order.Items[0]
	if item.ExternalLineID != "7001" || item.Title != "Handmade Mug" || item.SKU != "MUG-01" || item.Quantity != 2 || item.UnitPriceMinor != 2000 {
		t.Fatalf("unexpected order item: %+v", item)
	}
}

func TestEtsyUpdateListingPatchContract(t *testing.T) {
	t.Parallel()

	var gotMethod, gotPath string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
			t.Errorf("unexpected Content-Type: %q", got)
		}
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Errorf("decode request body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"listing_id": 555, "title": "Updated Title"}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	err := adapter.UpdateListing(t.Context(), testCredential(), ListingUpdate{
		ExternalID:  "555",
		Title:       "Updated Title",
		PriceMinor:  3499,
		Currency:    "USD",
		Quantity:    7,
		Description: "New description",
	})
	if err != nil {
		t.Fatalf("UpdateListing: %v", err)
	}
	if gotMethod != http.MethodPatch {
		t.Fatalf("expected PATCH, got %s", gotMethod)
	}
	if gotPath != "/v3/application/shops/"+testEtsyShopID+"/listings/555" {
		t.Fatalf("unexpected path: %s", gotPath)
	}
	if gotBody["title"] != "Updated Title" || gotBody["description"] != "New description" {
		t.Fatalf("unexpected body fields: %#v", gotBody)
	}
	if _, ok := gotBody["state"]; ok {
		t.Fatalf("did not expect state field in body: %#v", gotBody)
	}
	price, ok := gotBody["price"].(map[string]any)
	if !ok {
		t.Fatalf("missing price object: %#v", gotBody)
	}
	if price["amount"] != float64(3499) || price["divisor"] != float64(100) || price["currency_code"] != "USD" {
		t.Fatalf("unexpected price object: %#v", price)
	}
}

func TestEtsyUpdateListingFailureReturnsRecognizableError(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = io.WriteString(w, `{"error": "invalid_listing", "message": "title is invalid"}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	err := adapter.UpdateListing(t.Context(), testCredential(), ListingUpdate{ExternalID: "555", Title: "x"})
	appErr := requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	if !strings.Contains(appErr.Message, "title is invalid") {
		t.Fatalf("expected upstream detail in message, got %q", appErr.Message)
	}
}

func TestEtsyPushFulfillmentRequestContract(t *testing.T) {
	t.Parallel()

	var (
		mu       sync.Mutex
		methods  []string
		paths    []string
		bodies   []map[string]any
		idemKeys []string
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if r.Method == http.MethodPost {
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode request body: %v", err)
			}
			if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
				t.Errorf("unexpected Content-Type: %q", got)
			}
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		mu.Lock()
		methods = append(methods, r.Method)
		paths = append(paths, r.URL.Path)
		bodies = append(bodies, body)
		idemKeys = append(idemKeys, r.Header.Get("Idempotency-Key"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"receipt_id": 9001, "shipments": []}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	ref := ExternalOrderRef{ExternalOrderID: "9001"}
	shipment := Shipment{
		ID:             "ship-1",
		OrderID:        "order-1",
		Carrier:        "USPS",
		TrackingNumber: "9400111899223856928499",
		IdempotencyKey: "idem-ship-1",
	}
	if err := adapter.PushFulfillment(t.Context(), testCredential(), ref, shipment); err != nil {
		t.Fatalf("PushFulfillment: %v", err)
	}
	if err := adapter.PushFulfillment(t.Context(), testCredential(), ref, shipment); err != nil {
		t.Fatalf("PushFulfillment repeat: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(methods) != 4 {
		t.Fatalf("expected 4 requests (2 receipt checks + 2 tracking posts), got %d: %v", len(methods), methods)
	}
	wantMethods := []string{http.MethodGet, http.MethodPost, http.MethodGet, http.MethodPost}
	wantPaths := []string{
		"/v3/application/shops/" + testEtsyShopID + "/receipts/9001",
		"/v3/application/shops/" + testEtsyShopID + "/receipts/9001/tracking",
		"/v3/application/shops/" + testEtsyShopID + "/receipts/9001",
		"/v3/application/shops/" + testEtsyShopID + "/receipts/9001/tracking",
	}
	for i := range methods {
		if methods[i] != wantMethods[i] {
			t.Fatalf("request[%d] method = %s, want %s", i, methods[i], wantMethods[i])
		}
		if paths[i] != wantPaths[i] {
			t.Fatalf("request[%d] path = %s, want %s", i, paths[i], wantPaths[i])
		}
		if methods[i] != http.MethodPost {
			continue
		}
		if bodies[i]["tracking_code"] != "9400111899223856928499" {
			t.Fatalf("unexpected tracking_code: %#v", bodies[i])
		}
		if bodies[i]["carrier_name"] != "USPS" {
			t.Fatalf("unexpected carrier_name: %#v", bodies[i])
		}
		if idemKeys[i] != "idem-ship-1" {
			t.Fatalf("expected idempotency key header, got %q", idemKeys[i])
		}
	}
}

func TestEtsyPushFulfillmentSkipsPostWhenAlreadyShippedOrSameTracking(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		receipt   string
		wantPosts int
	}{
		{
			name:      "already shipped flag",
			receipt:   `{"receipt_id":9001,"is_shipped":true,"shipments":[]}`,
			wantPosts: 0,
		},
		{
			name:      "same tracking in shipments",
			receipt:   `{"receipt_id":9001,"status":"shipped","shipments":[{"tracking_code":"9400111899223856928499","carrier_name":"USPS"}]}`,
			wantPosts: 0,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var (
				mu        sync.Mutex
				getCalls  int
				postCalls int
			)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				switch r.Method {
				case http.MethodGet:
					getCalls++
					if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/receipts/9001" {
						t.Errorf("unexpected GET path: %s", r.URL.Path)
					}
				case http.MethodPost:
					postCalls++
				default:
					t.Errorf("unexpected method: %s", r.Method)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.receipt)
			}))
			defer server.Close()

			adapter := NewEtsyAdapter(server.Client(), server.URL)
			ref := ExternalOrderRef{ExternalOrderID: "9001"}
			shipment := Shipment{
				ID:             "ship-1",
				OrderID:        "order-1",
				Carrier:        "USPS",
				TrackingNumber: "9400111899223856928499",
				IdempotencyKey: "idem-ship-1",
			}
			if err := adapter.PushFulfillment(t.Context(), testCredential(), ref, shipment); err != nil {
				t.Fatalf("PushFulfillment: %v", err)
			}
			mu.Lock()
			defer mu.Unlock()
			if getCalls != 1 || postCalls != tc.wantPosts {
				t.Fatalf("getCalls=%d postCalls=%d, want get=1 post=%d", getCalls, postCalls, tc.wantPosts)
			}
		})
	}
}

func TestEtsyAdapterDefaultHTTPClientHasTimeout(t *testing.T) {
	t.Parallel()
	adapter := NewEtsyAdapter(nil, "")
	if adapter.httpClient == nil {
		t.Fatal("expected default http client")
	}
	if adapter.httpClient.Timeout != etsyDefaultHTTPTimeout {
		t.Fatalf("default timeout = %v, want %v", adapter.httpClient.Timeout, etsyDefaultHTTPTimeout)
	}
	if adapter.httpClient == http.DefaultClient {
		t.Fatal("must not reuse http.DefaultClient without a timeout")
	}
}

func TestEtsyPushFulfillmentMissingFields(t *testing.T) {
	t.Parallel()

	called := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	err := adapter.PushFulfillment(t.Context(), testCredential(), ExternalOrderRef{ExternalOrderID: "9001"}, Shipment{Carrier: "USPS"})
	requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	if called {
		t.Fatalf("should not call Etsy when tracking number is missing")
	}
}

func TestEtsyErrorMapping(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		status    int
		body      string
		code      string
		retryable bool
	}{
		{name: "unauthorized", status: http.StatusUnauthorized, body: `{"error":"invalid_token","error_description":"token expired"}`, code: apperr.CodeUnauthorized},
		{name: "rate limited", status: http.StatusTooManyRequests, body: `{"error":"rate_limited"}`, code: apperr.CodeRateLimited, retryable: true},
		{name: "forbidden capability", status: http.StatusForbidden, body: `{"error":"insufficient_scope"}`, code: CodeCapabilityUnavailable},
		{name: "bad request", status: http.StatusBadRequest, body: `{"error":"bad_request"}`, code: apperr.CodeInvalidInput},
		{name: "server error", status: http.StatusInternalServerError, body: `{"error":"server"}`, code: apperr.CodeInternal, retryable: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tt.status)
				_, _ = io.WriteString(w, tt.body)
			}))
			defer server.Close()

			adapter := NewEtsyAdapter(server.Client(), server.URL)
			_, err := adapter.ListListings(t.Context(), testCredential(), "")
			appErr := requireEtsyAppErr(t, err, tt.code)
			if appErr.Retryable != tt.retryable {
				t.Fatalf("expected retryable=%v, got %v", tt.retryable, appErr.Retryable)
			}
		})
	}
}

func TestEtsyMissingResponseFieldsAndInvalidCursor(t *testing.T) {
	t.Parallel()

	t.Run("missing listing price", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"count":1,"results":[{"listing_id":1001,"title":"No price"}]}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListListings(t.Context(), testCredential(), "")
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	})

	t.Run("missing receipt total", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"count":1,"results":[{"receipt_id":9001,"created_timestamp":1764576000,"currency_code":"USD"}]}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListOrders(t.Context(), testCredential(), time.Time{}, "")
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	})

	t.Run("invalid cursor", func(t *testing.T) {
		called := false
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called = true
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListListings(t.Context(), testCredential(), "not-a-number")
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if called {
			t.Fatalf("should reject invalid cursor before calling Etsy")
		}
	})

	t.Run("missing credentials", func(t *testing.T) {
		adapter := NewEtsyAdapter(http.DefaultClient, "http://127.0.0.1:1")
		_, err := adapter.ListListings(t.Context(), ConnectionCredential{ShopID: testEtsyShopID}, "")
		requireEtsyAppErr(t, err, apperr.CodeUnauthorized)
	})
}

func TestEtsyCapabilitiesMatrix(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(http.DefaultClient, "https://openapi.etsy.com")
	caps := adapter.Capabilities()
	if !caps.ProductsRead || !caps.ProductsWrite || !caps.OrdersRead || !caps.FulfillmentWrite || caps.AdsRead {
		t.Fatalf("unexpected Etsy capabilities: %+v", caps)
	}
	data, err := json.Marshal(caps)
	if err != nil {
		t.Fatalf("marshal capabilities: %v", err)
	}
	want := `{"productsRead":true,"productsWrite":true,"ordersRead":true,"fulfillmentWrite":true,"adsRead":false}`
	if string(data) != want {
		t.Fatalf("unexpected capabilities JSON: %s", data)
	}
}
