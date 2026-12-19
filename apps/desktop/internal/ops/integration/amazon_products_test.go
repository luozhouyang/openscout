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

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const amazonProductsTokenJSON = `{"access_token":"amz-token","expires_in":3600,"token_type":"bearer"}`

func amazonProductsTestCredential() ConnectionCredential {
	return ConnectionCredential{
		Platform:    "amazon",
		ShopID:      "SELLER-1",
		Marketplace: "ATVPDKIKX0DER",
		Region:      "na",
		Credentials: map[string]string{
			"sellerId":        "SELLER-1",
			"clientId":        "test-client-id",
			"clientSecret":    "test-client-secret",
			"refreshToken":    "test-refresh-token",
			"accessKeyId":     "AKIATESTEXAMPLE",
			"secretAccessKey": "test-secret-access-key",
			"region":          "na",
			"marketplaceId":   "ATVPDKIKX0DER",
		},
	}
}

func amazonProductsRequireAppErr(t *testing.T, err error, code string) *apperr.Error {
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

func amazonProductsWriteJSON(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(body))
}

func amazonProductsAssertTokenRequest(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodPost || r.URL.Path != "/auth/o2/token" {
		return false
	}
	amazonProductsWriteJSON(w, amazonProductsTokenJSON)
	return true
}

func amazonProductsAssertIncludedData(t *testing.T, raw string) {
	t.Helper()
	got := map[string]bool{}
	for _, value := range strings.Split(raw, ",") {
		got[strings.TrimSpace(value)] = true
	}
	for _, want := range []string{"summaries", "attributes", "offers", "fulfillmentAvailability", "issues", "relationships", "productTypes"} {
		if !got[want] {
			t.Fatalf("includedData missing %q: %q", want, raw)
		}
	}
}

func TestAmazonListListings(t *testing.T) {
	t.Parallel()

	const listingsJSON = `{
		"numberOfResults": 2,
		"pagination": {"nextToken": "next-3", "previousToken": "prev-1"},
		"items": [
			{
				"sku": "SKU-1",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000TEST",
					"itemName": "Travel Bag",
					"productType": "LUGGAGE",
					"status": ["BUYABLE", "DISCOVERABLE"],
					"createdDate": "2026-01-01T00:00:00Z",
					"lastUpdatedDate": "2026-01-02T00:00:00Z"
				}],
				"offers": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"offerType": "B2C",
					"price": {"amount": "19.99", "currencyCode": "USD"}
				}]
			},
			{
				"sku": "SKU-2",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000TEST2",
					"itemName": "Camp Stove",
					"productType": "CAMPING",
					"status": [],
					"createdDate": "2026-01-01T00:00:00Z",
					"lastUpdatedDate": "2026-01-02T00:00:00Z"
				}],
				"offers": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"offerType": "B2C",
					"price": {"amount": "5.00", "currencyCode": "USD"}
				}]
			}
		]
	}`

	var mu sync.Mutex
	var capturedQuery map[string]string
	accessTokenHeader := ""
	authorizationHeader := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/listings/2021-08-01/items/SELLER-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		query := r.URL.Query()
		captured := map[string]string{}
		for _, key := range []string{"marketplaceIds", "pageSize", "pageToken", "includedData", "withStatus", "withoutStatus", "identifiers", "identifiersType"} {
			captured[key] = query.Get(key)
		}
		mu.Lock()
		capturedQuery = captured
		accessTokenHeader = r.Header.Get("x-amz-access-token")
		authorizationHeader = r.Header.Get("Authorization")
		mu.Unlock()
		amazonProductsWriteJSON(w, listingsJSON)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	page, err := adapter.ListListings(t.Context(), amazonProductsTestCredential(), ListingQuery{
		Query:  "SKU-1",
		Cursor: "next-2",
	})
	if err != nil {
		t.Fatalf("ListListings: %v", err)
	}
	if len(page.Items) != 2 {
		t.Fatalf("expected 2 listings, got %d", len(page.Items))
	}
	first := page.Items[0]
	if first.ExternalListingID != "SKU-1" || first.Title != "Travel Bag" || first.PriceMinor != 1999 || first.Currency != "USD" || first.Status != "active" {
		t.Fatalf("unexpected first listing: %+v", first)
	}
	second := page.Items[1]
	if second.ExternalListingID != "SKU-2" || second.Title != "Camp Stove" || second.PriceMinor != 500 || second.Status != "inactive" {
		t.Fatalf("unexpected second listing: %+v", second)
	}
	if page.NextCursor != "next-3" {
		t.Fatalf("unexpected next cursor: %q", page.NextCursor)
	}

	mu.Lock()
	query := capturedQuery
	tokenHeader := accessTokenHeader
	authHeader := authorizationHeader
	mu.Unlock()
	if query["marketplaceIds"] != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected marketplaceIds: %q", query["marketplaceIds"])
	}
	if query["pageSize"] != "20" {
		t.Fatalf("unexpected pageSize: %q", query["pageSize"])
	}
	if query["pageToken"] != "next-2" {
		t.Fatalf("unexpected pageToken: %q", query["pageToken"])
	}
	if query["withStatus"] != "BUYABLE,DISCOVERABLE" {
		t.Fatalf("unexpected withStatus: %q", query["withStatus"])
	}
	if query["withoutStatus"] != "" {
		t.Fatalf("expected empty withoutStatus, got %q", query["withoutStatus"])
	}
	if query["identifiers"] != "SKU-1" || query["identifiersType"] != "SKU" {
		t.Fatalf("unexpected identifier query: identifiers=%q identifiersType=%q", query["identifiers"], query["identifiersType"])
	}
	amazonProductsAssertIncludedData(t, query["includedData"])
	if tokenHeader != "amz-token" {
		t.Fatalf("expected x-amz-access-token header, got %q", tokenHeader)
	}
	if !strings.HasPrefix(authHeader, "AWS4-") {
		t.Fatalf("expected SigV4 Authorization header, got %q", authHeader)
	}
}

