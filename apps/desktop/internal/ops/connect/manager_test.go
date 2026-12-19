package connect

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
	"sync/atomic"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"golang.org/x/oauth2"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type fakeSecretStore struct {
	mu      sync.Mutex
	data    map[string]string
	getErr  error
	setErr  error
	delErr  error
	setHits int
}

func newFakeSecretStore() *fakeSecretStore {
	return &fakeSecretStore{data: map[string]string{}}
}

func (f *fakeSecretStore) Get(_ context.Context, id string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.getErr != nil {
		return "", f.getErr
	}
	return f.data[id], nil
}

func (f *fakeSecretStore) Set(_ context.Context, id, value string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.setErr != nil {
		return f.setErr
	}
	f.data[id] = value
	f.setHits++
	return nil
}

func (f *fakeSecretStore) Delete(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.delErr != nil {
		return f.delErr
	}
	delete(f.data, id)
	return nil
}

func (f *fakeSecretStore) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.data)
}

func (f *fakeSecretStore) raw(id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.data[id]
}

func (f *fakeSecretStore) has(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.data[id]
	return ok
}

type fakeOAuthAdapter struct {
	platform     string
	displayName  string
	capabilities integration.Capabilities
	methods      []integration.AuthMethodDescriptor

	readyFn       func(integration.AuthConfig) (bool, string)
	checkAPIKey   bool
	shops         []integration.ShopIdentity
	discoverFn    func(context.Context, integration.ConnectionCredential) ([]integration.ShopIdentity, error)
	token         integration.OAuthToken
	exchangeFn    func(context.Context, string, string, string, string) (integration.OAuthToken, error)
	refreshFn     func(context.Context, string, string) (integration.OAuthToken, error)
	lastChallenge string
	lastClientID  string
	lastRedirect  string
	refreshClient string
	refreshToken  string

	exchangeCalls atomic.Int64
	refreshCalls  atomic.Int64
	discoverCalls atomic.Int64
}

func newFakeOAuthAdapter() *fakeOAuthAdapter {
	return &fakeOAuthAdapter{
		platform:    "etsy",
		displayName: "Etsy Test",
		capabilities: integration.Capabilities{
			ProductsRead:     true,
			ProductsWrite:    true,
			OrdersRead:       true,
			OrdersDetail:     true,
			FulfillmentWrite: true,
			AdsRead:          false,
		},
		methods: []integration.AuthMethodDescriptor{
			{
				ID:     "oauth2",
				Label:  "Etsy OAuth",
				Kind:   "oauth",
				Scopes: []string{"shops_r", "listings_r"},
			},
		},
		checkAPIKey: true,
		shops: []integration.ShopIdentity{
			{ShopExternalID: "shop-1", ShopName: "Shop One", Marketplace: "etsy", Currency: "USD"},
		},
		token: integration.OAuthToken{
			AccessToken:  "access-token-1",
			RefreshToken: "refresh-token-1",
			ExpiresIn:    3600,
			Scope:        "shops_r listings_r",
		},
	}
}

func (a *fakeOAuthAdapter) Platform() string                       { return a.platform }
func (a *fakeOAuthAdapter) DisplayName() string                    { return a.displayName }
func (a *fakeOAuthAdapter) Capabilities() integration.Capabilities { return a.capabilities }
func (a *fakeOAuthAdapter) AuthMethods() []integration.AuthMethodDescriptor {
	return a.methods
}
func (a *fakeOAuthAdapter) Readiness(cfg integration.AuthConfig) (bool, string) {
	if a.readyFn != nil {
		return a.readyFn(cfg)
	}
	if a.checkAPIKey && strings.TrimSpace(cfg.APIKey) == "" {
		return false, "ETSY_API_KEY is not configured"
	}
	return true, ""
}

