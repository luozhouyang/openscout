package services

import (
	"context"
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
