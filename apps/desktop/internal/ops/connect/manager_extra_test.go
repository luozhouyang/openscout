package connect

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

type scopedFakeOAuthAdapter struct {
	*fakeOAuthAdapter
}

func (a *scopedFakeOAuthAdapter) EffectiveCapabilities(scope string) integration.Capabilities {
	granted := map[string]bool{}
	for _, field := range strings.FieldsFunc(strings.TrimSpace(scope), func(r rune) bool {
		return r == ' ' || r == ',' || r == '\t' || r == '\n' || r == '\r'
	}) {
		granted[strings.ToLower(strings.TrimSpace(field))] = true
	}
	return integration.Capabilities{
		ProductsRead:     granted["listings_r"],
		ProductsWrite:    granted["listings_w"],
		OrdersRead:       granted["transactions_r"],
		OrdersDetail:     granted["transactions_r"],
		FulfillmentWrite: granted["transactions_w"],
		AdsRead:          false,
	}
}

func TestForceRefreshCredentialIgnoresExpiryAndSingleFlights(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	conn := *session.Connection
	originalRef := *conn.TokenSecretRef

	// The token is not near expiry, but ForceRefreshCredential must refresh anyway.
	adapter.refreshFn = func(context.Context, string, string) (integration.OAuthToken, error) {
		return integration.OAuthToken{AccessToken: "forced-access", RefreshToken: "forced-refresh", ExpiresIn: 7200, Scope: "shops_r listings_r"}, nil
	}
	cred, err := env.manager.ForceRefreshCredential(ctx, conn)
	if err != nil {
		t.Fatalf("ForceRefreshCredential: %v", err)
	}
	if adapter.refreshCalls.Load() != 1 || cred.AccessToken != "forced-access" || cred.RefreshToken != "forced-refresh" {
		t.Fatalf("refresh calls=%d cred=%+v", adapter.refreshCalls.Load(), cred)
	}
	var bundle credentialBundle
	if err := json.Unmarshal([]byte(env.secrets.raw(originalRef)), &bundle); err != nil {
		t.Fatal(err)
	}
	if bundle.AccessToken != "forced-access" || bundle.RefreshToken != "forced-refresh" || bundle.ExpiresAt != env.clock.Now().Add(7200*time.Second).Unix() {
		t.Fatalf("refreshed bundle = %+v", bundle)
	}
	if env.secrets.count() != 1 || *conn.TokenSecretRef != originalRef {
		t.Fatalf("secret lifecycle changed: count=%d ref=%v", env.secrets.count(), conn.TokenSecretRef)
	}

	// Concurrent forced refreshes are single-flighted.
	started := make(chan struct{})
	release := make(chan struct{})
	adapter.refreshFn = func(context.Context, string, string) (integration.OAuthToken, error) {
		close(started)
		<-release
		return integration.OAuthToken{AccessToken: "single-flight-access", RefreshToken: "single-flight-refresh", ExpiresIn: 3600, Scope: "shops_r listings_r"}, nil
	}
	beforeCalls := adapter.refreshCalls.Load()
	var wg sync.WaitGroup
	results := make([]integration.ConnectionCredential, 4)
	errs := make([]error, 4)
	for i := 0; i < len(results); i++ {
		i := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i], errs[i] = env.manager.ForceRefreshCredential(context.Background(), *session.Connection)
		}()
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("forced refresh did not start")
	}
	time.Sleep(30 * time.Millisecond)
	close(release)
	wg.Wait()
	if adapter.refreshCalls.Load()-beforeCalls != 1 {
		t.Fatalf("concurrent forced refreshes = %d, want 1", adapter.refreshCalls.Load()-beforeCalls)
	}
	for i := range results {
		if errs[i] != nil || results[i].AccessToken != "single-flight-access" {
			t.Fatalf("result[%d] cred=%+v err=%v", i, results[i], errs[i])
		}
	}
}