func (a *fakeOAuthAdapter) ListListings(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
	return integration.ListingPage{}, nil
}
func (a *fakeOAuthAdapter) GetListing(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error) {
	return integration.ListingDetail{}, nil
}
func (a *fakeOAuthAdapter) UpdateListing(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error {
	return nil
}
func (a *fakeOAuthAdapter) ListOrders(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error) {
	return integration.OrderPage{}, nil
}
func (a *fakeOAuthAdapter) GetOrder(context.Context, integration.ConnectionCredential, string) (integration.OrderDetail, error) {
	return integration.Order{}, nil
}
func (a *fakeOAuthAdapter) PushFulfillment(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error {
	return nil
}
func (a *fakeOAuthAdapter) GetAdMetrics(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
	return integration.AdMetricsResult{}, nil
}

func (a *fakeOAuthAdapter) BuildAuthorizeURL(clientID, redirectURI string, scopes []string, state, codeVerifier string) string {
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
	a.lastChallenge = oauth2.S256ChallengeFromVerifier(codeVerifier)
	a.lastClientID = clientID
	a.lastRedirect = redirectURI
	return cfg.AuthCodeURL(state, oauth2.S256ChallengeOption(codeVerifier))
}

func (a *fakeOAuthAdapter) ExchangeOAuthCode(ctx context.Context, clientID, redirectURI, code, codeVerifier string) (integration.OAuthToken, error) {
	a.exchangeCalls.Add(1)
	if a.exchangeFn != nil {
		return a.exchangeFn(ctx, clientID, redirectURI, code, codeVerifier)
	}
	if strings.TrimSpace(code) == "" {
		return integration.OAuthToken{}, errors.New("missing code")
	}
	if strings.TrimSpace(codeVerifier) == "" {
		return integration.OAuthToken{}, errors.New("missing verifier")
	}
	challenge := oauth2.S256ChallengeFromVerifier(codeVerifier)
	if challenge != a.lastChallenge {
		return integration.OAuthToken{}, errors.New("pkce verifier mismatch")
	}
	if clientID != a.lastClientID || redirectURI != a.lastRedirect {
		return integration.OAuthToken{}, errors.New("oauth client or redirect mismatch")
	}
	return a.token, nil
}

func (a *fakeOAuthAdapter) RefreshOAuthToken(ctx context.Context, clientID, refreshToken string) (integration.OAuthToken, error) {
	a.refreshCalls.Add(1)
	a.refreshClient = clientID
	a.refreshToken = refreshToken
	if a.refreshFn != nil {
		return a.refreshFn(ctx, clientID, refreshToken)
	}
	return integration.OAuthToken{
		AccessToken:  "refreshed-access",
		RefreshToken: "refreshed-refresh",
		ExpiresIn:    3600,
		Scope:        "shops_r",
	}, nil
}

func (a *fakeOAuthAdapter) DiscoverShops(ctx context.Context, cred integration.ConnectionCredential) ([]integration.ShopIdentity, error) {
	a.discoverCalls.Add(1)
	if a.discoverFn != nil {
		return a.discoverFn(ctx, cred)
	}
	if strings.TrimSpace(cred.AccessToken) == "" {
		return nil, apperr.New(apperr.CodeUnauthorized, "missing access token", apperr.WithRetryable(false))
	}
	out := make([]integration.ShopIdentity, len(a.shops))
	copy(out, a.shops)
	return out, nil
}

type fakeCredsAdapter struct {
	platform     string
	displayName  string
	capabilities integration.Capabilities
	fields       []integration.AuthField
	verifyFn     func(context.Context, string, map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error)
	verifyConnFn func(context.Context, integration.ConnectionCredential) error
	verifyCalls  atomic.Int64
	storedCalls  atomic.Int64
}

func newFakeCredsAdapter() *fakeCredsAdapter {
	return &fakeCredsAdapter{
		platform:    "woo",
		displayName: "Woo Test",
		capabilities: integration.Capabilities{
			ProductsRead:     true,
			ProductsWrite:    false,
			OrdersRead:       true,
			OrdersDetail:     true,
			FulfillmentWrite: false,
			AdsRead:          false,
		},
		fields: []integration.AuthField{
			{Key: "baseUrl", Label: "Store URL", Type: "url", Required: true},
			{Key: "apiKey", Label: "API Key", Type: "password", Required: true, Secret: true},
		},
	}
}

func (a *fakeCredsAdapter) Platform() string                       { return a.platform }
func (a *fakeCredsAdapter) DisplayName() string                    { return a.displayName }
func (a *fakeCredsAdapter) Capabilities() integration.Capabilities { return a.capabilities }
func (a *fakeCredsAdapter) AuthMethods() []integration.AuthMethodDescriptor {
	return []integration.AuthMethodDescriptor{
		{
			ID:     "api_key",
			Label:  "Woo API Key",
			Kind:   "credentials",
			Fields: a.fields,
		},
	}
}
func (a *fakeCredsAdapter) Readiness(integration.AuthConfig) (bool, string) { return true, "" }
func (a *fakeCredsAdapter) ListListings(context.Context, integration.ConnectionCredential, integration.ListingQuery) (integration.ListingPage, error) {
	return integration.ListingPage{}, nil
}
func (a *fakeCredsAdapter) GetListing(context.Context, integration.ConnectionCredential, string) (integration.ListingDetail, error) {
	return integration.ListingDetail{}, nil
}
func (a *fakeCredsAdapter) UpdateListing(context.Context, integration.ConnectionCredential, string, integration.ListingUpdate) error {
	return nil
}
func (a *fakeCredsAdapter) ListOrders(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error) {
	return integration.OrderPage{}, nil
}
func (a *fakeCredsAdapter) GetOrder(context.Context, integration.ConnectionCredential, string) (integration.OrderDetail, error) {
	return integration.Order{}, nil
}
func (a *fakeCredsAdapter) PushFulfillment(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error {
	return nil
}
func (a *fakeCredsAdapter) GetAdMetrics(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
	return integration.AdMetricsResult{}, nil
}
func (a *fakeCredsAdapter) VerifyCredentials(ctx context.Context, methodID string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
	a.verifyCalls.Add(1)
	if a.verifyFn != nil {
		return a.verifyFn(ctx, methodID, values)
	}
	cred := integration.ConnectionCredential{
		BaseURL: values["baseUrl"],
		APIKey:  values["apiKey"],
	}
	identity := integration.ShopIdentity{
		ShopExternalID: "woo-shop-1",
		ShopName:       "Woo Shop",
		Marketplace:    "US",
		Currency:       "USD",
	}
	return cred, identity, nil
}
func (a *fakeCredsAdapter) VerifyConnection(ctx context.Context, cred integration.ConnectionCredential) error {
	a.storedCalls.Add(1)
	if a.verifyConnFn != nil {
		return a.verifyConnFn(ctx, cred)
	}
	return nil
}

type testConnectEnv struct {
	t       *testing.T
	clock   *testClock
	secrets *fakeSecretStore
	repo    *store.Repository
	db      *sql.DB
	manager *Manager
}

func newTestConnectEnv(t *testing.T, adapter integration.ChannelAdapter, platforms []string, apiKeys map[string]string) *testConnectEnv {
	t.Helper()
	return newTestConnectEnvCustom(t, adapter, platforms, apiKeys, nil)
}

func newTestConnectEnvCustom(t *testing.T, adapter integration.ChannelAdapter, platforms []string, apiKeys map[string]string, customize func(*Config)) *testConnectEnv {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "connect.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	repo := store.New(db)
	clock := &testClock{now: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	secrets := newFakeSecretStore()
	cfg := Config{
		Registry:    integration.NewRegistry(adapter),
		Secrets:     secrets,
		Connections: repo,
		APIKeys:     apiKeys,
		Platforms:   platforms,
		RedirectURI: "http://127.0.0.1:47832/oauth/callback",
		ListenAddr:  "127.0.0.1:0",
		FlowTTL:     10 * time.Minute,
		Now:         clock.Now,
	}
	if customize != nil {
		customize(&cfg)
	}
	manager := NewManager(cfg)
	t.Cleanup(func() {
		_ = manager.Close()
		_ = db.Close()
	})
	return &testConnectEnv{t: t, clock: clock, secrets: secrets, repo: repo, db: db, manager: manager}
}

func testConnectAppCode(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected apperr code %s, got nil", want)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if ae.Code != want {
		t.Fatalf("error code = %s, want %s (%s)", ae.Code, want, ae.Message)
	}
	return ae
}

func testConnectState(t *testing.T, authorizeURL string) (string, string) {
	t.Helper()
	parsed, err := url.Parse(authorizeURL)
	if err != nil {
		t.Fatal(err)
	}
	q := parsed.Query()
	if q.Get("response_type") != "code" {
		t.Fatalf("response_type = %q", q.Get("response_type"))
	}
	if q.Get("client_id") == "" {
		t.Fatalf("missing client_id")
	}
	if q.Get("redirect_uri") == "" {
		t.Fatalf("missing redirect_uri")
	}
	if q.Get("scope") == "" {
		t.Fatalf("missing scope")
	}
	if q.Get("code_challenge_method") != "S256" {
		t.Fatalf("code_challenge_method = %q", q.Get("code_challenge_method"))
	}
	if q.Get("code_challenge") == "" {
		t.Fatalf("missing code_challenge")
	}
	state := q.Get("state")
	if state == "" {
		t.Fatalf("missing state")
	}
	return state, q.Get("code_challenge")
}

func callTestCallback(manager *Manager, method, path, rawQuery string) *httptest.ResponseRecorder {
	target := path
	if rawQuery != "" {
		target += "?" + rawQuery
	}
	req := httptest.NewRequest(method, target, nil)
	rec := httptest.NewRecorder()
	manager.CallbackHandler().ServeHTTP(rec, req)
	return rec
}

func listTestConnections(t *testing.T, repo *store.Repository) []store.Connection {
	t.Helper()
	conns, err := repo.ListConnections(context.Background(), store.ConnectionFilter{})
	if err != nil {
		t.Fatal(err)
	}
	return conns
}

func completeTestOAuthSingleShop(t *testing.T, env *testConnectEnv) Step {
	t.Helper()
	ctx := context.Background()
	started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatalf("start oauth: %v", err)
	}
	state, _ := testConnectState(t, started.AuthorizeURL)
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("callback status = %d body=%s", rec.Code, rec.Body.String())
	}
	session, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	if session.Status != flowStatusCompleted || session.Connection == nil {
		t.Fatalf("expected completed session, got %+v", session)
	}
	return session
}

func TestConnectOAuthMultiShopSelection(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	adapter.shops = []integration.ShopIdentity{
		{ShopExternalID: "shop-1", ShopName: "Alpha", Marketplace: "etsy", Currency: "USD"},
		{ShopExternalID: "shop-2", ShopName: "Beta", Marketplace: "etsy", Currency: "EUR"},
	}
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()

	started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if started.FlowID == "" || started.Platform != "etsy" || started.Status != flowStatusAwaitingOAuth || started.StepType != stepTypeOAuthAuthorize {
		t.Fatalf("unexpected start step: %+v", started)
	}
	if len(started.Scopes) != 2 || started.Scopes[0] != "shops_r" || started.Scopes[1] != "listings_r" {
		t.Fatalf("unexpected scopes: %+v", started.Scopes)
	}
	if !strings.Contains(started.AuthorizeURL, "client_id=app-key") || !strings.Contains(started.AuthorizeURL, "redirect_uri=") {
		t.Fatalf("authorizeUrl missing params: %s", started.AuthorizeURL)
	}
	state, challenge := testConnectState(t, started.AuthorizeURL)
	if challenge == "" {
		t.Fatal("empty challenge")
	}
	if adapter.lastChallenge != challenge || adapter.lastClientID != "app-key" {
		t.Fatalf("fake authorize params mismatch")
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("start must not persist connection or secret")
	}

	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("callback status = %d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "access-token-1") {
		t.Fatalf("callback leaked token in HTML")
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("awaiting_option must not persist connection or secret")
	}
	waiting, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if waiting.Status != flowStatusAwaitingOption || waiting.StepType != stepTypeSelectOption {
		t.Fatalf("expected awaiting_option, got %+v", waiting)
	}
	if len(waiting.Options) != 2 || waiting.Options[0].Value != "shop-1" || !strings.Contains(waiting.Options[1].Label, "Beta") || !strings.Contains(waiting.Options[1].Label, "etsy") {
		t.Fatalf("unexpected options: %+v", waiting.Options)
	}
	if waiting.Connection != nil {
		t.Fatalf("awaiting_option should not include connection")
	}

	if _, err := env.manager.Continue(ctx, ContinueInput{FlowID: started.FlowID, SelectedOption: "unknown"}); err == nil {
		t.Fatalf("expected invalid selection error")
	}
	completed, err := env.manager.Continue(ctx, ContinueInput{FlowID: started.FlowID, SelectedOption: "shop-2"})
	if err != nil {
		t.Fatalf("continue: %v", err)
	}
	if completed.Status != flowStatusCompleted || completed.StepType != stepTypeCompleted || completed.Connection == nil {
		t.Fatalf("unexpected completed step: %+v", completed)
	}
	conn := completed.Connection
	if conn.ID == "" || conn.Platform != "etsy" || conn.AuthMethod != "oauth2" || conn.ShopExternalID != "shop-2" ||
		conn.ShopName != "Beta" || conn.Marketplace != "etsy" || conn.Currency != "EUR" || conn.Status != "connected" {
		t.Fatalf("unexpected connection: %+v", conn)
	}
	if conn.TokenSecretRef == nil || *conn.TokenSecretRef != "ops:"+conn.ID {
		t.Fatalf("unexpected secret ref: %+v", conn.TokenSecretRef)
	}
	if conn.LastVerifiedAt == nil || *conn.LastVerifiedAt != env.clock.Now().Format(time.RFC3339) {
		t.Fatalf("unexpected lastVerifiedAt: %+v", conn.LastVerifiedAt)
	}
	if len(conn.Scopes) != 2 || conn.Scopes[0] != "shops_r" || conn.Scopes[1] != "listings_r" {
		t.Fatalf("unexpected connection scopes: %+v", conn.Scopes)
	}
	if !conn.Capabilities["productsRead"] || !conn.Capabilities["productsWrite"] || conn.Capabilities["adsRead"] {
		t.Fatalf("unexpected capabilities: %+v", conn.Capabilities)
	}
	raw := env.secrets.raw("ops:" + conn.ID)
	if raw == "" {
		t.Fatalf("secret bundle not stored at ops:%s", conn.ID)
	}
	var bundle credentialBundle
	if err := json.Unmarshal([]byte(raw), &bundle); err != nil {
		t.Fatalf("invalid secret bundle: %v", err)
	}
	if bundle.Kind != "oauth" || bundle.AccessToken != "access-token-1" || bundle.RefreshToken != "refresh-token-1" {
		t.Fatalf("unexpected bundle: %+v", bundle)
	}
	if bundle.ExpiresAt != env.clock.Now().Add(time.Hour).Unix() {
		t.Fatalf("expiresAt = %d, want %d", bundle.ExpiresAt, env.clock.Now().Add(time.Hour).Unix())
	}
	if strings.Contains(raw, "app-key") || bundle.APIKey != "" {
		t.Fatalf("oauth bundle must not contain env API key: %s", raw)
	}
	stored, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ShopExternalID != "shop-2" || stored.TokenSecretRef == nil || *stored.TokenSecretRef != *conn.TokenSecretRef {
		t.Fatalf("stored connection mismatch: %+v", stored)
	}

	cred, err := env.manager.Credential(ctx, *stored)
	if err != nil {
		t.Fatalf("credential: %v", err)
	}
	if cred.Platform != "etsy" || cred.ShopID != "shop-2" || cred.ShopName != "Beta" || cred.Marketplace != "etsy" ||
		cred.AccessToken != "access-token-1" || cred.RefreshToken != "refresh-token-1" || cred.APIKey != "app-key" {
		t.Fatalf("unexpected credential: %+v", cred)
	}

	replay := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if replay.Code == http.StatusOK {
		t.Fatalf("replayed state should fail")
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("replay changed persisted state")
	}
	cancelled, err := env.manager.Cancel(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelled {
		t.Fatalf("cancel completed flow should return false")
	}
}

func TestConnectOAuthSingleShopAndCallbackReplay(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	state, _ := testConnectState(t, started.AuthorizeURL)
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "access-token-1") || strings.Contains(rec.Body.String(), "refresh-token-1") {
		t.Fatalf("callback body leaked tokens")
	}
	session, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != flowStatusCompleted || session.Connection == nil || session.Connection.ShopExternalID != "shop-1" {
		t.Fatalf("unexpected session: %+v", session)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("expected one connection and secret")
	}
	replay := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if replay.Code != http.StatusBadRequest {
		t.Fatalf("replay status = %d, want 400", replay.Code)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("replay created extra records")
	}
	unknown := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state=unknown&code=auth-code")
	if unknown.Code != http.StatusBadRequest {
		t.Fatalf("unknown state status = %d", unknown.Code)
	}
	missingState := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "code=auth-code")
	if missingState.Code != http.StatusBadRequest {
		t.Fatalf("missing state status = %d", missingState.Code)
	}
	post := callTestCallback(env.manager, http.MethodPost, "/oauth/callback", "state="+state)
	if post.Code != http.StatusMethodNotAllowed {
		t.Fatalf("post status = %d", post.Code)
	}
	wrongPath := callTestCallback(env.manager, http.MethodGet, "/elsewhere", "")
	if wrongPath.Code != http.StatusNotFound {
		t.Fatalf("wrong path status = %d", wrongPath.Code)
	}
}

