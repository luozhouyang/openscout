package services

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
)

func TestOpsProductsLiveListGetUpdate(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-p", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{ProductsRead: true, ProductsWrite: true},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	var gotQuery integration.ListingQuery
	var gotCred integration.ConnectionCredential
	adapter.listListings = func(_ context.Context, cred integration.ConnectionCredential, q integration.ListingQuery) (integration.ListingPage, error) {
		gotQuery = q
		gotCred = cred
		return integration.ListingPage{
			Items: []integration.Listing{
				{
					ExternalListingID: "L1",
					Title:             "Mug",
					Status:            "active",
					PriceMinor:        1999,
					Currency:          "USD",
					URL:               "https://etsy.example/L1",
				},
			},
			NextCursor: "cursor-2",
		}, nil
	}

	page, err := svc.ListListings(OpsListingQueryInput{
		ConnectionID: "conn-p",
		Query:        "mug",
		Status:       "active",
		Cursor:       "cursor-1",
		Limit:        25,
	})
	if err != nil {
		t.Fatalf("ListListings: %v", err)
	}
	if gotQuery.Query != "mug" || gotQuery.Status != "active" || gotQuery.Cursor != "cursor-1" || gotQuery.Limit != 25 {
		t.Fatalf("query = %+v", gotQuery)
	}
	if gotCred.AccessToken != "test-token" || gotCred.ShopID != "shop-conn-p" {
		t.Fatalf("credential = %+v", gotCred)
	}
	if page.ConnectionID != "conn-p" || page.Platform != "etsy" || len(page.Items) != 1 || page.NextCursor != "cursor-2" {
		t.Fatalf("page = %+v", page)
	}
	if page.Items[0].ExternalListingID != "L1" || page.Items[0].Attributes == nil {
		t.Fatalf("item = %+v", page.Items[0])
	}
	pageJSON := opsRTTestMarshal(t, page)
	for _, want := range []string{"\"connectionId\":\"conn-p\"", "\"externalListingId\":\"L1\"", "\"nextCursor\":\"cursor-2\"", "\"attributes\":{}"} {
		if !strings.Contains(pageJSON, want) {
			t.Fatalf("page JSON missing %s: %s", want, pageJSON)
		}
	}
	if strings.Contains(pageJSON, "external_listing_id") {
		t.Fatalf("page JSON should be camelCase: %s", pageJSON)
	}

	var gotListingID string
	adapter.getListing = func(_ context.Context, _ integration.ConnectionCredential, id string) (integration.ListingDetail, error) {
		gotListingID = id
		return integration.ListingDetail{
			Listing: integration.Listing{
				ExternalListingID: id,
				Title:             "Mug",
				Status:            "active",
				PriceMinor:        1999,
				Currency:          "USD",
			},
			Items: []integration.ListingItem{
				{
					ExternalItemID: "I1",
					ItemType:       "variation",
					Title:          "Blue",
					SellerSKU:      "SKU-1",
					PriceMinor:     1999,
					Currency:       "USD",
					Status:         "active",
				},
			},
		}, nil
	}
	detail, err := svc.GetListing(OpsGetListingInput{ConnectionID: "conn-p", ExternalListingID: "L1"})
	if err != nil {
		t.Fatalf("GetListing: %v", err)
	}
	if gotListingID != "L1" {
		t.Fatalf("listing id = %q", gotListingID)
	}
	if len(detail.Items) != 1 || detail.Items[0].ExternalItemID != "I1" || detail.Items[0].Identifiers == nil || detail.Items[0].Attributes == nil {
		t.Fatalf("detail = %+v", detail)
	}
	detailJSON := opsRTTestMarshal(t, detail)
	for _, want := range []string{"\"listing\":", "\"items\":[", "\"externalItemId\":\"I1\"", "\"sellerSku\":\"SKU-1\"", "\"identifiers\":[]", "\"attributes\":{}"} {
		if !strings.Contains(detailJSON, want) {
			t.Fatalf("detail JSON missing %s: %s", want, detailJSON)
		}
	}

	var gotUpdateID string
	var gotUpdate integration.ListingUpdate
	updateCalls := 0
	adapter.updateListing = func(_ context.Context, _ integration.ConnectionCredential, id string, update integration.ListingUpdate) error {
		updateCalls++
		gotUpdateID = id
		gotUpdate = update
		return nil
	}
	price := int64(2499)
	updated, err := svc.UpdateListing(OpsUpdateListingInput{
		ConnectionID:      "conn-p",
		ExternalListingID: "L1",
		Title:             "New Mug",
		PriceMinor:        &price,
	})
	if err != nil {
		t.Fatalf("UpdateListing: %v", err)
	}
	if updateCalls != 1 || gotUpdateID != "L1" || gotUpdate.Title != "New Mug" || gotUpdate.PriceMinor == nil || *gotUpdate.PriceMinor != 2499 {
		t.Fatalf("update call = %d id=%q update=%+v", updateCalls, gotUpdateID, gotUpdate)
	}
	if !updated.Synced || updated.ConnectionID != "conn-p" || updated.ExternalListingID != "L1" {
		t.Fatalf("update result = %+v", updated)
	}
	if _, err := svc.UpdateListing(OpsUpdateListingInput{ConnectionID: "conn-p", ExternalListingID: "L1"}); err == nil {
		t.Fatal("expected invalid input for empty update")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	neg := int64(-1)
	if _, err := svc.UpdateListing(OpsUpdateListingInput{ConnectionID: "conn-p", ExternalListingID: "L1", PriceMinor: &neg}); err == nil {
		t.Fatal("expected invalid input for negative price")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := svc.GetListing(OpsGetListingInput{ConnectionID: "conn-p"}); err == nil {
		t.Fatal("expected invalid input for empty externalListingId")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}

type opsNoListingCreatorAdapter struct {
	integration.ChannelAdapter
}

func TestOpsProductsCreateListing(t *testing.T) {
	t.Run("success maps all input fields", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-create", "etsy")
		opsRTTestSetConnectionCapabilities(t, db, "conn-create", map[string]bool{"productsCreate": true})
		manager := newOpsRTTestManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsCreate: true}}
		manager.adapters["etsy"] = adapter
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})

		calls := 0
		var gotInput integration.ListingCreate
		var gotCred integration.ConnectionCredential
		adapter.createListing = func(_ context.Context, cred integration.ConnectionCredential, input integration.ListingCreate) (integration.Listing, error) {
			calls++
			gotCred = cred
			gotInput = input
			return integration.Listing{
				ExternalListingID: "L-NEW",
				Title:             input.Title,
				Status:            "active",
				PriceMinor:        input.PriceMinor,
				Currency:          input.Currency,
				URL:               "https://etsy.example/L-NEW",
				Attributes:        map[string]any{"sku": input.SKU},
			}, nil
		}

		attributes := map[string]any{"color": "blue", "weight": 1.5}
		input := OpsCreateListingInput{
			ConnectionID:      "conn-create",
			Title:             "Handmade Mug",
			Description:       "A warm mug",
			PriceMinor:        2500,
			Currency:          "USD",
			Quantity:          7,
			Tags:              []string{"mug", "ceramic"},
			Materials:         []string{"clay", "glaze"},
			TaxonomyID:        1234,
			WhoMade:           "i_did",
			WhenMade:          "2020_2026",
			ShippingProfileID: 55,
			ReturnPolicyID:    66,
			Type:              "physical",
			SKU:               "MUG-1",
			ProductType:       "mug",
			Attributes:        attributes,
		}

		inputJSON := opsRTTestMarshal(t, input)
		for _, want := range []string{
			`"connectionId":"conn-create"`, `"title":"Handmade Mug"`, `"description":"A warm mug"`,
			`"priceMinor":2500`, `"currency":"USD"`, `"quantity":7`, `"tags":["mug","ceramic"]`,
			`"materials":["clay","glaze"]`, `"taxonomyId":1234`, `"whoMade":"i_did"`, `"whenMade":"2020_2026"`,
			`"shippingProfileId":55`, `"returnPolicyId":66`, `"type":"physical"`, `"sku":"MUG-1"`,
			`"productType":"mug"`, `"attributes":{`,
		} {
			if !strings.Contains(inputJSON, want) {
				t.Fatalf("input JSON missing %s: %s", want, inputJSON)
			}
		}
		for _, bad := range []string{"connection_id", "price_minor", "taxonomy_id", "who_made", "when_made", "shipping_profile_id", "return_policy_id", "product_type"} {
			if strings.Contains(inputJSON, bad) {
				t.Fatalf("input JSON should be camelCase, found %s: %s", bad, inputJSON)
			}
		}

		result, err := svc.CreateListing(input)
		if err != nil {
			t.Fatalf("CreateListing: %v", err)
		}
		if calls != 1 {
			t.Fatalf("create calls = %d, want 1", calls)
		}
		if gotCred.AccessToken != "test-token" || gotCred.ShopID != "shop-conn-create" {
			t.Fatalf("credential = %+v", gotCred)
		}
		if gotInput.Title != "Handmade Mug" || gotInput.Description != "A warm mug" || gotInput.PriceMinor != 2500 ||
			gotInput.Currency != "USD" || gotInput.Quantity != 7 || !reflect.DeepEqual(gotInput.Tags, []string{"mug", "ceramic"}) ||
			!reflect.DeepEqual(gotInput.Materials, []string{"clay", "glaze"}) || gotInput.TaxonomyID != 1234 ||
			gotInput.WhoMade != "i_did" || gotInput.WhenMade != "2020_2026" || gotInput.ShippingProfileID != 55 ||
			gotInput.ReturnPolicyID != 66 || gotInput.Type != "physical" || gotInput.SKU != "MUG-1" ||
			gotInput.ProductType != "mug" || !reflect.DeepEqual(gotInput.Attributes, attributes) {
			t.Fatalf("listing create input = %+v", gotInput)
		}
		if result.ConnectionID != "conn-create" || result.Platform != "etsy" || result.Listing.ExternalListingID != "L-NEW" ||
			result.Listing.Title != "Handmade Mug" || result.Listing.Status != "active" || result.Listing.PriceMinor != 2500 ||
			result.Listing.Currency != "USD" || result.Listing.URL != "https://etsy.example/L-NEW" ||
			result.Listing.Attributes["sku"] != "MUG-1" || result.Listing.Attributes == nil {
			t.Fatalf("create result = %+v", result)
		}
		resultJSON := opsRTTestMarshal(t, result)
		for _, want := range []string{
			`"connectionId":"conn-create"`, `"platform":"etsy"`, `"listing":`, `"externalListingId":"L-NEW"`,
			`"priceMinor":2500`, `"attributes":{`,
		} {
			if !strings.Contains(resultJSON, want) {
				t.Fatalf("result JSON missing %s: %s", want, resultJSON)
			}
		}
		if strings.Contains(resultJSON, "external_listing_id") || strings.Contains(resultJSON, "connection_id") {
			t.Fatalf("result JSON should be camelCase: %s", resultJSON)
		}
		opsRTTestAssertNoMirrorTables(t, db)
	})

	t.Run("capability unavailable", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-no-create", "etsy")
		opsRTTestSetConnectionCapabilities(t, db, "conn-no-create", map[string]bool{"productsCreate": false, "products_create": false})
		manager := newOpsRTTestManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsCreate: false}}
		manager.adapters["etsy"] = adapter
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})

		calls := 0
		adapter.createListing = func(context.Context, integration.ConnectionCredential, integration.ListingCreate) (integration.Listing, error) {
			calls++
			return integration.Listing{}, nil
		}
		_, err := svc.CreateListing(OpsCreateListingInput{
			ConnectionID: "conn-no-create",
			Title:        "Blocked",
			PriceMinor:   100,
			Quantity:     1,
		})
		ae := opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
		if !strings.Contains(ae.Message, "productsCreate") {
			t.Fatalf("capability error message = %q", ae.Message)
		}
		if calls != 0 {
			t.Fatalf("adapter CreateListing called %d times, want 0", calls)
		}
	})

	t.Run("adapter without ListingCreator", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-no-creator", "etsy")
		opsRTTestSetConnectionCapabilities(t, db, "conn-no-creator", map[string]bool{"productsCreate": true})
		manager := newOpsRTTestManager()
		base := &opsRTTestAdapter{caps: integration.Capabilities{ProductsCreate: true}}
		manager.adapters["etsy"] = &opsNoListingCreatorAdapter{ChannelAdapter: base}
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		_, err := svc.CreateListing(OpsCreateListingInput{
			ConnectionID: "conn-no-creator",
			Title:        "No creator",
			PriceMinor:   100,
			Quantity:     1,
		})
		ae := opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
		if !strings.Contains(ae.Message, "productsCreate") {
			t.Fatalf("capability error message = %q", ae.Message)
		}
	})

	t.Run("invalid input", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-invalid", "etsy")
		opsRTTestSetConnectionCapabilities(t, db, "conn-invalid", map[string]bool{"productsCreate": true})
		manager := newOpsRTTestManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsCreate: true}}
		manager.adapters["etsy"] = adapter
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		calls := 0
		adapter.createListing = func(context.Context, integration.ConnectionCredential, integration.ListingCreate) (integration.Listing, error) {
			calls++
			return integration.Listing{}, nil
		}

		cases := []struct {
			name  string
			input OpsCreateListingInput
		}{
			{name: "empty connectionId", input: OpsCreateListingInput{Title: "Mug", PriceMinor: 100, Quantity: 1}},
			{name: "empty title", input: OpsCreateListingInput{ConnectionID: "conn-invalid", PriceMinor: 100, Quantity: 1}},
			{name: "zero price", input: OpsCreateListingInput{ConnectionID: "conn-invalid", Title: "Mug", PriceMinor: 0, Quantity: 1}},
			{name: "negative price", input: OpsCreateListingInput{ConnectionID: "conn-invalid", Title: "Mug", PriceMinor: -1, Quantity: 1}},
			{name: "zero quantity", input: OpsCreateListingInput{ConnectionID: "conn-invalid", Title: "Mug", PriceMinor: 100, Quantity: 0}},
			{name: "negative quantity", input: OpsCreateListingInput{ConnectionID: "conn-invalid", Title: "Mug", PriceMinor: 100, Quantity: -2}},
		}
		for _, tc := range cases {
			if _, err := svc.CreateListing(tc.input); err == nil {
				t.Fatalf("%s: expected invalid input error", tc.name)
			} else {
				opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
			}
		}
		if calls != 0 {
			t.Fatalf("adapter CreateListing called %d times, want 0", calls)
		}
	})
}

func TestOpsProductsCapabilityUnavailable(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-p2", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{}
	manager.adapters["etsy"] = adapter
	svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	opsRTTestSetConnectionCapabilities(t, db, "conn-p2", map[string]bool{"productsRead": false, "productsWrite": false})
	_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-p2"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)

	_, err = svc.GetListing(OpsGetListingInput{ConnectionID: "conn-p2", ExternalListingID: "L1"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)

	adapter.caps = integration.Capabilities{ProductsRead: true}
	opsRTTestSetConnectionCapabilities(t, db, "conn-p2", map[string]bool{"productsRead": true, "productsWrite": false})
	_, err = svc.UpdateListing(OpsUpdateListingInput{ConnectionID: "conn-p2", ExternalListingID: "L1", Title: "X"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
}
