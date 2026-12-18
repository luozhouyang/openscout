package services

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

type opsRTRefreshManager struct {
	*opsRTTestManager
	forceCalls int
	forceFn    func(context.Context, store.Connection) (integration.ConnectionCredential, error)
}

func newOpsRTRefreshManager() *opsRTRefreshManager {
	return &opsRTRefreshManager{opsRTTestManager: newOpsRTTestManager()}
}

func (m *opsRTRefreshManager) ForceRefreshCredential(ctx context.Context, conn store.Connection) (integration.ConnectionCredential, error) {
	m.forceCalls++
	if m.forceFn != nil {
		return m.forceFn(ctx, conn)
	}
	return m.Credential(ctx, conn)
}

func TestOpsRuntimeReadWriteForceRefreshRetry(t *testing.T) {
	t.Run("read retries once with refreshed credential and restores status", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-rt-read", "etsy")
		repo := store.New(db)
		previous := "previous failure"
		if err := repo.UpdateConnectionStatus(context.Background(), "conn-rt-read", "needs_reauth", previous, nil, time.Now().UTC().Format(time.RFC3339)); err != nil {
			t.Fatal(err)
		}
		manager := newOpsRTRefreshManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsRead: true}}
		manager.adapters["etsy"] = adapter
		manager.creds["conn-rt-read"] = integration.ConnectionCredential{Platform: "etsy", ShopID: "shop-conn-rt-read", AccessToken: "old-token", APIKey: "key"}
		var seenTokens []string
		adapter.listListings = func(_ context.Context, cred integration.ConnectionCredential, _ integration.ListingQuery) (integration.ListingPage, error) {
			seenTokens = append(seenTokens, cred.AccessToken)
			if cred.AccessToken == "old-token" {
				return integration.ListingPage{}, apperr.New(apperr.CodeUnauthorized, "token expired", apperr.WithRetryable(false))
			}
			return integration.ListingPage{Items: []integration.Listing{{ExternalListingID: "L1", Title: "Mug"}}, NextCursor: "next"}, nil
		}
		manager.forceFn = func(_ context.Context, conn store.Connection) (integration.ConnectionCredential, error) {
			if conn.ID != "conn-rt-read" {
				t.Fatalf("force refresh connection = %q", conn.ID)
			}
			return integration.ConnectionCredential{Platform: "etsy", ShopID: "shop-conn-rt-read", AccessToken: "new-token", APIKey: "key"}, nil
		}
		runtime := newOpsRuntime(OpsChannelOptions{DB: db, Manager: manager, Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1})})
		svc := &OpsProductsService{rt: runtime}
		page, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-rt-read"})
		if err != nil {
			t.Fatalf("ListListings after forced refresh: %v", err)
		}
		if len(page.Items) != 1 || page.NextCursor != "next" {
			t.Fatalf("page = %+v", page)
		}
		if len(seenTokens) != 2 || seenTokens[0] != "old-token" || seenTokens[1] != "new-token" {
			t.Fatalf("seen tokens = %v", seenTokens)
		}
		if manager.forceCalls != 1 {
			t.Fatalf("force refresh calls = %d, want 1", manager.forceCalls)
		}
		conn := opsRTTestGetConnection(t, db, "conn-rt-read")
		if conn.Status != "connected" || conn.LastError != nil || conn.LastVerifiedAt == nil {
			t.Fatalf("connection after successful refresh retry = %+v", conn)
		}
	})

	t.Run("write retries once with refreshed credential", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-rt-write", "etsy")
		manager := newOpsRTRefreshManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsWrite: true}}
		manager.adapters["etsy"] = adapter
		manager.creds["conn-rt-write"] = integration.ConnectionCredential{Platform: "etsy", ShopID: "shop-conn-rt-write", AccessToken: "old-token", APIKey: "key"}
		var seenTokens []string
		adapter.updateListing = func(_ context.Context, cred integration.ConnectionCredential, id string, _ integration.ListingUpdate) error {
			seenTokens = append(seenTokens, cred.AccessToken)
			if cred.AccessToken == "old-token" {
				return gateway.UpstreamError{Code: "unauthorized", Message: "revoked"}
			}
			return nil
		}
		manager.forceFn = func(context.Context, store.Connection) (integration.ConnectionCredential, error) {
			return integration.ConnectionCredential{Platform: "etsy", ShopID: "shop-conn-rt-write", AccessToken: "new-token", APIKey: "key"}, nil
		}
		runtime := newOpsRuntime(OpsChannelOptions{DB: db, Manager: manager, Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1})})
		svc := &OpsProductsService{rt: runtime}
		result, err := svc.UpdateListing(OpsUpdateListingInput{ConnectionID: "conn-rt-write", ExternalListingID: "L1", Title: "New"})
		if err != nil {
			t.Fatalf("UpdateListing after forced refresh: %v", err)
		}
		if !result.Synced || len(seenTokens) != 2 || seenTokens[1] != "new-token" || manager.forceCalls != 1 {
			t.Fatalf("result=%+v tokens=%v forceCalls=%d", result, seenTokens, manager.forceCalls)
		}
	})
}

