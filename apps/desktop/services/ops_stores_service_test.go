package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

func openOpsServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func fixedOpsNow() time.Time {
	return time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
}

func wantOpsAppErrorCode(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected apperr code %s, got nil", code)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if ae.Code != code {
		t.Fatalf("error code = %s, want %s (%v)", ae.Code, code, err)
	}
	return ae
}

func opsJSONMap(t *testing.T, value any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func assertOpsNoSnakeCaseKeys(t *testing.T, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var generic any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatal(err)
	}
	var walk func(any)
	walk = func(node any) {
		switch typed := node.(type) {
		case map[string]any:
			for key, child := range typed {
				if strings.Contains(key, "_") {
					t.Fatalf("unexpected snake_case JSON key %q in %s", key, string(raw))
				}
				walk(child)
			}
		case []any:
			for _, child := range typed {
				walk(child)
			}
		}
	}
	walk(generic)
}

func assertOpsKeysPresent(t *testing.T, m map[string]any, keys ...string) {
	t.Helper()
	for _, key := range keys {
		if _, ok := m[key]; !ok {
			t.Fatalf("missing JSON key %q in %v", key, m)
		}
	}
}

type fakeOpsTokenStore struct {
	mu     sync.Mutex
	data   map[string]string
	getErr error
	setErr error
}

func newFakeOpsTokenStore() *fakeOpsTokenStore {
	return &fakeOpsTokenStore{data: map[string]string{}}
}

func (f *fakeOpsTokenStore) Get(_ context.Context, id string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.getErr != nil {
		return "", f.getErr
	}
	return f.data[id], nil
}

func (f *fakeOpsTokenStore) Has(_ context.Context, id string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.data[id]
	return ok, nil
}

func (f *fakeOpsTokenStore) Set(_ context.Context, id, value string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.setErr != nil {
		return f.setErr
	}
	f.data[id] = value
	return nil
}

func (f *fakeOpsTokenStore) Delete(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.data, id)
	return nil
}

func (f *fakeOpsTokenStore) value(id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.data[id]
}

type fakeOpsAdapter struct {
	mu                 sync.Mutex
	platform           string
	caps               integration.Capabilities
	listingPages       map[string]integration.ListingPage
	orderPages         map[string]integration.OrderPage
	listingsErr        error
	ordersErr          error
	updateErr          error
	pushErr            error
	listingCalls       int
	orderCalls         int
	updateCalls        []integration.ListingUpdate
	pushCalls          []integration.Shipment
	lastCred           integration.ConnectionCredential
	lastSince          time.Time
	lastFulfillmentRef integration.ExternalOrderRef
}

func newFakeOpsEtsyAdapter() *fakeOpsAdapter {
	return &fakeOpsAdapter{
		platform: "etsy",
		caps: integration.Capabilities{
			ProductsRead:     true,
			ProductsWrite:    true,
			OrdersRead:       true,
			FulfillmentWrite: true,
		},
	}
}

func (a *fakeOpsAdapter) Platform() string { return a.platform }

func (a *fakeOpsAdapter) Capabilities() integration.Capabilities { return a.caps }

func (a *fakeOpsAdapter) ListListings(_ context.Context, cred integration.ConnectionCredential, cursor string) (integration.ListingPage, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.listingCalls++
	a.lastCred = cred
	if a.listingsErr != nil {
		return integration.ListingPage{}, a.listingsErr
	}
	if page, ok := a.listingPages[cursor]; ok {
		return page, nil
	}
	return integration.ListingPage{Listings: []integration.Listing{}}, nil
}

func (a *fakeOpsAdapter) UpdateListing(_ context.Context, cred integration.ConnectionCredential, update integration.ListingUpdate) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lastCred = cred
	a.updateCalls = append(a.updateCalls, update)
	return a.updateErr
}

