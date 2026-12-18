package services

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

func newOpsProductsTestService(db *sql.DB, adapter *fakeOpsAdapter, tokens *fakeOpsTokenStore) *OpsProductsService {
	return NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        fixedOpsNow,
		},
	})
}

func seedOpsProductTest(t *testing.T, db *sql.DB, connectionID string) catalog.Product {
	t.Helper()
	product, err := catalog.New(db).UpsertProduct(context.Background(), catalog.Product{
		ID:                "prod_seed",
		ConnectionID:      connectionID,
		ExternalListingID: "lst-seed",
		Title:             "Original Title",
		Status:            "active",
		PriceMinor:        1000,
		Currency:          "USD",
		RawSnapshotJSON:   "{}",
		SyncedAt:          "2026-12-17T00:00:00Z",
		CreatedAt:         "2026-12-17T00:00:00Z",
		UpdatedAt:         "2026-12-17T00:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	return *product
}

func TestOpsProductsServiceListAndUpdateJSONShape(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-prod",
		AccessToken:    "product-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	seedOpsProductTest(t, db, conn.ID)
	svc := newOpsProductsTestService(db, adapter, tokens)

	listed, err := svc.ListProducts(OpsProductListInput{ConnectionID: conn.ID, Query: "Original"})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Products) != 1 {
		t.Fatalf("expected 1 product, got %+v", listed)
	}
	m := opsJSONMap(t, listed)
	assertOpsKeysPresent(t, m, "products")
	assertOpsNoSnakeCaseKeys(t, listed)

	updated, err := svc.UpdateProduct(OpsUpdateProductInput{
		ID:         "prod_seed",
		Title:      "Updated Title",
		PriceMinor: 2550,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Title != "Updated Title" || updated.PriceMinor != 2550 {
		t.Fatalf("unexpected product: %+v", updated)
	}
	assertOpsNoSnakeCaseKeys(t, updated)
	productMap := opsJSONMap(t, updated)
	assertOpsKeysPresent(t, productMap, "id", "connectionId", "externalListingId", "title", "status", "priceMinor", "currency", "selectionProductId", "rawSnapshotJson", "syncedAt", "createdAt", "updatedAt")
	if strings.Contains(opsAuditPayload(productMap), "product-token") {
		t.Fatal("product JSON leaked token")
	}
	if len(adapter.updateCalls) != 1 {
		t.Fatalf("expected 1 update call, got %d", len(adapter.updateCalls))
	}
	call := adapter.updateCalls[0]
	if call.ExternalID != "lst-seed" || call.Title != "Updated Title" || call.PriceMinor != 2550 || call.Currency != "USD" {
		t.Fatalf("unexpected adapter update: %+v", call)
	}
	if adapter.lastCred.AccessToken != "product-token" || adapter.lastCred.ShopID != "shop-prod" {
		t.Fatalf("unexpected credential: %+v", adapter.lastCred)
	}
	audits, err := store.New(db).ListAudit(context.Background(), "prod_seed", 10)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, event := range audits {
		if event.Action == "product.updated" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected product.updated audit, got %+v", audits)
	}
}

func TestOpsProductsServiceErrorsKeepLocalState(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-prod-err",
		AccessToken:    "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	seedOpsProductTest(t, db, conn.ID)
	svc := newOpsProductsTestService(db, adapter, tokens)

	// Capability unavailable.
	adapter.caps.ProductsWrite = false
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "prod_seed", Title: "Nope", PriceMinor: 1})
	wantOpsAppErrorCode(t, err, integration.CodeCapabilityUnavailable)
	product, err := catalog.New(db).GetProduct(context.Background(), "prod_seed")
	if err != nil {
		t.Fatal(err)
	}
	if product.Title != "Original Title" || product.PriceMinor != 1000 {
		t.Fatalf("local product changed on failed update: %+v", product)
	}

	// Upstream failure preserves local state and records failure audit.
	adapter.caps.ProductsWrite = true
	adapter.updateErr = apperr.New(apperr.CodeRateLimited, "rate limited")
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "prod_seed", Title: "Rate Limited", PriceMinor: 1})
	wantOpsAppErrorCode(t, err, apperr.CodeRateLimited)
	product, err = catalog.New(db).GetProduct(context.Background(), "prod_seed")
	if err != nil {
		t.Fatal(err)
	}
	if product.Title != "Original Title" || product.PriceMinor != 1000 {
		t.Fatalf("local product changed on upstream error: %+v", product)
	}

	// Validation and not-found errors.
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "", Title: "x", PriceMinor: 1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "prod_seed", Title: "", PriceMinor: 1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "prod_seed", Title: "x", PriceMinor: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "missing", Title: "x", PriceMinor: 1})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = svc.ListProducts(OpsProductListInput{Limit: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	empty, err := svc.ListProducts(OpsProductListInput{Query: "does-not-exist"})
	if err != nil {
		t.Fatal(err)
	}
	raw := opsJSONMap(t, empty)
	products, ok := raw["products"].([]any)
	if !ok || len(products) != 0 {
		t.Fatalf("expected empty products array, got %v", raw["products"])
	}
}

func TestOpsProductsServiceUpdateTitleOnlyPreservesPrice(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-title-only",
		AccessToken:    "title-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	seedOpsProductTest(t, db, conn.ID)
	svc := newOpsProductsTestService(db, adapter, tokens)

	updated, err := svc.UpdateProduct(OpsUpdateProductInput{
		ID:         "prod_seed",
		Title:      "Title Only Edit",
		PriceMinor: 0,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Title != "Title Only Edit" || updated.PriceMinor != 1000 {
		t.Fatalf("price should be preserved when omitted: %+v", updated)
	}
	if len(adapter.updateCalls) != 1 {
		t.Fatalf("update calls = %d", len(adapter.updateCalls))
	}
	if adapter.updateCalls[0].Title != "Title Only Edit" || adapter.updateCalls[0].PriceMinor != 1000 {
		t.Fatalf("unexpected upstream update: %+v", adapter.updateCalls[0])
	}
	stored, err := catalog.New(db).GetProduct(context.Background(), "prod_seed")
	if err != nil {
		t.Fatal(err)
	}
	if stored.PriceMinor != 1000 || stored.Title != "Title Only Edit" {
		t.Fatalf("stored product mismatch: %+v", stored)
	}
}

func TestOpsProductsServiceAuditFailureNotSwallowed(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-prod-audit",
		AccessToken:    "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	seedOpsProductTest(t, db, conn.ID)
	svc := newOpsProductsTestService(db, adapter, tokens)
	if _, err := db.Exec(`CREATE TRIGGER fail_product_updated_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'product.updated' BEGIN SELECT RAISE(ABORT, 'audit boom'); END;`); err != nil {
		t.Fatal(err)
	}
	_, err = svc.UpdateProduct(OpsUpdateProductInput{ID: "prod_seed", Title: "Audit Fail", PriceMinor: 1234})
	if err == nil {
		t.Fatal("expected product updated audit error")
	}
	if !strings.Contains(err.Error(), "audit boom") {
		t.Fatalf("unexpected error: %v", err)
	}
}
