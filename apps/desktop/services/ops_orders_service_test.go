package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/order"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/supplier"
	"github.com/luozhouyang/openscout/apps/desktop/internal/secrets"
)

func seedOpsOrderTest(t *testing.T, db *sql.DB, connectionID, externalID, status string) order.Order {
	t.Helper()
	sku := "SKU-1"
	saved, err := order.New(db).UpsertOrder(context.Background(), order.Order{
		ConnectionID:        connectionID,
		ExternalOrderID:     externalID,
		Status:              status,
		Currency:            "USD",
		SubtotalMinor:       2000,
		ShippingMinor:       500,
		TaxMinor:            150,
		TotalMinor:          2650,
		BuyerName:           "Alice Buyer",
		ShippingAddressJSON: `{"name":"Alice Buyer","line1":"1 Main St","city":"Austin","postalCode":"78701","country":"US"}`,
		PlacedAt:            "2026-12-17T09:00:00Z",
		SyncedAt:            "2026-12-17T10:00:00Z",
		CreatedAt:           "2026-12-17T10:00:00Z",
		UpdatedAt:           "2026-12-17T10:00:00Z",
	}, []order.OrderItem{
		{
			ExternalLineID: "line-1",
			Title:          "Mug",
			SKU:            &sku,
			Quantity:       2,
			UnitPriceMinor: 1000,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return *saved
}

func TestOpsOrdersServiceListAndGetJSONShape(t *testing.T) {
	db := openOpsServiceTestDB(t)
	seedOpsOrderTest(t, db, "conn-orders", "ext-order-1", "paid")
	seedOpsOrderTest(t, db, "conn-orders", "ext-order-2", "shipped")
	svc := NewOpsOrdersService(db)

	listed, err := svc.ListOrders(OpsOrderListInput{ConnectionID: "conn-orders", Query: "Alice"})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Orders) != 2 {
		t.Fatalf("expected 2 orders, got %d", len(listed.Orders))
	}
	listMap := opsJSONMap(t, listed)
	assertOpsKeysPresent(t, listMap, "orders")
	assertOpsNoSnakeCaseKeys(t, listed)
	first := opsJSONMap(t, listed.Orders[0])
	assertOpsKeysPresent(t, first,
		"id", "connectionId", "externalOrderId", "status", "currency",
		"subtotalMinor", "shippingMinor", "taxMinor", "totalMinor",
		"buyerName", "shippingAddressJson", "placedAt", "syncedAt",
		"createdAt", "updatedAt", "items",
	)
	if items, ok := first["items"].([]any); !ok || len(items) != 0 {
		t.Fatalf("list order items should be empty array, got %v", first["items"])
	}

	filtered, err := svc.ListOrders(OpsOrderListInput{Status: "shipped"})
	if err != nil {
		t.Fatal(err)
	}
	if len(filtered.Orders) != 1 || filtered.Orders[0].ExternalOrderID != "ext-order-2" {
		t.Fatalf("unexpected filtered orders: %+v", filtered.Orders)
	}

	detail, err := svc.GetOrder(OpsIDInput{ID: listed.Orders[0].ID})
	if err != nil {
		t.Fatal(err)
	}
	assertOpsNoSnakeCaseKeys(t, detail)
	if len(detail.Items) != 1 {
		t.Fatalf("expected 1 item, got %+v", detail.Items)
	}
	detailMap := opsJSONMap(t, detail)
	items, _ := detailMap["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("expected 1 item in JSON, got %v", detailMap["items"])
	}
	itemMap, _ := items[0].(map[string]any)
	assertOpsKeysPresent(t, itemMap, "id", "orderId", "externalLineId", "opsProductId", "title", "sku", "quantity", "unitPriceMinor", "costMinor")
}

func TestOpsOrdersServiceErrors(t *testing.T) {
	db := openOpsServiceTestDB(t)
	svc := NewOpsOrdersService(db)
	_, err := svc.ListOrders(OpsOrderListInput{Limit: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListOrders(OpsOrderListInput{Offset: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetOrder(OpsIDInput{})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetOrder(OpsIDInput{ID: "missing"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	empty, err := svc.ListOrders(OpsOrderListInput{})
	if err != nil {
		t.Fatal(err)
	}
	raw := opsJSONMap(t, empty)
	if orders, ok := raw["orders"].([]any); !ok || len(orders) != 0 {
		t.Fatalf("expected empty orders array, got %v", raw["orders"])
	}
}

type unavailableOpsKeyProvider struct{}

func (unavailableOpsKeyProvider) IsAvailable() bool { return false }
func (unavailableOpsKeyProvider) Key(context.Context) ([]byte, error) {
	return nil, errors.New("keyring unavailable")
}

func newTempOpsPIIStore(t *testing.T) *secrets.Store {
	t.Helper()
	return secrets.NewStore(
		filepath.Join(t.TempDir(), "secrets.json"),
		secrets.NewFileKeyProvider(t.TempDir()),
	)
}

func TestOpsOrdersServicePIIMaskingEncryptionAndSupplierLink(t *testing.T) {
	db := openOpsServiceTestDB(t)
	pii := newTempOpsPIIStore(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	adapter.orderPages = map[string]integration.OrderPage{
		"": {
			Orders: []integration.Order{
				{
					ExternalID: "rec-pii", Status: "paid", Currency: "USD",
					SubtotalMinor: 1000, ShippingMinor: 500, TaxMinor: 100, TotalMinor: 1600,
					BuyerName: "Alice Buyer",
					ShippingAddress: integration.ShippingAddress{
						Name: "Alice Buyer", Line1: "1 Main St", City: "Austin", State: "TX", PostalCode: "78701", Country: "US",
					},
					PlacedAt: "2026-12-17T09:00:00Z",
				},
			},
		},
	}
	storesSvc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			PIIStore:   pii,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        fixedOpsNow,
		},
	})
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-pii", AccessToken: "pii-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := storesSvc.SyncConnection(OpsIDInput{ID: conn.ID}); err != nil {
		t.Fatal(err)
	}
	var orderID, storedAddress string
	if err := db.QueryRow("SELECT id, shipping_address_json FROM orders WHERE connection_id = ?", conn.ID).Scan(&orderID, &storedAddress); err != nil {
		t.Fatal(err)
	}
	if storedAddress != opsOrderAddressMarker {
		t.Fatalf("shipping address stored in plaintext marker expected: %q", storedAddress)
	}
	if strings.Contains(storedAddress, "1 Main St") || strings.Contains(storedAddress, "Austin") {
		t.Fatalf("shipping address leaked into DB column: %q", storedAddress)
	}
	secretAddress, err := pii.Get(context.Background(), opsOrderAddressSecretID(orderID))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(secretAddress, "1 Main St") || !strings.Contains(secretAddress, "Austin") {
		t.Fatalf("encrypted shipping address not stored in secret store: %q", secretAddress)
	}

	// Add a local supplier link after the mapping; order JSON should include it.
	sup, err := supplier.New(db).UpsertSupplier(context.Background(), supplier.SupplierRecord{
		ID: "sup-pii", Name: "Factory", MetadataJSON: "{}", VerificationStatus: "unverified", CreatedAt: "2026-12-17T00:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := order.New(db).LinkSupplier(context.Background(), order.OrderSupplierLink{
		OrderID: orderID, SupplierID: sup.ID, PurchaseStatus: "pending", Currency: "USD", UpdatedAt: "2026-12-18T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}

	svc := NewOpsOrdersServiceWithOptions(OpsOrdersServiceOptions{DB: db, PIIStore: pii})
	listed, err := svc.ListOrders(OpsOrderListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Orders) != 1 {
		t.Fatalf("listed orders = %+v", listed.Orders)
	}
	listedOrder := listed.Orders[0]
	if listedOrder.BuyerName == "Alice Buyer" || !strings.Contains(listedOrder.BuyerName, "*") {
		t.Fatalf("buyer name not masked in list: %q", listedOrder.BuyerName)
	}
	if listedOrder.ShippingAddressJSON != "{}" {
		t.Fatalf("shipping address not redacted in list: %q", listedOrder.ShippingAddressJSON)
	}
	if listedOrder.SupplierLink == nil || listedOrder.SupplierLink.SupplierID != "sup-pii" {
		t.Fatalf("supplier link not loaded in list: %+v", listedOrder.SupplierLink)
	}
	listRaw, _ := json.Marshal(listed)
	for _, secret := range []string{"Alice Buyer", "1 Main St", "Austin", "78701"} {
		if strings.Contains(string(listRaw), secret) {
			t.Fatalf("list JSON leaked PII %q: %s", secret, listRaw)
		}
	}
	assertOpsNoSnakeCaseKeys(t, listed)

	detail, err := svc.GetOrder(OpsIDInput{ID: orderID})
	if err != nil {
		t.Fatal(err)
	}
	if detail.BuyerName != "Alice Buyer" {
		t.Fatalf("detail buyer name = %q", detail.BuyerName)
	}
	if !strings.Contains(detail.ShippingAddressJSON, "1 Main St") || !strings.Contains(detail.ShippingAddressJSON, "Austin") {
		t.Fatalf("detail address not decrypted: %q", detail.ShippingAddressJSON)
	}
	if detail.SupplierLink == nil || detail.SupplierLink.SupplierID != "sup-pii" {
		t.Fatalf("supplier link not loaded in detail: %+v", detail.SupplierLink)
	}
	detailMap := opsJSONMap(t, detail)
	assertOpsKeysPresent(t, detailMap, "supplierLink")
	assertOpsNoSnakeCaseKeys(t, detail)
}

func TestOpsOrdersServicePIIUnavailableKeyringReturnsClearError(t *testing.T) {
	db := openOpsServiceTestDB(t)
	pii := secrets.NewStore(
		filepath.Join(t.TempDir(), "secrets.json"),
		unavailableOpsKeyProvider{},
	)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	adapter.orderPages = map[string]integration.OrderPage{
		"": {
			Orders: []integration.Order{
				{
					ExternalID: "rec-fail", Status: "paid", Currency: "USD", TotalMinor: 100,
					BuyerName: "Bob", ShippingAddress: integration.ShippingAddress{Line1: "9 Secret Rd"},
					PlacedAt: "2026-12-17T09:00:00Z",
				},
			},
		},
	}
	storesSvc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			PIIStore:   pii,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        fixedOpsNow,
		},
	})
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-pii-fail", AccessToken: "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = storesSvc.SyncConnection(OpsIDInput{ID: conn.ID})
	ae := wantOpsAppErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(strings.ToLower(ae.Message), "secure storage") {
		t.Fatalf("expected clear secure storage error, got %q", ae.Message)
	}
	var orderCount int
	if err := db.QueryRow("SELECT count(*) FROM orders").Scan(&orderCount); err != nil {
		t.Fatal(err)
	}
	if orderCount != 0 {
		t.Fatalf("order persisted without encrypted address: %d", orderCount)
	}

	// GetOrder on an encrypted marker also reports a clear error when storage is unavailable.
	seeded, err := order.New(db).UpsertOrder(context.Background(), order.Order{
		ConnectionID: "conn-legacy", ExternalOrderID: "ext-encrypted",
		Status: "paid", Currency: "USD", TotalMinor: 100,
		BuyerName: "Bob", ShippingAddressJSON: opsOrderAddressMarker,
		PlacedAt: "2026-12-17T09:00:00Z", SyncedAt: "2026-12-17T09:00:00Z",
		CreatedAt: "2026-12-17T09:00:00Z", UpdatedAt: "2026-12-17T09:00:00Z",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	ordersSvc := NewOpsOrdersServiceWithOptions(OpsOrdersServiceOptions{DB: db, PIIStore: pii})
	_, err = ordersSvc.GetOrder(OpsIDInput{ID: seeded.ID})
	ae = wantOpsAppErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(strings.ToLower(ae.Message), "secure storage") {
		t.Fatalf("expected clear decryption error, got %q", ae.Message)
	}
}
