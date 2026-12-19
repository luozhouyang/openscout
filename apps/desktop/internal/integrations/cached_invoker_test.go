package integrations

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache/sqlite"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
)

type invokerAdapter struct {
	calls   atomic.Int64
	mu      sync.Mutex
	fetched time.Time
	failErr error
	block   chan struct{}
	payload []byte
	cost    float64
}

func (a *invokerAdapter) ProviderID() string     { return "anyapi" }
func (a *invokerAdapter) AdapterVersion() string { return "1" }
func (a *invokerAdapter) TestConnection(context.Context, TestConnectionRequest) (TestConnectionResult, error) {
	return TestConnectionResult{}, nil
}
func (a *invokerAdapter) Invoke(_ context.Context, _ ProviderCallRequest) (ProviderCallResponse, error) {
	a.calls.Add(1)
	if a.block != nil {
		<-a.block
	}
	if a.failErr != nil {
		return ProviderCallResponse{}, a.failErr
	}
	return ProviderCallResponse{Payload: a.payload, CostUSD: a.cost, FetchedAt: a.fetched}, nil
}

type invokerCreds struct{ secret string }

func (c *invokerCreds) Has(context.Context, string, string) (bool, error)   { return c.secret != "", nil }
func (c *invokerCreds) Get(context.Context, string, string) (string, error) { return c.secret, nil }
func (c *invokerCreds) Set(context.Context, string, string, string) error   { return nil }
func (c *invokerCreds) Delete(context.Context, string, string) error        { return nil }
func (c *invokerCreds) Fingerprint(_ context.Context, providerID, credential string) (string, error) {
	return providerID + ":" + credential, nil
}

type invokerPolicy struct{ policy cache.Policy }

func (p invokerPolicy) ResolvePolicy(cache.PolicyRequest) cache.Policy { return p.policy }

func newCachedInvokerForTest(t *testing.T, adapter *invokerAdapter, creds *invokerCreds, policy cache.Policy) (*CachedInvoker, *connections.Repository) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "invoker.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	repo := connections.NewRepository(db)
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	if err := repo.Create(context.Background(), connections.Record{
		ID: "int_1", ProviderID: "anyapi", Label: "AnyAPI", Enabled: true, CacheEnabled: true,
		ConfigJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	cacheSvc := cache.NewService(sqlite.NewStore(db), cache.ServiceOptions{Now: func() time.Time { return now }, MaxBytes: 1 << 20})
	invoker := NewCachedInvoker(CachedInvokerOptions{
		Connections: repo, Credentials: creds, Catalog: cat, Adapters: NewRegistry(adapter),
		Cache: cacheSvc, Policy: invokerPolicy{policy: policy}, Now: func() time.Time { return now },
	})
	return invoker, repo
}

func TestCachedInvokerCacheHitAndProvenance(t *testing.T) {
	ctx := context.Background()
	fetched := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	adapter := &invokerAdapter{payload: []byte(`{"output":{"ok":true}}`), cost: 0.005, fetched: fetched}
	creds := &invokerCreds{secret: "aa_live_secret"}
	policy := cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: time.Hour}
	invoker, _ := newCachedInvokerForTest(t, adapter, creds, policy)
	req := InvocationRequest{ConnectionID: "int_1", Operation: "run", Target: "tiktok.profile", Input: map[string]any{"handle": "cristiano"}}
	first, err := invoker.Call(ctx, req)
	if err != nil || first.Cached || adapter.calls.Load() != 1 || string(first.Payload) != `{"output":{"ok":true}}` {
		t.Fatalf("first = %+v err=%v calls=%d", first, err, adapter.calls.Load())
	}
	second, err := invoker.Call(ctx, req)
	if err != nil || !second.Cached || adapter.calls.Load() != 1 {
		t.Fatalf("second = %+v err=%v calls=%d", second, err, adapter.calls.Load())
	}
	if !second.FetchedAt.Equal(fetched) || second.OriginalCostUSD != 0.005 || second.SavedUSD != 0.005 || second.CachedAt == nil {
		t.Fatalf("provenance = %+v", second)
	}
	// Different input => miss.
	req.Input = map[string]any{"handle": "other"}
	if _, err := invoker.Call(ctx, req); err != nil || adapter.calls.Load() != 2 {
		t.Fatalf("different input calls = %d err=%v", adapter.calls.Load(), err)
	}
	// Force refresh => bypass hit and overwrite.
	req.ForceRefresh = true
	if fresh, err := invoker.Call(ctx, req); err != nil || fresh.Cached || adapter.calls.Load() != 3 {
		t.Fatalf("force refresh = %+v err=%v calls=%d", fresh, err, adapter.calls.Load())
	}
	// NoCache => never read or write.
	req.ForceRefresh = false
	req.NoCache = true
	if _, err := invoker.Call(ctx, req); err != nil || adapter.calls.Load() != 4 {
		t.Fatalf("no cache calls = %d err=%v", adapter.calls.Load(), err)
	}
	// Credential change => new credentialScope, cache miss.
	creds.secret = "aa_live_new"
	req.NoCache = false
	prev := adapter.calls.Load()
	if _, err := invoker.Call(ctx, req); err != nil || adapter.calls.Load() != prev+1 {
		t.Fatalf("credential change should miss: calls=%d err=%v", adapter.calls.Load(), err)
	}
}

