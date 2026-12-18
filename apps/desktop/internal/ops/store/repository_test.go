package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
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

func TestConnectionLifecycleAndIdempotentUpsert(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	_, err := repo.UpsertConnection(ctx, Connection{ShopExternalID: "shop-1", Platform: "etsy"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	first, err := repo.UpsertConnection(ctx, Connection{
		ID:               "conn-1",
		Platform:         "etsy",
		ShopExternalID:   "shop-1",
		ShopName:         "First Shop",
		Status:           "connected",
		ScopesJSON:       `["listings_r","orders_r"]`,
		CapabilitiesJSON: `{"orders":true}`,
		TokenSecretRef:   ptr("ops:conn-1"),
		CreatedAt:        "2026-01-01T08:00:00+08:00",
		UpdatedAt:        "2026-01-01T08:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("upsert connection: %v", err)
	}
	if first.ID != "conn-1" || first.CreatedAt != "2026-01-01T00:00:00Z" || first.UpdatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("unexpected timestamps/id: %+v", first)
	}
	if first.ScopesJSON != `["listings_r","orders_r"]` || first.CapabilitiesJSON != `{"orders":true}` {
		t.Fatalf("json fields not persisted: %+v", first)
	}

	updated, err := repo.UpsertConnection(ctx, Connection{
		ID:               "conn-1",
		Platform:         "etsy",
		ShopExternalID:   "shop-1",
		ShopName:         "Renamed Shop",
		Status:           "error",
		ScopesJSON:       `["listings_r"]`,
		CapabilitiesJSON: `{"orders":true,"ads":false}`,
		LastError:        ptr("token expired"),
		UpdatedAt:        "2026-01-02T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("re-upsert connection: %v", err)
	}
	if updated.ShopName != "Renamed Shop" || updated.Status != "error" || updated.CreatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("upsert did not update/preserve fields: %+v", updated)
	}
	if updated.ScopesJSON != `["listings_r"]` || updated.CapabilitiesJSON != `{"orders":true,"ads":false}` {
		t.Fatalf("json fields not updated: %+v", updated)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM ops_channel_connections").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("connection count = %d, want 1", count)
	}

	// Same unique platform+shop with another id updates the existing row.
	conflict, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-other",
		Platform:       "etsy",
		ShopExternalID: "shop-1",
		ShopName:       "Conflict",
		Status:         "connected",
	})
	if err != nil {
		t.Fatalf("conflict upsert: %v", err)
	}
	if conflict.ID != "conn-1" || conflict.CreatedAt != "2026-01-01T00:00:00Z" || conflict.ShopName != "Conflict" {
		t.Fatalf("unique platform/shop upsert did not preserve existing row: %+v", conflict)
	}

	got, err := repo.GetConnection(ctx, "conn-1")
	if err != nil {
		t.Fatalf("get connection: %v", err)
	}
	if got.ShopName != "Conflict" {
		t.Fatalf("shop name = %q", got.ShopName)
	}
	_, err = repo.GetConnection(ctx, "missing")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = repo.GetConnection(ctx, "")
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	if err := repo.UpdateConnectionSync(ctx, "conn-1", "synced", "", "2026-01-03T08:00:00+08:00"); err != nil {
		t.Fatalf("update sync: %v", err)
	}
	synced, err := repo.GetConnection(ctx, "conn-1")
	if err != nil {
		t.Fatal(err)
	}
	if synced.Status != "synced" || synced.LastSyncedAt == nil || *synced.LastSyncedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("sync update mismatch: %+v", synced)
	}
	if synced.LastError != nil {
		t.Fatalf("expected last error cleared, got %v", *synced.LastError)
	}
	if err := repo.UpdateConnectionSyncFailure(ctx, "conn-1", "error", "rate limited", "2026-01-04T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	synced, _ = repo.GetConnection(ctx, "conn-1")
	if synced.LastError == nil || *synced.LastError != "rate limited" {
		t.Fatalf("last error not saved: %+v", synced)
	}
	if synced.LastSyncedAt == nil || *synced.LastSyncedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("failure overwrote last_synced_at: %+v", synced)
	}
	if synced.UpdatedAt != "2026-01-04T00:00:00Z" {
		t.Fatalf("failure updated_at = %q, want 2026-01-04T00:00:00Z", synced.UpdatedAt)
	}
	if err := repo.UpdateConnectionSync(ctx, "conn-1", "error", "rate limited again", "2026-01-05T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	synced, _ = repo.GetConnection(ctx, "conn-1")
	if synced.LastSyncedAt == nil || *synced.LastSyncedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("compat failure overwrote last_synced_at: %+v", synced)
	}
	assertAppErrorCode(t, repo.UpdateConnectionSync(ctx, "", "synced", "", "2026-01-04T00:00:00Z"), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.UpdateConnectionSync(ctx, "missing", "synced", "", ""), apperr.CodeNotFound)

	if err := repo.DeleteConnection(ctx, "conn-1"); err != nil {
		t.Fatalf("delete connection: %v", err)
	}
	_, err = repo.GetConnection(ctx, "conn-1")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
}

