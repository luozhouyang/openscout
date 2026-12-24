package supplier

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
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
func intPtr(v int) *int       { return &v }
func int64Ptr(v int64) *int64 { return &v }

func countAudits(t *testing.T, db *sql.DB, aggregateID, action string) int {
	t.Helper()
	var count int
	if err := db.QueryRow("SELECT count(*) FROM audit_events WHERE aggregate_id = ? AND action = ?", aggregateID, action).Scan(&count); err != nil {
		t.Fatalf("count audits: %v", err)
	}
	return count
}

func TestSupplierCRUDAndDefaults(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	if _, err := repo.UpsertSupplier(ctx, SupplierRecord{}); err == nil {
		t.Fatal("expected missing supplier id error")
	}

	created, err := repo.UpsertSupplier(ctx, SupplierRecord{
		ID:                   "s1",
		Name:                 "Acme Factory",
		Platform:             strPtr("1688"),
		URL:                  strPtr("https://acme.example.com"),
		Country:              strPtr("CN"),
		Contact:              strPtr("sales@acme.example.com"),
		MinimumOrderQuantity: intPtr(100),
		LeadTimeDays:         intPtr(7),
		VerificationStatus:   "verified",
		VerifiedAt:           strPtr("2026-01-01T00:00:00.000Z"),
		MetadataJSON:         `{"note":"trusted"}`,
		CreatedAt:            "2026-01-01T00:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("upsert s1: %v", err)
	}
	if created.ID != "s1" || created.Name != "Acme Factory" || created.Platform == nil || *created.Platform != "1688" {
		t.Fatalf("created = %+v", created)
	}
	if created.MinimumOrderQuantity == nil || *created.MinimumOrderQuantity != 100 || created.LeadTimeDays == nil || *created.LeadTimeDays != 7 {
		t.Fatalf("created ints = %+v", created)
	}
	if got := countAudits(t, db, "s1", "supplier.upserted"); got != 1 {
		t.Fatalf("supplier upsert audits = %d, want 1", got)
	}

	// Update by id: fields update, created_at remains stable, defaults apply.
	updated, err := repo.UpsertSupplier(ctx, SupplierRecord{
		ID:        "s1",
		Name:      "Acme Factory Ltd",
		Country:   strPtr("VN"),
		CreatedAt: "2030-01-01T00:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("update s1: %v", err)
	}
	if updated.Name != "Acme Factory Ltd" || updated.Country == nil || *updated.Country != "VN" {
		t.Fatalf("updated = %+v", updated)
	}
	if updated.Platform != nil || updated.URL != nil || updated.MinimumOrderQuantity != nil || updated.LeadTimeDays != nil {
		t.Fatalf("cleared nullable fields = %+v", updated)
	}
	if updated.VerificationStatus != "unverified" || updated.MetadataJSON != "{}" {
		t.Fatalf("defaults = %+v", updated)
	}
	if updated.CreatedAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("created_at should be preserved, got %q", updated.CreatedAt)
	}
	if got := countAudits(t, db, "s1", "supplier.upserted"); got != 2 {
		t.Fatalf("supplier update audits = %d, want 2", got)
	}

	got, err := repo.GetSupplier(ctx, "s1")
	if err != nil {
		t.Fatalf("get s1: %v", err)
	}
	if got.Name != "Acme Factory Ltd" {
		t.Fatalf("got = %+v", got)
	}
	if _, err := repo.GetSupplier(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected sql.ErrNoRows, got %v", err)
	}

	minimal, err := repo.UpsertSupplier(ctx, SupplierRecord{ID: "s2", Name: "Minimal"})
	if err != nil {
		t.Fatalf("minimal: %v", err)
	}
	if minimal.CreatedAt == "" || minimal.VerificationStatus != "unverified" || minimal.MetadataJSON != "{}" {
		t.Fatalf("minimal defaults = %+v", minimal)
	}
}

func TestListSuppliersQueryPaginationOrdering(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	for _, s := range []SupplierRecord{
		{ID: "s1", Name: "Acme Factory", Platform: strPtr("1688"), Country: strPtr("CN"), Contact: strPtr("sales@acme.example.com"), CreatedAt: "2026-01-01T00:00:00.000Z"},
		{ID: "s2", Name: "Beta Supplies", Platform: strPtr(" Alibaba "), VerificationStatus: "verified", CreatedAt: "2026-01-03T00:00:00.000Z"},
		{ID: "s3", Name: "Acme Trading", Platform: strPtr("1688"), Contact: strPtr("hello@trading.example.com"), CreatedAt: "2026-01-02T00:00:00.000Z"},
	} {
		if _, err := repo.UpsertSupplier(ctx, s); err != nil {
			t.Fatalf("seed %s: %v", s.ID, err)
		}
	}

	all, err := repo.ListSuppliers(ctx, "", 10, 0)
	if err != nil {
		t.Fatalf("list all: %v", err)
	}
	if len(all) != 3 || all[0].ID != "s2" || all[1].ID != "s3" || all[2].ID != "s1" {
		t.Fatalf("ordering = %+v", all)
	}
	byName, err := repo.ListSuppliers(ctx, "ACME", 10, 0)
	if err != nil || len(byName) != 2 || byName[0].ID != "s3" || byName[1].ID != "s1" {
		t.Fatalf("byName = %+v err=%v", byName, err)
	}
	byPlatform, err := repo.ListSuppliers(ctx, "alibaba", 10, 0)
	if err != nil || len(byPlatform) != 1 || byPlatform[0].ID != "s2" {
		t.Fatalf("byPlatform = %+v err=%v", byPlatform, err)
	}
	byContact, err := repo.ListSuppliers(ctx, "hello@trading", 10, 0)
	if err != nil || len(byContact) != 1 || byContact[0].ID != "s3" {
		t.Fatalf("byContact = %+v err=%v", byContact, err)
	}
	page, err := repo.ListSuppliers(ctx, "", 2, 1)
	if err != nil || len(page) != 2 || page[0].ID != "s3" || page[1].ID != "s1" {
		t.Fatalf("page = %+v err=%v", page, err)
	}
	pageNoLimit, err := repo.ListSuppliers(ctx, "", 0, 1)
	if err != nil || len(pageNoLimit) != 2 || pageNoLimit[0].ID != "s3" || pageNoLimit[1].ID != "s1" {
		t.Fatalf("offset only = %+v err=%v", pageNoLimit, err)
	}
}

func TestOrderLinkUsesConnectionAndExternalOrderReference(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()
	if _, err := db.Exec(`INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('etsy', 'etsy', 'Etsy', 1, '2026-01-01T00:00:00.000Z')`); err != nil {
		t.Fatal(err)
	}
	for _, connID := range []string{"c1", "c2"} {
		if _, err := db.Exec(`INSERT INTO ops_channel_connections (id, platform_id, shop_external_id, created_at, updated_at) VALUES (?, 'etsy', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`, connID, "shop-"+connID); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"s1", "s2", "s3"} {
		if _, err := repo.UpsertSupplier(ctx, SupplierRecord{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}

	missing, err := repo.GetOrderLink(ctx, "c1", "ext-missing")
	if err != nil {
		t.Fatalf("missing link should not error: %v", err)
	}
	if missing != nil {
		t.Fatalf("missing link = %+v, want nil", missing)
	}

	first, err := repo.SetOrderLink(ctx, OrderSupplierLink{
		ConnectionID:      "c1",
		ExternalOrderID:   "ext-1",
		SupplierID:        "s1",
		PurchaseStatus:    "pending",
		PurchaseCostMinor: int64Ptr(1250),
		Currency:          "USD",
		Note:              "first note",
		UpdatedAt:         "2026-12-01T10:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("set link: %v", err)
	}
	if first.ConnectionID != "c1" || first.ExternalOrderID != "ext-1" || first.SupplierID != "s1" || first.PurchaseCostMinor == nil || *first.PurchaseCostMinor != 1250 {
		t.Fatalf("first link = %+v", first)
	}
	if got := countAudits(t, db, "c1:ext-1", "order_supplier_link.updated"); got != 1 {
		t.Fatalf("link audits = %d, want 1", got)
	}

	// Upsert same connection+external order replaces fields and keeps one row.
	second, err := repo.SetOrderLink(ctx, OrderSupplierLink{
		ConnectionID:    "c1",
		ExternalOrderID: "ext-1",
		SupplierID:      "s2",
		PurchaseStatus:  "purchased",
		Note:            "second note",
		UpdatedAt:       "2026-12-02T10:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("update link: %v", err)
	}
	if second.SupplierID != "s2" || second.PurchaseStatus != "purchased" || second.PurchaseCostMinor != nil || second.Currency != "USD" || second.Note != "second note" {
		t.Fatalf("second link = %+v", second)
	}
	if got := countAudits(t, db, "c1:ext-1", "order_supplier_link.updated"); got != 2 {
		t.Fatalf("link update audits = %d, want 2", got)
	}

	// Same external order id under another connection is independent.
	otherConnection, err := repo.SetOrderLink(ctx, OrderSupplierLink{
		ConnectionID:    "c2",
		ExternalOrderID: "ext-1",
		SupplierID:      "s3",
		UpdatedAt:       "2026-12-03T10:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("second connection link: %v", err)
	}
	if otherConnection.ConnectionID != "c2" || otherConnection.SupplierID != "s3" || otherConnection.PurchaseStatus != "pending" {
		t.Fatalf("second connection link = %+v", otherConnection)
	}

	// Another external order under the first connection is independent.
	if _, err := repo.SetOrderLink(ctx, OrderSupplierLink{
		ConnectionID:    "c1",
		ExternalOrderID: "ext-2",
		SupplierID:      "s1",
		UpdatedAt:       "2026-12-04T10:00:00.000Z",
	}); err != nil {
		t.Fatalf("second external order link: %v", err)
	}

	var count int
	if err := db.QueryRow("SELECT count(*) FROM ops_order_supplier_links").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 3 {
		t.Fatalf("link count = %d, want 3", count)
	}
	loaded, err := repo.GetOrderLink(ctx, "c1", "ext-2")
	if err != nil || loaded == nil || loaded.SupplierID != "s1" || loaded.ConnectionID != "c1" || loaded.ExternalOrderID != "ext-2" {
		t.Fatalf("get second link = %+v err=%v", loaded, err)
	}
	if _, err := repo.SetOrderLink(ctx, OrderSupplierLink{ExternalOrderID: "x", SupplierID: "s1"}); err == nil {
		t.Fatal("expected missing connectionId error")
	}
	if _, err := repo.SetOrderLink(ctx, OrderSupplierLink{ConnectionID: "c1", SupplierID: "s1"}); err == nil {
		t.Fatal("expected missing externalOrderId error")
	}

	// Link table must not contain legacy order_id column or order_supplier_links table.
	var legacyTables int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='order_supplier_links'").Scan(&legacyTables); err != nil {
		t.Fatal(err)
	}
	if legacyTables != 0 {
		t.Fatal("legacy order_supplier_links table should be removed")
	}
	if _, err := db.Exec("SELECT order_id FROM ops_order_supplier_links LIMIT 1"); err == nil || !strings.Contains(strings.ToLower(err.Error()), "no such column") {
		t.Fatalf("legacy order_id column should not exist, got %v", err)
	}
}
