package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

type opsRTTestAdapter struct {
	platform string
	caps     integration.Capabilities

	listListings    func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error)
	getListing      func(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error)
	updateListing   func(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error
	createListing   func(context.Context, integration.ConnectionCredential, integration.ListingCreate) (integration.Listing, error)
	listOrders      func(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error)
	getOrder        func(context.Context, integration.ConnectionCredential, string) (integration.OrderDetail, error)
	pushFulfillment func(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error
	getAdMetrics    func(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error)
}

func (a *opsRTTestAdapter) Platform() string {
	if a.platform != "" {
		return a.platform
	}
	return "etsy"
}

func (a *opsRTTestAdapter) DisplayName() string { return "Test Platform" }

func (a *opsRTTestAdapter) Capabilities() integration.Capabilities { return a.caps }

func (a *opsRTTestAdapter) AuthMethods() []integration.AuthMethodDescriptor { return nil }

func (a *opsRTTestAdapter) Readiness(integration.AuthConfig) (bool, string) { return true, "" }

func (a *opsRTTestAdapter) ListListings(ctx context.Context, cred integration.ConnectionCredential, q integration.ListingQuery) (integration.ListingPage, error) {
	if a.listListings == nil {
		return integration.ListingPage{}, errors.New("unexpected ListListings call")
	}
	return a.listListings(ctx, cred, q)
}

func (a *opsRTTestAdapter) GetListing(ctx context.Context, cred integration.ConnectionCredential, id string) (integration.ListingDetail, error) {
	if a.getListing == nil {
		return integration.ListingDetail{}, errors.New("unexpected GetListing call")
	}
	return a.getListing(ctx, cred, id)
}

func (a *opsRTTestAdapter) UpdateListing(ctx context.Context, cred integration.ConnectionCredential, id string, update integration.ListingUpdate) error {
	if a.updateListing == nil {
		return errors.New("unexpected UpdateListing call")
	}
	return a.updateListing(ctx, cred, id, update)
}

func (a *opsRTTestAdapter) CreateListing(ctx context.Context, cred integration.ConnectionCredential, input integration.ListingCreate) (integration.Listing, error) {
	if a.createListing == nil {
		return integration.Listing{}, errors.New("unexpected CreateListing call")
	}
	return a.createListing(ctx, cred, input)
}

func (a *opsRTTestAdapter) ListOrders(ctx context.Context, cred integration.ConnectionCredential, q integration.OrderQuery) (integration.OrderPage, error) {
	if a.listOrders == nil {
		return integration.OrderPage{}, errors.New("unexpected ListOrders call")
	}
	return a.listOrders(ctx, cred, q)
}

func (a *opsRTTestAdapter) GetOrder(ctx context.Context, cred integration.ConnectionCredential, id string) (integration.OrderDetail, error) {
	if a.getOrder == nil {
		return integration.OrderDetail{}, errors.New("unexpected GetOrder call")
	}
	return a.getOrder(ctx, cred, id)
}

func (a *opsRTTestAdapter) PushFulfillment(ctx context.Context, cred integration.ConnectionCredential, orderID string, input integration.FulfillmentInput) error {
	if a.pushFulfillment == nil {
		return errors.New("unexpected PushFulfillment call")
	}
	return a.pushFulfillment(ctx, cred, orderID, input)
}

func (a *opsRTTestAdapter) GetAdMetrics(ctx context.Context, cred integration.ConnectionCredential, q integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
	if a.getAdMetrics == nil {
		return integration.AdMetricsResult{}, errors.New("unexpected GetAdMetrics call")
	}
	return a.getAdMetrics(ctx, cred, q)
}

type opsRTTestManager struct {
	adapters  map[string]integration.ChannelAdapter
	creds     map[string]integration.ConnectionCredential
	credErr   error
	credCalls int
}

func newOpsRTTestManager() *opsRTTestManager {
	return &opsRTTestManager{
		adapters: make(map[string]integration.ChannelAdapter),
		creds:    make(map[string]integration.ConnectionCredential),
	}
}

func (m *opsRTTestManager) Adapter(platform string) (integration.ChannelAdapter, bool) {
	adapter, ok := m.adapters[platform]
	return adapter, ok
}

func (m *opsRTTestManager) Credential(_ context.Context, conn store.Connection) (integration.ConnectionCredential, error) {
	m.credCalls++
	if m.credErr != nil {
		return integration.ConnectionCredential{}, m.credErr
	}
	if cred, ok := m.creds[conn.ID]; ok {
		return cred, nil
	}
	return integration.ConnectionCredential{
		Platform:    conn.Platform,
		ShopID:      conn.ShopExternalID,
		ShopName:    conn.ShopName,
		AccessToken: "test-token",
		APIKey:      "test-key",
	}, nil
}

func opsRTTestOpenDB(t *testing.T) *sql.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ops-test.db")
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

func opsRTTestInsertConnection(t *testing.T, db *sql.DB, id, platform string) *store.Connection {
	t.Helper()
	repo := store.New(db)
	conn, err := repo.UpsertConnection(context.Background(), store.Connection{
		ID:             id,
		Platform:       platform,
		AuthMethod:     "oauth2",
		ShopExternalID: "shop-" + id,
		ShopName:       "Shop " + id,
		Marketplace:    "",
		Currency:       "USD",
		Status:         "connected",
		Capabilities: map[string]bool{
			"productsRead":     true,
			"productsWrite":    true,
			"ordersRead":       true,
			"ordersDetail":     true,
			"fulfillmentWrite": true,
			"adsRead":          true,
		},
	})
	if err != nil {
		t.Fatalf("insert connection: %v", err)
	}
	return conn
}

func opsRTTestSetConnectionCapabilities(t *testing.T, db *sql.DB, id string, capabilities map[string]bool) {
	t.Helper()
	repo := store.New(db)
	conn, err := repo.GetConnection(context.Background(), id)
	if err != nil {
		t.Fatalf("get connection for capabilities: %v", err)
	}
	conn.Capabilities = capabilities
	if _, err := repo.UpsertConnection(context.Background(), *conn); err != nil {
		t.Fatalf("update connection capabilities: %v", err)
	}
}

func opsRTTestGetConnection(t *testing.T, db *sql.DB, id string) *store.Connection {
	t.Helper()
	conn, err := store.New(db).GetConnection(context.Background(), id)
	if err != nil {
		t.Fatalf("get connection: %v", err)
	}
	return conn
}

func opsRTTestAssertNoMirrorTables(t *testing.T, db *sql.DB) {
	t.Helper()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
		'ops_products', 'orders', 'order_items', 'shipping_quote_requests',
		'shipping_quotes', 'shipments', 'ops_ad_metrics_daily', 'ops_sync_cursors'
	)`)
	if err != nil {
		t.Fatalf("query sqlite_master: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan table name: %v", err)
		}
		t.Fatalf("legacy mirror table %q still exists after migration", name)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("sqlite_master rows: %v", err)
	}
}

func opsRTTestErrorCode(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %q, got nil", want)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae == nil {
		t.Fatalf("expected apperr code %q, got %T: %v", want, err, err)
	}
	if ae.Code != want {
		t.Fatalf("error code = %q, want %q (message: %s)", ae.Code, want, ae.Message)
	}
	return ae
}

func opsRTTestMarshal(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return string(data)
}

func TestOpsRuntimeUnauthorizedMarksNeedsReauth(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-1", "etsy")
	now := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)

	t.Run("apperr unauthorized", func(t *testing.T) {
		manager := newOpsRTTestManager()
		adapter := &opsRTTestAdapter{
			caps: integration.Capabilities{ProductsRead: true},
		}
		manager.adapters["etsy"] = adapter
		adapter.getListing = func(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error) {
			return integration.ListingDetail{}, apperr.New(apperr.CodeUnauthorized, "token expired")
		}
		runtime := newOpsRuntime(OpsChannelOptions{DB: db, Manager: manager, Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1})})
		runtime.now = func() time.Time { return now }
		svc := &OpsProductsService{rt: runtime}
		_, err := svc.GetListing(OpsGetListingInput{ConnectionID: "conn-1", ExternalListingID: "L1"})
		opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
		conn := opsRTTestGetConnection(t, db, "conn-1")
		if conn.Status != "needs_reauth" {
			t.Fatalf("connection status = %q, want needs_reauth", conn.Status)
		}
		if conn.LastError == nil || !strings.Contains(*conn.LastError, "token expired") {
			t.Fatalf("lastError = %v, want token expired", conn.LastError)
		}
	})

	t.Run("upstream unauthorized", func(t *testing.T) {
		opsRTTestInsertConnection(t, db, "conn-2", "etsy")
		manager := newOpsRTTestManager()
		adapter := &opsRTTestAdapter{
			caps: integration.Capabilities{ProductsRead: true},
		}
		manager.adapters["etsy"] = adapter
		adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
			return integration.ListingPage{}, gateway.UpstreamError{Code: "unauthorized", Message: "revoked"}
		}
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-2"})
		opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
		conn := opsRTTestGetConnection(t, db, "conn-2")
		if conn.Status != "needs_reauth" {
			t.Fatalf("connection status = %q, want needs_reauth", conn.Status)
		}
	})
}

func TestOpsRuntimeErrorWrapping(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-wrap", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{ProductsRead: true},
	}
	manager.adapters["etsy"] = adapter
	adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
		return integration.ListingPage{}, errors.New("boom")
	}
	svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-wrap"})
	ae := opsRTTestErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(ae.Message, "boom") {
		t.Fatalf("message = %q, want boom", ae.Message)
	}

	_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: ""})
	opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)

	_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: "missing"})
	opsRTTestErrorCode(t, err, apperr.CodeNotFound)

	adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
		return integration.ListingPage{}, apperr.New(apperr.CodeInvalidInput, "bad filter")
	}
	_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-wrap"})
	ae = opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	if ae.Message != "bad filter" {
		t.Fatalf("message = %q, want bad filter", ae.Message)
	}

	manager.credErr = errors.New("credential store failed")
	adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
		return integration.ListingPage{}, nil
	}
	_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-wrap"})
	opsRTTestErrorCode(t, err, apperr.CodeInternal)

	opsRTTestInsertConnection(t, db, "conn-unknown", "amazon")
	_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-unknown"})
	opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
}