func TestOpsRuntimeUnauthorizedRefreshFailureAndRetryStill401(t *testing.T) {
	t.Run("refresh failure marks needs_reauth with sanitized error", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-rt-refresh-fail", "etsy")
		manager := newOpsRTRefreshManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsRead: true}}
		manager.adapters["etsy"] = adapter
		calls := 0
		adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
			calls++
			return integration.ListingPage{}, apperr.New(apperr.CodeUnauthorized, "token expired", apperr.WithRetryable(false))
		}
		manager.forceFn = func(context.Context, store.Connection) (integration.ConnectionCredential, error) {
			return integration.ConnectionCredential{}, apperr.New(apperr.CodeUnauthorized, "refresh rejected api_key=topsecret Bearer tok.value", apperr.WithRetryable(false))
		}
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-rt-refresh-fail"})
		opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
		if calls != 1 || manager.forceCalls != 1 {
			t.Fatalf("calls=%d forceCalls=%d", calls, manager.forceCalls)
		}
		conn := opsRTTestGetConnection(t, db, "conn-rt-refresh-fail")
		if conn.Status != "needs_reauth" || conn.LastError == nil {
			t.Fatalf("connection = %+v", conn)
		}
		if strings.Contains(*conn.LastError, "__PI_IPC_ERROR__") || strings.Contains(*conn.LastError, "topsecret") || strings.Contains(*conn.LastError, "tok.value") {
			t.Fatalf("lastError leaked raw/IPC error: %q", *conn.LastError)
		}
		if !strings.Contains(*conn.LastError, "refresh rejected") || !strings.Contains(*conn.LastError, "[redacted]") {
			t.Fatalf("lastError = %q", *conn.LastError)
		}
	})

	t.Run("retry still 401 marks needs_reauth with sanitized retry error", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-rt-retry-fail", "etsy")
		manager := newOpsRTRefreshManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsRead: true}}
		manager.adapters["etsy"] = adapter
		calls := 0
		adapter.listListings = func(_ context.Context, _ integration.ConnectionCredential, _ integration.ListingQuery) (integration.ListingPage, error) {
			calls++
			return integration.ListingPage{}, gateway.UpstreamError{Code: "401", Message: "still revoked api_key=hidden"}
		}
		manager.forceFn = func(context.Context, store.Connection) (integration.ConnectionCredential, error) {
			return integration.ConnectionCredential{Platform: "etsy", AccessToken: "new-token", APIKey: "key"}, nil
		}
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-rt-retry-fail"})
		opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
		if calls != 2 || manager.forceCalls != 1 {
			t.Fatalf("calls=%d forceCalls=%d", calls, manager.forceCalls)
		}
		conn := opsRTTestGetConnection(t, db, "conn-rt-retry-fail")
		if conn.Status != "needs_reauth" || conn.LastError == nil {
			t.Fatalf("connection = %+v", conn)
		}
		if *conn.LastError != "still revoked api_key=[redacted]" {
			t.Fatalf("lastError = %q", *conn.LastError)
		}
	})

	t.Run("non-oauth connection does not force refresh", func(t *testing.T) {
		db := opsRTTestOpenDB(t)
		opsRTTestInsertConnection(t, db, "conn-rt-apikey", "etsy")
		repo := store.New(db)
		conn, err := repo.GetConnection(context.Background(), "conn-rt-apikey")
		if err != nil {
			t.Fatal(err)
		}
		conn.AuthMethod = "api_key"
		if _, err := repo.UpsertConnection(context.Background(), *conn); err != nil {
			t.Fatal(err)
		}
		manager := newOpsRTRefreshManager()
		adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsRead: true}}
		manager.adapters["etsy"] = adapter
		calls := 0
		adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
			calls++
			return integration.ListingPage{}, apperr.New(apperr.CodeUnauthorized, "api key rejected", apperr.WithRetryable(false))
		}
		manager.forceFn = func(context.Context, store.Connection) (integration.ConnectionCredential, error) {
			t.Fatal("non-oauth connection must not force refresh")
			return integration.ConnectionCredential{}, nil
		}
		svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
			DB:       db,
			Manager:  manager,
			Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
		}})
		_, err = svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-rt-apikey"})
		opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
		if calls != 1 || manager.forceCalls != 0 {
			t.Fatalf("calls=%d forceCalls=%d", calls, manager.forceCalls)
		}
		updated := opsRTTestGetConnection(t, db, "conn-rt-apikey")
		if updated.Status != "needs_reauth" || updated.LastError == nil || *updated.LastError != "api key rejected" {
			t.Fatalf("connection = %+v", updated)
		}
	})
}