func TestAmazonListListingsInactiveAndInvalidStatus(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var capturedQuery map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/listings/2021-08-01/items/SELLER-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		query := r.URL.Query()
		mu.Lock()
		capturedQuery = map[string]string{
			"withStatus":    query.Get("withStatus"),
			"withoutStatus": query.Get("withoutStatus"),
		}
		mu.Unlock()
		amazonProductsWriteJSON(w, `{"numberOfResults":0,"items":[]}`)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	page, err := adapter.ListListings(t.Context(), amazonProductsTestCredential(), ListingQuery{Status: "inactive"})
	if err != nil {
		t.Fatalf("ListListings inactive: %v", err)
	}
	if len(page.Items) != 0 || page.NextCursor != "" {
		t.Fatalf("unexpected empty page: %+v", page)
	}
	mu.Lock()
	query := capturedQuery
	mu.Unlock()
	if query["withoutStatus"] != "BUYABLE,DISCOVERABLE" {
		t.Fatalf("unexpected withoutStatus: %q", query["withoutStatus"])
	}
	if query["withStatus"] != "" {
		t.Fatalf("expected empty withStatus, got %q", query["withStatus"])
	}

	noNetworkAdapter := NewAmazonAdapter(nil)
	_, err = noNetworkAdapter.ListListings(t.Context(), amazonProductsTestCredential(), ListingQuery{Status: "archived"})
	amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestAmazonGetListing(t *testing.T) {
	t.Parallel()

	const itemJSON = `{
		"sku": "SKU-1",
		"summaries": [{
			"marketplaceId": "ATVPDKIKX0DER",
			"asin": "B000TEST",
			"itemName": "Travel Bag",
			"productType": "LUGGAGE",
			"status": ["BUYABLE", "DISCOVERABLE"],
			"createdDate": "2026-01-01T00:00:00Z",
			"lastUpdatedDate": "2026-01-02T00:00:00Z"
		}],
		"offers": [{
			"marketplaceId": "ATVPDKIKX0DER",
			"offerType": "B2C",
			"price": {"amount": "19.99", "currencyCode": "USD"}
		}],
		"productTypes": [{"marketplaceId": "ATVPDKIKX0DER", "productType": "LUGGAGE"}]
	}`

	var mu sync.Mutex
	var capturedQuery map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/listings/2021-08-01/items/SELLER-1/SKU-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		query := r.URL.Query()
		mu.Lock()
		capturedQuery = map[string]string{
			"marketplaceIds": query.Get("marketplaceIds"),
			"includedData":   query.Get("includedData"),
		}
		mu.Unlock()
		amazonProductsWriteJSON(w, itemJSON)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	detail, err := adapter.GetListing(t.Context(), amazonProductsTestCredential(), "SKU-1")
	if err != nil {
		t.Fatalf("GetListing: %v", err)
	}
	if detail.ExternalListingID != "SKU-1" || detail.Title != "Travel Bag" || detail.PriceMinor != 1999 || detail.Currency != "USD" || detail.Status != "active" {
		t.Fatalf("unexpected listing detail: %+v", detail)
	}
	if len(detail.Items) != 1 {
		t.Fatalf("expected 1 listing item, got %d", len(detail.Items))
	}
	item := detail.Items[0]
	if item.SellerSKU != "SKU-1" || item.Title != "Travel Bag" || item.PriceMinor != 1999 || item.Currency != "USD" || item.Status != "active" {
		t.Fatalf("unexpected listing item: %+v", item)
	}
	if !identifierContains(item.Identifiers, "asin", "B000TEST") {
		t.Fatalf("expected asin identifier B000TEST, got %+v", item.Identifiers)
	}
	if !identifierContains(item.Identifiers, "sku", "SKU-1") {
		t.Fatalf("expected sku identifier SKU-1, got %+v", item.Identifiers)
	}
	mu.Lock()
	query := capturedQuery
	mu.Unlock()
	if query["marketplaceIds"] != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected marketplaceIds: %q", query["marketplaceIds"])
	}
	amazonProductsAssertIncludedData(t, query["includedData"])
}

