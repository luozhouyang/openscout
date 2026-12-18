package order

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/supplier"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.db")
	db, err := database.Open(path)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatalf("migrate db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func strPtr(v string) *string { return &v }
func int64Ptr(v int64) *int64 { return &v }

func seedOrder(id, connectionID, externalID, status string, placedAt string, items []OrderItem) Order {
	return Order{
		ID:                  id,
		ConnectionID:        connectionID,
		ExternalOrderID:     externalID,
		Status:              status,
		Currency:            "USD",
		SubtotalMinor:       10000,
		ShippingMinor:       500,
		TaxMinor:            800,
		TotalMinor:          11300,
		BuyerName:           "Buyer " + id,
		ShippingAddressJSON: `{"city":"Austin"}`,
		PlacedAt:            placedAt,
		SyncedAt:            placedAt,
		CreatedAt:           placedAt,
		UpdatedAt:           placedAt,
	}
}

func TestUpsertOrderIdempotentAndPreservesLocalData(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	first := seedOrder("o1", "conn-1", "ext-1", "paid", "2026-12-01T10:00:00.000Z", nil)
	items := []OrderItem{
		{ID: "i1", OrderID: "o1", ExternalLineID: "line-1", OpsProductID: strPtr("prod-1"), Title: "Mug", SKU: strPtr("MUG-1"), Quantity: 2, UnitPriceMinor: 2500, CostMinor: int64Ptr(900)},
		{ID: "i2", OrderID: "o1", ExternalLineID: "line-2", Title: "Plate", Quantity: 1, UnitPriceMinor: 1500},
	}
	created, err := repo.UpsertOrder(ctx, first, items)
	if err != nil {
		t.Fatalf("upsert first: %v", err)
	}
	if created.ID != "o1" || created.Status != "paid" || created.TotalMinor != 11300 {
		t.Fatalf("created = %+v", created)
	}
	if len(created.Items) != 2 {
		t.Fatalf("items = %+v", created.Items)
	}

	// Seed supplier and link it. Re-syncing the order must preserve this local link.
	supplierRepo := supplier.New(db)
	if _, err := supplierRepo.UpsertSupplier(ctx, supplier.SupplierRecord{ID: "s1", Name: "Factory", MetadataJSON: "{}", VerificationStatus: "unverified", CreatedAt: "2026-12-01T00:00:00.000Z"}); err != nil {
		t.Fatalf("seed supplier: %v", err)
	}
	if _, err := repo.LinkSupplier(ctx, OrderSupplierLink{OrderID: "o1", SupplierID: "s1", PurchaseStatus: "ordered", PurchaseCostMinor: int64Ptr(450), Currency: "USD", Note: "first batch", UpdatedAt: "2026-12-01T11:00:00.000Z"}); err != nil {
		t.Fatalf("link supplier: %v", err)
	}

	// Re-sync with a different incoming id: idempotent by (connection_id, external_order_id).
	second := seedOrder("incoming-new-id", "conn-1", "ext-1", "shipped", "2026-12-01T10:00:00.000Z", nil)
	second.SubtotalMinor = 12000
	second.TotalMinor = 13300
	second.SyncedAt = "2026-12-02T10:00:00.000Z"
	second.UpdatedAt = "2026-12-02T10:00:00.000Z"
	updatedItems := []OrderItem{
		// line-1 updates platform fields but leaves local enrichment empty, so it should be preserved.
		{ExternalLineID: "line-1", Title: "Mug v2", SKU: strPtr("MUG-1"), Quantity: 3, UnitPriceMinor: 2600},
		{ID: "i3", ExternalLineID: "line-3", Title: "Spoon", Quantity: 4, UnitPriceMinor: 700},
	}
	updated, err := repo.UpsertOrder(ctx, second, updatedItems)
	if err != nil {
		t.Fatalf("upsert second: %v", err)
	}
	if updated.ID != "o1" {
		t.Fatalf("expected canonical id o1, got %q", updated.ID)
	}
	if updated.Status != "shipped" || updated.TotalMinor != 13300 || updated.CreatedAt != "2026-12-01T10:00:00.000Z" || updated.UpdatedAt != "2026-12-02T10:00:00.000Z" {
		t.Fatalf("updated order = %+v", updated)
	}
	if len(updated.Items) != 2 {
		t.Fatalf("expected 2 items, got %+v", updated.Items)
	}
	byLine := map[string]OrderItem{}
	for _, item := range updated.Items {
		byLine[item.ExternalLineID] = item
	}
	if _, ok := byLine["line-2"]; ok {
		t.Fatalf("stale line-2 should be removed: %+v", updated.Items)
	}
	line1, ok := byLine["line-1"]
	if !ok {
		t.Fatalf("missing line-1: %+v", updated.Items)
	}
	if line1.ID != "i1" {
		t.Fatalf("line-1 id should be preserved, got %q", line1.ID)
	}
	if line1.Title != "Mug v2" || line1.Quantity != 3 || line1.UnitPriceMinor != 2600 {
		t.Fatalf("line-1 platform fields = %+v", line1)
	}
	if line1.CostMinor == nil || *line1.CostMinor != 900 || line1.OpsProductID == nil || *line1.OpsProductID != "prod-1" {
		t.Fatalf("line-1 local fields not preserved: %+v", line1)
	}
	line3 := byLine["line-3"]
	if line3.ID != "i3" || line3.Quantity != 4 {
		t.Fatalf("line-3 = %+v", line3)
	}

	var orderCount int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM orders").Scan(&orderCount); err != nil {
		t.Fatalf("count orders: %v", err)
	}
	if orderCount != 1 {
		t.Fatalf("expected 1 order row, got %d", orderCount)
	}

	link, err := supplierRepo.GetOrderLink(ctx, "o1")
	if err != nil {
		t.Fatalf("get order link: %v", err)
	}
	if link.SupplierID != "s1" || link.PurchaseStatus != "ordered" || link.Note != "first batch" || link.PurchaseCostMinor == nil || *link.PurchaseCostMinor != 450 {
		t.Fatalf("supplier link changed after order upsert: %+v", link)
	}

	// Third upsert with nil items leaves existing lines intact.
	third := seedOrder("o1", "conn-1", "ext-1", "completed", "2026-12-01T10:00:00.000Z", nil)
	third.UpdatedAt = "2026-12-03T10:00:00.000Z"
	kept, err := repo.UpsertOrder(ctx, third, nil)
	if err != nil {
		t.Fatalf("upsert third: %v", err)
	}
	if len(kept.Items) != 2 {
		t.Fatalf("nil items should retain lines, got %+v", kept.Items)
	}
	if kept.Status != "completed" {
		t.Fatalf("status = %q", kept.Status)
	}
}