func TestForceRefreshCredentialRequiresRefreshToken(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	ref := "ops:no-refresh"
	encoded, err := marshalBundle(credentialBundle{Kind: "oauth", AccessToken: "only-access", ExpiresAt: env.clock.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.secrets.Set(ctx, ref, encoded); err != nil {
		t.Fatal(err)
	}
	conn := store.Connection{ID: "conn-no-refresh", Platform: "etsy", AuthMethod: "oauth2", ShopExternalID: "shop-1"}
	conn.TokenSecretRef = &ref
	_, err = env.manager.ForceRefreshCredential(ctx, conn)
	testConnectAppCode(t, err, apperr.CodeUnauthorized)
	if adapter.refreshCalls.Load() != 0 {
		t.Fatalf("missing refresh token must not call refresh, calls=%d", adapter.refreshCalls.Load())
	}
}

func TestConnectOAuthDuplicateConnectionConflictHasNoOrphanSecret(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	first := completeTestOAuthSingleShop(t, env)
	original := *first.Connection
	originalRef := *original.TokenSecretRef
	originalSecret := env.secrets.raw(originalRef)

	second, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatalf("start duplicate flow: %v", err)
	}
	state, _ := testConnectState(t, second.AuthorizeURL)
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code == http.StatusOK {
		t.Fatalf("duplicate oauth callback should fail")
	}
	session, err := env.manager.Session(ctx, second.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != flowStatusFailed || session.StepType != stepTypeFailed || session.ErrorCode != "conflict" || session.Connection != nil {
		t.Fatalf("unexpected duplicate session: %+v", session)
	}
	if !strings.Contains(strings.ToLower(session.ErrorMessage), "already exists") {
		t.Fatalf("conflict message = %q", session.ErrorMessage)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("duplicate oauth flow left connections=%d secrets=%d", len(listTestConnections(t, env.repo)), env.secrets.count())
	}
	if env.secrets.raw(originalRef) != originalSecret {
		t.Fatalf("duplicate oauth flow overwrote existing secret")
	}
	cred, err := env.manager.Credential(ctx, original)
	if err != nil {
		t.Fatalf("original credential after conflict: %v", err)
	}
	if cred.AccessToken != "access-token-1" {
		t.Fatalf("original credential changed: %+v", cred)
	}
}

type flakySecretStore struct {
	mu          sync.Mutex
	data        map[string]string
	failNextSet bool
}

func newFlakySecretStore() *flakySecretStore {
	return &flakySecretStore{data: map[string]string{}}
}

func (s *flakySecretStore) Get(_ context.Context, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data[id], nil
}

func (s *flakySecretStore) Set(_ context.Context, id, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failNextSet {
		s.failNextSet = false
		return errors.New("transient secret write failure")
	}
	s.data[id] = value
	return nil
}

func (s *flakySecretStore) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data, id)
	return nil
}

func (s *flakySecretStore) raw(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data[id]
}

func TestConnectReauthorizeRestoresOldSecretOnWriteFailure(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	secrets := newFlakySecretStore()
	env := newTestConnectEnvCustom(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"}, func(cfg *Config) {
		cfg.Secrets = secrets
	})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	original := *session.Connection
	ref := *original.TokenSecretRef
	oldSecret := secrets.raw(ref)

	adapter.token = integration.OAuthToken{AccessToken: "new-access", RefreshToken: "new-refresh", ExpiresIn: 3600, Scope: "shops_r listings_r"}
	reauth, err := env.manager.Reauthorize(ctx, original.ID)
	if err != nil {
		t.Fatalf("reauth: %v", err)
	}
	state, _ := testConnectState(t, reauth.AuthorizeURL)
	secrets.mu.Lock()
	secrets.failNextSet = true
	secrets.mu.Unlock()
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code == http.StatusOK {
		t.Fatalf("reauth callback should fail when secret write fails")
	}
	failedSession, err := env.manager.Session(ctx, reauth.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if failedSession.Status != flowStatusFailed || failedSession.ErrorCode != "secret_store_failed" {
		t.Fatalf("unexpected reauth failure: %+v", failedSession)
	}
	if secrets.raw(ref) != oldSecret {
		t.Fatalf("old secret was not restored after write failure")
	}
	conn, err := env.repo.GetConnection(ctx, original.ID)
	if err != nil {
		t.Fatal(err)
	}
	if conn.TokenSecretRef == nil || *conn.TokenSecretRef != ref {
		t.Fatalf("secret ref changed: %v", conn.TokenSecretRef)
	}
	cred, err := env.manager.Credential(ctx, *conn)
	if err != nil {
		t.Fatalf("credential after failed reauth: %v", err)
	}
	if cred.AccessToken != "access-token-1" {
		t.Fatalf("old credential not usable after failed reauth: %+v", cred)
	}
}