func TestAmazonListListingsMalformedAmountDegrades(t *testing.T) {
	t.Parallel()

	const listingsJSON = `{
		"numberOfResults": 2,
		"items": [
			{
				"sku": "SKU-BAD",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000BAD",
					"itemName": "Bad Price Item",
					"productType": "LUGGAGE",
					"status": ["BUYABLE"]
				}],
				"offers": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"offerType": "B2C",
					"price": {"amount": "not-a-number", "currencyCode": "USD"}
				}]
			},
			{
				"sku": "SKU-GOOD",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000GOOD",
					"itemName": "Good Price Item",
					"productType": "LUGGAGE",
					"status": ["BUYABLE"]
				}],
				"offers": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"offerType": "B2C",
					"price": {"amount": "12.34", "currencyCode": "USD"}
				}]
			}
		]
	}`

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/listings/2021-08-01/items/SELLER-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		amazonProductsWriteJSON(w, listingsJSON)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	page, err := adapter.ListListings(t.Context(), amazonProductsTestCredential(), ListingQuery{})
	if err != nil {
		t.Fatalf("ListListings should tolerate malformed amount: %v", err)
	}
	if len(page.Items) != 2 {
		t.Fatalf("expected 2 listings, got %d", len(page.Items))
	}
	bad := page.Items[0]
	if bad.ExternalListingID != "SKU-BAD" || bad.PriceMinor != 0 || bad.Currency != "USD" {
		t.Fatalf("unexpected malformed listing: %+v", bad)
	}
	if bad.Attributes["price"] != "not-a-number" {
		t.Fatalf("expected raw malformed amount preserved in attributes, got %+v", bad.Attributes)
	}
	good := page.Items[1]
	if good.ExternalListingID != "SKU-GOOD" || good.PriceMinor != 1234 || good.Currency != "USD" {
		t.Fatalf("unexpected valid listing: %+v", good)
	}
}

