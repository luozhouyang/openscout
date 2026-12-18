package catalog

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		db.Close()
		t.Fatalf("migrate: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func assertAppErrorCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected app error %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("error code = %q, want %q (%v)", appErr.Code, code, err)
	}
}

func ptr(v string) *string { return &v }

func TestUpsertProductIsIdempotentAndPreservesCreatedAt(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	_, err := repo.UpsertProduct(ctx, Product{ConnectionID: "c1", ExternalListingID: "l1"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.UpsertProduct(ctx, Product{ID: "p1", ConnectionID: "c1", ExternalListingID: "l1", RawSnapshotJSON: "invalid"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	first, err := repo.UpsertProduct(ctx, Product{
		ID:                 "p1",
		ConnectionID:       "c1",
		ExternalListingID:  "l1",
		Title:              "Canvas Wall Art",
		Status:             "active",
		PriceMinor:         2599,
		Currency:           "USD",
		SelectionProductID: ptr("sel-1"),
		RawSnapshotJSON:    `{"listingId":"l1","tags":["art"]}`,
		SyncedAt:           "2026-01-01T08:00:00+08:00",
		CreatedAt:          "2026-01-01T08:00:00+08:00",
		UpdatedAt:          "2026-01-01T08:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("upsert product: %v", err)
	}
	if first.CreatedAt != "2026-01-01T00:00:00Z" || first.SyncedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("timestamps not normalized: %+v", first)
	}
	if first.RawSnapshotJSON != `{"listingId":"l1","tags":["art"]}` {
		t.Fatalf("raw snapshot mismatch: %q", first.RawSnapshotJSON)
	}

	updated, err := repo.UpsertProduct(ctx, Product{
		ID:                "p1",
		ConnectionID:      "c1",
		ExternalListingID: "l1",
		Title:             "Canvas Wall Art Deluxe",
		Status:            "paused",
		PriceMinor:        2999,
		Currency:          "USD",
		RawSnapshotJSON:   `{"listingId":"l1","rank":2}`,
		SyncedAt:          "2026-01-02T00:00:00Z",
		UpdatedAt:         "2026-01-02T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("re-upsert product: %v", err)
	}
	if updated.ID != "p1" || updated.Title != "Canvas Wall Art Deluxe" || updated.PriceMinor != 2999 {
		t.Fatalf("product not updated: %+v", updated)
	}
	if updated.CreatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("created_at not preserved: %+v", updated)
	}
	if updated.RawSnapshotJSON != `{"listingId":"l1","rank":2}` {
		t.Fatalf("raw snapshot not updated: %q", updated.RawSnapshotJSON)
	}

	// Same connection+external listing with a different supplied id updates existing row.
	conflict, err := repo.UpsertProduct(ctx, Product{
		ID:                "p2",
		ConnectionID:      "c1",
		ExternalListingID: "l1",
		Title:             "Conflict Title",
		PriceMinor:        3000,
		SyncedAt:          "2026-01-03T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("conflict upsert: %v", err)
	}
	if conflict.ID != "p1" || conflict.Title != "Conflict Title" || conflict.CreatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("unique upsert did not preserve existing row identity: %+v", conflict)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM ops_products").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("product count = %d, want 1", count)
	}

	got, err := repo.GetProduct(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Conflict Title" || got.Status != "active" || got.Currency != "USD" {
		t.Fatalf("get product mismatch/defaults: %+v", got)
	}
	_, err = repo.GetProduct(ctx, "missing")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = repo.GetProduct(ctx, "")
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}

func TestListProductsFilteringAndPagination(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	rows := []Product{
		{ID: "p1", ConnectionID: "c1", ExternalListingID: "l1", Title: "Alpha Poster", Status: "active", PriceMinor: 1000, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z", SyncedAt: "2026-01-01T00:00:00Z"},
		{ID: "p2", ConnectionID: "c1", ExternalListingID: "l2", Title: "Beta Canvas", Status: "paused", PriceMinor: 2000, CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z", SyncedAt: "2026-01-02T00:00:00Z"},
		{ID: "p3", ConnectionID: "c1", ExternalListingID: "l3", Title: "Alpha Framed", Status: "active", PriceMinor: 3000, CreatedAt: "2026-01-03T00:00:00Z", UpdatedAt: "2026-01-03T00:00:00Z", SyncedAt: "2026-01-03T00:00:00Z"},
		{ID: "p4", ConnectionID: "c2", ExternalListingID: "l4", Title: "Alpha Other", Status: "active", PriceMinor: 4000, CreatedAt: "2026-01-04T00:00:00Z", UpdatedAt: "2026-01-04T00:00:00Z", SyncedAt: "2026-01-04T00:00:00Z"},
	}
	for _, p := range rows {
		if _, err := repo.UpsertProduct(ctx, p); err != nil {
			t.Fatalf("seed %s: %v", p.ID, err)
		}
	}

	all, err := repo.ListProducts(ctx, ProductFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 4 {
		t.Fatalf("all products = %d, want 4", len(all))
	}
	conn1, err := repo.ListProducts(ctx, ProductFilter{ConnectionID: "c1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(conn1) != 3 {
		t.Fatalf("c1 products = %d, want 3", len(conn1))
	}
	active, err := repo.ListProducts(ctx, ProductFilter{ConnectionID: "c1", Status: "active"})
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 2 {
		t.Fatalf("active c1 products = %d, want 2", len(active))
	}
	searched, err := repo.ListProducts(ctx, ProductFilter{Query: "alpha"})
	if err != nil {
		t.Fatal(err)
	}
	if len(searched) != 3 {
		t.Fatalf("query products = %d, want 3", len(searched))
	}
	page1, err := repo.ListProducts(ctx, ProductFilter{ConnectionID: "c1", Limit: 2, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	page2, err := repo.ListProducts(ctx, ProductFilter{ConnectionID: "c1", Limit: 2, Offset: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(page1) != 2 || len(page2) != 1 || page1[0].ID == page1[1].ID || page1[0].ID == page2[0].ID || page1[1].ID == page2[0].ID {
		t.Fatalf("pagination mismatch: page1=%v page2=%v", page1, page2)
	}

	_, err = repo.ListProducts(ctx, ProductFilter{Limit: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListProducts(ctx, ProductFilter{Offset: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}

func TestUpdateProductLocalPreservesSyncedFields(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	_, err := repo.UpsertProduct(ctx, Product{
		ID:                "p1",
		ConnectionID:      "c1",
		ExternalListingID: "l1",
		Title:             "Original",
		Status:            "active",
		PriceMinor:        1500,
		RawSnapshotJSON:   `{"external":true}`,
		SyncedAt:          "2026-01-01T00:00:00Z",
		CreatedAt:         "2026-01-01T00:00:00Z",
		UpdatedAt:         "2026-01-01T00:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}

	updated, err := repo.UpdateProductLocal(ctx, "p1", "Edited Title", 1800)
	if err != nil {
		t.Fatalf("update product local: %v", err)
	}
	if updated.Title != "Edited Title" || updated.PriceMinor != 1800 {
		t.Fatalf("local fields not updated: %+v", updated)
	}
	if updated.CreatedAt != "2026-01-01T00:00:00Z" || updated.SyncedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("created_at/synced_at changed: %+v", updated)
	}
	if updated.RawSnapshotJSON != `{"external":true}` || updated.ExternalListingID != "l1" || updated.ConnectionID != "c1" {
		t.Fatalf("external fields changed: %+v", updated)
	}
	if updated.UpdatedAt == "2026-01-01T00:00:00Z" || updated.UpdatedAt == "" {
		t.Fatalf("updated_at not refreshed: %q", updated.UpdatedAt)
	}

	_, err = repo.UpdateProductLocal(ctx, "", "Title", 100)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.UpdateProductLocal(ctx, "p1", "  ", 100)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.UpdateProductLocal(ctx, "p1", "Title", -1)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.UpdateProductLocal(ctx, "missing", "Title", 100)
	assertAppErrorCode(t, err, apperr.CodeNotFound)
}

func TestUpsertProductPreservesExistingSelectionMapping(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	mapped, err := repo.UpsertProduct(ctx, Product{
		ID:                "p-map",
		ConnectionID:      "c1",
		ExternalListingID: "l-map",
		Title:             "Mapped Listing",
		PriceMinor:        1200,
		SyncedAt:          "2026-01-01T00:00:00Z",
		UpdatedAt:         "2026-01-01T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("seed product: %v", err)
	}
	selection := "sel-local"
	mapped.SelectionProductID = &selection
	if _, err := repo.UpsertProduct(ctx, *mapped); err != nil {
		t.Fatalf("set selection: %v", err)
	}
	// A later sync upsert with no selection must keep the local mapping.
	synced, err := repo.UpsertProduct(ctx, Product{
		ID:                "p-map-new-id",
		ConnectionID:      "c1",
		ExternalListingID: "l-map",
		Title:             "Synced Title",
		PriceMinor:        1500,
		SyncedAt:          "2026-01-02T00:00:00Z",
		UpdatedAt:         "2026-01-02T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("sync upsert: %v", err)
	}
	if synced.ID != "p-map" || synced.Title != "Synced Title" {
		t.Fatalf("unexpected synced product: %+v", synced)
	}
	if synced.SelectionProductID == nil || *synced.SelectionProductID != "sel-local" {
		t.Fatalf("selection mapping lost after sync: %+v", synced)
	}
}

func TestUpdateProductLocalZeroPricePreservesExistingPrice(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()
	if _, err := repo.UpsertProduct(ctx, Product{
		ID:                "p-price",
		ConnectionID:      "c1",
		ExternalListingID: "l-price",
		Title:             "Priced",
		PriceMinor:        2300,
		SyncedAt:          "2026-01-01T00:00:00Z",
		CreatedAt:         "2026-01-01T00:00:00Z",
		UpdatedAt:         "2026-01-01T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	updated, err := repo.UpdateProductLocal(ctx, "p-price", "Title Only", 0)
	if err != nil {
		t.Fatalf("update local: %v", err)
	}
	if updated.Title != "Title Only" || updated.PriceMinor != 2300 {
		t.Fatalf("price not preserved when omitted: %+v", updated)
	}
}
