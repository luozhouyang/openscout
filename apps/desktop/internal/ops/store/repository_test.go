package store

import (
	"context"
	"database/sql"
	"encoding/json"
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

func ptr(v string) *string { return &v }

func TestConnectionLifecycleAndIdempotentUpsert(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	_, err := repo.UpsertConnection(ctx, Connection{ShopExternalID: "shop-1", Platform: "etsy"})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	first, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-1",
		Platform:       "etsy",
		AuthMethod:     "oauth2",
		ShopExternalID: "shop-1",
		ShopName:       "First Shop",
		Marketplace:    "US",
		Currency:       "USD",
		Status:         "connected",
		Scopes:         []string{"listings_r", "orders_r"},
		Capabilities:   map[string]bool{"orders": true},
		TokenSecretRef: ptr("ops:conn-1"),
		LastVerifiedAt: ptr("2026-01-01T08:00:00+08:00"),
		CreatedAt:      "2026-01-01T08:00:00+08:00",
		UpdatedAt:      "2026-01-01T08:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("upsert connection: %v", err)
	}
	if first.ID != "conn-1" || first.Platform != "etsy" || first.AuthMethod != "oauth2" || first.Marketplace != "US" || first.Currency != "USD" {
		t.Fatalf("unexpected connection fields: %+v", first)
	}
	if first.CreatedAt != "2026-01-01T00:00:00Z" || first.UpdatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("unexpected timestamps: %+v", first)
	}
	if first.LastVerifiedAt == nil || *first.LastVerifiedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("lastVerifiedAt not normalized: %+v", first)
	}
	if len(first.Scopes) != 2 || first.Scopes[0] != "listings_r" || first.Scopes[1] != "orders_r" {
		t.Fatalf("scopes not persisted: %+v", first.Scopes)
	}
	if !first.Capabilities["orders"] || first.Capabilities["ads"] {
		t.Fatalf("capabilities not persisted: %+v", first.Capabilities)
	}
	if first.TokenSecretRef == nil || *first.TokenSecretRef != "ops:conn-1" {
		t.Fatalf("token secret ref not persisted: %+v", first.TokenSecretRef)
	}

	updated, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-1",
		Platform:       "etsy",
		AuthMethod:     "api_key",
		ShopExternalID: "shop-1",
		ShopName:       "Renamed Shop",
		Marketplace:    "US",
		Currency:       "EUR",
		Status:         "error",
		Scopes:         []string{"listings_r"},
		Capabilities:   map[string]bool{"orders": true, "ads": false},
		TokenSecretRef: ptr("ops:conn-1"),
		LastError:      ptr("token expired"),
		UpdatedAt:      "2026-01-02T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("re-upsert connection: %v", err)
	}
	if updated.ShopName != "Renamed Shop" || updated.Status != "error" || updated.CreatedAt != "2026-01-01T00:00:00Z" {
		t.Fatalf("upsert did not update/preserve fields: %+v", updated)
	}
	if updated.AuthMethod != "api_key" || updated.Currency != "EUR" || updated.LastError == nil || *updated.LastError != "token expired" {
		t.Fatalf("upsert did not update new connection columns: %+v", updated)
	}
	if len(updated.Scopes) != 1 || updated.Scopes[0] != "listings_r" || updated.Capabilities["ads"] {
		t.Fatalf("json fields not updated: %+v", updated)
	}

	var count int
	if err := db.QueryRow("SELECT count(*) FROM ops_channel_connections").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("connection count = %d, want 1", count)
	}

	// Same unique platform+shop+marketplace with another id updates existing row and preserves id/created_at.
	conflict, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-other",
		Platform:       "etsy",
		ShopExternalID: "shop-1",
		ShopName:       "Conflict",
		Marketplace:    "US",
		Status:         "connected",
	})
	if err != nil {
		t.Fatalf("conflict upsert: %v", err)
	}
	if conflict.ID != "conn-1" || conflict.CreatedAt != "2026-01-01T00:00:00Z" || conflict.ShopName != "Conflict" {
		t.Fatalf("unique platform/shop/marketplace upsert did not preserve existing row: %+v", conflict)
	}

	// Same platform+shop under another marketplace is a distinct connection.
	otherMarket, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-2",
		Platform:       "etsy",
		ShopExternalID: "shop-1",
		ShopName:       "UK Shop",
		Marketplace:    "UK",
		Status:         "connected",
	})
	if err != nil {
		t.Fatalf("other marketplace upsert: %v", err)
	}
	if otherMarket.ID != "conn-2" || otherMarket.Marketplace != "UK" {
		t.Fatalf("other marketplace connection mismatch: %+v", otherMarket)
	}
	if err := db.QueryRow("SELECT count(*) FROM ops_channel_connections").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("connection count = %d, want 2", count)
	}

	got, err := repo.GetConnection(ctx, "conn-1")
	if err != nil {
		t.Fatalf("get connection: %v", err)
	}
	if got.ShopName != "Conflict" || got.AuthMethod != "oauth2" || got.Currency != "USD" || len(got.Scopes) != 0 || len(got.Capabilities) != 0 {
		t.Fatalf("get connection mismatch: %+v", got)
	}
	_, err = repo.GetConnection(ctx, "missing")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = repo.GetConnection(ctx, "")
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	audits, err := repo.ListAudit(ctx, "conn-1", 20)
	if err != nil {
		t.Fatalf("list connection audits: %v", err)
	}
	if len(audits) < 2 {
		t.Fatalf("expected connection write audits, got %d", len(audits))
	}
	for _, event := range audits {
		if strings.Contains(event.PayloadJSON, "secret-token") {
			t.Fatalf("audit leaked token: %s", event.PayloadJSON)
		}
	}
}

