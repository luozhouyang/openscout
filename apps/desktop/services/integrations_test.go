package services

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/anyapi"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	cachesqlite "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache/sqlite"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/credentials"
)

type facadeSecrets struct{ values map[string]string }

func (f *facadeSecrets) Get(_ context.Context, id string) (string, error) {
	return f.values[id], nil
}
func (f *facadeSecrets) Has(_ context.Context, id string) (bool, error) {
	_, ok := f.values[id]
	return ok, nil
}
func (f *facadeSecrets) Set(_ context.Context, id, value string) error {
	if f.values == nil {
		f.values = map[string]string{}
	}
	f.values[id] = value
	return nil
}
func (f *facadeSecrets) Delete(_ context.Context, id string) error {
	delete(f.values, id)
	return nil
}

func newFacadeForTest(t *testing.T, serverURL string) (*IntegrationsService, *facadeSecrets) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "facade.db"))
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
	secrets := &facadeSecrets{values: map[string]string{}}
	credSvc := credentials.NewService(secrets)
	repo := connections.NewRepository(db)
	cacheSvc := cache.NewService(cachesqlite.NewStore(db), cache.ServiceOptions{Now: time.Now, MaxBytes: 1 << 20})
	adapter := anyapi.NewAdapter(nil, serverURL)
	connSvc := integrations.NewConnectionService(integrations.ConnectionServiceOptions{
		Repo: repo, Credentials: credSvc, Catalog: cat,
		Adapters: integrations.NewRegistry(adapter), CacheCleaner: cacheSvc, Now: time.Now,
	})
	svc, err := NewIntegrationsServiceWithOptions(IntegrationsServiceOptions{
		Catalog: cat, Connections: connSvc, Cache: cacheSvc,
	})
	if err != nil {
		t.Fatal(err)
	}
	return svc, secrets
}

func TestIntegrationsServiceCatalogConnectionLifecycle(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/balance" || r.Header.Get("Authorization") != "Bearer aa_live_secret" {
			t.Errorf("unexpected request %s auth=%q", r.URL.Path, r.Header.Get("Authorization"))
		}
		_, _ = w.Write([]byte(`{"balance":10}`))
	}))
	defer server.Close()
	svc, secrets := newFacadeForTest(t, server.URL)
	cat, err := svc.ListIntegrationCatalog()
	if err != nil || len(cat.Providers) != 2 || cat.Providers[0].ID != "anyapi" || cat.Providers[1].ID != "amazon_sp" || len(cat.Categories) != 9 {
		t.Fatalf("catalog = %+v err=%v", cat, err)
	}
	key := "aa_live_secret"
	conn, err := svc.SaveIntegrationConnection(IntegrationSaveConnectionInput{
		ProviderID: "anyapi", Label: "Main", APIKey: &key,
	})
	if err != nil || conn.ID == "" || !conn.HasAPIKey || !conn.CacheEnabled || !conn.Enabled {
		t.Fatalf("saved = %+v err=%v", conn, err)
	}
	listed, err := svc.ListIntegrationConnections()
	if err != nil || len(listed) != 1 {
		t.Fatalf("listed = %+v err=%v", listed, err)
	}
	raw, _ := json.Marshal(listed)
	if strings.Contains(string(raw), key) {
		t.Fatalf("list leaked api key: %s", raw)
	}
	result, err := svc.TestIntegrationConnection(IntegrationTestConnectionInput{ConnectionID: conn.ID})
	if err != nil || !result.OK {
		t.Fatalf("test = %+v err=%v", result, err)
	}
	disabled, err := svc.SetIntegrationConnectionEnabled(IntegrationToggleInput{ID: conn.ID, Enabled: false})
	if err != nil || disabled.Enabled {
		t.Fatalf("disable = %+v err=%v", disabled, err)
	}
	cacheOff, err := svc.SetIntegrationCacheEnabled(IntegrationToggleInput{ID: conn.ID, Enabled: false})
	if err != nil || cacheOff.CacheEnabled {
		t.Fatalf("cache off = %+v err=%v", cacheOff, err)
	}
	stats, err := svc.GetIntegrationCacheStats(IntegrationCacheStatsInput{ConnectionID: conn.ID})
	if err != nil || stats.Entries != 0 {
		t.Fatalf("stats = %+v err=%v", stats, err)
	}
	deleted, err := svc.DeleteIntegrationConnection(IntegrationIDInput{ID: conn.ID})
	if err != nil || !deleted.Deleted {
		t.Fatalf("delete = %+v err=%v", deleted, err)
	}
	if _, ok := secrets.values["integration:"+conn.ID+":apiKey"]; ok {
		t.Fatal("secret was not removed")
	}
}