func TestAmazonGetListingMalformedAmountDegrades(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name         string
		sku          string
		itemJSON     string
		wantCurrency string
		wantRawPrice string
	}{
		{
			name: "offer amount",
			sku:  "SKU-OFFER-BAD",
			itemJSON: `{
				"sku": "SKU-OFFER-BAD",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000OFFER",
					"itemName": "Offer Bad",
					"status": ["BUYABLE"]
				}],
				"offers": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"offerType": "B2C",
					"price": {"amount": "oops", "currencyCode": "EUR"}
				}]
			}`,
			wantCurrency: "EUR",
			wantRawPrice: "oops",
		},
		{
			name: "attribute amount",
			sku:  "SKU-ATTR-BAD",
			itemJSON: `{
				"sku": "SKU-ATTR-BAD",
				"summaries": [{
					"marketplaceId": "ATVPDKIKX0DER",
					"asin": "B000ATTR",
					"itemName": "Attribute Bad",
					"status": ["BUYABLE"]
				}],
				"attributes": {
					"purchasable_offer": [{
						"marketplace_id": "ATVPDKIKX0DER",
						"currency": "GBP",
						"our_price": [{"schedule": [{"value_with_tax": "bad-amount"}]}]
					}]
				}
			}`,
			wantCurrency: "GBP",
			wantRawPrice: "bad-amount",
		},
	}
	for _, tc := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if amazonProductsAssertTokenRequest(w, r) {
				return
			}
			if r.Method != http.MethodGet || r.URL.Path != "/listings/2021-08-01/items/SELLER-1/"+tc.sku {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
				return
			}
			amazonProductsWriteJSON(w, tc.itemJSON)
		}))
		adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
		detail, err := adapter.GetListing(t.Context(), amazonProductsTestCredential(), tc.sku)
		server.Close()
		if err != nil {
			t.Fatalf("%s: GetListing should tolerate malformed amount: %v", tc.name, err)
		}
		if detail.ExternalListingID != tc.sku || detail.PriceMinor != 0 || detail.Currency != tc.wantCurrency {
			t.Fatalf("%s: unexpected listing detail: %+v", tc.name, detail)
		}
		if detail.Attributes["price"] != tc.wantRawPrice {
			t.Fatalf("%s: expected raw amount %q in attributes, got %+v", tc.name, tc.wantRawPrice, detail.Attributes)
		}
		if len(detail.Items) != 1 || detail.Items[0].PriceMinor != 0 || detail.Items[0].Currency != tc.wantCurrency {
			t.Fatalf("%s: unexpected listing item: %+v", tc.name, detail.Items)
		}
	}
}