func TestOpsRuntimeLastErrorSanitizedAndCapabilityUsesConnection(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-rt-san", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{caps: integration.Capabilities{ProductsRead: true, ProductsWrite: true}}
	manager.adapters["etsy"] = adapter
	adapter.listListings = func(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
		return integration.ListingPage{}, apperr.New(apperr.CodeUnauthorized, "denied api_key=secret-value Bearer abc.def", apperr.WithRetryable(false))
	}
	svc := NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})
	_, err := svc.ListListings(OpsListingQueryInput{ConnectionID: "conn-rt-san"})
	opsRTTestErrorCode(t, err, apperr.CodeUnauthorized)
	conn := opsRTTestGetConnection(t, db, "conn-rt-san")
	if conn.LastError == nil || strings.Contains(*conn.LastError, "__PI_IPC_ERROR__") || strings.Contains(*conn.LastError, "secret-value") || strings.Contains(*conn.LastError, "abc.def") {
		t.Fatalf("lastError not sanitized: %v", conn.LastError)
	}
	if *conn.LastError != "denied api_key=[redacted] Bearer [redacted]" {
		t.Fatalf("lastError = %q", *conn.LastError)
	}

	// Capability checks come from conn.Capabilities, not adapter.Capabilities.
	opsRTTestSetConnectionCapabilities(t, db, "conn-rt-san", map[string]bool{"productsRead": true, "productsWrite": false})
	adapter.updateListing = func(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error {
		t.Fatal("write adapter should not be called when connection capability is false")
		return nil
	}
	_, err = svc.UpdateListing(OpsUpdateListingInput{ConnectionID: "conn-rt-san", ExternalListingID: "L1", Title: "X"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
}

type failingOpsStoreCredsAdapter struct {
	*opsStoreTestCredsAdapter
	verifyErr error
}

func (a *failingOpsStoreCredsAdapter) VerifyCredentials(ctx context.Context, methodID string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
	if a.verifyErr != nil {
		return integration.ConnectionCredential{}, integration.ShopIdentity{}, a.verifyErr
	}
	return a.opsStoreTestCredsAdapter.VerifyCredentials(ctx, methodID, values)
}

func TestOpsStoresUpdateConnectionCredentialsService(t *testing.T) {
	base := newOpsStoreTestCredsAdapter()
	adapter := &failingOpsStoreCredsAdapter{opsStoreTestCredsAdapter: base}
	env := newOpsStoreTestEnv(t, adapter, []string{"woo"}, nil)

	if _, err := env.service.UpdateConnectionCredentials(OpsUpdateConnectionCredentialsInput{}); err == nil {
		t.Fatal("expected empty id error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}

	step, err := env.service.StartConnect(OpsStartConnectInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://woo.test", "apiKey": "old-key"},
	})
	if err != nil {
		t.Fatalf("StartConnect: %v", err)
	}
	if step.Status != "completed" || step.Connection == nil {
		t.Fatalf("step = %+v", step)
	}
	connID := step.Connection.ID

	updated, err := env.service.UpdateConnectionCredentials(OpsUpdateConnectionCredentialsInput{
		ID:     connID,
		Values: map[string]string{"baseUrl": "https://new.woo.test", "apiKey": ""},
	})
	if err != nil {
		t.Fatalf("UpdateConnectionCredentials: %v", err)
	}
	if updated.ID != connID || updated.Status != "connected" || updated.LastError != nil || !updated.HasCredentials || updated.LastVerifiedAt == nil {
		t.Fatalf("updated connection = %+v", updated)
	}
	stored, err := env.repo.GetConnection(context.Background(), connID)
	if err != nil {
		t.Fatal(err)
	}
	cred, err := env.manager.Credential(context.Background(), *stored)
	if err != nil {
		t.Fatalf("Credential after update: %v", err)
	}
	if cred.BaseURL != "https://new.woo.test" || cred.APIKey != "old-key" {
		t.Fatalf("credential after blank-secret update = %+v", cred)
	}

	adapter.verifyErr = errors.New("rejected apiKey=new-secret")
	if _, err := env.service.UpdateConnectionCredentials(OpsUpdateConnectionCredentialsInput{
		ID:     connID,
		Values: map[string]string{"apiKey": "new-secret"},
	}); err == nil {
		t.Fatal("expected verification failure")
	} else {
		ae := opsRTTestErrorCode(t, err, apperr.CodeInternal)
		if strings.Contains(ae.Message, "new-secret") || !strings.Contains(ae.Message, "[redacted]") {
			t.Fatalf("error leaked secret: %q", ae.Message)
		}
	}
	storedAfterFailure, err := env.repo.GetConnection(context.Background(), connID)
	if err != nil {
		t.Fatal(err)
	}
	credAfterFailure, err := env.manager.Credential(context.Background(), *storedAfterFailure)
	if err != nil {
		t.Fatal(err)
	}
	if credAfterFailure.APIKey != "old-key" || credAfterFailure.BaseURL != "https://new.woo.test" {
		t.Fatalf("failed update changed stored credential: %+v", credAfterFailure)
	}
}