func TestUpsertOrderTransactionAtomicity(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_order_items BEFORE INSERT ON order_items BEGIN SELECT RAISE(ABORT, 'boom'); END;`); err != nil {
		t.Fatalf("create trigger: %v", err)
	}
	order := seedOrder("o-atomic", "conn-1", "ext-atomic", "paid", "2026-12-01T10:00:00.000Z", nil)
	_, err := repo.UpsertOrder(ctx, order, []OrderItem{{ID: "i1", ExternalLineID: "line-1", Title: "Mug", Quantity: 1, UnitPriceMinor: 100}})
	if err == nil {
		t.Fatal("expected upsert to fail when item insert fails")
	}
	if !strings.Contains(err.Error(), "boom") {
		t.Fatalf("unexpected error: %v", err)
	}
	if _, err := repo.GetOrder(ctx, "o-atomic"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("order should not be persisted after rollback, err = %v", err)
	}

	// Existing order must also remain unchanged when its item sync fails.
	if _, err := db.ExecContext(ctx, `DROP TRIGGER fail_order_items`); err != nil {
		t.Fatalf("drop trigger: %v", err)
	}
	if _, err := repo.UpsertOrder(ctx, order, []OrderItem{{ID: "i1", ExternalLineID: "line-1", Title: "Mug", Quantity: 1, UnitPriceMinor: 100}}); err != nil {
		t.Fatalf("seed order: %v", err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_new_line BEFORE INSERT ON order_items WHEN NEW.external_line_id = 'line-fail' BEGIN SELECT RAISE(ABORT, 'boom-update'); END;`); err != nil {
		t.Fatalf("create second trigger: %v", err)
	}
	changed := order
	changed.Status = "cancelled"
	changed.TotalMinor = 999
	_, err = repo.UpsertOrder(ctx, changed, []OrderItem{
		{ID: "i1", ExternalLineID: "line-1", Title: "Mug", Quantity: 1, UnitPriceMinor: 100},
		{ID: "i-fail", ExternalLineID: "line-fail", Title: "Bad", Quantity: 1, UnitPriceMinor: 1},
	})
	if err == nil {
		t.Fatal("expected update upsert to fail")
	}
	got, err := repo.GetOrder(ctx, "o-atomic")
	if err != nil {
		t.Fatalf("get order: %v", err)
	}
	if got.Status != "paid" || got.TotalMinor != 11300 {
		t.Fatalf("order partially updated after rollback: %+v", got)
	}
	if len(got.Items) != 1 || got.Items[0].ExternalLineID != "line-1" {
		t.Fatalf("items partially updated after rollback: %+v", got.Items)
	}
}