func TestConnectionDefaultsAndUpsertValidation(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	if _, err := repo.UpsertConnection(ctx, Connection{ID: "c1", Platform: "etsy"}); err == nil {
		t.Fatal("expected missing shopExternalId error")
	}
	if _, err := repo.UpsertConnection(ctx, Connection{ID: "c1", ShopExternalID: "shop-1"}); err == nil {
		t.Fatal("expected missing platform error")
	}

	created, err := repo.UpsertConnection(ctx, Connection{ID: "c1", Platform: "etsy", ShopExternalID: "shop-1"})
	if err != nil {
		t.Fatalf("minimal upsert: %v", err)
	}
	if created.AuthMethod != "oauth2" || created.Marketplace != "" || created.Currency != "USD" || created.Status != "disconnected" {
		t.Fatalf("defaults mismatch: %+v", created)
	}
	if created.Scopes == nil || len(created.Scopes) != 0 || created.Capabilities == nil || len(created.Capabilities) != 0 {
		t.Fatalf("empty json containers expected: %+v", created)
	}
	if created.CreatedAt == "" || created.UpdatedAt == "" {
		t.Fatalf("timestamps missing: %+v", created)
	}
}

func TestConnectionUpdateStatusDeleteAndAudit(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	if _, err := repo.UpsertConnection(ctx, Connection{
		ID: "c1", Platform: "etsy", ShopExternalID: "shop-1", ShopName: "Shop", Status: "connected",
		CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}

	assertAppErrorCode(t, repo.UpdateConnectionStatus(ctx, "", "connected", "", nil, "2026-01-02T00:00:00Z"), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.UpdateConnectionStatus(ctx, "c1", "", "", nil, "2026-01-02T00:00:00Z"), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.UpdateConnectionStatus(ctx, "missing", "connected", "", nil, "2026-01-02T00:00:00Z"), apperr.CodeNotFound)

	if err := repo.UpdateConnectionStatus(ctx, "c1", "connected", "", ptr("2026-01-03T08:00:00+08:00"), "2026-01-03T08:00:00+08:00"); err != nil {
		t.Fatalf("update status: %v", err)
	}
	got, err := repo.GetConnection(ctx, "c1")
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "connected" || got.LastError != nil || got.LastVerifiedAt == nil || *got.LastVerifiedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("verified status mismatch: %+v", got)
	}
	if got.UpdatedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("updatedAt = %q", got.UpdatedAt)
	}

	if err := repo.UpdateConnectionStatus(ctx, "c1", "error", "rate limited", nil, "2026-01-04T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	got, _ = repo.GetConnection(ctx, "c1")
	if got.Status != "error" || got.LastError == nil || *got.LastError != "rate limited" || got.UpdatedAt != "2026-01-04T00:00:00Z" {
		t.Fatalf("error status mismatch: %+v", got)
	}
	if got.LastVerifiedAt == nil || *got.LastVerifiedAt != "2026-01-03T00:00:00Z" {
		t.Fatalf("nil lastVerifiedAt should preserve previous value: %+v", got)
	}

	if err := repo.UpdateConnectionStatus(ctx, "c1", "needs_reauth", "", nil, "2026-01-05T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	got, _ = repo.GetConnection(ctx, "c1")
	if got.LastError != nil {
		t.Fatalf("empty lastError should clear column: %+v", got)
	}

	if err := repo.DeleteConnection(ctx, "c1"); err != nil {
		t.Fatalf("delete connection: %v", err)
	}
	_, err = repo.GetConnection(ctx, "c1")
	assertAppErrorCode(t, err, apperr.CodeNotFound)
	assertAppErrorCode(t, repo.DeleteConnection(ctx, ""), apperr.CodeInvalidInput)

	audits, err := repo.ListAudit(ctx, "c1", 50)
	if err != nil {
		t.Fatal(err)
	}
	actions := map[string]int{}
	for _, event := range audits {
		actions[event.Action]++
	}
	if actions["connection.upserted"] == 0 || actions["connection.status_updated"] == 0 || actions["connection.deleted"] == 0 {
		t.Fatalf("expected connection lifecycle audits, got %+v", actions)
	}
	// Audit payload must be valid JSON.
	for _, event := range audits {
		if !json.Valid([]byte(event.PayloadJSON)) {
			t.Fatalf("invalid audit payload: %s", event.PayloadJSON)
		}
	}
}

func TestListConnectionsFiltersPaginationAndValidation(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	for _, c := range []Connection{
		{ID: "c1", Platform: "etsy", ShopExternalID: "s1", ShopName: "Alpha Art", Marketplace: "US", Status: "connected", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"},
		{ID: "c2", Platform: "etsy", ShopExternalID: "s2", ShopName: "Beta Prints", Marketplace: "UK", Status: "connected", CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"},
		{ID: "c3", Platform: "amazon", ShopExternalID: "s3", ShopName: "Gamma Goods", Marketplace: "US", Status: "needs_reauth", CreatedAt: "2026-01-03T00:00:00Z", UpdatedAt: "2026-01-03T00:00:00Z"},
	} {
		if _, err := repo.UpsertConnection(ctx, c); err != nil {
			t.Fatalf("seed %s: %v", c.ID, err)
		}
	}

	all, err := repo.ListConnections(ctx, ConnectionFilter{})
	if err != nil {
		t.Fatalf("list all: %v", err)
	}
	if len(all) != 3 || all[0].ID != "c3" || all[1].ID != "c2" || all[2].ID != "c1" {
		t.Fatalf("unexpected ordering: %+v", all)
	}
	byPlatform, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy"})
	if err != nil || len(byPlatform) != 2 {
		t.Fatalf("byPlatform = %+v err=%v", byPlatform, err)
	}
	byStatus, err := repo.ListConnections(ctx, ConnectionFilter{Status: "needs_reauth"})
	if err != nil || len(byStatus) != 1 || byStatus[0].ID != "c3" {
		t.Fatalf("byStatus = %+v err=%v", byStatus, err)
	}
	byQuery, err := repo.ListConnections(ctx, ConnectionFilter{Query: "alpha"})
	if err != nil || len(byQuery) != 1 || byQuery[0].ID != "c1" {
		t.Fatalf("byQuery = %+v err=%v", byQuery, err)
	}
	byShopID, err := repo.ListConnections(ctx, ConnectionFilter{Query: "S2"})
	if err != nil || len(byShopID) != 1 || byShopID[0].ID != "c2" {
		t.Fatalf("byShopID = %+v err=%v", byShopID, err)
	}
	combined, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy", Status: "connected", Query: "beta"})
	if err != nil || len(combined) != 1 || combined[0].ID != "c2" {
		t.Fatalf("combined = %+v err=%v", combined, err)
	}
	page, err := repo.ListConnections(ctx, ConnectionFilter{Limit: 1, Offset: 1})
	if err != nil || len(page) != 1 || page[0].ID != "c2" {
		t.Fatalf("page = %+v err=%v", page, err)
	}

	_, err = repo.ListConnections(ctx, ConnectionFilter{Limit: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListConnections(ctx, ConnectionFilter{Offset: -1})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}

func TestCountConnectionsFiltersAndPaginationIndependence(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	for _, c := range []Connection{
		{ID: "cc1", Platform: "etsy", ShopExternalID: "cs1", ShopName: "North Wind", Marketplace: "US", Status: "connected", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"},
		{ID: "cc2", Platform: "etsy", ShopExternalID: "cs2", ShopName: "South Bay", Marketplace: "UK", Status: "connected", CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"},
		{ID: "cc3", Platform: "etsy", ShopExternalID: "cs3", ShopName: "North Star", Marketplace: "US", Status: "needs_reauth", CreatedAt: "2026-01-03T00:00:00Z", UpdatedAt: "2026-01-03T00:00:00Z"},
		{ID: "cc4", Platform: "amazon", ShopExternalID: "cs4", ShopName: "Amazon North", Marketplace: "US", Status: "connected", CreatedAt: "2026-01-04T00:00:00Z", UpdatedAt: "2026-01-04T00:00:00Z"},
		{ID: "cc5", Platform: "amazon", ShopExternalID: "cs5", ShopName: "Amazon South", Marketplace: "DE", Status: "disconnected", CreatedAt: "2026-01-05T00:00:00Z", UpdatedAt: "2026-01-05T00:00:00Z"},
	} {
		if _, err := repo.UpsertConnection(ctx, c); err != nil {
			t.Fatalf("seed %s: %v", c.ID, err)
		}
	}

	countCases := []struct {
		name   string
		filter ConnectionFilter
		want   int
	}{
		{name: "all", filter: ConnectionFilter{}, want: 5},
		{name: "platform etsy", filter: ConnectionFilter{Platform: "etsy"}, want: 3},
		{name: "platform amazon", filter: ConnectionFilter{Platform: "amazon"}, want: 2},
		{name: "status connected", filter: ConnectionFilter{Status: "connected"}, want: 3},
		{name: "status needs_reauth", filter: ConnectionFilter{Status: "needs_reauth"}, want: 1},
		{name: "query north", filter: ConnectionFilter{Query: "north"}, want: 3},
		{name: "query south", filter: ConnectionFilter{Query: "SOUTH"}, want: 2},
		{name: "platform and query", filter: ConnectionFilter{Platform: "etsy", Query: "north"}, want: 2},
		{name: "status and query", filter: ConnectionFilter{Status: "connected", Query: "north"}, want: 2},
		{name: "platform status and query", filter: ConnectionFilter{Platform: "etsy", Status: "connected", Query: "south"}, want: 1},
		{name: "no match", filter: ConnectionFilter{Query: "missing"}, want: 0},
	}
	for _, tc := range countCases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := repo.CountConnections(ctx, tc.filter)
			if err != nil {
				t.Fatalf("CountConnections: %v", err)
			}
			if got != tc.want {
				t.Fatalf("CountConnections = %d, want %d", got, tc.want)
			}
		})
	}

	page, err := repo.ListConnections(ctx, ConnectionFilter{Limit: 2, Offset: 1})
	if err != nil {
		t.Fatalf("ListConnections page: %v", err)
	}
	if len(page) != 2 || page[0].ID != "cc4" || page[1].ID != "cc3" {
		t.Fatalf("page = %+v", page)
	}
	total, err := repo.CountConnections(ctx, ConnectionFilter{Limit: 2, Offset: 1})
	if err != nil {
		t.Fatalf("CountConnections with pagination: %v", err)
	}
	if total != 5 {
		t.Fatalf("CountConnections with pagination = %d, want 5", total)
	}
	filteredPage, err := repo.ListConnections(ctx, ConnectionFilter{Platform: "etsy", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatalf("ListConnections filtered page: %v", err)
	}
	if len(filteredPage) != 1 || filteredPage[0].ID != "cc2" {
		t.Fatalf("filtered page = %+v", filteredPage)
	}
	filteredTotal, err := repo.CountConnections(ctx, ConnectionFilter{Platform: "etsy", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatalf("CountConnections filtered: %v", err)
	}
	if filteredTotal != 3 {
		t.Fatalf("CountConnections filtered = %d, want 3", filteredTotal)
	}
}

func TestRecordAndListAuditEvents(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	assertAppErrorCode(t, repo.RecordAudit(ctx, AuditEvent{AggregateType: "connection", AggregateID: "x", Action: "update"}), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.RecordAudit(ctx, AuditEvent{ID: "a-bad", AggregateType: "connection", AggregateID: "x", Action: "update", PayloadJSON: "not-json"}), apperr.CodeInvalidInput)

	err := repo.RecordAudit(ctx, AuditEvent{
		ID:            "audit-1",
		AggregateType: "connection",
		AggregateID:   "target-1",
		Action:        "connection.saved",
		PayloadJSON:   `{"platform":"etsy"}`,
		CreatedAt:     "2026-01-01T08:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("record audit: %v", err)
	}
	if err := repo.RecordAudit(ctx, AuditEvent{
		ID:            "audit-2",
		AggregateType: "connection",
		AggregateID:   "target-1",
		Action:        "connection.verified",
		CreatedAt:     "2026-01-02T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	events, err := repo.ListAudit(ctx, "target-1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("audit events = %d, want 2", len(events))
	}
	if events[0].ID != "audit-2" || events[1].ID != "audit-1" {
		t.Fatalf("audit ordering = %+v", events)
	}
	if events[0].Workspace != "ops" || events[1].CreatedAt != "2026-01-01T00:00:00Z" || events[1].PayloadJSON != `{"platform":"etsy"}` {
		t.Fatalf("audit normalization mismatch: %+v", events)
	}
	limited, err := repo.ListAudit(ctx, "target-1", 1)
	if err != nil || len(limited) != 1 || limited[0].ID != "audit-2" {
		t.Fatalf("limited audit = %+v err=%v", limited, err)
	}
	_, err = repo.ListAudit(ctx, "", 10)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListAudit(ctx, "target-1", -1)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
}
