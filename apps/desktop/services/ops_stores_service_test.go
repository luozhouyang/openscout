package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/connect"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"golang.org/x/oauth2"
)

type opsStoreTestClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *opsStoreTestClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *opsStoreTestClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type opsStoreTestSecretStore struct {
	mu   sync.Mutex
	data map[string]string
}

func newOpsStoreTestSecretStore() *opsStoreTestSecretStore {
	return &opsStoreTestSecretStore{data: map[string]string{}}
}

func (s *opsStoreTestSecretStore) Get(_ context.Context, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data[id], nil
}

func (s *opsStoreTestSecretStore) Set(_ context.Context, id, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data[id] = value
	return nil
}

func (s *opsStoreTestSecretStore) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data, id)
	return nil
}

func (s *opsStoreTestSecretStore) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.data)
}

func (s *opsStoreTestSecretStore) has(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.data[id]
	return ok
}

type opsStoreTestOAuthAdapter struct {
	platform     string
	displayName  string
	capabilities integration.Capabilities
	methods      []integration.AuthMethodDescriptor
	checkAPIKey  bool
	shops        []integration.ShopIdentity
	token        integration.OAuthToken
	discoverFn   func(context.Context, integration.ConnectionCredential) ([]integration.ShopIdentity, error)
}

func newOpsStoreTestOAuthAdapter() *opsStoreTestOAuthAdapter {
	return &opsStoreTestOAuthAdapter{
		platform:    "etsy",
		displayName: "Etsy",
		capabilities: integration.Capabilities{
			ProductsRead:     true,
			ProductsWrite:    true,
			OrdersRead:       true,
			OrdersDetail:     true,
			FulfillmentWrite: true,
			AdsRead:          false,
		},
		methods: []integration.AuthMethodDescriptor{
			{ID: "oauth2", Label: "Etsy OAuth", Kind: "oauth", Scopes: []string{"shops_r", "listings_r"}},
		},
		checkAPIKey: true,
		shops: []integration.ShopIdentity{
			{ShopExternalID: "shop-1", ShopName: "Shop One", Marketplace: "etsy", Currency: "USD"},
		},
		token: integration.OAuthToken{
			AccessToken:  "svc-access-token-1",
			RefreshToken: "svc-refresh-token-1",
			ExpiresIn:    3600,
			Scope:        "shops_r listings_r",
		},
	}
}