func TestConnectSessionCleanupAndClose(t *testing.T) {
	t.Run("expired awaiting_option session is cleaned with token cleared", func(t *testing.T) {
		adapter := newFakeOAuthAdapter()
		adapter.shops = []integration.ShopIdentity{
			{ShopExternalID: "shop-1", ShopName: "One", Marketplace: "etsy", Currency: "USD"},
			{ShopExternalID: "shop-2", ShopName: "Two", Marketplace: "etsy", Currency: "USD"},
		}
		env := newTestConnectEnvCustom(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"}, func(cfg *Config) {
			cfg.FlowTTL = 120 * time.Millisecond
			cfg.Now = nil
		})
		ctx := context.Background()
		started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
		if err != nil {
			t.Fatal(err)
		}
		state, _ := testConnectState(t, started.AuthorizeURL)
		rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
		if rec.Code != http.StatusOK {
			t.Fatalf("callback status=%d", rec.Code)
		}
		env.manager.mu.Lock()
		sess := env.manager.sessions[started.FlowID]
		if sess == nil || sess.status != flowStatusAwaitingOption || sess.token.AccessToken == "" {
			env.manager.mu.Unlock()
			t.Fatalf("expected awaiting_option session with token, got %+v", sess)
		}
		env.manager.mu.Unlock()
		time.Sleep(450 * time.Millisecond)
		env.manager.mu.Lock()
		defer env.manager.mu.Unlock()
		if len(env.manager.sessions) != 0 || len(env.manager.stateIndex) != 0 {
			t.Fatalf("expired sessions not cleaned: sessions=%d stateIndex=%d", len(env.manager.sessions), len(env.manager.stateIndex))
		}
	})

	t.Run("awaiting_option expiry via Session clears sensitive token", func(t *testing.T) {
		adapter := newFakeOAuthAdapter()
		adapter.shops = []integration.ShopIdentity{
			{ShopExternalID: "shop-1", ShopName: "One", Marketplace: "etsy", Currency: "USD"},
			{ShopExternalID: "shop-2", ShopName: "Two", Marketplace: "etsy", Currency: "USD"},
		}
		env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
		ctx := context.Background()
		started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
		if err != nil {
			t.Fatal(err)
		}
		state, _ := testConnectState(t, started.AuthorizeURL)
		callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
		env.clock.Advance(11 * time.Minute)
		step, err := env.manager.Session(ctx, started.FlowID)
		if err != nil {
			t.Fatal(err)
		}
		if step.Status != flowStatusFailed || step.ErrorCode != "flow_expired" {
			t.Fatalf("unexpected expired step: %+v", step)
		}
		env.manager.mu.Lock()
		sess := env.manager.sessions[started.FlowID]
		if sess == nil {
			env.manager.mu.Unlock()
			t.Fatal("expected retained failed session")
		}
		if sess.token.AccessToken != "" || sess.codeVerifier != "" || sess.state != "" || len(sess.identities) != 0 || len(sess.options) != 0 {
			env.manager.mu.Unlock()
			t.Fatalf("expired awaiting_option session retained sensitive data: %+v", sess)
		}
		env.manager.mu.Unlock()
	})

	t.Run("Close clears maps and is idempotent", func(t *testing.T) {
		adapter := newFakeOAuthAdapter()
		env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
		ctx := context.Background()
		started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
		if err != nil {
			t.Fatal(err)
		}
		if started.FlowID == "" {
			t.Fatal("missing flow")
		}
		env.manager.refreshMu.Lock()
		env.manager.refreshFlights["dummy"] = &refreshFlight{done: make(chan struct{})}
		env.manager.refreshMu.Unlock()
		if err := env.manager.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		env.manager.mu.Lock()
		if len(env.manager.sessions) != 0 || len(env.manager.stateIndex) != 0 {
			env.manager.mu.Unlock()
			t.Fatalf("Close left sessions=%d stateIndex=%d", len(env.manager.sessions), len(env.manager.stateIndex))
		}
		env.manager.mu.Unlock()
		env.manager.refreshMu.Lock()
		if len(env.manager.refreshFlights) != 0 {
			env.manager.refreshMu.Unlock()
			t.Fatalf("Close left refreshFlights=%d", len(env.manager.refreshFlights))
		}
		env.manager.refreshMu.Unlock()
		if err := env.manager.Close(); err != nil {
			t.Fatalf("second Close: %v", err)
		}
	})

	t.Run("ForgetSecret clears pending reconnect session", func(t *testing.T) {
		adapter := newFakeOAuthAdapter()
		env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
		ctx := context.Background()
		completed := completeTestOAuthSingleShop(t, env)
		conn := completed.Connection
		reauth, err := env.manager.Reauthorize(ctx, conn.ID)
		if err != nil {
			t.Fatal(err)
		}
		ref := *conn.TokenSecretRef
		if err := env.manager.ForgetSecret(ctx, ref); err != nil {
			t.Fatal(err)
		}
		if env.secrets.has(ref) {
			t.Fatalf("secret still present after ForgetSecret")
		}
		_, err = env.manager.Session(ctx, reauth.FlowID)
		testConnectAppCode(t, err, apperr.CodeNotFound)
		env.manager.mu.Lock()
		defer env.manager.mu.Unlock()
		if len(env.manager.sessions) != 0 || len(env.manager.stateIndex) != 0 {
			t.Fatalf("pending session not cleared: sessions=%d stateIndex=%d", len(env.manager.sessions), len(env.manager.stateIndex))
		}
	})
}