func TestConnectOAuthCallbackErrorsCancelAndReplay(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()

	started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	state, _ := testConnectState(t, started.AuthorizeURL)
	denied := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&error=access_denied&error_description=user+denied")
	if denied.Code != http.StatusBadRequest {
		t.Fatalf("denied status = %d", denied.Code)
	}
	session, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != flowStatusFailed || session.StepType != stepTypeFailed || session.ErrorCode != "access_denied" || session.ErrorMessage == "" {
		t.Fatalf("unexpected denied session: %+v", session)
	}
	if adapter.exchangeCalls.Load() != 0 || len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("denied callback should not exchange or persist")
	}

	// Token exchange failure scrubs secrets.
	adapter.exchangeFn = func(_ context.Context, clientID, _, code, _ string) (integration.OAuthToken, error) {
		return integration.OAuthToken{}, errors.New("exchange rejected code " + code + " client " + clientID)
	}
	failedStart, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	failedState, _ := testConnectState(t, failedStart.AuthorizeURL)
	failedRec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(failedState)+"&code=secret-code-xyz")
	if failedRec.Code != http.StatusBadRequest {
		t.Fatalf("exchange failure status = %d", failedRec.Code)
	}
	failedSession, err := env.manager.Session(ctx, failedStart.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if failedSession.Status != flowStatusFailed || failedSession.ErrorCode != "oauth_failed" {
		t.Fatalf("unexpected failed session: %+v", failedSession)
	}
	if strings.Contains(failedSession.ErrorMessage, "secret-code-xyz") || strings.Contains(failedSession.ErrorMessage, "app-key") {
		t.Fatalf("error leaked secrets: %s", failedSession.ErrorMessage)
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("exchange failure persisted data")
	}
	adapter.exchangeFn = nil

	// Cancel ignores later callbacks.
	cancelStart, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	cancelState, _ := testConnectState(t, cancelStart.AuthorizeURL)
	callsBefore := adapter.exchangeCalls.Load()
	ok, err := env.manager.Cancel(ctx, cancelStart.FlowID)
	if err != nil || !ok {
		t.Fatalf("cancel result ok=%v err=%v", ok, err)
	}
	cancelledSession, err := env.manager.Session(ctx, cancelStart.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelledSession.Status != flowStatusCancelled || cancelledSession.ErrorCode != "cancelled" || cancelledSession.AuthorizeURL != "" {
		t.Fatalf("unexpected cancelled session: %+v", cancelledSession)
	}
	late := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(cancelState)+"&code=auth-code")
	if late.Code == http.StatusOK {
		t.Fatalf("callback after cancel should fail")
	}
	afterCancel, err := env.manager.Session(ctx, cancelStart.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if afterCancel.Status != flowStatusCancelled {
		t.Fatalf("callback after cancel changed status: %+v", afterCancel)
	}
	if adapter.exchangeCalls.Load() != callsBefore || len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("callback after cancel should be ignored")
	}
	okAgain, err := env.manager.Cancel(ctx, cancelStart.FlowID)
	if err != nil || okAgain {
		t.Fatalf("second cancel ok=%v err=%v", okAgain, err)
	}
}