func (a *opsStoreTestOAuthAdapter) Platform() string    { return a.platform }
func (a *opsStoreTestOAuthAdapter) DisplayName() string { return a.displayName }
func (a *opsStoreTestOAuthAdapter) Capabilities() integration.Capabilities {
	return a.capabilities
}
func (a *opsStoreTestOAuthAdapter) AuthMethods() []integration.AuthMethodDescriptor {
	return a.methods
}
func (a *opsStoreTestOAuthAdapter) Readiness(cfg integration.AuthConfig) (bool, string) {
	if a.checkAPIKey && strings.TrimSpace(cfg.APIKey) == "" {
		return false, "ETSY_API_KEY is not configured"
	}
	return true, ""
}
func (a *opsStoreTestOAuthAdapter) ListListings(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
	return integration.ListingPage{}, nil
}
func (a *opsStoreTestOAuthAdapter) GetListing(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error) {
	return integration.ListingDetail{}, nil
}
func (a *opsStoreTestOAuthAdapter) UpdateListing(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error {
	return nil
}
func (a *opsStoreTestOAuthAdapter) ListOrders(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error) {
	return integration.OrderPage{}, nil
}
func (a *opsStoreTestOAuthAdapter) GetOrder(context.Context, integration.ConnectionCredential, string) (integration.OrderDetail, error) {
	return integration.Order{}, nil
}
func (a *opsStoreTestOAuthAdapter) PushFulfillment(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error {
	return nil
}
func (a *opsStoreTestOAuthAdapter) GetAdMetrics(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
	return integration.AdMetricsResult{}, nil
}
func (a *opsStoreTestOAuthAdapter) BuildAuthorizeURL(clientID, redirectURI string, scopes []string, state, codeVerifier string) string {
	if len(scopes) == 0 {
		scopes = []string{"shops_r", "listings_r"}
	}
	cfg := &oauth2.Config{
		ClientID:    clientID,
		RedirectURL: redirectURI,
		Scopes:      scopes,
		Endpoint: oauth2.Endpoint{
			AuthStyle: oauth2.AuthStyleInParams,
			AuthURL:   "https://example.test/oauth/connect",
			TokenURL:  "https://example.test/oauth/token",
		},
	}
	return cfg.AuthCodeURL(state, oauth2.S256ChallengeOption(codeVerifier))
}
func (a *opsStoreTestOAuthAdapter) ExchangeOAuthCode(_ context.Context, _ string, _ string, code, verifier string) (integration.OAuthToken, error) {
	if strings.TrimSpace(code) == "" || strings.TrimSpace(verifier) == "" {
		return integration.OAuthToken{}, errors.New("missing code or verifier")
	}
	return a.token, nil
}
func (a *opsStoreTestOAuthAdapter) RefreshOAuthToken(context.Context, string, string) (integration.OAuthToken, error) {
	return integration.OAuthToken{
		AccessToken:  "svc-refreshed-access",
		RefreshToken: "svc-refreshed-refresh",
		ExpiresIn:    3600,
		Scope:        "shops_r",
	}, nil
}
func (a *opsStoreTestOAuthAdapter) DiscoverShops(ctx context.Context, cred integration.ConnectionCredential) ([]integration.ShopIdentity, error) {
	if a.discoverFn != nil {
		return a.discoverFn(ctx, cred)
	}
	out := make([]integration.ShopIdentity, len(a.shops))
	copy(out, a.shops)
	return out, nil
}

type opsStoreTestCredsAdapter struct {
	platform    string
	displayName string
	fields      []integration.AuthField
	verifyFn    func(context.Context, integration.ConnectionCredential) error
}

func newOpsStoreTestCredsAdapter() *opsStoreTestCredsAdapter {
	return &opsStoreTestCredsAdapter{
		platform:    "woo",
		displayName: "Woo",
		fields: []integration.AuthField{
			{Key: "baseUrl", Label: "Store URL", Type: "url", Required: true},
			{Key: "apiKey", Label: "API Key", Type: "password", Required: true, Secret: true},
		},
	}
}

func (a *opsStoreTestCredsAdapter) Platform() string    { return a.platform }
func (a *opsStoreTestCredsAdapter) DisplayName() string { return a.displayName }
func (a *opsStoreTestCredsAdapter) Capabilities() integration.Capabilities {
	return integration.Capabilities{
		ProductsRead: true,
		OrdersRead:   true,
		OrdersDetail: true,
	}
}
func (a *opsStoreTestCredsAdapter) AuthMethods() []integration.AuthMethodDescriptor {
	return []integration.AuthMethodDescriptor{
		{ID: "api_key", Label: "Woo API Key", Kind: "credentials", Fields: a.fields},
	}
}
func (a *opsStoreTestCredsAdapter) Readiness(integration.AuthConfig) (bool, string) {
	return true, ""
}
func (a *opsStoreTestCredsAdapter) ListListings(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
	return integration.ListingPage{}, nil
}
func (a *opsStoreTestCredsAdapter) GetListing(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error) {
	return integration.ListingDetail{}, nil
}
func (a *opsStoreTestCredsAdapter) UpdateListing(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error {
	return nil
}
func (a *opsStoreTestCredsAdapter) ListOrders(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error) {
	return integration.OrderPage{}, nil
}
func (a *opsStoreTestCredsAdapter) GetOrder(context.Context, integration.ConnectionCredential, string) (integration.OrderDetail, error) {
	return integration.Order{}, nil
}
func (a *opsStoreTestCredsAdapter) PushFulfillment(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error {
	return nil
}
func (a *opsStoreTestCredsAdapter) GetAdMetrics(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
	return integration.AdMetricsResult{}, nil
}
func (a *opsStoreTestCredsAdapter) VerifyCredentials(_ context.Context, _ string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
	cred := integration.ConnectionCredential{BaseURL: values["baseUrl"], APIKey: values["apiKey"]}
	identity := integration.ShopIdentity{
		ShopExternalID: "woo-shop-1",
		ShopName:       "Woo Shop",
		Marketplace:    "US",
		Currency:       "USD",
	}
	return cred, identity, nil
}
func (a *opsStoreTestCredsAdapter) VerifyConnection(ctx context.Context, cred integration.ConnectionCredential) error {
	if a.verifyFn != nil {
		return a.verifyFn(ctx, cred)
	}
	return nil
}

type opsStoreTestEnv struct {
	t       *testing.T
	clock   *opsStoreTestClock
	secrets *opsStoreTestSecretStore
	repo    *store.Repository
	db      *sql.DB
	manager *connect.Manager
	service *OpsStoresService
}

func newOpsStoreTestEnv(t *testing.T, adapter integration.ChannelAdapter, platforms []string, apiKeys map[string]string) *opsStoreTestEnv {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "ops-stores.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	repo := store.New(db)
	clock := &opsStoreTestClock{now: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	secrets := newOpsStoreTestSecretStore()
	manager := connect.NewManager(connect.Config{
		Registry:    integration.NewRegistry(adapter),
		Secrets:     secrets,
		Connections: repo,
		APIKeys:     apiKeys,
		Platforms:   platforms,
		RedirectURI: "http://127.0.0.1:47832/oauth/callback",
		ListenAddr:  "127.0.0.1:0",
		FlowTTL:     10 * time.Minute,
		Now:         clock.Now,
	})
	service := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: db, Manager: manager})
	t.Cleanup(func() {
		_ = manager.Close()
		_ = db.Close()
	})
	return &opsStoreTestEnv{t: t, clock: clock, secrets: secrets, repo: repo, db: db, manager: manager, service: service}
}

func opsStoreTestWantCode(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected apperr code %s, got nil", code)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if ae.Code != code {
		t.Fatalf("error code = %s, want %s (%s)", ae.Code, code, ae.Message)
	}
	return ae
}

func opsStoreTestJSON(t *testing.T, value any) (string, map[string]any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	return string(raw), m
}

func opsStoreTestAssertNoSecrets(t *testing.T, value any, secrets ...string) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, secret := range secrets {
		if secret == "" {
			continue
		}
		if strings.Contains(text, secret) {
			t.Fatalf("response leaked secret %q: %s", secret, text)
		}
	}
	for _, forbiddenKey := range []string{"tokenSecretRef", "accessToken", "refreshToken", "apiToken"} {
		if strings.Contains(text, "\""+forbiddenKey+"\"") {
			t.Fatalf("response contains forbidden key %q: %s", forbiddenKey, text)
		}
	}
}

func opsStoreTestAuthorizeState(t *testing.T, authorizeURL string) string {
	t.Helper()
	parsed, err := url.Parse(authorizeURL)
	if err != nil {
		t.Fatal(err)
	}
	state := parsed.Query().Get("state")
	if state == "" {
		t.Fatalf("missing state in %q", authorizeURL)
	}
	return state
}

func opsStoreTestCallback(manager *connect.Manager, state, code string) *httptest.ResponseRecorder {
	query := url.Values{}
	query.Set("state", state)
	query.Set("code", code)
	req := httptest.NewRequest(http.MethodGet, "/oauth/callback?"+query.Encode(), nil)
	rec := httptest.NewRecorder()
	manager.CallbackHandler().ServeHTTP(rec, req)
	return rec
}

func opsStoreTestCompleteOAuth(t *testing.T, env *opsStoreTestEnv) OpsConnectStep {
	t.Helper()
	started, err := env.service.StartConnect(OpsStartConnectInput{Platform: "etsy"})
	if err != nil {
		t.Fatalf("start connect: %v", err)
	}
	if started.Status != "awaiting_oauth" || started.StepType != "oauth_authorize" {
		t.Fatalf("unexpected start step: %+v", started)
	}
	state := opsStoreTestAuthorizeState(t, started.AuthorizeURL)
	rec := opsStoreTestCallback(env.manager, state, "auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("callback status=%d body=%s", rec.Code, rec.Body.String())
	}
	session, err := env.service.GetConnectSession(OpsConnectSessionInput{FlowID: started.FlowID})
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	if session.Status != "completed" || session.Connection == nil {
		t.Fatalf("expected completed session: %+v", session)
	}
	return session
}

func TestOpsStoresPlatformCatalog(t *testing.T) {
	oauth := newOpsStoreTestOAuthAdapter()
	creds := newOpsStoreTestCredsAdapter()
	env := newOpsStoreTestEnv(t, oauth, []string{}, map[string]string{"etsy": "svc-app-key"})
	// Registry needs both adapters for this test.
	manager := connect.NewManager(connect.Config{
		Registry:    integration.NewRegistry(oauth, creds),
		Secrets:     env.secrets,
		Connections: env.repo,
		APIKeys:     map[string]string{"etsy": "svc-app-key"},
		Platforms:   []string{"etsy", "woo", "missing"},
		Now:         env.clock.Now,
	})
	t.Cleanup(func() { _ = manager.Close() })
	env.service = NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: env.db, Manager: manager})

	catalog, err := env.service.GetPlatformCatalog()
	if err != nil {
		t.Fatalf("catalog: %v", err)
	}
	if len(catalog) != 3 {
		t.Fatalf("catalog len = %d", len(catalog))
	}
	etsy := catalog[0]
	if etsy.Platform != "etsy" || etsy.DisplayName != "Etsy" || !etsy.Available || etsy.UnavailableReason != "" {
		t.Fatalf("unexpected etsy descriptor: %+v", etsy)
	}
	if len(etsy.AuthMethods) != 1 || etsy.AuthMethods[0].ID != "oauth2" || etsy.AuthMethods[0].Kind != "oauth" {
		t.Fatalf("unexpected etsy auth methods: %+v", etsy.AuthMethods)
	}
	if !etsy.Capabilities.ProductsRead || etsy.Capabilities.AdsRead {
		t.Fatalf("unexpected etsy capabilities: %+v", etsy.Capabilities)
	}
	woo := catalog[1]
	if woo.Platform != "woo" || !woo.Available || len(woo.AuthMethods) != 1 || len(woo.AuthMethods[0].Fields) != 2 {
		t.Fatalf("unexpected woo descriptor: %+v", woo)
	}
	missing := catalog[2]
	if missing.Platform != "missing" || missing.Available || missing.UnavailableReason == "" || len(missing.AuthMethods) != 0 {
		t.Fatalf("unexpected missing descriptor: %+v", missing)
	}
	rawBytes, err := json.Marshal(catalog)
	if err != nil {
		t.Fatal(err)
	}
	raw := string(rawBytes)
	var items []map[string]any
	if err := json.Unmarshal(rawBytes, &items); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"platform", "displayName", "available", "unavailableReason", "authMethods", "capabilities"} {
		if _, ok := items[0][key]; !ok {
			t.Fatalf("catalog descriptor missing key %q in %s", key, raw)
		}
	}
	for _, snakeKey := range []string{"\"display_name\"", "\"unavailable_reason\"", "\"auth_methods\""} {
		if strings.Contains(raw, snakeKey) {
			t.Fatalf("catalog JSON contains snake_case key %s: %s", snakeKey, raw)
		}
	}

	// Unavailable platform reports reason and StartConnect fails clearly.
	notReadyManager := connect.NewManager(connect.Config{
		Registry:    integration.NewRegistry(oauth),
		Secrets:     env.secrets,
		Connections: env.repo,
		Platforms:   []string{"etsy"},
		Now:         env.clock.Now,
	})
	t.Cleanup(func() { _ = notReadyManager.Close() })
	notReadyService := NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: env.db, Manager: notReadyManager})
	notReadyCatalog, err := notReadyService.GetPlatformCatalog()
	if err != nil {
		t.Fatal(err)
	}
	if len(notReadyCatalog) != 1 || notReadyCatalog[0].Available || !strings.Contains(notReadyCatalog[0].UnavailableReason, "ETSY_API_KEY") {
		t.Fatalf("unexpected not ready catalog: %+v", notReadyCatalog)
	}
	step, err := notReadyService.StartConnect(OpsStartConnectInput{Platform: "etsy"})
	if err == nil {
		t.Fatalf("expected not ready start error")
	}
	opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	if step.Status != "failed" || step.StepType != "failed" || !strings.Contains(step.ErrorMessage, "ETSY_API_KEY") {
		t.Fatalf("unexpected not ready step: %+v", step)
	}
}