func (a *fakeOpsAdapter) ListOrders(_ context.Context, cred integration.ConnectionCredential, since time.Time, cursor string) (integration.OrderPage, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.orderCalls++
	a.lastCred = cred
	a.lastSince = since
	if a.ordersErr != nil {
		return integration.OrderPage{}, a.ordersErr
	}
	if page, ok := a.orderPages[cursor]; ok {
		return page, nil
	}
	return integration.OrderPage{Orders: []integration.Order{}}, nil
}

func (a *fakeOpsAdapter) PushFulfillment(_ context.Context, cred integration.ConnectionCredential, order integration.ExternalOrderRef, shipment integration.Shipment) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lastCred = cred
	a.lastFulfillmentRef = order
	a.pushCalls = append(a.pushCalls, shipment)
	return a.pushErr
}

func newOpsStoresTestService(db *sql.DB, adapter integration.ChannelAdapter, tokens *fakeOpsTokenStore) *OpsStoresService {
	reg := integration.NewRegistry(adapter)
	return NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   reg,
			EtsyAPIKey: "test-api-key",
			Now:        fixedOpsNow,
		},
	})
}

func TestOpsStoresServiceConnectionJSONShapeAndTokenNotLeaked(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	svc := newOpsStoresTestService(db, adapter, tokens)

	saved, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "Etsy",
		ShopExternalID: "12345",
		ShopName:       "Test Shop",
		Status:         "connected",
		Scopes:         []string{"listings_r", "transactions_r"},
		AccessToken:    "super-secret-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !saved.HasToken {
		t.Fatal("expected hasToken true")
	}
	if tokens.value("ops:"+saved.ID) != "super-secret-token" {
		t.Fatalf("token not stored under ops:<connectionID>: %#v", tokens.data)
	}
	if saved.Platform != "etsy" || saved.ShopExternalID != "12345" || saved.ShopName != "Test Shop" {
		t.Fatalf("unexpected connection: %+v", saved)
	}
	if !saved.Capabilities.ProductsRead || !saved.Capabilities.FulfillmentWrite || saved.Capabilities.AdsRead {
		t.Fatalf("unexpected capabilities: %+v", saved.Capabilities)
	}
	m := opsJSONMap(t, saved)
	assertOpsKeysPresent(t, m, "id", "platform", "shopExternalId", "shopName", "status", "scopes", "capabilities", "hasToken", "lastSyncedAt", "lastError", "createdAt", "updatedAt")
	assertOpsNoSnakeCaseKeys(t, saved)
	raw, _ := json.Marshal(saved)
	if strings.Contains(string(raw), "super-secret-token") || strings.Contains(string(raw), "tokenSecretRef") || strings.Contains(string(raw), "token_secret_ref") {
		t.Fatalf("token material leaked: %s", raw)
	}
	if _, ok := m["token"]; ok {
		t.Fatalf("connection JSON must not contain token key: %v", m)
	}

	listed, err := svc.ListConnections(OpsListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Connections) != 1 || !listed.Connections[0].HasToken {
		t.Fatalf("unexpected list: %+v", listed)
	}
	listMap := opsJSONMap(t, listed)
	assertOpsKeysPresent(t, listMap, "connections")
	assertOpsNoSnakeCaseKeys(t, listed)

	// Updating without a token preserves the existing stored token.
	updated, err := svc.SaveConnection(OpsSaveConnectionInput{
		ID:             saved.ID,
		Platform:       "etsy",
		ShopExternalID: "12345",
		ShopName:       "Renamed",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.HasToken || tokens.value("ops:"+saved.ID) != "super-secret-token" {
		t.Fatalf("token should be preserved on update: %+v", updated)
	}

	deleted, err := svc.DeleteConnection(OpsIDInput{ID: saved.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted {
		t.Fatal("expected deleted true")
	}
	if tokens.value("ops:"+saved.ID) != "" {
		t.Fatal("token secret should be deleted")
	}
	_, err = svc.DeleteConnection(OpsIDInput{ID: saved.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
}

func TestOpsStoresServiceSaveConnectionWithoutTokenStoreReturnsClearError(t *testing.T) {
	db := openOpsServiceTestDB(t)
	svc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: db})
	_, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-1",
		AccessToken:    "secret",
	})
	ae := wantOpsAppErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(strings.ToLower(ae.Message), "credential storage") {
		t.Fatalf("unexpected message: %s", ae.Message)
	}
}

func TestOpsStoresServiceSyncConnectionSyncsProductsOrdersCursorsAndAudit(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	adapter.listingPages = map[string]integration.ListingPage{
		"": {
			Listings: []integration.Listing{
				{ExternalID: "lst-1", Title: "Mug One", Status: "active", PriceMinor: 1999, Currency: "USD", ShopID: "shop-7"},
				{ExternalID: "lst-2", Title: "Mug Two", Status: "active", PriceMinor: 2499, Currency: "USD", ShopID: "shop-7"},
			},
		},
	}
	adapter.orderPages = map[string]integration.OrderPage{
		"": {
			Orders: []integration.Order{
				{
					ExternalID:    "rec-1",
					Status:        "paid",
					Currency:      "USD",
					SubtotalMinor: 1999,
					ShippingMinor: 500,
					TaxMinor:      100,
					TotalMinor:    2599,
					BuyerName:     "Alice",
					ShippingAddress: integration.ShippingAddress{
						Name: "Alice", Line1: "1 Main St", City: "Austin", PostalCode: "78701", Country: "US",
					},
					PlacedAt: "2026-12-17T09:00:00Z",
					Items: []integration.OrderItem{
						{ExternalLineID: "line-1", Title: "Mug One", SKU: "MUG-1", Quantity: 1, UnitPriceMinor: 1999},
					},
				},
			},
		},
	}
	svc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-7",
		ShopName:       "Seven",
		AccessToken:    "sync-token",
	})
	if err != nil {
		t.Fatal(err)
	}

	result, err := svc.SyncConnection(OpsIDInput{ID: conn.ID})
	if err != nil {
		t.Fatal(err)
	}
	if result.ConnectionID != conn.ID || result.ProductsSynced != 2 || result.OrdersSynced != 1 {
		t.Fatalf("unexpected sync result: %+v", result)
	}
	if result.LastSyncedAt != fixedOpsNow().Format(time.RFC3339) {
		t.Fatalf("unexpected syncedAt: %s", result.LastSyncedAt)
	}
	assertOpsNoSnakeCaseKeys(t, result)
	if adapter.lastCred.AccessToken != "sync-token" || adapter.lastCred.ShopID != "shop-7" || adapter.lastCred.APIKey != "test-api-key" {
		t.Fatalf("unexpected adapter credential: %+v", adapter.lastCred)
	}

	// Establish a local selection mapping before resync; sync must preserve it.
	if _, err := db.Exec("UPDATE ops_products SET selection_product_id = 'sel-local' WHERE external_listing_id = 'lst-1'"); err != nil {
		t.Fatal(err)
	}
	// Syncing again is idempotent and keeps one product/order row per external id.
	if _, err := svc.SyncConnection(OpsIDInput{ID: conn.ID}); err != nil {
		t.Fatal(err)
	}
	var preservedSelection sql.NullString
	if err := db.QueryRow("SELECT selection_product_id FROM ops_products WHERE external_listing_id = 'lst-1'").Scan(&preservedSelection); err != nil {
		t.Fatal(err)
	}
	if !preservedSelection.Valid || preservedSelection.String != "sel-local" {
		t.Fatalf("selection mapping lost after resync: %+v", preservedSelection)
	}
	repo := store.New(db)
	storedConn, err := repo.GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if storedConn.Status != "connected" || storedConn.LastError != nil || storedConn.LastSyncedAt == nil || *storedConn.LastSyncedAt != fixedOpsNow().Format(time.RFC3339) {
		t.Fatalf("unexpected connection state: %+v", storedConn)
	}
	var productCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM ops_products WHERE connection_id = ?", conn.ID).Scan(&productCount); err != nil {
		t.Fatal(err)
	}
	if productCount != 2 {
		t.Fatalf("product count = %d, want 2", productCount)
	}
	var orderCount, itemCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM orders WHERE connection_id = ?", conn.ID).Scan(&orderCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM order_items").Scan(&itemCount); err != nil {
		t.Fatal(err)
	}
	if orderCount != 1 || itemCount != 1 {
		t.Fatalf("order count = %d, item count = %d", orderCount, itemCount)
	}
	productsCursor, err := repo.GetCursor(context.Background(), conn.ID, "products")
	if err != nil {
		t.Fatal(err)
	}
	if productsCursor.LastSuccessAt == nil || *productsCursor.LastSuccessAt != fixedOpsNow().Format(time.RFC3339) || productsCursor.LastError != nil {
		t.Fatalf("unexpected products cursor: %+v", productsCursor)
	}
	ordersCursor, err := repo.GetCursor(context.Background(), conn.ID, "orders")
	if err != nil {
		t.Fatal(err)
	}
	if ordersCursor.Watermark == nil || *ordersCursor.Watermark != fixedOpsNow().Format(time.RFC3339) || ordersCursor.LastSuccessAt == nil {
		t.Fatalf("unexpected orders cursor: %+v", ordersCursor)
	}
	if adapter.lastSince.IsZero() {
		t.Fatal("second order sync should use cursor watermark as since")
	}
	audits, err := repo.ListAudit(context.Background(), conn.ID, 50)
	if err != nil {
		t.Fatal(err)
	}
	syncedAudits := 0
	for _, event := range audits {
		if event.Action == "connection.synced" {
			syncedAudits++
			if strings.Contains(event.PayloadJSON, "sync-token") {
				t.Fatalf("audit leaked token: %s", event.PayloadJSON)
			}
		}
	}
	if syncedAudits != 2 {
		t.Fatalf("expected 2 connection.synced audits, got %d", syncedAudits)
	}
}

type mutableOpsClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *mutableOpsClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *mutableOpsClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func TestOpsStoresServiceSaveConnectionUpdatesUpdatedAtAndAuditTime(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	clock := &mutableOpsClock{now: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	svc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        clock.Now,
		},
	})
	created, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-clock", ShopName: "Before", AccessToken: "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	createdAt := "2026-12-18T10:00:00Z"
	if created.CreatedAt != createdAt || created.UpdatedAt != createdAt {
		t.Fatalf("created timestamps = %+v", created)
	}
	clock.Advance(2 * time.Hour)
	updated, err := svc.SaveConnection(OpsSaveConnectionInput{
		ID: created.ID, Platform: "etsy", ShopExternalID: "shop-clock", ShopName: "After",
	})
	if err != nil {
		t.Fatal(err)
	}
	updatedAt := "2026-12-18T12:00:00Z"
	if updated.CreatedAt != createdAt {
		t.Fatalf("createdAt changed on update: %q", updated.CreatedAt)
	}
	if updated.UpdatedAt != updatedAt {
		t.Fatalf("updatedAt = %q, want %q", updated.UpdatedAt, updatedAt)
	}
	audits, err := store.New(db).ListAudit(context.Background(), created.ID, 10)
	if err != nil {
		t.Fatal(err)
	}
	savedAudits := 0
	foundLatestTime := false
	for _, event := range audits {
		if event.Action != "connection.saved" {
			continue
		}
		savedAudits++
		if event.CreatedAt == updatedAt {
			foundLatestTime = true
		}
	}
	if savedAudits != 2 || !foundLatestTime {
		t.Fatalf("audit timestamps mismatch: count=%d foundLatest=%v audits=%+v", savedAudits, foundLatestTime, audits)
	}
}