func TestListOrdersFiltersAndPagination(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	seed := []Order{
		seedOrder("o1", "conn-1", "ext-a", "paid", "2026-12-01T10:00:00.000Z", nil),
		seedOrder("o2", "conn-1", "ext-b", "shipped", "2026-12-03T10:00:00.000Z", nil),
		seedOrder("o3", "conn-2", "ext-c", "paid", "2026-12-02T10:00:00.000Z", nil),
		seedOrder("o4", "conn-2", "ext-d", "refunded", "2026-12-04T10:00:00.000Z", nil),
	}
	for _, o := range seed {
		if _, err := repo.UpsertOrder(ctx, o, nil); err != nil {
			t.Fatalf("seed %s: %v", o.ID, err)
		}
	}

	all, err := repo.ListOrders(ctx, OrderFilter{})
	if err != nil {
		t.Fatalf("list all: %v", err)
	}
	if len(all) != 4 || all[0].ID != "o4" || all[1].ID != "o2" || all[2].ID != "o3" || all[3].ID != "o1" {
		t.Fatalf("order ordering = %+v", all)
	}
	paid, err := repo.ListOrders(ctx, OrderFilter{Status: " PAID "})
	if err != nil {
		t.Fatalf("list paid: %v", err)
	}
	if len(paid) != 2 || paid[0].ID != "o3" || paid[1].ID != "o1" {
		t.Fatalf("paid = %+v", paid)
	}
	conn2, err := repo.ListOrders(ctx, OrderFilter{ConnectionID: "conn-2"})
	if err != nil || len(conn2) != 2 || conn2[0].ID != "o4" || conn2[1].ID != "o3" {
		t.Fatalf("conn2 = %+v err=%v", conn2, err)
	}
	query, err := repo.ListOrders(ctx, OrderFilter{Query: "EXT-B"})
	if err != nil || len(query) != 1 || query[0].ID != "o2" {
		t.Fatalf("query external = %+v err=%v", query, err)
	}
	buyerQuery, err := repo.ListOrders(ctx, OrderFilter{Query: "buyer o3"})
	if err != nil || len(buyerQuery) != 1 || buyerQuery[0].ID != "o3" {
		t.Fatalf("query buyer = %+v err=%v", buyerQuery, err)
	}
	page, err := repo.ListOrders(ctx, OrderFilter{Limit: 2, Offset: 1})
	if err != nil || len(page) != 2 || page[0].ID != "o2" || page[1].ID != "o3" {
		t.Fatalf("page = %+v err=%v", page, err)
	}
	pageNoLimit, err := repo.ListOrders(ctx, OrderFilter{Offset: 2})
	if err != nil || len(pageNoLimit) != 2 || pageNoLimit[0].ID != "o3" || pageNoLimit[1].ID != "o1" {
		t.Fatalf("offset only = %+v err=%v", pageNoLimit, err)
	}
}