func TestOpsStoresOAuthConnectFlowAndSecretSafety(t *testing.T) {
	adapter := newOpsStoreTestOAuthAdapter()
	adapter.shops = []integration.ShopIdentity{
		{ShopExternalID: "shop-1", ShopName: "Alpha", Marketplace: "etsy", Currency: "USD"},
		{ShopExternalID: "shop-2", ShopName: "Beta", Marketplace: "etsy", Currency: "EUR"},
	}
	env := newOpsStoreTestEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "svc-app-key"})

	started, err := env.service.StartConnect(OpsStartConnectInput{Platform: "etsy"})
	if err != nil {
		t.Fatalf("start %v", err)
	}
	if started.FlowID == "" || started.Status != "awaiting_oauth" || started.StepType != "oauth_authorize" ||
		started.AuthorizeURL == "" || len(started.Scopes) != 2 || started.Connection != nil {
		t.Fatalf("unexpected started step: %+v", started)
	}
	opsStoreTestAssertNoSecrets(t, started, "svc-access-token-1", "svc-refresh-token-1")
	if conns, err := env.repo.ListConnections(context.Background(), store.ConnectionFilter{}); err != nil || len(conns) != 0 {
		t.Fatalf("unexpected connections after start: %v %v", conns, err)
	}
	if env.secrets.count() != 0 {
		t.Fatalf("start persisted secret")
	}

	state := opsStoreTestAuthorizeState(t, started.AuthorizeURL)
	rec := opsStoreTestCallback(env.manager, state, "auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("callback status=%d body=%s", rec.Code, rec.Body.String())
	}
	waiting, err := env.service.GetConnectSession(OpsConnectSessionInput{FlowID: started.FlowID})
	if err != nil {
		t.Fatalf("session %v", err)
	}
	if waiting.Status != "awaiting_option" || waiting.StepType != "select_option" || len(waiting.Options) != 2 || waiting.Connection != nil {
		t.Fatalf("unexpected waiting step: %+v", waiting)
	}
	if waiting.Options[1].Value != "shop-2" || !strings.Contains(waiting.Options[1].Label, "Beta") {
		t.Fatalf("unexpected options: %+v", waiting.Options)
	}
	opsStoreTestAssertNoSecrets(t, waiting, "svc-access-token-1", "svc-refresh-token-1", "svc-app-key")
	if len(waiting.Scopes) != 2 || len(waiting.Fields) != 0 {
		t.Fatalf("unexpected slice fields: %+v", waiting)
	}

	completed, err := env.service.ContinueConnect(OpsContinueConnectInput{FlowID: started.FlowID, SelectedOption: "shop-2"})
	if err != nil {
		t.Fatalf("continue %v", err)
	}
	if completed.Status != "completed" || completed.StepType != "completed" || completed.Connection == nil {
		t.Fatalf("unexpected completed step: %+v", completed)
	}
	conn := completed.Connection
	if conn.ID == "" || conn.Platform != "etsy" || conn.AuthMethod != "oauth2" || conn.ShopExternalID != "shop-2" ||
		conn.ShopName != "Beta" || conn.Marketplace != "etsy" || conn.Currency != "EUR" || conn.Status != "connected" ||
		!conn.HasCredentials || conn.LastVerifiedAt == nil || conn.LastError != nil {
		t.Fatalf("unexpected connection DTO: %+v", conn)
	}
	if len(conn.Scopes) != 2 || !conn.Capabilities.ProductsRead || !conn.Capabilities.OrdersDetail || conn.Capabilities.AdsRead {
		t.Fatalf("unexpected scopes/capabilities: %+v %+v", conn.Scopes, conn.Capabilities)
	}
	opsStoreTestAssertNoSecrets(t, completed, "svc-access-token-1", "svc-refresh-token-1", "svc-app-key", "tokenSecretRef")
	_, connMap := opsStoreTestJSON(t, conn)
	for _, key := range []string{"id", "platform", "authMethod", "shopExternalId", "shopName", "marketplace", "currency", "status", "scopes", "capabilities", "hasCredentials", "lastVerifiedAt", "lastError", "createdAt", "updatedAt"} {
		if _, ok := connMap[key]; !ok {
			t.Fatalf("connection DTO missing key %q", key)
		}
	}
	if _, ok := connMap["tokenSecretRef"]; ok {
		t.Fatalf("connection DTO contains tokenSecretRef")
	}
	if env.secrets.count() != 1 || !env.secrets.has("ops:"+conn.ID) {
		t.Fatalf("expected secret at ops:%s", conn.ID)
	}

	listed, err := env.service.ListConnections(OpsStoreListInput{Platform: "etsy", Status: "connected", Query: "Beta"})
	if err != nil {
		t.Fatalf("list %v", err)
	}
	if len(listed.Connections) != 1 || listed.Connections[0].ID != conn.ID || !listed.Connections[0].HasCredentials || listed.Total != 1 {
		t.Fatalf("unexpected listed connections: %+v", listed)
	}
	listedJSON, listedMap := opsStoreTestJSON(t, listed)
	if _, ok := listedMap["total"]; !ok || !strings.Contains(listedJSON, `"total":1`) {
		t.Fatalf("listed connections JSON missing total: %s", listedJSON)
	}
	emptyList, err := env.service.ListConnections(OpsStoreListInput{Query: "no-match"})
	if err != nil || emptyList.Connections == nil || len(emptyList.Connections) != 0 || emptyList.Total != 0 {
		t.Fatalf("unexpected empty list: %+v err=%v", emptyList, err)
	}
	opsStoreTestAssertNoSecrets(t, listed, "svc-access-token-1", "svc-refresh-token-1", "svc-app-key", "tokenSecretRef")
	if _, err := env.service.ListConnections(OpsStoreListInput{Limit: -1}); err == nil {
		t.Fatalf("expected negative limit error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.ListConnections(OpsStoreListInput{Offset: -1}); err == nil {
		t.Fatalf("expected negative offset error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}

	// Verify connection updates timestamps and remains secret-free.
	env.clock.Advance(2 * time.Minute)
	verified, err := env.service.VerifyConnection(OpsConnectionIDInput{ID: conn.ID})
	if err != nil {
		t.Fatalf("verify %v", err)
	}
	if verified.Status != "connected" || verified.LastVerifiedAt == nil || *verified.LastVerifiedAt != env.clock.Now().Format(time.RFC3339) || verified.LastError != nil {
		t.Fatalf("unexpected verified DTO: %+v", verified)
	}
	opsStoreTestAssertNoSecrets(t, verified, "svc-access-token-1", "svc-refresh-token-1", "tokenSecretRef")

	// Update only changes shopName.
	beforeSecretCount := env.secrets.count()
	updated, err := env.service.UpdateConnection(OpsUpdateConnectionInput{ID: conn.ID, ShopName: "  Renamed Shop  "})
	if err != nil {
		t.Fatalf("update %v", err)
	}
	if updated.ShopName != "Renamed Shop" || updated.Status != conn.Status || updated.Platform != conn.Platform ||
		updated.AuthMethod != conn.AuthMethod || updated.ShopExternalID != conn.ShopExternalID ||
		updated.Marketplace != conn.Marketplace || updated.Currency != conn.Currency ||
		updated.HasCredentials != conn.HasCredentials || updated.Capabilities != conn.Capabilities {
		t.Fatalf("unexpected updated DTO: %+v", updated)
	}
	storedAfterUpdate, err := env.repo.GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if storedAfterUpdate.TokenSecretRef == nil || *storedAfterUpdate.TokenSecretRef != "ops:"+conn.ID {
		t.Fatalf("update changed secret ref: %+v", storedAfterUpdate.TokenSecretRef)
	}
	if env.secrets.count() != beforeSecretCount {
		t.Fatalf("update changed secrets")
	}
	if _, err := env.service.UpdateConnection(OpsUpdateConnectionInput{ID: conn.ID, ShopName: "   "}); err == nil {
		t.Fatalf("expected empty shopName error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.UpdateConnection(OpsUpdateConnectionInput{ID: "missing", ShopName: "Name"}); err == nil {
		t.Fatalf("expected missing update error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}

	// Reauthorize starts a new flow for the same connection.
	reauth, err := env.service.ReauthorizeConnection(OpsConnectionIDInput{ID: conn.ID})
	if err != nil {
		t.Fatalf("reauthorize %v", err)
	}
	if reauth.Status != "awaiting_oauth" || reauth.StepType != "oauth_authorize" || reauth.FlowID == "" || reauth.AuthorizeURL == "" {
		t.Fatalf("unexpected reauthorize step: %+v", reauth)
	}
	if _, err := env.service.ReauthorizeConnection(OpsConnectionIDInput{ID: "missing"}); err == nil {
		t.Fatalf("expected missing reauthorize error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}

	// Delete removes connection and secret.
	deleted, err := env.service.DeleteConnection(OpsConnectionIDInput{ID: conn.ID})
	if err != nil || !deleted {
		t.Fatalf("delete deleted=%v err=%v", deleted, err)
	}
	if env.secrets.has("ops:" + conn.ID) {
		t.Fatalf("delete did not remove secret")
	}
	if _, err := env.repo.GetConnection(context.Background(), conn.ID); err == nil {
		t.Fatalf("delete did not remove connection")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}
	if _, err := env.service.DeleteConnection(OpsConnectionIDInput{ID: conn.ID}); err == nil {
		t.Fatalf("expected delete missing error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}

	// Cancel a fresh flow and reject late callback.
	fresh, err := env.service.StartConnect(OpsStartConnectInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	cancelled, err := env.service.CancelConnect(OpsConnectSessionInput{FlowID: fresh.FlowID})
	if err != nil || !cancelled {
		t.Fatalf("cancel cancelled=%v err=%v", cancelled, err)
	}
	cancelledSession, err := env.service.GetConnectSession(OpsConnectSessionInput{FlowID: fresh.FlowID})
	if err != nil {
		t.Fatal(err)
	}
	if cancelledSession.Status != "cancelled" || cancelledSession.StepType != "failed" || cancelledSession.ErrorCode != "cancelled" {
		t.Fatalf("unexpected cancelled session: %+v", cancelledSession)
	}
	freshState := opsStoreTestAuthorizeState(t, fresh.AuthorizeURL)
	// AuthorizeURL is cleared in session, but state came from started step above.
	_ = freshState
}

func TestOpsStoresOAuthValidationAndCancel(t *testing.T) {
	adapter := newOpsStoreTestOAuthAdapter()
	env := newOpsStoreTestEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "svc-app-key"})

	if _, err := env.service.StartConnect(OpsStartConnectInput{}); err == nil {
		t.Fatalf("expected empty platform error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.StartConnect(OpsStartConnectInput{Platform: "unknown"}); err == nil {
		t.Fatalf("expected unknown platform error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.ContinueConnect(OpsContinueConnectInput{}); err == nil {
		t.Fatalf("expected empty flow error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.GetConnectSession(OpsConnectSessionInput{}); err == nil {
		t.Fatalf("expected empty session flow error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.GetConnectSession(OpsConnectSessionInput{FlowID: "missing"}); err == nil {
		t.Fatalf("expected missing session error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}
	if _, err := env.service.CancelConnect(OpsConnectSessionInput{}); err == nil {
		t.Fatalf("expected empty cancel id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.CancelConnect(OpsConnectSessionInput{FlowID: "missing"}); err == nil {
		t.Fatalf("expected missing cancel error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}
	if _, err := env.service.VerifyConnection(OpsConnectionIDInput{}); err == nil {
		t.Fatalf("expected empty verify id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.VerifyConnection(OpsConnectionIDInput{ID: "missing"}); err == nil {
		t.Fatalf("expected missing verify id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}
	if _, err := env.service.ReauthorizeConnection(OpsConnectionIDInput{}); err == nil {
		t.Fatalf("expected empty reauth id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.UpdateConnection(OpsUpdateConnectionInput{ID: " ", ShopName: "Name"}); err == nil {
		t.Fatalf("expected empty update id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := env.service.DeleteConnection(OpsConnectionIDInput{}); err == nil {
		t.Fatalf("expected empty delete id error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
	}

	started, err := env.service.StartConnect(OpsStartConnectInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	state := opsStoreTestAuthorizeState(t, started.AuthorizeURL)
	cancelled, err := env.service.CancelConnect(OpsConnectSessionInput{FlowID: started.FlowID})
	if err != nil || !cancelled {
		t.Fatalf("cancel cancelled=%v err=%v", cancelled, err)
	}
	session, err := env.service.GetConnectSession(OpsConnectSessionInput{FlowID: started.FlowID})
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "cancelled" || session.ErrorCode != "cancelled" || session.AuthorizeURL != "" {
		t.Fatalf("unexpected cancelled session: %+v", session)
	}
	rec := opsStoreTestCallback(env.manager, state, "auth-code")
	if rec.Code == http.StatusOK {
		t.Fatalf("callback after cancel should fail")
	}
	if env.secrets.count() != 0 {
		t.Fatalf("cancelled flow persisted secret")
	}
	if conns, err := env.repo.ListConnections(context.Background(), store.ConnectionFilter{}); err != nil || len(conns) != 0 {
		t.Fatalf("cancelled flow persisted connection: %v %v", conns, err)
	}
	if cancelledAgain, err := env.service.CancelConnect(OpsConnectSessionInput{FlowID: started.FlowID}); err != nil || cancelledAgain {
		t.Fatalf("second cancel cancelled=%v err=%v", cancelledAgain, err)
	}
}

func TestOpsStoresCredentialsConnectFlow(t *testing.T) {
	adapter := newOpsStoreTestCredsAdapter()
	env := newOpsStoreTestEnv(t, adapter, []string{"woo"}, nil)

	started, err := env.service.StartConnect(OpsStartConnectInput{Platform: "woo"})
	if err != nil {
		t.Fatalf("start %v", err)
	}
	if started.Status != "awaiting_credentials" || started.StepType != "credentials" || len(started.Fields) != 2 || started.Connection != nil {
		t.Fatalf("unexpected started step: %+v", started)
	}
	if started.Fields[1].Key != "apiKey" || !started.Fields[1].Secret {
		t.Fatalf("unexpected fields: %+v", started.Fields)
	}
	if env.secrets.count() != 0 {
		t.Fatalf("awaiting credentials persisted secret")
	}

	missing, err := env.service.ContinueConnect(OpsContinueConnectInput{FlowID: started.FlowID, Values: map[string]string{"baseUrl": "https://woo.test"}})
	if err != nil {
		t.Fatalf("continue missing %v", err)
	}
	if missing.Status != "failed" || missing.StepType != "failed" || missing.ErrorCode != "invalid_input" || missing.Connection != nil {
		t.Fatalf("unexpected missing step: %+v", missing)
	}
	if env.secrets.count() != 0 {
		t.Fatalf("failed credential flow persisted secret")
	}

	direct, err := env.service.StartConnect(OpsStartConnectInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://woo.test", "apiKey": "svc-user-key-1"},
	})
	if err != nil {
		t.Fatalf("start direct %v", err)
	}
	if direct.Status != "completed" || direct.StepType != "completed" || direct.Connection == nil {
		t.Fatalf("unexpected direct step: %+v", direct)
	}
	conn := direct.Connection
	if conn.ID == "" || conn.Platform != "woo" || conn.AuthMethod != "api_key" || conn.ShopExternalID != "woo-shop-1" ||
		conn.ShopName != "Woo Shop" || conn.Marketplace != "US" || conn.Currency != "USD" || conn.Status != "connected" ||
		!conn.HasCredentials || conn.LastVerifiedAt == nil {
		t.Fatalf("unexpected connection DTO: %+v", conn)
	}
	if !conn.Capabilities.ProductsRead || conn.Capabilities.ProductsWrite || !conn.Capabilities.OrdersDetail {
		t.Fatalf("unexpected capabilities: %+v", conn.Capabilities)
	}
	opsStoreTestAssertNoSecrets(t, direct, "svc-user-key-1", "tokenSecretRef")
	if env.secrets.count() != 1 || !env.secrets.has("ops:"+conn.ID) {
		t.Fatalf("expected credential secret stored")
	}
	stored, err := env.repo.GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	cred, err := env.manager.Credential(context.Background(), *stored)
	if err != nil {
		t.Fatalf("credential %v", err)
	}
	if cred.APIKey != "svc-user-key-1" || cred.BaseURL != "https://woo.test" || cred.ShopID != "woo-shop-1" {
		t.Fatalf("unexpected restored credential: %+v", cred)
	}

	// Stored verifier is used by VerifyConnection.
	env.clock.Advance(1 * time.Minute)
	verified, err := env.service.VerifyConnection(OpsConnectionIDInput{ID: conn.ID})
	if err != nil {
		t.Fatalf("verify %v", err)
	}
	if verified.Status != "connected" || verified.LastVerifiedAt == nil || *verified.LastVerifiedAt != env.clock.Now().Format(time.RFC3339) {
		t.Fatalf("unexpected verified: %+v", verified)
	}
	adapter.verifyFn = func(context.Context, integration.ConnectionCredential) error {
		return errors.New("stored credential rejected svc-user-key-1")
	}
	env.clock.Advance(1 * time.Minute)
	if _, err := env.service.VerifyConnection(OpsConnectionIDInput{ID: conn.ID}); err == nil {
		t.Fatalf("expected verify failure")
	}
	failed, err := env.repo.GetConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if failed.Status != "error" || failed.LastError == nil || strings.Contains(*failed.LastError, "svc-user-key-1") {
		t.Fatalf("unexpected failed connection state: %+v", failed)
	}

	// Non-OAuth ReauthorizeConnection returns explicit error.
	if _, err := env.service.ReauthorizeConnection(OpsConnectionIDInput{ID: conn.ID}); err == nil {
		t.Fatalf("expected non-oauth reauthorize error")
	} else {
		ae := opsStoreTestWantCode(t, err, apperr.CodeInvalidInput)
		if !strings.Contains(strings.ToLower(ae.Message), "oauth") {
			t.Fatalf("unexpected message: %q", ae.Message)
		}
	}

	// Delete cleans connection and secret.
	deleted, err := env.service.DeleteConnection(OpsConnectionIDInput{ID: conn.ID})
	if err != nil || !deleted {
		t.Fatalf("delete deleted=%v err=%v", deleted, err)
	}
	if env.secrets.has("ops:" + conn.ID) {
		t.Fatalf("delete did not clean secret")
	}
}

func TestOpsStoresConnectionMappingAndCapabilitiesFallback(t *testing.T) {
	adapter := newOpsStoreTestOAuthAdapter()
	env := newOpsStoreTestEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "svc-app-key"})
	ctx := context.Background()

	lastErr := "temporary failure"
	verifiedAt := "2026-12-18T09:00:00Z"
	connWithMap, err := env.repo.UpsertConnection(ctx, store.Connection{
		ID:             "conn_map",
		Platform:       "etsy",
		AuthMethod:     "oauth2",
		ShopExternalID: "shop-map",
		ShopName:       "Mapped Shop",
		Marketplace:    "etsy",
		Currency:       "USD",
		Status:         "error",
		Scopes:         []string{"shops_r"},
		Capabilities: map[string]bool{
			"productsRead":   true,
			"productsCreate": true,
			"ordersDetail":   true,
			"adsRead":        false,
		},
		LastVerifiedAt: &verifiedAt,
		LastError:      &lastErr,
	})
	if err != nil {
		t.Fatal(err)
	}
	ref := "ops:conn_fallback"
	connFallback, err := env.repo.UpsertConnection(ctx, store.Connection{
		ID:             "conn_fallback",
		Platform:       "etsy",
		AuthMethod:     "oauth2",
		ShopExternalID: "shop-fallback",
		ShopName:       "Fallback Shop",
		Marketplace:    "etsy",
		Currency:       "USD",
		Status:         "connected",
		TokenSecretRef: &ref,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = connWithMap
	_ = connFallback

	listed, err := env.service.ListConnections(OpsStoreListInput{})
	if err != nil {
		t.Fatalf("list %v", err)
	}
	if len(listed.Connections) != 2 || listed.Total != 2 {
		t.Fatalf("list len = %d total = %d", len(listed.Connections), listed.Total)
	}
	byID := map[string]OpsConnection{}
	for _, conn := range listed.Connections {
		byID[conn.ID] = conn
	}
	mapped := byID["conn_map"]
	if !mapped.Capabilities.ProductsRead || mapped.Capabilities.ProductsWrite || !mapped.Capabilities.ProductsCreate || !mapped.Capabilities.OrdersDetail ||
		mapped.Capabilities.OrdersRead || mapped.Capabilities.AdsRead || mapped.HasCredentials {
		t.Fatalf("unexpected mapped capabilities: %+v", mapped)
	}
	if mapped.LastError == nil || *mapped.LastError != lastErr || mapped.LastVerifiedAt == nil || *mapped.LastVerifiedAt != verifiedAt {
		t.Fatalf("unexpected pointer fields: %+v", mapped)
	}
	fallback := byID["conn_fallback"]
	if !fallback.HasCredentials || !fallback.Capabilities.ProductsRead || fallback.Capabilities.ProductsCreate || !fallback.Capabilities.FulfillmentWrite || fallback.Capabilities.AdsRead {
		t.Fatalf("unexpected fallback connection DTO: %+v", fallback)
	}
	opsStoreTestAssertNoSecrets(t, listed, "ops:conn_fallback", "tokenSecretRef")

	// Update preserves a missing secret ref as well.
	updated, err := env.service.UpdateConnection(OpsUpdateConnectionInput{ID: "conn_map", ShopName: "Mapped Rename"})
	if err != nil {
		t.Fatalf("update %v", err)
	}
	if updated.ShopName != "Mapped Rename" || updated.HasCredentials || updated.Status != "error" || updated.LastError == nil || *updated.LastError != lastErr {
		t.Fatalf("unexpected updated mapped DTO: %+v", updated)
	}
	storedMap, err := env.repo.GetConnection(ctx, "conn_map")
	if err != nil {
		t.Fatal(err)
	}
	if storedMap.TokenSecretRef != nil {
		t.Fatalf("update added secret ref: %+v", storedMap.TokenSecretRef)
	}

	// Deleting a connection without secret ref also works.
	if ok, err := env.service.DeleteConnection(OpsConnectionIDInput{ID: "conn_map"}); err != nil || !ok {
		t.Fatalf("delete no-ref ok=%v err=%v", ok, err)
	}
	if _, err := env.service.DeleteConnection(OpsConnectionIDInput{ID: "conn_map"}); err == nil {
		t.Fatalf("expected delete missing error")
	} else {
		opsStoreTestWantCode(t, err, apperr.CodeNotFound)
	}
}