func TestOpsStoresServiceSaveConnectionAuditFailureNotSwallowed(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	svc := newOpsStoresTestService(db, adapter, tokens)
	if _, err := db.Exec(`CREATE TRIGGER fail_connection_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'connection.saved' BEGIN SELECT RAISE(ABORT, 'audit boom'); END;`); err != nil {
		t.Fatal(err)
	}
	_, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-audit-fail", AccessToken: "token",
	})
	if err == nil {
		t.Fatal("expected SaveConnection audit error")
	}
	if !strings.Contains(err.Error(), "audit boom") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestOpsStoresServiceSyncFailurePreservesLastSyncedAt(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	clock := &mutableOpsClock{now: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	svc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        clock.Now,
		},
	})
	conn, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-sync-fail", AccessToken: "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SyncConnection(OpsIDInput{ID: conn.ID}); err != nil {
		t.Fatal(err)
	}
	firstSynced := "2026-12-18T10:00:00Z"
	stored, err := store.New(db).GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.LastSyncedAt == nil || *stored.LastSyncedAt != firstSynced {
		t.Fatalf("initial last_synced_at = %+v", stored.LastSyncedAt)
	}
	clock.Advance(time.Hour)
	adapter.ordersErr = errors.New("upstream orders down")
	_, err = svc.SyncConnection(OpsIDInput{ID: conn.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeInternal)
	stored, err = store.New(db).GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Status != "error" || stored.LastError == nil || !strings.Contains(*stored.LastError, "upstream orders down") {
		t.Fatalf("failure not recorded: %+v", stored)
	}
	if stored.LastSyncedAt == nil || *stored.LastSyncedAt != firstSynced {
		t.Fatalf("sync failure overwrote last_synced_at: %+v", stored.LastSyncedAt)
	}
	if stored.UpdatedAt != "2026-12-18T11:00:00Z" {
		t.Fatalf("updated_at = %q, want failure time", stored.UpdatedAt)
	}
}