func TestListConnectionsFiltersPaginationAndValidation(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	for _, c := range []Connection{
		{ID: "c1", Platform: "etsy", ShopExternalID: "s1", ShopName: "Alpha Art", Status: "connected", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"},
		{ID: "c2", Platform: "etsy", ShopExternalID: "s2", ShopName: "Beta Prints", Status: "connected", CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"},
		{ID: "c3", Platform: "etsy", ShopExternalID: "s3", ShopName: "Gamma Art", Status: "error", CreatedAt: "2026-01-03T00:00:00Z", UpdatedAt: "2026-01-03T00:00:00Z"},
		{ID: "c4", Platform: "shopify", ShopExternalID: "s4", ShopName: "Alpha Goods", Status: "connected", CreatedAt: "2026-01-04T00:00:00Z", UpdatedAt: "2026-01-04T00:00:00Z"},
	} {
		if _, err := repo.UpsertConnection(ctx, c); err != nil {
			t.Fatalf("seed %s: %v", c.ID, err)
		}
	}

	all, err := repo.ListConnections(ctx, ConnectionFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 4 {
		t.Fatalf("all connections = %d, want 4", len(all))
	}

	etsy, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	if len(etsy) != 3 {
		t.Fatalf("etsy connections = %d, want 3", len(etsy))
	}
	for _, c := range etsy {
		if c.Platform != "etsy" {
			t.Fatalf("unexpected platform %q", c.Platform)
		}
	}

	connected, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy", Status: "connected"})
	if err != nil {
		t.Fatal(err)
	}
	if len(connected) != 2 {
		t.Fatalf("filtered connections = %d, want 2", len(connected))
	}

	searched, err := repo.ListConnections(ctx, ConnectionFilter{Query: "alpha"})
	if err != nil {
		t.Fatal(err)
	}
	if len(searched) != 2 {
		t.Fatalf("query connections = %d, want 2", len(searched))
	}

	page1, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy", Limit: 2, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	page2, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy", Limit: 2, Offset: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(page1) != 2 || len(page2) != 1 {
		t.Fatalf("pagination sizes = %d/%d, want 2/1", len(page1), len(page2))
	}
	if page1[0].ID == page1[1].ID || page1[0].ID == page2[0].ID || page1[1].ID == page2[0].ID {
		t.Fatalf("pagination returned overlapping rows: %v %v %v", page1[0].ID, page1[1].ID, page2[0].ID)
	}

	_, err = repo.UpsertConnection(ctx, Connection{ID: "bad", Platform: "etsy", ShopExternalID: "bad", ScopesJSON: "not-json"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListConnections(ctx, ConnectionFilter{Limit: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListConnections(ctx, ConnectionFilter{Offset: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}

func TestCursorUpsertAndAuditEvents(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	_, err := repo.UpsertCursor(ctx, Cursor{ConnectionID: "c1"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	c, err := repo.UpsertCursor(ctx, Cursor{
		ConnectionID:  "c1",
		Resource:      "orders",
		Cursor:        ptr("page-1"),
		Watermark:     ptr("2026-01-01T00:00:00Z"),
		LastSuccessAt: ptr("2026-01-01T08:00:00+08:00"),
		UpdatedAt:     "2026-01-01T01:00:00Z",
	})
	if err != nil {
		t.Fatalf("upsert cursor: %v", err)
	}
	if c.LastSuccessAt == nil || *c.LastSuccessAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("cursor timestamp not normalized: %+v", c)
	}
	if _, err := repo.UpsertCursor(ctx, Cursor{
		ConnectionID: "c1",
		Resource:     "orders",
		Cursor:       ptr("page-2"),
		LastError:    ptr("timeout"),
		UpdatedAt:    "2026-01-02T00:00:00Z",
	}); err != nil {
		t.Fatalf("update cursor: %v", err)
	}
	got, err := repo.GetCursor(ctx, "c1", "orders")
	if err != nil {
		t.Fatal(err)
	}
	if got.Cursor == nil || *got.Cursor != "page-2" || got.LastError == nil || *got.LastError != "timeout" {
		t.Fatalf("cursor update mismatch: %+v", got)
	}
	var cursorCount int
	if err := db.QueryRow("SELECT count(*) FROM ops_sync_cursors").Scan(&cursorCount); err != nil {
		t.Fatal(err)
	}
	if cursorCount != 1 {
		t.Fatalf("cursor count = %d, want 1", cursorCount)
	}
	_, err = repo.GetCursor(ctx, "c1", "missing")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = repo.GetCursor(ctx, "", "orders")
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	assertAppErrorCode(t, repo.RecordAudit(ctx, AuditEvent{AggregateType: "product", AggregateID: "p1", Action: "update"}), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.RecordAudit(ctx, AuditEvent{
		ID: "a-bad", AggregateType: "product", AggregateID: "p1", Action: "update", PayloadJSON: "not-json",
	}), apperr.CodeInvalidInput)

	err = repo.RecordAudit(ctx, AuditEvent{
		ID:            "audit-1",
		AggregateType: "product",
		AggregateID:   "p1",
		Action:        "update",
		PayloadJSON:   `{"title":"New","priceMinor":1200}`,
		CreatedAt:     "2026-01-01T08:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("record audit: %v", err)
	}
	if err := repo.RecordAudit(ctx, AuditEvent{
		ID:            "audit-2",
		AggregateType: "product",
		AggregateID:   "p1",
		Action:        "sync",
		CreatedAt:     "2026-01-02T00:00:00Z",
	}); err != nil {
		t.Fatalf("record second audit: %v", err)
	}
	events, err := repo.ListAudit(ctx, "p1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("audit events = %d, want 2", len(events))
	}
	if events[0].ID != "audit-2" || events[1].ID != "audit-1" {
		t.Fatalf("audit order mismatch: %+v", events)
	}
	if events[0].Workspace != "ops" || events[0].PayloadJSON != "{}" {
		t.Fatalf("audit defaults mismatch: %+v", events[0])
	}
	if !strings.Contains(events[1].CreatedAt, "2026-01-01T00:00:00Z") {
		t.Fatalf("audit created_at = %q", events[1].CreatedAt)
	}
	limited, err := repo.ListAudit(ctx, "p1", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(limited) != 1 || limited[0].ID != "audit-2" {
		t.Fatalf("audit limit mismatch: %+v", limited)
	}
	_, err = repo.ListAudit(ctx, "", 10)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListAudit(ctx, "p1", -1)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}

func ptr(v string) *string { return &v }