func TestAmazonCreateListing(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	method := ""
	path := ""
	query := map[string]string{}
	var rawBody []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		method = r.Method
		path = r.URL.Path
		query = map[string]string{"marketplaceIds": r.URL.Query().Get("marketplaceIds")}
		rawBody = body
		mu.Unlock()
		amazonProductsWriteJSON(w, `{"sku":"SKU-NEW","status":"ACCEPTED","submissionId":"sub-1"}`)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	listing, err := adapter.CreateListing(t.Context(), amazonProductsTestCredential(), ListingCreate{
		Title:       "Travel Bag",
		PriceMinor:  2550,
		Quantity:    1,
		SKU:         "SKU-NEW",
		ProductType: "LUGGAGE",
		Attributes:  map[string]any{"brand": []map[string]any{{"value": "Acme"}}},
	})
	if err != nil {
		t.Fatalf("CreateListing: %v", err)
	}
	if listing.ExternalListingID != "SKU-NEW" || listing.Title != "Travel Bag" || listing.PriceMinor != 2550 || listing.Currency != "USD" || listing.Status != "ACCEPTED" {
		t.Fatalf("unexpected created listing: %+v", listing)
	}

	mu.Lock()
	gotMethod := method
	gotPath := path
	gotQuery := query
	bodyBytes := append([]byte(nil), rawBody...)
	mu.Unlock()
	if gotMethod != http.MethodPut || gotPath != "/listings/2021-08-01/items/SELLER-1/SKU-NEW" {
		t.Fatalf("unexpected request: %s %s", gotMethod, gotPath)
	}
	if gotQuery["marketplaceIds"] != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected marketplaceIds: %q", gotQuery["marketplaceIds"])
	}
	var body struct {
		ProductType string `json:"productType"`
		Attributes  struct {
			ItemName []struct {
				Value         string `json:"value"`
				LanguageTag   string `json:"language_tag"`
				MarketplaceID string `json:"marketplace_id"`
			} `json:"item_name"`
			PurchasableOffer []struct {
				MarketplaceID string `json:"marketplace_id"`
				Currency      string `json:"currency"`
				OurPrice      []struct {
					Schedule []struct {
						ValueWithTax string `json:"value_with_tax"`
					} `json:"schedule"`
				} `json:"our_price"`
			} `json:"purchasable_offer"`
			Brand []struct {
				Value string `json:"value"`
			} `json:"brand"`
		} `json:"attributes"`
	}
	if err := json.Unmarshal(bodyBytes, &body); err != nil {
		t.Fatalf("decode create body: %v (%s)", err, string(bodyBytes))
	}
	if body.ProductType != "LUGGAGE" {
		t.Fatalf("unexpected productType: %q", body.ProductType)
	}
	if len(body.Attributes.ItemName) != 1 || body.Attributes.ItemName[0].Value != "Travel Bag" ||
		body.Attributes.ItemName[0].LanguageTag != "en_US" || body.Attributes.ItemName[0].MarketplaceID != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected item_name attribute: %+v", body.Attributes.ItemName)
	}
	if len(body.Attributes.PurchasableOffer) != 1 || body.Attributes.PurchasableOffer[0].Currency != "USD" ||
		body.Attributes.PurchasableOffer[0].MarketplaceID != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected purchasable_offer attribute: %+v", body.Attributes.PurchasableOffer)
	}
	if len(body.Attributes.PurchasableOffer[0].OurPrice) != 1 || len(body.Attributes.PurchasableOffer[0].OurPrice[0].Schedule) != 1 ||
		body.Attributes.PurchasableOffer[0].OurPrice[0].Schedule[0].ValueWithTax != "25.50" {
		t.Fatalf("unexpected purchasable_offer price: %+v", body.Attributes.PurchasableOffer[0].OurPrice)
	}
	if len(body.Attributes.Brand) != 1 || body.Attributes.Brand[0].Value != "Acme" {
		t.Fatalf("expected input attributes preserved, got %+v", body.Attributes.Brand)
	}
}