func TestGetOrderAndLinkSupplier(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	if _, err := repo.GetOrder(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected sql.ErrNoRows, got %v", err)
	}
	seed := seedOrder("o1", "conn-1", "ext-1", "paid", "2026-12-01T10:00:00.000Z", nil)
	if _, err := repo.UpsertOrder(ctx, seed, nil); err != nil {
		t.Fatalf("seed order: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO suppliers (id, name, verification_status, metadata_json, created_at) VALUES ('s1', 'Factory', 'unverified', '{}', '2026-12-01T00:00:00.000Z')`); err != nil {
		t.Fatalf("seed supplier: %v", err)
	}
	link, err := repo.LinkSupplier(ctx, OrderSupplierLink{OrderID: "o1", SupplierID: "s1", PurchaseStatus: "pending", Currency: "USD", UpdatedAt: "2026-12-01T12:00:00.000Z"})
	if err != nil {
		t.Fatalf("link supplier: %v", err)
	}
	if link == nil || link.OrderID != "o1" || link.SupplierID != "s1" {
		t.Fatalf("link = %+v", link)
	}
	got, err := supplier.New(db).GetOrderLink(ctx, "o1")
	if err != nil || got.SupplierID != "s1" {
		t.Fatalf("get link = %+v err=%v", got, err)
	}
}

func TestOrderJSONCamelCase(t *testing.T) {
	payload := struct {
		Order  Order             `json:"order"`
		Item   OrderItem         `json:"item"`
		Link   OrderSupplierLink `json:"link"`
		Filter OrderFilter       `json:"filter"`
	}{
		Order:  Order{ID: "o1", ConnectionID: "c1", ExternalOrderID: "e1", SubtotalMinor: 1, ShippingAddressJSON: "{}"},
		Item:   OrderItem{ID: "i1", OrderID: "o1", ExternalLineID: "l1", OpsProductID: strPtr("p1"), UnitPriceMinor: 2, CostMinor: int64Ptr(1)},
		Link:   OrderSupplierLink{OrderID: "o1", SupplierID: "s1", PurchaseStatus: "pending", PurchaseCostMinor: int64Ptr(3), Currency: "USD"},
		Filter: OrderFilter{ConnectionID: "c1", Status: "paid"},
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var generic any
	if err := json.Unmarshal(data, &generic); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if strings.Contains(string(data), "_") {
		t.Fatalf("expected camelCase keys without underscores: %s", data)
	}
	root := generic.(map[string]any)
	orderMap := root["order"].(map[string]any)
	for _, key := range []string{"id", "connectionId", "externalOrderId", "status", "currency", "subtotalMinor", "shippingMinor", "taxMinor", "totalMinor", "buyerName", "shippingAddressJson", "placedAt", "syncedAt", "createdAt", "updatedAt"} {
		if _, ok := orderMap[key]; !ok {
			t.Fatalf("missing order key %q in %s", key, data)
		}
	}
	itemMap := root["item"].(map[string]any)
	for _, key := range []string{"id", "orderId", "externalLineId", "opsProductId", "title", "sku", "quantity", "unitPriceMinor", "costMinor"} {
		if _, ok := itemMap[key]; !ok {
			t.Fatalf("missing item key %q in %s", key, data)
		}
	}
	linkMap := root["link"].(map[string]any)
	for _, key := range []string{"orderId", "supplierId", "purchaseStatus", "purchaseCostMinor", "currency", "note", "updatedAt"} {
		if _, ok := linkMap[key]; !ok {
			t.Fatalf("missing link key %q in %s", key, data)
		}
	}
	filterMap := root["filter"].(map[string]any)
	if _, ok := filterMap["connectionId"]; !ok {
		t.Fatalf("missing filter key connectionId in %s", data)
	}
	// Ensure pointer fields are omitted/rendered consistently when nil and values match.
	if !reflect.DeepEqual(orderMap["id"], "o1") {
		t.Fatalf("unexpected id %#v", orderMap["id"])
	}
}