func TestConnectOAuthExpiryDefaultTTL(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnvCustom(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"}, func(cfg *Config) {
		cfg.FlowTTL = 0
	})
	ctx := context.Background()
	started, err := env.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err != nil {
		t.Fatal(err)
	}
	state, _ := testConnectState(t, started.AuthorizeURL)
	env.clock.Advance(9 * time.Minute)
	stillPending, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if stillPending.Status != flowStatusAwaitingOAuth {
		t.Fatalf("default ttl should still be pending at 9m: %+v", stillPending)
	}
	env.clock.Advance(2 * time.Minute)
	expired, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if expired.Status != flowStatusFailed || expired.ErrorCode != "flow_expired" || expired.AuthorizeURL != "" {
		t.Fatalf("expected expired failed step: %+v", expired)
	}
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code == http.StatusOK {
		t.Fatalf("expired callback should fail")
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("expired flow persisted data")
	}
}

func TestConnectOAuthReauthorize(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	original := session.Connection
	originalVerified := *original.LastVerifiedAt
	originalRef := *original.TokenSecretRef
	originalSecret := env.secrets.raw(originalRef)

	env.clock.Advance(5 * time.Minute)

	// Mismatched shop must fail without overwriting.
	adapter.shops = []integration.ShopIdentity{
		{ShopExternalID: "shop-other", ShopName: "Other", Marketplace: "etsy", Currency: "USD"},
	}
	adapter.token = integration.OAuthToken{AccessToken: "access-wrong", RefreshToken: "refresh-wrong", ExpiresIn: 3600, Scope: "shops_r"}
	reauth, err := env.manager.Reauthorize(ctx, original.ID)
	if err != nil {
		t.Fatalf("reauthorize start: %v", err)
	}
	if reauth.Status != flowStatusAwaitingOAuth || reauth.StepType != stepTypeOAuthAuthorize || reauth.AuthorizeURL == "" {
		t.Fatalf("unexpected reauth step: %+v", reauth)
	}
	state, _ := testConnectState(t, reauth.AuthorizeURL)
	mismatchRec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if mismatchRec.Code == http.StatusOK {
		t.Fatalf("mismatched reauth callback should fail")
	}
	mismatchSession, err := env.manager.Session(ctx, reauth.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if mismatchSession.Status != flowStatusFailed || mismatchSession.ErrorCode != "shop_mismatch" {
		t.Fatalf("unexpected mismatch session: %+v", mismatchSession)
	}
	unchanged, err := env.repo.GetConnection(ctx, original.ID)
	if err != nil {
		t.Fatal(err)
	}
	if unchanged.Status != "connected" || unchanged.ShopExternalID != original.ShopExternalID || *unchanged.LastVerifiedAt != originalVerified {
		t.Fatalf("mismatch changed connection: %+v", unchanged)
	}
	if env.secrets.raw(originalRef) != originalSecret {
		t.Fatalf("mismatch overwrote secret")
	}
	if len(listTestConnections(t, env.repo)) != 1 {
		t.Fatalf("mismatch created duplicate connection")
	}

	// Matching shop updates original connection and secret.
	env.clock.Advance(2 * time.Minute)
	adapter.shops = []integration.ShopIdentity{
		{ShopExternalID: original.ShopExternalID, ShopName: "Shop One Updated", Marketplace: "etsy", Currency: "USD"},
	}
	adapter.token = integration.OAuthToken{AccessToken: "access-2", RefreshToken: "refresh-2", ExpiresIn: 120, Scope: "shops_r"}
	reauth2, err := env.manager.Reauthorize(ctx, original.ID)
	if err != nil {
		t.Fatalf("second reauthorize: %v", err)
	}
	state2, _ := testConnectState(t, reauth2.AuthorizeURL)
	rec2 := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state2)+"&code=auth-code")
	if rec2.Code != http.StatusOK {
		t.Fatalf("reauth callback status=%d body=%s", rec2.Code, rec2.Body.String())
	}
	updatedSession, err := env.manager.Session(ctx, reauth2.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if updatedSession.Status != flowStatusCompleted || updatedSession.Connection == nil || updatedSession.Connection.ID != original.ID {
		t.Fatalf("unexpected reauth completion: %+v", updatedSession)
	}
	conns := listTestConnections(t, env.repo)
	if len(conns) != 1 {
		t.Fatalf("reauth created duplicate connection: %d", len(conns))
	}
	updated, err := env.repo.GetConnection(ctx, original.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Status != "connected" || updated.ShopName != "Shop One Updated" || updated.ShopExternalID != original.ShopExternalID {
		t.Fatalf("unexpected updated connection: %+v", updated)
	}
	if updated.TokenSecretRef == nil || *updated.TokenSecretRef != originalRef {
		t.Fatalf("secret ref changed: %+v", updated.TokenSecretRef)
	}
	if len(updated.Scopes) != 1 || updated.Scopes[0] != "shops_r" {
		t.Fatalf("scopes not updated: %+v", updated.Scopes)
	}
	if updated.LastVerifiedAt == nil || *updated.LastVerifiedAt != env.clock.Now().Format(time.RFC3339) {
		t.Fatalf("lastVerifiedAt not updated: %+v", updated.LastVerifiedAt)
	}
	var bundle credentialBundle
	if err := json.Unmarshal([]byte(env.secrets.raw(originalRef)), &bundle); err != nil {
		t.Fatal(err)
	}
	if bundle.AccessToken != "access-2" || bundle.RefreshToken != "refresh-2" || bundle.ExpiresAt != env.clock.Now().Add(120*time.Second).Unix() {
		t.Fatalf("unexpected refreshed bundle after reauth: %+v", bundle)
	}
}

func TestConnectOAuthReauthorizeMultipleShopsAndNonOAuth(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	original := session.Connection

	adapter.shops = []integration.ShopIdentity{
		{ShopExternalID: original.ShopExternalID, ShopName: "Shop One", Marketplace: "etsy", Currency: "USD"},
		{ShopExternalID: "shop-other", ShopName: "Other", Marketplace: "etsy", Currency: "USD"},
	}
	reauth, err := env.manager.Reauthorize(ctx, original.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, _ := testConnectState(t, reauth.AuthorizeURL)
	rec := callTestCallback(env.manager, http.MethodGet, "/oauth/callback", "state="+url.QueryEscape(state)+"&code=auth-code")
	if rec.Code != http.StatusOK {
		t.Fatalf("callback status=%d", rec.Code)
	}
	waiting, err := env.manager.Session(ctx, reauth.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if waiting.Status != flowStatusAwaitingOption || len(waiting.Options) != 2 {
		t.Fatalf("expected awaiting_option options: %+v", waiting)
	}
	wrongSelection, err := env.manager.Continue(ctx, ContinueInput{FlowID: reauth.FlowID, SelectedOption: "shop-other"})
	if err != nil {
		t.Fatalf("continue wrong selection: %v", err)
	}
	if wrongSelection.Status != flowStatusFailed || wrongSelection.ErrorCode != "shop_mismatch" {
		t.Fatalf("expected shop_mismatch failure: %+v", wrongSelection)
	}
	if len(listTestConnections(t, env.repo)) != 1 {
		t.Fatalf("wrong selection created connection")
	}
	still, err := env.repo.GetConnection(ctx, original.ID)
	if err != nil {
		t.Fatal(err)
	}
	if still.ShopExternalID != original.ShopExternalID || still.ShopName != original.ShopName {
		t.Fatalf("wrong selection changed connection: %+v", still)
	}

	// Non-OAuth connection Reauthorize returns explicit error.
	ref := "ops:" + original.ID
	apiConn, err := env.repo.UpsertConnection(ctx, store.Connection{
		ID:             "conn_apikey",
		Platform:       "etsy",
		AuthMethod:     "api_key",
		ShopExternalID: "apikey-shop",
		ShopName:       "API Shop",
		Marketplace:    "etsy",
		Status:         "connected",
		TokenSecretRef: &ref,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = env.manager.Reauthorize(ctx, apiConn.ID)
	ae := testConnectAppCode(t, err, apperr.CodeInvalidInput)
	if !strings.Contains(strings.ToLower(ae.Message), "oauth") {
		t.Fatalf("expected explicit oauth message, got %q", ae.Message)
	}
}

func TestConnectCredentialsFlow(t *testing.T) {
	adapter := newFakeCredsAdapter()
	env := newTestConnectEnv(t, adapter, []string{"woo"}, nil)
	ctx := context.Background()

	started, err := env.manager.Start(ctx, StartInput{Platform: "woo"})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if started.FlowID == "" || started.Status != flowStatusAwaitingCredentials || started.StepType != stepTypeCredentials || started.Platform != "woo" {
		t.Fatalf("unexpected step: %+v", started)
	}
	if len(started.Fields) != 2 || started.Fields[0].Key != "baseUrl" || started.Fields[1].Key != "apiKey" || !started.Fields[1].Secret {
		t.Fatalf("unexpected fields: %+v", started.Fields)
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("awaiting credentials must not persist")
	}

	missing, err := env.manager.Continue(ctx, ContinueInput{FlowID: started.FlowID, Values: map[string]string{"baseUrl": "https://woo.test"}})
	if err != nil {
		t.Fatalf("continue missing: %v", err)
	}
	if missing.Status != flowStatusFailed || missing.ErrorCode != "invalid_input" || !strings.Contains(missing.ErrorMessage, "apiKey") {
		t.Fatalf("unexpected missing step: %+v", missing)
	}
	if adapter.verifyCalls.Load() != 0 {
		t.Fatalf("invalid form should not call verifier")
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("failed credentials persisted")
	}
	session, err := env.manager.Session(ctx, started.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != flowStatusFailed {
		t.Fatalf("session should be failed: %+v", session)
	}

	// Start with credentials verifies and persists only after success.
	direct, err := env.manager.Start(ctx, StartInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://woo.test", "apiKey": "user-key-123"},
	})
	if err != nil {
		t.Fatalf("start with credentials: %v", err)
	}
	if direct.Status != flowStatusCompleted || direct.StepType != stepTypeCompleted || direct.Connection == nil {
		t.Fatalf("unexpected direct step: %+v", direct)
	}
	conn := direct.Connection
	if conn.ID == "" || conn.Platform != "woo" || conn.AuthMethod != "api_key" || conn.ShopExternalID != "woo-shop-1" ||
		conn.ShopName != "Woo Shop" || conn.Marketplace != "US" || conn.Currency != "USD" || conn.Status != "connected" {
		t.Fatalf("unexpected connection: %+v", conn)
	}
	if conn.TokenSecretRef == nil || *conn.TokenSecretRef != "ops:"+conn.ID {
		t.Fatalf("unexpected ref: %+v", conn.TokenSecretRef)
	}
	if !conn.Capabilities["productsRead"] || conn.Capabilities["productsWrite"] || !conn.Capabilities["ordersRead"] {
		t.Fatalf("unexpected capabilities: %+v", conn.Capabilities)
	}
	raw := env.secrets.raw("ops:" + conn.ID)
	if raw == "" {
		t.Fatalf("missing secret bundle")
	}
	stepJSON, _ := json.Marshal(direct)
	if strings.Contains(string(stepJSON), "user-key-123") {
		t.Fatalf("step leaked secret value")
	}
	cred, err := env.manager.Credential(ctx, *conn)
	if err != nil {
		t.Fatalf("credential: %v", err)
	}
	if cred.Platform != "woo" || cred.ShopID != "woo-shop-1" || cred.ShopName != "Woo Shop" || cred.Marketplace != "US" ||
		cred.BaseURL != "https://woo.test" || cred.APIKey != "user-key-123" {
		t.Fatalf("unexpected restored credential: %+v", cred)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("expected one connection and secret")
	}

	// Continue from awaiting_credentials with the same natural key conflicts and
	// must not create an orphan secret or overwrite the existing connection.
	started2, err := env.manager.Start(ctx, StartInput{Platform: "woo"})
	if err != nil {
		t.Fatal(err)
	}
	completed2, err := env.manager.Continue(ctx, ContinueInput{FlowID: started2.FlowID, Values: map[string]string{
		"baseUrl": "https://woo2.test", "apiKey": "user-key-456",
	}})
	if err != nil {
		t.Fatalf("continue duplicate: %v", err)
	}
	if completed2.Status != flowStatusFailed || completed2.StepType != stepTypeFailed || completed2.ErrorCode != "conflict" || completed2.Connection != nil {
		t.Fatalf("unexpected duplicate completion: %+v", completed2)
	}
	if len(listTestConnections(t, env.repo)) != 1 || env.secrets.count() != 1 {
		t.Fatalf("duplicate credential flow changed connections=%d secrets=%d", len(listTestConnections(t, env.repo)), env.secrets.count())
	}
	stillCred, err := env.manager.Credential(ctx, *conn)
	if err != nil {
		t.Fatalf("credential after duplicate: %v", err)
	}
	if stillCred.BaseURL != "https://woo.test" || stillCred.APIKey != "user-key-123" {
		t.Fatalf("duplicate overwrote original credential: %+v", stillCred)
	}
}

func TestConnectCredentialVerificationFailureRedactsSecrets(t *testing.T) {
	adapter := newFakeCredsAdapter()
	adapter.verifyFn = func(_ context.Context, methodID string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
		return integration.ConnectionCredential{}, integration.ShopIdentity{}, errors.New("bad credentials apiKey=" + values["apiKey"] + " base=" + values["baseUrl"] + " method=" + methodID)
	}
	env := newTestConnectEnv(t, adapter, []string{"woo"}, nil)
	ctx := context.Background()
	step, err := env.manager.Start(ctx, StartInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://bad.test", "apiKey": "super-secret-key"},
	})
	if err != nil {
		t.Fatalf("start failure should return failed step, got err %v", err)
	}
	if step.Status != flowStatusFailed || step.StepType != stepTypeFailed || step.ErrorCode != "verification_failed" || step.Connection != nil {
		t.Fatalf("unexpected failed step: %+v", step)
	}
	if strings.Contains(step.ErrorMessage, "super-secret-key") || strings.Contains(step.ErrorMessage, "https://bad.test") {
		t.Fatalf("failure leaked credential values: %s", step.ErrorMessage)
	}
	if !strings.Contains(step.ErrorMessage, "[redacted]") {
		t.Fatalf("expected redaction marker in %q", step.ErrorMessage)
	}
	if len(listTestConnections(t, env.repo)) != 0 || env.secrets.count() != 0 {
		t.Fatalf("failed verification persisted data")
	}
	session, err := env.manager.Session(ctx, step.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != flowStatusFailed {
		t.Fatalf("session status = %s", session.Status)
	}
}

func TestConnectCredentialRefreshSingleFlightAndFailure(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	adapter.token = integration.OAuthToken{AccessToken: "old-access", RefreshToken: "refresh-old", ExpiresIn: 10, Scope: "shops_r"}
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	conn := *session.Connection

	started := make(chan struct{})
	release := make(chan struct{})
	adapter.refreshFn = func(_ context.Context, clientID, refreshToken string) (integration.OAuthToken, error) {
		close(started)
		<-release
		return integration.OAuthToken{
			AccessToken:  "refreshed-access",
			RefreshToken: "refreshed-refresh",
			ExpiresIn:    3600,
			Scope:        "shops_r",
		}, nil
	}
	const workers = 4
	results := make([]integration.ConnectionCredential, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			cred, err := env.manager.Credential(ctx, conn)
			results[idx] = cred
			errs[idx] = err
		}(i)
	}
	<-started
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if adapter.refreshCalls.Load() != 1 {
		t.Fatalf("refresh calls = %d, want 1", adapter.refreshCalls.Load())
	}
	if adapter.refreshClient != "app-key" || adapter.refreshToken != "refresh-old" {
		t.Fatalf("unexpected refresh args client=%q refresh=%q", adapter.refreshClient, adapter.refreshToken)
	}
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("worker %d credential error: %v", i, errs[i])
		}
		if results[i].AccessToken != "refreshed-access" || results[i].RefreshToken != "refreshed-refresh" || results[i].APIKey != "app-key" || results[i].ShopID != "shop-1" {
			t.Fatalf("worker %d unexpected cred: %+v", i, results[i])
		}
	}
	var refreshed credentialBundle
	if err := json.Unmarshal([]byte(env.secrets.raw(*conn.TokenSecretRef)), &refreshed); err != nil {
		t.Fatal(err)
	}
	if refreshed.AccessToken != "refreshed-access" || refreshed.RefreshToken != "refreshed-refresh" || refreshed.ExpiresAt != env.clock.Now().Add(time.Hour).Unix() {
		t.Fatalf("unexpected refreshed bundle: %+v", refreshed)
	}

	// Refresh failure returns explicit unauthorized error and does not leak secrets.
	adapter2 := newFakeOAuthAdapter()
	adapter2.platform = "etsy"
	adapter2.token = integration.OAuthToken{AccessToken: "old-access-2", RefreshToken: "refresh-secret-2", ExpiresIn: 10, Scope: "shops_r"}
	adapter2.shops = []integration.ShopIdentity{{ShopExternalID: "shop-2", ShopName: "Two", Marketplace: "etsy", Currency: "USD"}}
	env2 := newTestConnectEnv(t, adapter2, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	session2 := completeTestOAuthSingleShop(t, env2)
	conn2 := *session2.Connection
	adapter2.refreshFn = func(_ context.Context, clientID, refreshToken string) (integration.OAuthToken, error) {
		return integration.OAuthToken{}, errors.New("refresh denied for " + refreshToken + " client " + clientID)
	}
	_, err := env2.manager.Credential(ctx, conn2)
	ae := testConnectAppCode(t, err, apperr.CodeUnauthorized)
	if !strings.Contains(strings.ToLower(ae.Message), "reauth") || strings.Contains(ae.Message, "refresh-secret-2") || strings.Contains(ae.Message, "app-key") {
		t.Fatalf("unexpected refresh failure message: %q", ae.Message)
	}
	rawBefore := env2.secrets.raw(*conn2.TokenSecretRef)
	var still credentialBundle
	if err := json.Unmarshal([]byte(rawBefore), &still); err != nil {
		t.Fatal(err)
	}
	if still.AccessToken != "old-access-2" || still.RefreshToken != "refresh-secret-2" {
		t.Fatalf("refresh failure modified secret: %+v", still)
	}

	// Missing secret returns explicit unauthorized error.
	missingRef := "ops:missing"
	missingConn := conn
	missingConn.TokenSecretRef = &missingRef
	_, err = env.manager.Credential(ctx, missingConn)
	testConnectAppCode(t, err, apperr.CodeUnauthorized)
	missingConn.TokenSecretRef = nil
	_, err = env.manager.Credential(ctx, missingConn)
	testConnectAppCode(t, err, apperr.CodeUnauthorized)
}

func TestConnectVerifyConnection(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()
	session := completeTestOAuthSingleShop(t, env)
	conn := *session.Connection
	initialVerified := *conn.LastVerifiedAt

	env.clock.Advance(3 * time.Minute)
	verifiedAt := env.clock.Now().Format(time.RFC3339)
	verified, err := env.manager.Verify(ctx, conn.ID)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if verified.Status != "connected" || verified.LastError != nil || verified.LastVerifiedAt == nil || *verified.LastVerifiedAt != verifiedAt {
		t.Fatalf("unexpected verified connection: %+v", verified)
	}
	if verifiedAt == initialVerified {
		t.Fatalf("expected lastVerifiedAt to change")
	}

	// Shop mismatch marks error and keeps previous verification timestamp.
	adapter.shops = []integration.ShopIdentity{{ShopExternalID: "shop-different", ShopName: "Other", Marketplace: "etsy", Currency: "USD"}}
	env.clock.Advance(1 * time.Minute)
	_, err = env.manager.Verify(ctx, conn.ID)
	if err == nil {
		t.Fatalf("expected mismatch error")
	}
	failed, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if failed.Status != "error" || failed.LastError == nil || *failed.LastError == "" || failed.LastVerifiedAt == nil || *failed.LastVerifiedAt != verifiedAt {
		t.Fatalf("unexpected mismatch connection state: %+v", failed)
	}

	// Unauthorized discovery error marks needs_reauth.
	adapter.discoverFn = func(context.Context, integration.ConnectionCredential) ([]integration.ShopIdentity, error) {
		return nil, apperr.New(apperr.CodeUnauthorized, "token rejected", apperr.WithRetryable(false))
	}
	env.clock.Advance(1 * time.Minute)
	_, err = env.manager.Verify(ctx, conn.ID)
	testConnectAppCode(t, err, apperr.CodeUnauthorized)
	needsReauth, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if needsReauth.Status != "needs_reauth" || needsReauth.LastError == nil || !strings.Contains(*needsReauth.LastError, "token rejected") {
		t.Fatalf("unexpected needs_reauth state: %+v", needsReauth)
	}

	// Refresh failure marks needs_reauth during Verify.
	adapter.discoverFn = nil
	adapter.shops = []integration.ShopIdentity{{ShopExternalID: "shop-short", ShopName: "Short", Marketplace: "etsy", Currency: "USD"}}
	adapter.token = integration.OAuthToken{AccessToken: "short-access", RefreshToken: "short-refresh", ExpiresIn: 5, Scope: "shops_r"}
	shortSession := completeTestOAuthSingleShop(t, env)
	shortConn := *shortSession.Connection
	adapter.shops = []integration.ShopIdentity{{ShopExternalID: "shop-1", ShopName: "Shop One", Marketplace: "etsy", Currency: "USD"}}
	adapter.refreshFn = func(context.Context, string, string) (integration.OAuthToken, error) {
		return integration.OAuthToken{}, errors.New("refresh broken")
	}
	_, err = env.manager.Verify(ctx, shortConn.ID)
	testConnectAppCode(t, err, apperr.CodeUnauthorized)
	refreshFailed, err := env.repo.GetConnection(ctx, shortConn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if refreshFailed.Status != "needs_reauth" || refreshFailed.LastError == nil || *refreshFailed.LastError == "" {
		t.Fatalf("unexpected refresh failed state: %+v", refreshFailed)
	}

	// Readiness false marks error.
	adapter.refreshFn = nil
	adapter.readyFn = func(integration.AuthConfig) (bool, string) { return false, "ETSY_API_KEY is not configured" }
	env.clock.Advance(1 * time.Minute)
	_, err = env.manager.Verify(ctx, conn.ID)
	testConnectAppCode(t, err, apperr.CodeInvalidInput)
	notReady, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if notReady.Status != "error" || notReady.LastError == nil || !strings.Contains(*notReady.LastError, "ETSY_API_KEY") {
		t.Fatalf("unexpected not ready state: %+v", notReady)
	}
	adapter.readyFn = nil

	if _, err := env.manager.Verify(ctx, ""); err == nil {
		t.Fatalf("expected invalid input for empty connection id")
	}
	_, err = env.manager.Verify(ctx, "missing-id")
	testConnectAppCode(t, err, apperr.CodeNotFound)
}

func TestConnectVerifyCredentialsAdapter(t *testing.T) {
	adapter := newFakeCredsAdapter()
	env := newTestConnectEnv(t, adapter, []string{"woo"}, nil)
	ctx := context.Background()
	step, err := env.manager.Start(ctx, StartInput{
		Platform:    "woo",
		Credentials: map[string]string{"baseUrl": "https://woo.test", "apiKey": "key-verify"},
	})
	if err != nil {
		t.Fatal(err)
	}
	conn := *step.Connection

	env.clock.Advance(2 * time.Minute)
	verified, err := env.manager.Verify(ctx, conn.ID)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if verified.Status != "connected" || verified.LastError != nil || verified.LastVerifiedAt == nil || *verified.LastVerifiedAt != env.clock.Now().Format(time.RFC3339) {
		t.Fatalf("unexpected verified: %+v", verified)
	}
	if adapter.storedCalls.Load() != 1 {
		t.Fatalf("stored verifier calls = %d", adapter.storedCalls.Load())
	}

	adapter.verifyConnFn = func(_ context.Context, cred integration.ConnectionCredential) error {
		if cred.APIKey != "key-verify" || cred.BaseURL != "https://woo.test" {
			return errors.New("credential not restored")
		}
		return errors.New("stored credential rejected key-verify")
	}
	env.clock.Advance(1 * time.Minute)
	_, err = env.manager.Verify(ctx, conn.ID)
	if err == nil {
		t.Fatalf("expected verify error")
	}
	failed, err := env.repo.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if failed.Status != "error" || failed.LastError == nil || strings.Contains(*failed.LastError, "key-verify") {
		t.Fatalf("unexpected failed credential state: %+v", failed)
	}
}

func TestConnectVerifyRedactsCredentialMapValues(t *testing.T) {
	adapter := newFakeCredsAdapter()
	adapter.platform = "amazon"
	adapter.verifyFn = func(_ context.Context, _ string, values map[string]string) (integration.ConnectionCredential, integration.ShopIdentity, error) {
		credentials := make(map[string]string, len(values))
		for key, value := range values {
			credentials[key] = value
		}
		cred := integration.ConnectionCredential{
			Platform:    "amazon",
			ShopID:      "amazon-seller",
			Marketplace: "ATVPDKIKX0DER",
			BaseURL:     values["baseUrl"],
			APIKey:      values["apiKey"],
			Credentials: credentials,
		}
		identity := integration.ShopIdentity{
			ShopExternalID: "amazon-seller",
			ShopName:       "Amazon Seller",
			Marketplace:    "ATVPDKIKX0DER",
			Currency:       "USD",
		}
		return cred, identity, nil
	}
	env := newTestConnectEnv(t, adapter, []string{"amazon"}, nil)
	ctx := context.Background()
	credentialValues := map[string]string{
		"baseUrl":         "https://amazon-credential-base-value.example",
		"apiKey":          "amazon-credential-api-key-value",
		"clientSecret":    "amazon-credential-client-secret-value",
		"refreshToken":    "amazon-credential-refresh-value",
		"secretAccessKey": "amazon-credential-access-secret-value",
	}
	step, err := env.manager.Start(ctx, StartInput{Platform: "amazon", Credentials: credentialValues})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if step.Status != flowStatusCompleted || step.Connection == nil {
		t.Fatalf("unexpected start step: %+v", step)
	}
	conn := *step.Connection
	adapter.verifyConnFn = func(_ context.Context, cred integration.ConnectionCredential) error {
		return errors.New("amazon verification failed" +
			" clientSecret=" + cred.Credentials["clientSecret"] +
			" secretAccessKey=" + cred.Credentials["secretAccessKey"] +
			" apiKey=" + cred.Credentials["apiKey"] +
			" base=" + cred.BaseURL)
	}
	_, err = env.manager.Verify(ctx, conn.ID)
	if err == nil {
		t.Fatal("expected verify error")
	}
	failed, repoErr := env.repo.GetConnection(ctx, conn.ID)
	if repoErr != nil {
		t.Fatal(repoErr)
	}
	if failed.Status != "error" || failed.LastError == nil {
		t.Fatalf("unexpected failed connection state: %+v", failed)
	}
	if !strings.Contains(*failed.LastError, "[redacted]") {
		t.Fatalf("expected redaction marker in last error: %q", *failed.LastError)
	}
	for key, value := range credentialValues {
		if strings.Contains(*failed.LastError, value) {
			t.Fatalf("last error leaked %s value %q: %q", key, value, *failed.LastError)
		}
		if err != nil && strings.Contains(err.Error(), value) {
			t.Fatalf("verify error leaked %s value %q: %q", key, value, err.Error())
		}
	}
}

func TestConnectManagerHelpersAndValidation(t *testing.T) {
	adapter := newFakeOAuthAdapter()
	env := newTestConnectEnv(t, adapter, []string{"etsy", "missing"}, map[string]string{"etsy": "app-key"})
	ctx := context.Background()

	platforms := env.manager.Platforms()
	platforms[0] = "changed"
	if env.manager.Platforms()[0] != "etsy" {
		t.Fatalf("Platforms should return a copy")
	}
	if _, ok := env.manager.Adapter("ETSY"); !ok {
		t.Fatalf("Adapter should resolve platform case-insensitively")
	}
	if _, ok := env.manager.Adapter("unknown"); ok {
		t.Fatalf("expected unknown adapter to be missing")
	}
	if env.manager.APIKey("ETSY") != "app-key" || env.manager.APIKey("unknown") != "" {
		t.Fatalf("unexpected APIKey result")
	}
	if ready, reason := env.manager.Readiness("etsy"); !ready || reason != "" {
		t.Fatalf("unexpected etsy readiness ready=%v reason=%q", ready, reason)
	}
	if ready, reason := env.manager.Readiness("unknown"); ready || reason == "" {
		t.Fatalf("unexpected unknown readiness ready=%v reason=%q", ready, reason)
	}

	if _, err := env.manager.Start(ctx, StartInput{}); err == nil {
		t.Fatalf("expected error for empty platform")
	}
	if _, err := env.manager.Start(ctx, StartInput{Platform: "unknown"}); err == nil {
		t.Fatalf("expected error for unknown platform")
	}
	if _, err := env.manager.Start(ctx, StartInput{Platform: "etsy", AuthMethod: "nope"}); err == nil {
		t.Fatalf("expected error for unknown auth method")
	}
	if _, err := env.manager.Continue(ctx, ContinueInput{}); err == nil {
		t.Fatalf("expected error for empty flow id")
	}
	if _, err := env.manager.Session(ctx, "missing"); err == nil {
		t.Fatalf("expected error for missing session")
	} else {
		testConnectAppCode(t, err, apperr.CodeNotFound)
	}
	if _, err := env.manager.Cancel(ctx, ""); err == nil {
		t.Fatalf("expected error for empty cancel id")
	}
	if _, err := env.manager.Reauthorize(ctx, ""); err == nil {
		t.Fatalf("expected error for empty reauthorize id")
	}
	if err := env.manager.ForgetSecret(ctx, ""); err == nil {
		t.Fatalf("expected error for empty secret ref")
	}

	// Readiness false returns failed step plus error.
	notReady := newFakeOAuthAdapter()
	env2 := newTestConnectEnv(t, notReady, []string{"etsy"}, nil)
	step, err := env2.manager.Start(ctx, StartInput{Platform: "etsy"})
	if err == nil {
		t.Fatalf("expected readiness error")
	}
	testConnectAppCode(t, err, apperr.CodeInvalidInput)
	if step.Status != flowStatusFailed || step.StepType != stepTypeFailed || step.ErrorCode != "platform_unavailable" || !strings.Contains(step.ErrorMessage, "ETSY_API_KEY") {
		t.Fatalf("unexpected not ready step: %+v", step)
	}
	if ready, reason := env2.manager.Readiness("etsy"); ready || reason != "ETSY_API_KEY is not configured" {
		t.Fatalf("unexpected readiness false result ready=%v reason=%q", ready, reason)
	}

	// Credentials reconnect is rejected.
	creds := newFakeCredsAdapter()
	env3 := newTestConnectEnv(t, creds, []string{"woo"}, nil)
	if _, err := env3.manager.Start(ctx, StartInput{Platform: "woo", ReconnectConnectionID: "conn-x"}); err == nil {
		t.Fatalf("expected reconnect rejection for credentials")
	}
	if _, err := env3.manager.Continue(ctx, ContinueInput{FlowID: "missing", Values: map[string]string{"baseUrl": "x"}}); err == nil {
		t.Fatalf("expected not found continue")
	} else {
		testConnectAppCode(t, err, apperr.CodeNotFound)
	}

	// ForgetSecret removes stored secret.
	if err := env.secrets.Set(ctx, "custom:ref", "value"); err != nil {
		t.Fatal(err)
	}
	if err := env.manager.ForgetSecret(ctx, "custom:ref"); err != nil {
		t.Fatal(err)
	}
	if env.secrets.has("custom:ref") {
		t.Fatalf("ForgetSecret did not delete secret")
	}
}