func TestAmazonCreateListingInvalidSubmissionAndValidation(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		amazonProductsWriteJSON(w, `{"sku":"SKU-BAD","status":"INVALID","submissionId":"sub-2","issues":[{"code":"INVALID_ATTRIBUTE","message":"invalid item name","severity":"ERROR","categories":["INVALID_ATTRIBUTE"]}]}`)
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	_, err := adapter.CreateListing(t.Context(), amazonProductsTestCredential(), ListingCreate{
		Title:       "Bad Bag",
		PriceMinor:  2550,
		Quantity:    1,
		SKU:         "SKU-BAD",
		ProductType: "LUGGAGE",
	})
	appErr := amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)
	if !strings.Contains(appErr.Message, "invalid item name") {
		t.Fatalf("expected issue message in error, got %q", appErr.Message)
	}
	if !strings.Contains(appErr.Message, "INVALID_ATTRIBUTE") {
		t.Fatalf("expected issue code in error, got %q", appErr.Message)
	}

	baseInput := ListingCreate{
		Title:       "Travel Bag",
		PriceMinor:  2550,
		Quantity:    1,
		SKU:         "SKU-NEW",
		ProductType: "LUGGAGE",
	}
	cases := []struct {
		name   string
		mutate func(*ListingCreate)
	}{
		{"missing sku", func(in *ListingCreate) { in.SKU = "  " }},
		{"missing product type", func(in *ListingCreate) { in.ProductType = "" }},
		{"missing title", func(in *ListingCreate) { in.Title = "   " }},
		{"zero price", func(in *ListingCreate) { in.PriceMinor = 0 }},
		{"negative price", func(in *ListingCreate) { in.PriceMinor = -1 }},
		{"zero quantity", func(in *ListingCreate) { in.Quantity = 0 }},
	}
	noNetworkAdapter := NewAmazonAdapter(nil)
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			input := baseInput
			tc.mutate(&input)
			_, err := noNetworkAdapter.CreateListing(t.Context(), amazonProductsTestCredential(), input)
			amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)
		})
	}
}

