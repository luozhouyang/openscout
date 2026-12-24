package repositories

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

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
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestProductsRepository(t *testing.T) {
	db := openTestDB(t)
	repo := NewProducts(db)
	ctx := context.Background()

	note := "needs review"
	mustExec(t, db, `INSERT INTO product_categories (id, name, created_at) VALUES (?, ?, ?)`,
		"cat-1", "Mugs", "2026-01-01T00:00:00.000Z")
	products := []Product{
		{
			ID: "p1", CanonicalName: "First", Description: strPtr("desc one"),
			ProductType: "unknown", AttributesJSON: `{"a":1}`, Status: "provisional",
			Decision: "undecided", Notes: &note,
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-02T00:00:00.000Z",
		},
		{
			ID: "p2", CanonicalName: "Second", CategoryID: strPtr("cat-1"),
			ProductType: "physical", AttributesJSON: "{}",
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-04T00:00:00.000Z",
		},
		{
			ID: "p3", CanonicalName: "Third", ProductType: "unknown", AttributesJSON: "{}",
			CreatedAt: "2026-01-01T00:00:00.000Z", UpdatedAt: "2026-01-03T00:00:00.000Z",
		},
	}
	for _, p := range products {
		if err := repo.Create(ctx, p); err != nil {
			t.Fatalf("create %s: %v", p.ID, err)
		}
	}

	count, err := repo.Count(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if count != 3 {
		t.Fatalf("Count = %d, want 3", count)
	}

	page, err := repo.List(ctx, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 2 {
		t.Fatalf("page len = %d, want 2", len(page))
	}
	if page[0].ID != "p2" || page[1].ID != "p3" {
		t.Fatalf("List order = %s,%s, want p2,p3", page[0].ID, page[1].ID)
	}
	if page[0].CategoryID == nil || *page[0].CategoryID != "cat-1" {
		t.Fatalf("p2 CategoryID = %v", page[0].CategoryID)
	}
	if page[0].Status != "provisional" || page[0].Decision != "undecided" {
		t.Fatalf("defaults not applied: status=%q decision=%q", page[0].Status, page[0].Decision)
	}

	page2, err := repo.List(ctx, 2, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(page2) != 1 || page2[0].ID != "p1" {
		t.Fatalf("second page = %+v, want only p1", page2)
	}

	got, err := repo.Get(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if got.CanonicalName != "First" || got.Description == nil || *got.Description != "desc one" {
		t.Fatalf("Get p1 = %+v", got)
	}
	if got.Notes == nil || *got.Notes != "needs review" {
		t.Fatalf("Get p1 notes = %v", got.Notes)
	}
	if got.AttributesJSON != `{"a":1}` {
		t.Fatalf("Get p1 attributes = %q", got.AttributesJSON)
	}
	if got.MergedIntoID != nil {
		t.Fatalf("Get p1 merged_into_id = %v, want nil", *got.MergedIntoID)
	}

	if _, err := repo.Get(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("Get missing error = %v, want sql.ErrNoRows", err)
	}
}

func TestPlatformsRepository(t *testing.T) {
	db := openTestDB(t)
	repo := NewPlatforms(db)
	ctx := context.Background()

	if err := repo.Create(ctx, Platform{
		ID: "p-etsy", Name: "etsy", DisplayName: "Etsy", Enabled: true,
		CreatedAt: "2026-01-01T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Create(ctx, Platform{
		ID: "p-amazon", Name: "amazon", DisplayName: "Amazon", Enabled: false,
		CreatedAt: "2026-01-01T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}

	list, err := repo.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != "p-amazon" || list[1].ID != "p-etsy" {
		t.Fatalf("List = %+v", list)
	}
	if list[0].Enabled || !list[1].Enabled {
		t.Fatalf("enabled flags wrong: %+v", list)
	}

	got, err := repo.Get(ctx, "p-amazon")
	if err != nil {
		t.Fatal(err)
	}
	if got.DisplayName != "Amazon" || got.Enabled {
		t.Fatalf("Get p-amazon = %+v", got)
	}

	changed, err := repo.SetEnabled(ctx, "p-amazon", true)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("SetEnabled reported no rows changed")
	}
	got, err = repo.Get(ctx, "p-amazon")
	if err != nil {
		t.Fatal(err)
	}
	if !got.Enabled {
		t.Fatal("platform not enabled after update")
	}

	changed, err = repo.SetEnabled(ctx, "missing", true)
	if err != nil {
		t.Fatal(err)
	}
	if changed {
		t.Fatal("SetEnabled on missing should return false")
	}

	if _, err := repo.Get(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("Get missing error = %v, want sql.ErrNoRows", err)
	}
}

func strPtr(s string) *string { return &s }