func TestConnectScopedCapabilitiesLifecycle(t *testing.T) {
	base := newFakeOAuthAdapter()
	base.token.Scope = "shops_r listings_r"
	adapter := &scopedFakeOAuthAdapter{fakeOAuthAdapter: base}
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	conn := session.Connection
	if !conn.Capabilities["productsRead"] || conn.Capabilities["productsWrite"] || conn.Capabilities["ordersRead"] || conn.Capabilities["adsRead"] {
		t.Fatalf("scoped oauth capabilities = %+v", conn.Capabilities)
	}

	// Reauthorize with broader scopes rewrites effective capabilities.
	adapter.token = integration.OAuthToken{
		AccessToken:  "broad-access",
		RefreshToken: "broad-refresh",
		ExpiresIn:    3600,
		Scope:        "shops_r listings_r listings_w transactions_r transactions_w",
	}
	reauth, err := env.manager.Reauthorize(ctx, conn.ID)
	if err != nil {
		t.Fatalf("reauth: %v", err)
	}
	state, _ := testConnectState(t, reauth.AuthorizeURL)
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("reauth callback status=%d", rec.Code)
	}
	updated, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !updated.Capabilities["productsRead"] || !updated.Capabilities["productsWrite"] || !updated.Capabilities["ordersRead"] || !updated.Capabilities["ordersDetail"] || !updated.Capabilities["fulfillmentWrite"] || updated.Capabilities["adsRead"] {
		t.Fatalf("reconnected capabilities = %+v", updated.Capabilities)
	}

	// Refreshing with narrower token scope updates stored capabilities.
	adapter.refreshFn = func(context.Context, string, string) (integration.OAuthToken, error) {
		return integration.OAuthToken{AccessToken: "narrow-access", RefreshToken: "narrow-refresh", ExpiresIn: 3600, Scope: "listings_r"}, nil
	}
	if _, err := env.manager.ForceRefreshCredential(ctx, *updated); err != nil {
		t.Fatalf("force refresh: %v", err)
	}
	refreshedConn, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !refreshedConn.Capabilities["productsRead"] || refreshedConn.Capabilities["productsWrite"] || refreshedConn.Capabilities["ordersRead"] || refreshedConn.Capabilities["fulfillmentWrite"] {
		t.Fatalf("refreshed capabilities = %+v", refreshedConn.Capabilities)
	}

	// Verify recomputes capabilities from connection scopes.
	refreshedConn.Capabilities = map[string]bool{"productsRead": true, "productsWrite": true, "ordersRead": true, "adsRead": true}
	if _, err := env.repo.UpsertConnection(ctx, *refreshedConn); err != nil {
		t.Fatal(err)
	}
	verified, err := env.manager.Verify(ctx, conn.ID)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if !verified.Capabilities["productsRead"] || verified.Capabilities["productsWrite"] || verified.Capabilities["ordersRead"] || verified.Capabilities["adsRead"] {
		t.Fatalf("verified capabilities = %+v", verified.Capabilities)
	}
}