func TestOpsStoresServiceSyncConnectionErrorsRecordedOnConnection(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	svc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := svc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-err",
		ShopName:       "Err",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.SyncConnection(OpsIDInput{ID: conn.ID})
	ae := wantOpsAppErrorCode(t, err, apperr.CodeUnauthorized)
	if !strings.Contains(ae.Message, "access token") {
		t.Fatalf("unexpected message: %s", ae.Message)
	}
	stored, err := store.New(db).GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Status != "error" || stored.LastError == nil || !strings.Contains(*stored.LastError, "access token") {
		t.Fatalf("failure not recorded on connection: %+v", stored)
	}

	// Capability unavailable.
	noCaps := newFakeOpsEtsyAdapter()
	noCaps.caps = integration.Capabilities{}
	noCapsSvc := newOpsStoresTestService(db, noCaps, tokens)
	conn2, err := noCapsSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-nocaps",
		AccessToken:    "token-2",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = noCapsSvc.SyncConnection(OpsIDInput{ID: conn2.ID})
	wantOpsAppErrorCode(t, err, integration.CodeCapabilityUnavailable)

	// Unsupported platform has no registered adapter.
	unknownSvc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   integration.NewRegistry(),
			Now:        fixedOpsNow,
		},
	})
	conn3, err := unknownSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "unknown",
		ShopExternalID: "shop-unknown",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = unknownSvc.SyncConnection(OpsIDInput{ID: conn3.ID})
	if err == nil {
		t.Fatal("expected unsupported platform error")
	}
	if _, isNotFound := err.(*apperr.Error); !isNotFound {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}

	// Default Etsy adapter with missing API key returns a clear error without network access.
	t.Setenv("ETSY_API_KEY", "")
	defaultSvc := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{
		DB: db,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Now:        fixedOpsNow,
		},
	})
	conn4, err := defaultSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-no-key",
		AccessToken:    "token-4",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = defaultSvc.SyncConnection(OpsIDInput{ID: conn4.ID})
	ae = wantOpsAppErrorCode(t, err, apperr.CodeUnauthorized)
	if !strings.Contains(strings.ToLower(ae.Message), "api key") {
		t.Fatalf("unexpected etsy api key error: %s", ae.Message)
	}

	// Invalid input errors.
	_, err = svc.SyncConnection(OpsIDInput{})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SyncConnection(OpsIDInput{ID: "missing"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = svc.SaveConnection(OpsSaveConnectionInput{Platform: "", ShopExternalID: "x"})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveConnection(OpsSaveConnectionInput{Platform: "etsy", ShopExternalID: ""})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
}