func TestAmazonUpdateListing(t *testing.T) {
	t.Parallel()

	const itemJSON = `{
		"sku": "SKU-1",
		"summaries": [{
			"marketplaceId": "ATVPDKIKX0DER",
			"asin": "B000TEST",
			"itemName": "Travel Bag",
			"productType": "LUGGAGE",
			"status": ["BUYABLE"],
			"createdDate": "2026-01-01T00:00:00Z",
			"lastUpdatedDate": "2026-01-02T00:00:00Z"
		}],
		"offers": [{
			"marketplaceId": "ATVPDKIKX0DER",
			"offerType": "B2C",
			"price": {"amount": "19.99", "currencyCode": "USD"}
		}],
		"productTypes": [{"marketplaceId": "ATVPDKIKX0DER", "productType": "LUGGAGE"}],
		"attributes": {
			"item_name": [{"value": "Travel Bag", "language_tag": "en_US", "marketplace_id": "ATVPDKIKX0DER"}]
		}
	}`

	var mu sync.Mutex
	var requests []string
	var patchQuery map[string]string
	var patchBody []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if amazonProductsAssertTokenRequest(w, r) {
			return
		}
		if r.URL.Path != "/listings/2021-08-01/items/SELLER-1/SKU-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		switch r.Method {
		case http.MethodGet:
			mu.Lock()
			requests = append(requests, http.MethodGet)
			mu.Unlock()
			amazonProductsWriteJSON(w, itemJSON)
		case http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			requests = append(requests, http.MethodPatch)
			patchQuery = map[string]string{"marketplaceIds": r.URL.Query().Get("marketplaceIds")}
			patchBody = body
			mu.Unlock()
			amazonProductsWriteJSON(w, `{"sku":"SKU-1","status":"ACCEPTED","submissionId":"sub-3"}`)
		default:
			t.Errorf("unexpected method: %s", r.Method)
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer server.Close()

	adapter := NewAmazonAdapter(server.Client(), WithAmazonEndpoints(server.URL, server.URL, server.URL))
	price := int64(3000)
	if err := adapter.UpdateListing(t.Context(), amazonProductsTestCredential(), "SKU-1", ListingUpdate{
		Title:      "Updated Bag",
		PriceMinor: &price,
	}); err != nil {
		t.Fatalf("UpdateListing: %v", err)
	}

	mu.Lock()
	gotRequests := append([]string(nil), requests...)
	gotQuery := patchQuery
	bodyBytes := append([]byte(nil), patchBody...)
	mu.Unlock()
	if len(gotRequests) != 2 || gotRequests[0] != http.MethodGet || gotRequests[1] != http.MethodPatch {
		t.Fatalf("expected GET then PATCH, got %v", gotRequests)
	}
	if gotQuery["marketplaceIds"] != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected marketplaceIds: %q", gotQuery["marketplaceIds"])
	}
	var body struct {
		ProductType string `json:"productType"`
		Patches     []struct {
			Op    string `json:"op"`
			Path  string `json:"path"`
			Value []struct {
				Value         string `json:"value,omitempty"`
				LanguageTag   string `json:"language_tag,omitempty"`
				MarketplaceID string `json:"marketplace_id,omitempty"`
				Currency      string `json:"currency,omitempty"`
				OurPrice      []struct {
					Schedule []struct {
						ValueWithTax string `json:"value_with_tax"`
					} `json:"schedule"`
				} `json:"our_price,omitempty"`
			} `json:"value"`
		} `json:"patches"`
	}
	if err := json.Unmarshal(bodyBytes, &body); err != nil {
		t.Fatalf("decode patch body: %v (%s)", err, string(bodyBytes))
	}
	if body.ProductType != "LUGGAGE" {
		t.Fatalf("unexpected productType: %q", body.ProductType)
	}
	if len(body.Patches) != 2 {
		t.Fatalf("expected 2 patches, got %+v", body.Patches)
	}
	var titlePatch, offerPatch *struct {
		Op    string `json:"op"`
		Path  string `json:"path"`
		Value []struct {
			Value         string `json:"value,omitempty"`
			LanguageTag   string `json:"language_tag,omitempty"`
			MarketplaceID string `json:"marketplace_id,omitempty"`
			Currency      string `json:"currency,omitempty"`
			OurPrice      []struct {
				Schedule []struct {
					ValueWithTax string `json:"value_with_tax"`
				} `json:"schedule"`
			} `json:"our_price,omitempty"`
		} `json:"value"`
	}
	for i := range body.Patches {
		patch := &body.Patches[i]
		switch patch.Path {
		case "/attributes/item_name":
			titlePatch = patch
		case "/attributes/purchasable_offer":
			offerPatch = patch
		}
	}
	if titlePatch == nil || titlePatch.Op != "replace" || len(titlePatch.Value) != 1 {
		t.Fatalf("unexpected item_name patch: %+v", titlePatch)
	}
	titleValue := titlePatch.Value[0]
	if titleValue.Value != "Updated Bag" || titleValue.LanguageTag != "en_US" || titleValue.MarketplaceID != "ATVPDKIKX0DER" {
		t.Fatalf("unexpected item_name patch value: %+v", titleValue)
	}
	if offerPatch == nil || offerPatch.Op != "replace" || len(offerPatch.Value) != 1 {
		t.Fatalf("unexpected purchasable_offer patch: %+v", offerPatch)
	}
	offerValue := offerPatch.Value[0]
	if offerValue.MarketplaceID != "ATVPDKIKX0DER" || offerValue.Currency != "USD" {
		t.Fatalf("unexpected purchasable_offer patch value: %+v", offerValue)
	}
	if len(offerValue.OurPrice) != 1 || len(offerValue.OurPrice[0].Schedule) != 1 || offerValue.OurPrice[0].Schedule[0].ValueWithTax != "30.00" {
		t.Fatalf("unexpected purchasable_offer price: %+v", offerValue.OurPrice)
	}
}

func TestAmazonUpdateListingValidation(t *testing.T) {
	t.Parallel()

	adapter := NewAmazonAdapter(nil)
	cred := amazonProductsTestCredential()
	err := adapter.UpdateListing(t.Context(), cred, "SKU-1", ListingUpdate{})
	amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)

	err = adapter.UpdateListing(t.Context(), cred, "SKU-1", ListingUpdate{Title: "   "})
	amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)

	negative := int64(-10)
	err = adapter.UpdateListing(t.Context(), cred, "SKU-1", ListingUpdate{PriceMinor: &negative})
	amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)

	err = adapter.UpdateListing(t.Context(), cred, "  ", ListingUpdate{Title: "Updated"})
	amazonProductsRequireAppErr(t, err, apperr.CodeInvalidInput)
}