func TestCachedInvokerDoesNotCacheErrorsAndCoalescesConcurrent(t *testing.T) {
	ctx := context.Background()
	fetched := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	errorAdapter := &invokerAdapter{payload: []byte(`{"output":{}}`), fetched: fetched, failErr: apperr.New(CodeUpstreamError, "upstream failed")}
	invoker, _ := newCachedInvokerForTest(t, errorAdapter, &invokerCreds{secret: "k"}, cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: time.Hour})
	req := InvocationRequest{ConnectionID: "int_1", Operation: "run", Target: "t", Input: map[string]any{"a": 1}}
	for i := 0; i < 2; i++ {
		if _, err := invoker.Call(ctx, req); err == nil {
			t.Fatal("expected upstream error")
		}
	}
	if errorAdapter.calls.Load() != 2 {
		t.Fatalf("errors must not be cached, calls=%d", errorAdapter.calls.Load())
	}

	block := make(chan struct{})
	concurrentAdapter := &invokerAdapter{payload: []byte(`{"output":{"n":1}}`), fetched: fetched, block: block}
	concurrentInvoker, _ := newCachedInvokerForTest(t, concurrentAdapter, &invokerCreds{secret: "k"}, cache.Policy{Cacheable: true, Class: cache.TTLShort, TTL: time.Hour})
	var wg sync.WaitGroup
	results := make([]InvocationResult, 5)
	errs := make([]error, 5)
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			results[index], errs[index] = concurrentInvoker.Call(ctx, req)
		}(i)
	}
	time.Sleep(20 * time.Millisecond)
	close(block)
	wg.Wait()
	for i, err := range errs {
		if err != nil || string(results[i].Payload) != `{"output":{"n":1}}` {
			t.Fatalf("result %d = %+v err=%v", i, results[i], err)
		}
	}
	if concurrentAdapter.calls.Load() != 1 {
		t.Fatalf("concurrent same-key calls = %d, want 1", concurrentAdapter.calls.Load())
	}
	// Non-cacheable policy bypasses cache.
	nonCacheInvoker, _ := newCachedInvokerForTest(t, concurrentAdapter, &invokerCreds{secret: "k"}, cache.Policy{Cacheable: false})
	if _, err := nonCacheInvoker.Call(ctx, InvocationRequest{ConnectionID: "int_1", Operation: "run", Target: "t2", Input: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	if _, err := nonCacheInvoker.Call(ctx, InvocationRequest{ConnectionID: "int_1", Operation: "run", Target: "t2", Input: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	if concurrentAdapter.calls.Load() != 3 {
		t.Fatalf("non-cacheable calls = %d, want 3", concurrentAdapter.calls.Load())
	}
}