func TestConnectOAuthCapabilitiesFallbackToMethodScopesWhenTokenScopeEmpty(t *testing.T) {
	base := newFakeOAuthAdapter()
	base.methods[0].Scopes = []string{"shops_r", "listings_r", "listings_w"}
	base.token.Scope = ""
	adapter := &scopedFakeOAuthAdapter{fakeOAuthAdapter: base}
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	session := completeTestOAuthSingleShop(t, env)
	conn := session.Connection
	if !conn.Capabilities["productsRead"] || !conn.Capabilities["productsWrite"] || conn.Capabilities["ordersRead"] {
		t.Fatalf("fallback capabilities = %+v", conn.Capabilities)
	}
	if len(conn.Scopes) < 2 || conn.Scopes[0] != "shops_r" {
		t.Fatalf("fallback scopes = %+v", conn.Scopes)
	}
}

func TestUpdateCredentialsFlows(t *testing.T) {
	adapter := newFakeCredsAdapter()
	env := newTestConnectEnv(t, adapter, []string{"woo"}, nil)
	ctx := context.Background()
	direct, err := env.manager.Start(ctx, StartInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://woo.test", "apiKey": "old-key"},
	})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	conn := *direct.Connection
	originalRef := *conn.TokenSecretRef

	var seen map[string]string
	adapter.verifyFn = func(_ context.Context, methodID string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
		seen = make(map[string]string, len(values))
		for k, v := range values {
			seen[k] = v
		}
		return integration.ConnectionCredential{BaseURL: values["baseUrl"], APIKey: values["apiKey"]}, integration.ShopIdentity{
			ShopExternalID: "woo-shop-1",
			ShopName:       "Woo Shop Updated",
			Marketplace:    "US",
			Currency:       "EUR",
		}, nil
	}
	env.clock.Advance(time.Minute)
	saved, err := env.manager.UpdateCredentials(ctx, conn.ID, map[string]string{
		"baseUrl": "https://new.woo.test",
		"apiKey":  "",
	})
	if err != nil {
		t.Fatalf("UpdateCredentials blank secret: %v", err)
	}
	if seen["baseUrl"] != "https://new.woo.test" || seen["apiKey"] != "old-key" {
		t.Fatalf("merged verification values = %+v", seen)
	}
	if saved.ID != conn.ID || saved.TokenSecretRef == nil || *saved.TokenSecretRef != originalRef {
		t.Fatalf("connection identity/ref changed: %+v", saved)
	}
	if saved.ShopName != "Woo Shop Updated" || saved.Currency != "EUR" || saved.Status != "connected" || saved.LastError != nil || saved.LastVerifiedAt == nil {
		t.Fatalf("updated connection metadata = %+v", saved)
	}
	cred, err := env.manager.Credential(ctx, *saved)
	if err != nil {
		t.Fatalf("credential after update: %v", err)
	}
	if cred.BaseURL != "https://new.woo.test" || cred.APIKey != "old-key" {
		t.Fatalf("credential after update = %+v", cred)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("credential update changed connection/secret counts")
	}

	// Changing only the secret keeps the stored URL.
	saved2, err := env.manager.UpdateCredentials(ctx, conn.ID, map[string]string{"apiKey": "new-key"})
	if err != nil {
		t.Fatalf("UpdateCredentials new secret: %v", err)
	}
	if seen["baseUrl"] != "https://new.woo.test" || seen["apiKey"] != "new-key" {
		t.Fatalf("merged second values = %+v", seen)
	}
	cred2, err := env.manager.Credential(ctx, *saved2)
	if err != nil {
		t.Fatal(err)
	}
	if cred2.BaseURL != "https://new.woo.test" || cred2.APIKey != "new-key" {
		t.Fatalf("credential after secret change = %+v", cred2)
	}
	rawBeforeFailure := env.secrets.raw(originalRef)

	// Failed verification leaves old secret and connection untouched.
	adapter.verifyFn = func(_ context.Context, _ string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
		return integration.ConnectionCredential{}, integration.ShopIdentity{}, errors.New("bad credentials apiKey=" + values["apiKey"])
	}
	_, err = env.manager.UpdateCredentials(ctx, conn.ID, map[string]string{"apiKey": "rejected-secret"})
	if err == nil {
		t.Fatal("expected failed verification error")
	}
	ae := testConnectAppCode(t, err, apperr.CodeInternal)
	if strings.Contains(ae.Message, "rejected-secret") || !strings.Contains(ae.Message, "[redacted]") {
		t.Fatalf("verification failure leaked secret: %q", ae.Message)
	}
	if env.secrets.raw(originalRef) != rawBeforeFailure {
		t.Fatalf("failed verification modified old secret")
	}
	credAfterFailure, err := env.manager.Credential(ctx, *saved2)
	if err != nil {
		t.Fatal(err)
	}
	if credAfterFailure.APIKey != "new-key" {
		t.Fatalf("old credential not usable after failure: %+v", credAfterFailure)
	}

	// Missing required field after merging returns invalid_input and preserves secret.
	adapter.verifyFn = nil
	missing, _ := json.Marshal(credentialBundle{Kind: "credentials", Credentials: map[string]string{"baseUrl": "https://new.woo.test"}})
	if err := env.secrets.Set(ctx, originalRef, string(missing)); err != nil {
		t.Fatal(err)
	}
	_, err = env.manager.UpdateCredentials(ctx, conn.ID, map[string]string{"baseUrl": "https://another.woo.test"})
	testConnectAppCode(t, err, apperr.CodeInvalidInput)
	if env.secrets.raw(originalRef) != string(missing) {
		t.Fatalf("missing required field modified secret")
	}

	if _, err := env.manager.UpdateCredentials(ctx, "", nil); err == nil {
		t.Fatal("expected empty connection id error")
	} else {
		testConnectAppCode(t, err, apperr.CodeInvalidInput)
	}
}

func TestUpdateCredentialsRejectsOAuthConnection(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	session := completeTestOAuthSingleShop(t, env)
	_, err := env.manager.UpdateCredentials(context.Background(), session.Connection.ID, map[string]string{"apiKey": "x"})
	testConnectAppCode(t, err, apperr.CodeInvalidInput)
}

func TestConnectScopedCapabilityBlocksWriteServicePath(t *testing.T) {
	// Covered at the service layer in services/ops_extra_test.go; this guards
	// that the resolver helper marks write scopes false for read-only listings.
	adapter := &scopedFakeOAuthAdapter{fakeOAuthAdapter: newFakeOAuthAdapter()}
	caps := integration.ResolveEffectiveCapabilities(adapter, "listings_r", nil)
	if !caps.ProductsRead || caps.ProductsWrite {
		t.Fatalf("caps = %+v", caps)
	}
}
