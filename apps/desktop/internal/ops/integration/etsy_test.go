package integration

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"golang.org/x/oauth2"
)

const testEtsyShopID = "123456"

func testCredential() ConnectionCredential {
	return ConnectionCredential{
		Platform:    "etsy",
		ShopID:      testEtsyShopID,
		ShopName:    "Test Shop",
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

func writeJSONBody(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, body)
}

func identifierContains(ids []Identifier, idType string, wantValue string) bool {
	for _, id := range ids {
		if id.Type != idType {
			continue
		}
		if wantValue == "" || strings.Contains(id.Value, wantValue) {
			return true
		}
	}
	return false
}

func TestEtsyDescriptorAuthAndReadiness(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	if adapter.Platform() != "etsy" {
		t.Fatalf("unexpected platform: %q", adapter.Platform())
	}
	if adapter.DisplayName() != "Etsy" {
		t.Fatalf("unexpected display name: %q", adapter.DisplayName())
	}

	wantCaps := Capabilities{
		ProductsRead:     true,
		ProductsWrite:    true,
		ProductsCreate:   true,
		OrdersRead:       true,
		OrdersDetail:     true,
		FulfillmentWrite: true,
		AdsRead:          false,
	}
	if got := adapter.Capabilities(); got != wantCaps {
		t.Fatalf("unexpected capabilities: got %+v want %+v", got, wantCaps)
	}

	methods := adapter.AuthMethods()
	if len(methods) == 0 {
		t.Fatal("expected at least one auth method")
	}
	var oauth *AuthMethodDescriptor
	for i := range methods {
		if methods[i].ID == "oauth2" {
			oauth = &methods[i]
			break
		}
	}
	if oauth == nil {
		t.Fatalf("expected oauth2 auth method, got %+v", methods)
	}
	if oauth.Kind != "oauth" {
		t.Fatalf("unexpected auth kind: %q", oauth.Kind)
	}
	if strings.TrimSpace(oauth.Label) == "" {
		t.Fatal("expected non-empty oauth label")
	}
	requiredScopes := []string{"shops_r", "listings_r", "listings_w", "transactions_r", "transactions_w"}
	for _, required := range requiredScopes {
		found := false
		for _, scope := range oauth.Scopes {
			if scope == required {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected scope %q in %v", required, oauth.Scopes)
		}
	}

	if ready, reason := adapter.Readiness(AuthConfig{}); ready || strings.TrimSpace(reason) == "" {
		t.Fatalf("expected unready with reason when APIKey is empty, got ready=%v reason=%q", ready, reason)
	}
	if ready, reason := adapter.Readiness(AuthConfig{APIKey: "   "}); ready || strings.TrimSpace(reason) == "" {
		t.Fatalf("expected unready with reason for blank APIKey, got ready=%v reason=%q", ready, reason)
	}
	if ready, reason := adapter.Readiness(AuthConfig{APIKey: "test-api-key"}); !ready || reason != "" {
		t.Fatalf("expected ready without reason, got ready=%v reason=%q", ready, reason)
	}
}

func TestEtsyListListingsPaginationAndQuery(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var offsets []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/listings" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if got := r.URL.Query().Get("state"); got != "active" {
			t.Errorf("unexpected state query: %q", got)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		if got := r.URL.Query().Get("limit"); got != "2" {
			t.Errorf("unexpected limit: %q", got)
		}
		offset := r.URL.Query().Get("offset")
		mu.Lock()
		offsets = append(offsets, offset)
		mu.Unlock()
		switch offset {
		case "", "0":
			writeJSONBody(w, `{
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
			writeJSONBody(w, `{
				"count": 3,
				"results": [
					{
						"listing_id": 1003,
						"shop_id": 123456,
						"title": "Ceramic Bowl",
						"state": "active",
						"quantity": 1,
						"url": "https://www.etsy.com/listing/1003",
						"currency_code": "USD",
						"price": {"amount": 1800, "divisor": 100, "currency_code": "USD"}
					}
				],
				"pagination": {"effective_limit": 2, "effective_offset": 2, "effective_page": 2, "next_offset": null, "next_page": null}
			}`)
		default:
			t.Errorf("unexpected offset: %q", offset)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	first, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{Limit: 2})
	if err != nil {
		t.Fatalf("ListListings first page: %v", err)
	}
	if len(first.Items) != 2 {
		t.Fatalf("expected 2 listings, got %d", len(first.Items))
	}
	if first.NextCursor != "2" {
		t.Fatalf("expected next cursor 2, got %q", first.NextCursor)
	}
	firstItem := first.Items[0]
	if firstItem.ExternalListingID != "1001" || firstItem.Title != "Handmade Mug" {
		t.Fatalf("unexpected first listing: %+v", firstItem)
	}
	if firstItem.PriceMinor != 2500 || firstItem.Currency != "USD" {
		t.Fatalf("unexpected first price: %+v", firstItem)
	}
	if firstItem.Status != "active" || firstItem.URL != "https://www.etsy.com/listing/1001" {
		t.Fatalf("unexpected first metadata: %+v", firstItem)
	}
	if firstItem.Attributes == nil {
		t.Fatalf("expected listing attributes to be populated")
	}
	if first.Items[1].PriceMinor != 1995 || first.Items[1].Currency != "EUR" {
		t.Fatalf("unexpected second listing price: %+v", first.Items[1])
	}

	second, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{Limit: 2, Cursor: first.NextCursor})
	if err != nil {
		t.Fatalf("ListListings second page: %v", err)
	}
	if len(second.Items) != 1 || second.Items[0].ExternalListingID != "1003" {
		t.Fatalf("unexpected second page: %+v", second.Items)
	}
	if second.NextCursor != "" {
		t.Fatalf("expected empty cursor, got %q", second.NextCursor)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(offsets) != 2 || offsets[0] != "" && offsets[0] != "0" || offsets[1] != "2" {
		t.Fatalf("unexpected offsets: %#v", offsets)
	}
}

func TestEtsyGetListingDetailsAndInventoryItems(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		switch r.URL.Path {
		case "/v3/application/listings/1001":
			writeJSONBody(w, `{
				"listing_id": 1001,
				"shop_id": 123456,
				"title": "Handmade Mug",
				"description": "A ceramic mug",
				"state": "active",
				"quantity": 4,
				"url": "https://www.etsy.com/listing/1001",
				"currency_code": "USD",
				"tags": ["mug", "ceramic"],
				"price": {"amount": 2500, "divisor": 100, "currency_code": "USD"}
			}`)
		case "/v3/application/listings/1001/inventory":
			writeJSONBody(w, `{
				"listing_id": 1001,
				"products": [
					{
						"product_id": 2001,
						"sku": "SKU-RED",
						"property_values": [
							{"property_id": 1, "property_name": "Color", "value_ids": [10], "values": ["Red"]},
							{"property_id": 2, "property_name": "Size", "values": ["Large"]}
						],
						"offerings": [
							{"offering_id": 3001, "quantity": 3, "is_enabled": true, "price": {"amount": 2500, "divisor": 100, "currency_code": "USD"}},
							{"offering_id": 3002, "quantity": 2, "is_enabled": false, "price": {"amount": 2700, "divisor": 100, "currency_code": "USD"}}
						]
					},
					{
						"product_id": 2002,
						"sku": "SKU-DEFAULT",
						"property_values": [],
						"offerings": [
							{"offering_id": 3003, "quantity": 5, "is_enabled": true, "price": {"amount": 18000, "divisor": 1000, "currency_code": "EUR"}}
						]
					}
				]
			}`)
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	detail, err := adapter.GetListing(t.Context(), testCredential(), "1001")
	if err != nil {
		t.Fatalf("GetListing: %v", err)
	}
	if detail.ExternalListingID != "1001" || detail.Title != "Handmade Mug" || detail.PriceMinor != 2500 || detail.Currency != "USD" {
		t.Fatalf("unexpected listing detail: %+v", detail.Listing)
	}
	if len(detail.Items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(detail.Items))
	}

	variationItem := detail.Items[0]
	if variationItem.ExternalItemID != "2001" || variationItem.ItemType != "variation" {
		t.Fatalf("unexpected variation item identity: %+v", variationItem)
	}
	if variationItem.Title != "Handmade Mug" || variationItem.SellerSKU != "SKU-RED" {
		t.Fatalf("unexpected variation item fields: %+v", variationItem)
	}
	if variationItem.PriceMinor != 2500 || variationItem.Currency != "USD" {
		t.Fatalf("unexpected variation item price: %+v", variationItem)
	}
	if variationItem.Status != "active" {
		t.Fatalf("unexpected variation item status: %q", variationItem.Status)
	}
	if !identifierContains(variationItem.Identifiers, "listing_id", "1001") ||
		!identifierContains(variationItem.Identifiers, "product_id", "2001") ||
		!identifierContains(variationItem.Identifiers, "sku", "SKU-RED") ||
		!identifierContains(variationItem.Identifiers, "variation", "Red") ||
		!identifierContains(variationItem.Identifiers, "variation", "Large") {
		t.Fatalf("unexpected variation identifiers: %+v", variationItem.Identifiers)
	}
	if variationItem.Attributes == nil {
		t.Fatalf("expected variation attributes")
	}
	if variationItem.Attributes["quantity"] != 5 {
		t.Fatalf("expected total offering quantity 5, got %#v", variationItem.Attributes["quantity"])
	}

	simpleItem := detail.Items[1]
	if simpleItem.ExternalItemID != "2002" || simpleItem.ItemType != "simple" {
		t.Fatalf("unexpected simple item identity: %+v", simpleItem)
	}
	if simpleItem.SellerSKU != "SKU-DEFAULT" || simpleItem.PriceMinor != 1800 || simpleItem.Currency != "EUR" {
		t.Fatalf("unexpected simple item fields: %+v", simpleItem)
	}
	if identifierContains(simpleItem.Identifiers, "variation", "") {
		t.Fatalf("did not expect variation identifier for simple item: %+v", simpleItem.Identifiers)
	}
	if !identifierContains(simpleItem.Identifiers, "product_id", "2002") {
		t.Fatalf("missing product_id identifier: %+v", simpleItem.Identifiers)
	}
}

func TestEtsyUpdateListingPatchContract(t *testing.T) {
	t.Parallel()

	type patchCase struct {
		name      string
		id        string
		update    ListingUpdate
		wantTitle *string
		wantPrice *float64
	}

	title := "Updated Title"
	price := int64(3499)
	priceMajor := 34.99
	cases := []patchCase{
		{name: "title only", id: "555", update: ListingUpdate{Title: title}, wantTitle: &title},
		{name: "price only", id: "556", update: ListingUpdate{PriceMinor: &price}, wantPrice: &priceMajor},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPatch {
					t.Errorf("expected PATCH, got %s", r.Method)
				}
				if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/listings/"+tc.id {
					t.Errorf("unexpected path: %s", r.URL.Path)
				}
				if got := r.Header.Get("x-api-key"); got != "test-api-key" {
					t.Errorf("unexpected x-api-key: %q", got)
				}
				if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
					t.Errorf("unexpected Authorization: %q", got)
				}
				if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/x-www-form-urlencoded") {
					t.Errorf("unexpected Content-Type: %q", got)
				}
				if err := r.ParseForm(); err != nil {
					t.Errorf("parse form: %v", err)
				}
				if tc.wantTitle == nil {
					if r.PostForm.Has("title") {
						t.Errorf("did not expect title in form: %#v", r.PostForm)
					}
				} else if got := r.PostForm.Get("title"); got != *tc.wantTitle {
					t.Errorf("title = %q, want %q", got, *tc.wantTitle)
				}
				if tc.wantPrice == nil {
					if r.PostForm.Has("price") {
						t.Errorf("did not expect price in form: %#v", r.PostForm)
					}
				} else {
					gotPrice, err := strconv.ParseFloat(r.PostForm.Get("price"), 64)
					if err != nil || gotPrice != *tc.wantPrice {
						t.Errorf("price = %q, want %v", r.PostForm.Get("price"), *tc.wantPrice)
					}
				}
				writeJSONBody(w, `{}`)
			}))
			defer server.Close()

			adapter := NewEtsyAdapter(server.Client(), server.URL)
			if err := adapter.UpdateListing(t.Context(), testCredential(), tc.id, tc.update); err != nil {
				t.Fatalf("UpdateListing: %v", err)
			}
		})
	}
}

func TestEtsyUpdateListingValidationAndFailures(t *testing.T) {
	t.Parallel()

	t.Run("empty update rejected", func(t *testing.T) {
		requested := false
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requested = true
			w.WriteHeader(http.StatusOK)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		err := adapter.UpdateListing(t.Context(), testCredential(), "555", ListingUpdate{})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if requested {
			t.Fatal("expected no upstream request for empty update")
		}
	})

	t.Run("missing listing id rejected", func(t *testing.T) {
		adapter := NewEtsyAdapter(nil, "")
		err := adapter.UpdateListing(t.Context(), testCredential(), "  ", ListingUpdate{Title: "x"})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	})

	t.Run("upstream validation error mapped", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnprocessableEntity)
			writeJSONBody(w, `{"error": "invalid_listing", "message": "title is invalid"}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		err := adapter.UpdateListing(t.Context(), testCredential(), "555", ListingUpdate{Title: "x"})
		appErr := requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if !strings.Contains(appErr.Message, "title is invalid") {
			t.Fatalf("expected upstream detail in message, got %q", appErr.Message)
		}
	})
}

func TestEtsyCapabilitiesIncludeProductsCreate(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	caps := adapter.Capabilities()
	if !caps.ProductsCreate {
		t.Fatal("Etsy ProductsCreate should be true")
	}
	granted := adapter.EffectiveCapabilities("listings_r listings_w")
	if !granted.ProductsCreate {
		t.Fatal("listings_w should grant productsCreate")
	}
	readOnly := adapter.EffectiveCapabilities("listings_r")
	if readOnly.ProductsCreate {
		t.Fatal("listings_r must not grant productsCreate")
	}
}

func TestEtsyCreateListing(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		if r.URL.Path != "/v3/application/shops/42/listings" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/x-www-form-urlencoded") {
			t.Errorf("unexpected Content-Type: %q", got)
		}
		if err := r.ParseForm(); err != nil {
			t.Errorf("parse form: %v", err)
		}
		wantFields := map[string]string{
			"title":               "Mug",
			"description":         "Handmade mug",
			"price":               "19.99",
			"quantity":            "3",
			"taxonomy_id":         "123",
			"who_made":            "i_did",
			"when_made":           "2020_2026",
			"shipping_profile_id": "77",
			"return_policy_id":    "88",
			"type":                "physical",
		}
		for key, want := range wantFields {
			if got := r.PostForm.Get(key); got != want {
				t.Errorf("%s = %q, want %q", key, got, want)
			}
		}
		if got := r.PostForm.Get("tags"); got != "ceramic,coffee" {
			t.Errorf("tags = %q, want %q", got, "ceramic,coffee")
		}
		if got := r.PostForm.Get("materials"); got != "ceramic" {
			t.Errorf("materials = %q, want %q", got, "ceramic")
		}
		for key := range r.PostForm {
			if strings.Contains(key, "tags[") || strings.Contains(key, "materials[") {
				t.Errorf("did not expect indexed form field in form: %#v", r.PostForm)
			}
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{
			"listing_id": 555,
			"shop_id": 42,
			"title": "Mug",
			"description": "Handmade mug",
			"state": "draft",
			"quantity": 3,
			"price": {"amount": 1999, "divisor": 100, "currency_code": "USD"}
		}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	cred := testCredential()
	cred.ShopID = "42"
	listing, err := adapter.CreateListing(t.Context(), cred, ListingCreate{
		Title:             "Mug",
		Description:       "Handmade mug",
		PriceMinor:        1999,
		Quantity:          3,
		Tags:              []string{"ceramic", "coffee"},
		Materials:         []string{"ceramic"},
		TaxonomyID:        123,
		WhoMade:           "i_did",
		WhenMade:          "2020_2026",
		ShippingProfileID: 77,
		ReturnPolicyID:    88,
		Type:              "physical",
	})
	if err != nil {
		t.Fatalf("CreateListing: %v", err)
	}
	if listing.ExternalListingID != "555" || listing.Title != "Mug" {
		t.Fatalf("unexpected listing identity: %+v", listing)
	}
	if listing.Status != "draft" || listing.PriceMinor != 1999 || listing.Currency != "USD" {
		t.Fatalf("unexpected listing fields: %+v", listing)
	}
}

func TestEtsyCreateListingOmitsZeroOptionalFields(t *testing.T) {
	t.Parallel()

	requested := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requested = true
		if err := r.ParseForm(); err != nil {
			t.Errorf("parse form: %v", err)
		}
		for _, key := range []string{"shipping_profile_id", "return_policy_id", "type", "tags", "materials"} {
			if r.PostForm.Has(key) {
				t.Errorf("did not expect %s in form: %#v", key, r.PostForm)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{
			"listing_id": 556,
			"title": "Mug",
			"state": "draft",
			"price": {"amount": 1999, "divisor": 100, "currency_code": "USD"}
		}`)
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	cred := testCredential()
	cred.ShopID = "42"
	if _, err := adapter.CreateListing(t.Context(), cred, ListingCreate{
		Title:       "Mug",
		Description: "Handmade mug",
		PriceMinor:  1999,
		Quantity:    3,
		TaxonomyID:  123,
		WhoMade:     "i_did",
		WhenMade:    "2020_2026",
	}); err != nil {
		t.Fatalf("CreateListing: %v", err)
	}
	if !requested {
		t.Fatal("expected upstream request")
	}
}

func TestEtsyCreateListingValidation(t *testing.T) {
	t.Parallel()

	base := ListingCreate{
		Title:       "Mug",
		Description: "Handmade mug",
		PriceMinor:  1999,
		Quantity:    3,
		TaxonomyID:  123,
		WhoMade:     "i_did",
		WhenMade:    "2020_2026",
	}
	cases := []struct {
		name  string
		patch func(*ListingCreate)
	}{
		{name: "missing title", patch: func(in *ListingCreate) { in.Title = "  " }},
		{name: "missing description", patch: func(in *ListingCreate) { in.Description = "" }},
		{name: "non-positive price", patch: func(in *ListingCreate) { in.PriceMinor = 0 }},
		{name: "non-positive quantity", patch: func(in *ListingCreate) { in.Quantity = 0 }},
		{name: "missing taxonomy", patch: func(in *ListingCreate) { in.TaxonomyID = 0 }},
		{name: "missing who made", patch: func(in *ListingCreate) { in.WhoMade = " " }},
		{name: "missing when made", patch: func(in *ListingCreate) { in.WhenMade = "" }},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			requested := false
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requested = true
				w.WriteHeader(http.StatusOK)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), server.URL)
			cred := testCredential()
			cred.ShopID = "42"
			input := base
			tc.patch(&input)
			_, err := adapter.CreateListing(t.Context(), cred, input)
			requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
			if requested {
				t.Fatal("expected no upstream request for invalid listing")
			}
		})
	}
}

const testReceiptJSON = `{
	"receipt_id": 9001,
	"name": "Jane Buyer",
	"first_line": "1 Main St",
	"second_line": "Apt 2",
	"city": "Brooklyn",
	"state": "NY",
	"zip": "11201",
	"country_iso": "US",
	"status": "paid",
	"created_timestamp": 1700000000,
	"currency_code": "USD",
	"subtotal": {"amount": 5000, "divisor": 100, "currency_code": "USD"},
	"total_shipping_cost": {"amount": 500, "divisor": 100, "currency_code": "USD"},
	"total_tax_cost": {"amount": 300, "divisor": 100, "currency_code": "USD"},
	"grandtotal": {"amount": 5800, "divisor": 100, "currency_code": "USD"},
	"transactions": [
		{
			"transaction_id": 7001,
			"listing_id": 1001,
			"product_id": 2001,
			"title": "Handmade Mug",
			"sku": "SKU-RED",
			"quantity": 2,
			"price": {"amount": 2500, "divisor": 100, "currency_code": "USD"},
			"variations": [
				{"property_id": 1, "property_name": "Color", "value": "Red", "formatted_name": "Color", "formatted_value": "Red"}
			]
		}
	]
}`

func assertMappedReceipt(t *testing.T, order OrderDetail) {
	t.Helper()
	if order.ID != "9001" || order.ExternalOrderID != "9001" {
		t.Fatalf("unexpected order identity: ID=%q ExternalOrderID=%q", order.ID, order.ExternalOrderID)
	}
	if order.Status != "paid" || order.Currency != "USD" {
		t.Fatalf("unexpected order status/currency: %+v", order)
	}
	if order.SubtotalMinor != 5000 || order.ShippingMinor != 500 || order.TaxMinor != 300 || order.TotalMinor != 5800 {
		t.Fatalf("unexpected order totals: %+v", order)
	}
	if order.BuyerName != "Jane Buyer" {
		t.Fatalf("unexpected buyer name: %q", order.BuyerName)
	}
	wantAddress := ShippingAddress{
		Name:       "Jane Buyer",
		Line1:      "1 Main St",
		Line2:      "Apt 2",
		City:       "Brooklyn",
		State:      "NY",
		PostalCode: "11201",
		Country:    "US",
	}
	if order.ShippingAddress != wantAddress {
		t.Fatalf("unexpected shipping address: %+v", order.ShippingAddress)
	}
	if order.PlacedAt != "2023-11-14T22:13:20Z" {
		t.Fatalf("unexpected placedAt: %q", order.PlacedAt)
	}
	if len(order.Items) != 1 {
		t.Fatalf("expected 1 order item, got %d", len(order.Items))
	}
	item := order.Items[0]
	if item.ExternalLineID != "7001" || item.ExternalListingID != "1001" || item.ExternalItemID != "2001" {
		t.Fatalf("unexpected order item identities: %+v", item)
	}
	if item.Title != "Handmade Mug" || item.SellerSKU != "SKU-RED" {
		t.Fatalf("unexpected order item fields: %+v", item)
	}
	if item.Quantity != 2 || item.UnitPriceMinor != 2500 || item.Currency != "USD" {
		t.Fatalf("unexpected order item quantity/price: %+v", item)
	}
	if !identifierContains(item.Identifiers, "listing_id", "1001") ||
		!identifierContains(item.Identifiers, "product_id", "2001") ||
		!identifierContains(item.Identifiers, "sku", "SKU-RED") ||
		!identifierContains(item.Identifiers, "variation", "Red") {
		t.Fatalf("unexpected order item identifiers: %+v", item.Identifiers)
	}
	if item.Attributes == nil {
		t.Fatalf("expected order item attributes")
	}
}

func TestEtsyListOrdersAndGetOrder(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var listOffsets []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		switch r.URL.Path {
		case "/v3/application/shops/" + testEtsyShopID + "/receipts":
			if got := r.URL.Query().Get("limit"); got != "10" {
				t.Errorf("unexpected limit: %q", got)
			}
			if got := r.URL.Query().Get("status"); got != "" {
				t.Errorf("unexpected custom status query: %q", got)
			}
			if got := r.URL.Query().Get("was_paid"); got != "true" {
				t.Errorf("unexpected was_paid: %q", got)
			}
			if got := r.URL.Query().Get("min_created"); got != "1700000000" {
				t.Errorf("unexpected min_created: %q", got)
			}
			offset := r.URL.Query().Get("offset")
			mu.Lock()
			listOffsets = append(listOffsets, offset)
			mu.Unlock()
			writeJSONBody(w, `{
				"count": 5,
				"results": [`+testReceiptJSON+`],
				"pagination": {"effective_limit": 10, "effective_offset": 0, "effective_page": 1, "next_offset": 25, "next_page": 3}
			}`)
		case "/v3/application/shops/" + testEtsyShopID + "/receipts/9001":
			writeJSONBody(w, testReceiptJSON)
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	page, err := adapter.ListOrders(t.Context(), testCredential(), OrderQuery{
		Status: "paid",
		Limit:  10,
		Since:  time.Unix(1700000000, 0).UTC(),
	})
	if err != nil {
		t.Fatalf("ListOrders: %v", err)
	}
	if len(page.Orders) != 1 {
		t.Fatalf("expected 1 order, got %d", len(page.Orders))
	}
	if page.NextCursor != "25" {
		t.Fatalf("expected next cursor 25, got %q", page.NextCursor)
	}
	assertMappedReceipt(t, OrderDetail(page.Orders[0]))

	detail, err := adapter.GetOrder(t.Context(), testCredential(), "9001")
	if err != nil {
		t.Fatalf("GetOrder: %v", err)
	}
	assertMappedReceipt(t, detail)

	mu.Lock()
	defer mu.Unlock()
	if len(listOffsets) != 1 || listOffsets[0] != "" && listOffsets[0] != "0" {
		t.Fatalf("unexpected list offsets: %#v", listOffsets)
	}
}

func TestEtsyGetOrderRequiresOrderID(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	_, err := adapter.GetOrder(t.Context(), testCredential(), "  ")
	requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
}

func TestEtsyPushFulfillmentPrecheckAndTracking(t *testing.T) {
	t.Parallel()

	t.Run("checks receipt then posts tracking", func(t *testing.T) {
		var mu sync.Mutex
		var methods, paths []string
		var bodies []map[string]any
		var idemKeys []string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("x-api-key"); got != "test-api-key" {
				t.Errorf("unexpected x-api-key: %q", got)
			}
			if got := r.Header.Get("Authorization"); got != "Bearer test-access-token" {
				t.Errorf("unexpected Authorization: %q", got)
			}
			var body map[string]any
			if r.Method == http.MethodPost {
				if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
					t.Errorf("unexpected Content-Type: %q", got)
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Errorf("decode body: %v", err)
				}
			}
			mu.Lock()
			methods = append(methods, r.Method)
			paths = append(paths, r.URL.Path)
			bodies = append(bodies, body)
			idemKeys = append(idemKeys, r.Header.Get("Idempotency-Key"))
			mu.Unlock()
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/v3/application/shops/"+testEtsyShopID+"/receipts/9001":
				writeJSONBody(w, `{"receipt_id": 9001, "is_shipped": false, "status": "paid", "shipments": []}`)
			case r.Method == http.MethodPost && r.URL.Path == "/v3/application/shops/"+testEtsyShopID+"/receipts/9001/tracking":
				writeJSONBody(w, `{"receipt_id": 9001}`)
			default:
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer server.Close()

		adapter := NewEtsyAdapter(server.Client(), server.URL)
		input := FulfillmentInput{
			Carrier:        "USPS",
			TrackingNumber: "9400111899223856928499",
			IdempotencyKey: "idem-ship-1",
		}
		if err := adapter.PushFulfillment(t.Context(), testCredential(), "9001", input); err != nil {
			t.Fatalf("PushFulfillment: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(methods) != 2 {
			t.Fatalf("expected 2 requests, got %d: %v", len(methods), methods)
		}
		if methods[0] != http.MethodGet || methods[1] != http.MethodPost {
			t.Fatalf("unexpected methods: %v", methods)
		}
		wantReceiptPath := "/v3/application/shops/" + testEtsyShopID + "/receipts/9001"
		if paths[0] != wantReceiptPath || paths[1] != wantReceiptPath+"/tracking" {
			t.Fatalf("unexpected paths: %v", paths)
		}
		if bodies[1]["tracking_code"] != "9400111899223856928499" || bodies[1]["carrier_name"] != "USPS" {
			t.Fatalf("unexpected tracking body: %#v", bodies[1])
		}
		if idemKeys[1] != "idem-ship-1" {
			t.Fatalf("expected idempotency key header on POST, got %q", idemKeys[1])
		}
	})

	skipCases := []struct {
		name     string
		receipt  string
		carrier  string
		tracking string
	}{
		{
			name:     "same tracking already present",
			receipt:  `{"receipt_id": 9001, "is_shipped": true, "status": "shipped", "shipments": [{"tracking_code": " 9400111899223856928499 ", "carrier_name": "usps"}]}`,
			carrier:  "USPS",
			tracking: "9400111899223856928499",
		},
		{
			name:     "shipped status with matching tracking and no platform carrier",
			receipt:  `{"receipt_id": 9001, "is_shipped": false, "status": "delivered", "shipments": [{"tracking_code": "9400111899223856928499", "carrier_name": ""}]}`,
			carrier:  "USPS",
			tracking: "9400111899223856928499",
		},
	}
	for _, tc := range skipCases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var mu sync.Mutex
			var methods []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				methods = append(methods, r.Method)
				mu.Unlock()
				if r.Method != http.MethodGet {
					t.Errorf("expected only pre-check GET, got %s %s", r.Method, r.URL.Path)
				}
				if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/receipts/9001" {
					t.Errorf("unexpected path: %s", r.URL.Path)
				}
				writeJSONBody(w, tc.receipt)
			}))
			defer server.Close()

			adapter := NewEtsyAdapter(server.Client(), server.URL)
			err := adapter.PushFulfillment(t.Context(), testCredential(), "9001", FulfillmentInput{
				Carrier:        tc.carrier,
				TrackingNumber: tc.tracking,
				IdempotencyKey: "idem",
			})
			if err != nil {
				t.Fatalf("PushFulfillment: %v", err)
			}
			mu.Lock()
			defer mu.Unlock()
			if len(methods) != 1 || methods[0] != http.MethodGet {
				t.Fatalf("expected only one GET, got %v", methods)
			}
		})
	}
}

func TestEtsyPushFulfillmentValidation(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	cases := []struct {
		name    string
		orderID string
		input   FulfillmentInput
	}{
		{name: "missing order id", orderID: " ", input: FulfillmentInput{Carrier: "USPS", TrackingNumber: "1"}},
		{name: "missing tracking", orderID: "9001", input: FulfillmentInput{Carrier: "USPS"}},
		{name: "missing carrier", orderID: "9001", input: FulfillmentInput{TrackingNumber: "1"}},
	}
	for _, tc := range cases {
		err := adapter.PushFulfillment(t.Context(), testCredential(), tc.orderID, tc.input)
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	}
}

func TestEtsyGetAdMetricsUnavailable(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	result, err := adapter.GetAdMetrics(t.Context(), testCredential(), AdMetricsQuery{
		From:  "2026-01-01",
		To:    "2026-01-31",
		Level: "campaign",
		Limit: 10,
	})
	appErr := requireEtsyAppErr(t, err, CodeCapabilityUnavailable)
	if appErr.Context["capability"] != "adsRead" {
		t.Fatalf("expected adsRead capability context, got %#v", appErr.Context)
	}
	if len(result.Metrics) != 0 {
		t.Fatalf("expected no ad metrics, got %+v", result.Metrics)
	}
}

func TestEtsyOAuthAuthorizeURLAndTokenFlows(t *testing.T) {
	t.Parallel()

	// Default authorize endpoint is the official Etsy URL.
	defaultAdapter := NewEtsyAdapter(nil, "")
	authorizeRaw := defaultAdapter.BuildAuthorizeURL(
		"client-1",
		"https://desktop.example.test/oauth/etsy/callback",
		etsyOAuthScopes,
		"state-1",
		"verifier-1",
	)
	authorizeURL, err := url.Parse(authorizeRaw)
	if err != nil {
		t.Fatalf("parse authorize URL: %v", err)
	}
	if authorizeURL.Scheme != "https" || authorizeURL.Host != "www.etsy.com" || authorizeURL.Path != "/oauth/connect" {
		t.Fatalf("unexpected default authorize URL: %s", authorizeRaw)
	}
	query := authorizeURL.Query()
	expectedQuery := map[string]string{
		"response_type":         "code",
		"client_id":             "client-1",
		"redirect_uri":          "https://desktop.example.test/oauth/etsy/callback",
		"state":                 "state-1",
		"code_challenge":        oauth2.S256ChallengeFromVerifier("verifier-1"),
		"code_challenge_method": "S256",
	}
	for key, want := range expectedQuery {
		if got := query.Get(key); got != want {
			t.Fatalf("authorize query %s = %q, want %q", key, got, want)
		}
	}
	scopeTokens := strings.Fields(query.Get("scope"))
	requiredScopes := []string{"shops_r", "listings_r", "listings_w", "transactions_r", "transactions_w"}
	for _, required := range requiredScopes {
		found := false
		for _, scope := range scopeTokens {
			if scope == required {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("authorize scope missing %q: %q", required, query.Get("scope"))
		}
	}

	var mu sync.Mutex
	var tokenCalls []url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/token" {
			t.Errorf("unexpected token path: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		if got := r.Header.Get("Content-Type"); !strings.HasPrefix(got, "application/x-www-form-urlencoded") {
			t.Errorf("unexpected content-type: %q", got)
		}
		if got := r.Header.Get("x-api-key"); got != "" {
			t.Errorf("did not expect x-api-key on oauth token request: %q", got)
		}
		if err := r.ParseForm(); err != nil {
			t.Errorf("parse form: %v", err)
		}
		mu.Lock()
		tokenCalls = append(tokenCalls, r.PostForm)
		mu.Unlock()
		switch r.PostForm.Get("grant_type") {
		case "authorization_code":
			writeJSONBody(w, `{
				"access_token": "oauth-access-1",
				"refresh_token": "oauth-refresh-1",
				"token_type": "Bearer",
				"expires_in": 3600,
				"scope": "shops_r listings_r"
			}`)
		case "refresh_token":
			writeJSONBody(w, `{
				"access_token": "oauth-access-2",
				"refresh_token": "oauth-refresh-2",
				"token_type": "Bearer",
				"expires_in": 7200,
				"scope": "shops_r listings_r listings_w"
			}`)
		default:
			t.Errorf("unexpected grant_type: %q", r.PostForm.Get("grant_type"))
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), "", WithOAuthEndpoints(server.URL+"/oauth/connect", server.URL+"/oauth/token"))
	injectedAuthorize, err := url.Parse(adapter.BuildAuthorizeURL("client-2", "https://cb.test", etsyOAuthScopes, "state-2", "verifier-2"))
	if err != nil {
		t.Fatalf("parse injected authorize URL: %v", err)
	}
	if injectedAuthorize.Scheme+"://"+injectedAuthorize.Host+injectedAuthorize.Path != server.URL+"/oauth/connect" {
		t.Fatalf("authorize endpoint was not injectable: %s", injectedAuthorize.String())
	}

	token, err := adapter.ExchangeOAuthCode(
		t.Context(),
		"client-2",
		"https://desktop.example.test/oauth/etsy/callback",
		"code-123",
		"verifier-456",
	)
	if err != nil {
		t.Fatalf("ExchangeOAuthCode: %v", err)
	}
	wantToken := OAuthToken{
		AccessToken:  "oauth-access-1",
		RefreshToken: "oauth-refresh-1",
		TokenType:    "Bearer",
		ExpiresIn:    3600,
		Scope:        "shops_r listings_r",
	}
	if token != wantToken {
		t.Fatalf("unexpected token: got %+v want %+v", token, wantToken)
	}

	refreshed, err := adapter.RefreshOAuthToken(t.Context(), "client-2", "oauth-refresh-1")
	if err != nil {
		t.Fatalf("RefreshOAuthToken: %v", err)
	}
	wantRefreshed := OAuthToken{
		AccessToken:  "oauth-access-2",
		RefreshToken: "oauth-refresh-2",
		TokenType:    "Bearer",
		ExpiresIn:    7200,
		Scope:        "shops_r listings_r listings_w",
	}
	if refreshed != wantRefreshed {
		t.Fatalf("unexpected refreshed token: got %+v want %+v", refreshed, wantRefreshed)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(tokenCalls) != 2 {
		t.Fatalf("expected 2 token calls, got %d", len(tokenCalls))
	}
	exchange := tokenCalls[0]
	if exchange.Get("grant_type") != "authorization_code" ||
		exchange.Get("client_id") != "client-2" ||
		exchange.Get("redirect_uri") != "https://desktop.example.test/oauth/etsy/callback" ||
		exchange.Get("code") != "code-123" ||
		exchange.Get("code_verifier") != "verifier-456" {
		t.Fatalf("unexpected token exchange form: %#v", exchange)
	}
	refresh := tokenCalls[1]
	if refresh.Get("grant_type") != "refresh_token" ||
		refresh.Get("client_id") != "client-2" ||
		refresh.Get("refresh_token") != "oauth-refresh-1" {
		t.Fatalf("unexpected token refresh form: %#v", refresh)
	}
}

func TestEtsyOAuthTokenErrorMapping(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name          string
		status        int
		body          string
		wantCode      string
		wantRetryable bool
	}{
		{
			name:          "unauthorized",
			status:        http.StatusUnauthorized,
			body:          `{"error":"invalid_client","error_description":"token rejected"}`,
			wantCode:      apperr.CodeUnauthorized,
			wantRetryable: false,
		},
		{
			name:          "rate limited",
			status:        http.StatusTooManyRequests,
			body:          `{"error":"rate_limited"}`,
			wantCode:      apperr.CodeRateLimited,
			wantRetryable: true,
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				writeJSONBody(w, tc.body)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), "", WithOAuthEndpoints(server.URL+"/oauth/connect", server.URL+"/oauth/token"))
			_, err := adapter.ExchangeOAuthCode(t.Context(), "client-err", "https://cb.test", "code", "verifier")
			appErr := requireEtsyAppErr(t, err, tc.wantCode)
			if appErr.Retryable != tc.wantRetryable {
				t.Fatalf("retryable = %v, want %v", appErr.Retryable, tc.wantRetryable)
			}
			_, err = adapter.RefreshOAuthToken(t.Context(), "client-err", "refresh-token")
			appErr = requireEtsyAppErr(t, err, tc.wantCode)
			if appErr.Retryable != tc.wantRetryable {
				t.Fatalf("refresh retryable = %v, want %v", appErr.Retryable, tc.wantRetryable)
			}
		})
	}
}
func TestEtsyOAuthDiscoverShops(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method: %s", r.Method)
		}
		if got := r.Header.Get("x-api-key"); got != "test-api-key" {
			t.Errorf("unexpected x-api-key: %q", got)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer oauth-access" {
			t.Errorf("unexpected Authorization: %q", got)
		}
		switch r.URL.Path {
		case "/v3/application/users/me":
			writeJSONBody(w, `{"user_id": 777}`)
		case "/v3/application/users/777/shops":
			writeJSONBody(w, `{
				"count": 2,
				"results": [
					{"shop_id": 123, "shop_name": "Maple Studio", "title": "Maple Studio Title", "currency_code": "USD", "shop_location_country_iso": "US"},
					{"shop_id": 456, "shop_name": "Linen Lab", "currency_code": "EUR", "shop_location_country_iso": "FR"}
				]
			}`)
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	adapter := NewEtsyAdapter(server.Client(), server.URL)
	shops, err := adapter.DiscoverShops(t.Context(), ConnectionCredential{
		Platform:    "etsy",
		APIKey:      "test-api-key",
		AccessToken: "oauth-access",
	})
	if err != nil {
		t.Fatalf("DiscoverShops: %v", err)
	}
	if len(shops) != 2 {
		t.Fatalf("expected 2 shops, got %d: %+v", len(shops), shops)
	}
	wantFirst := ShopIdentity{
		ShopExternalID: "123",
		ShopName:       "Maple Studio",
		Marketplace:    "etsy",
		Region:         "US",
		Currency:       "USD",
	}
	if shops[0] != wantFirst {
		t.Fatalf("unexpected first shop: got %+v want %+v", shops[0], wantFirst)
	}
	if shops[1].ShopExternalID != "456" || shops[1].ShopName != "Linen Lab" || shops[1].Region != "FR" || shops[1].Currency != "EUR" {
		t.Fatalf("unexpected second shop: %+v", shops[1])
	}
}

func TestEtsyErrorMappingAndCredentialValidation(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name          string
		status        int
		retryAfter    string
		body          string
		wantCode      string
		wantRetryable bool
		wantDetail    string
	}{
		{
			name:          "unauthorized",
			status:        http.StatusUnauthorized,
			body:          `{"error":"invalid_token","error_description":"token expired"}`,
			wantCode:      apperr.CodeUnauthorized,
			wantRetryable: false,
			wantDetail:    "token expired",
		},
		{
			name:          "forbidden maps capability unavailable",
			status:        http.StatusForbidden,
			body:          `{"error":"missing_scope","message":"scope missing"}`,
			wantCode:      CodeCapabilityUnavailable,
			wantRetryable: false,
			wantDetail:    "scope missing",
		},
		{
			name:          "rate limited",
			status:        http.StatusTooManyRequests,
			retryAfter:    "12",
			body:          `{"error":"rate_limited"}`,
			wantCode:      apperr.CodeRateLimited,
			wantRetryable: true,
		},
		{
			name:          "server error",
			status:        http.StatusInternalServerError,
			body:          `{"message":"oops"}`,
			wantCode:      apperr.CodeInternal,
			wantRetryable: true,
			wantDetail:    "oops",
		},
		{
			name:          "validation error",
			status:        http.StatusUnprocessableEntity,
			body:          `{"message":"bad request detail"}`,
			wantCode:      apperr.CodeInvalidInput,
			wantRetryable: false,
			wantDetail:    "bad request detail",
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.retryAfter != "" {
					w.Header().Set("Retry-After", tc.retryAfter)
				}
				w.WriteHeader(tc.status)
				writeJSONBody(w, tc.body)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), server.URL)
			_, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{})
			appErr := requireEtsyAppErr(t, err, tc.wantCode)
			if appErr.Retryable != tc.wantRetryable {
				t.Fatalf("retryable = %v, want %v", appErr.Retryable, tc.wantRetryable)
			}
			if tc.wantDetail != "" && !strings.Contains(appErr.Message, tc.wantDetail) {
				t.Fatalf("expected message to contain %q, got %q", tc.wantDetail, appErr.Message)
			}
			if tc.status == http.StatusTooManyRequests {
				wantRetryAfter, _ := time.ParseDuration(tc.retryAfter + "s")
				if appErr.Context["retryAfter"] != wantRetryAfter {
					t.Fatalf("expected retryAfter %v in context, got %#v", wantRetryAfter, appErr.Context)
				}
			}
		})
	}

	t.Run("rate limited HTTP-date retry after", func(t *testing.T) {
		t.Parallel()
		retryAt := time.Now().UTC().Add(5 * time.Second).Truncate(time.Second)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", retryAt.Format(http.TimeFormat))
			w.WriteHeader(http.StatusTooManyRequests)
			writeJSONBody(w, `{"error":"rate_limited"}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{})
		appErr := requireEtsyAppErr(t, err, apperr.CodeRateLimited)
		got, ok := appErr.Context["retryAfter"].(time.Duration)
		if !ok || got <= 0 || got > 6*time.Second || got < 2*time.Second {
			t.Fatalf("expected positive HTTP-date retryAfter duration, got %#v", appErr.Context["retryAfter"])
		}
	})

	t.Run("invalid cursor rejected before network", func(t *testing.T) {
		adapter := NewEtsyAdapter(nil, "")
		_, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{Cursor: "not-a-number"})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	})

	t.Run("missing credentials", func(t *testing.T) {
		adapter := NewEtsyAdapter(nil, "")
		cred := testCredential()
		cred.APIKey = ""
		_, err := adapter.ListListings(t.Context(), cred, ListingQuery{})
		requireEtsyAppErr(t, err, apperr.CodeUnauthorized)

		cred = testCredential()
		cred.AccessToken = ""
		_, err = adapter.ListListings(t.Context(), cred, ListingQuery{})
		requireEtsyAppErr(t, err, apperr.CodeUnauthorized)

		cred = testCredential()
		cred.ShopID = ""
		_, err = adapter.ListListings(t.Context(), cred, ListingQuery{})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
	})
}

func TestEtsyDefaultHTTPClientTimeout(t *testing.T) {
	t.Parallel()

	adapter := NewEtsyAdapter(nil, "")
	if adapter.httpClient == nil {
		t.Fatal("expected default http client")
	}
	if adapter.httpClient.Timeout != 30*time.Second {
		t.Fatalf("expected 30s default timeout, got %s", adapter.httpClient.Timeout)
	}
}
