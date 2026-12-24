package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

func openTestDB(t *testing.T) *Store {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO integration_connections (id, provider_id, label, created_at, updated_at) VALUES ('int_1', 'anyapi', 'Test', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`); err != nil {
		t.Fatal(err)
	}
	return NewStore(db)
}

func TestStoreUpsertGetHitAndExpire(t *testing.T) {
	store := openTestDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	expires := now.Add(time.Hour)
	entry := cache.Entry{
		CacheKey: "k1", ProviderID: "anyapi", ConnectionID: "int_1", CredentialScope: "scope",
		Operation: "run", Target: "tiktok.profile", ResponseJSON: []byte(`{"output":{}}`),
		TTLClass: cache.TTLShort, StoredAt: now, ExpiresAt: &expires, CostUSD: 0.002, SizeBytes: 12,
	}
	if err := store.Upsert(ctx, entry); err != nil {
		t.Fatal(err)
	}
	got, err := store.Get(ctx, "k1", now.Add(time.Minute))
	if err != nil || string(got.ResponseJSON) != string(entry.ResponseJSON) || got.CostUSD != 0.002 {
		t.Fatalf("got = %+v err=%v", got, err)
	}
	if err := store.RecordHit(ctx, "k1", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	stats, err := store.Stats(ctx, cache.StatsFilter{ConnectionID: "int_1"})
	if err != nil || stats.Entries != 1 || stats.Hits != 1 || stats.SavedUSD != 0.002 {
		t.Fatalf("stats = %+v err=%v", stats, err)
	}
	if _, err := store.Get(ctx, "k1", expires); !errors.Is(err, cache.ErrCacheMiss) {
		t.Fatalf("expired read err = %v, want ErrCacheMiss", err)
	}
	purged, err := store.PurgeExpired(ctx, expires)
	if err != nil || purged != 1 {
		t.Fatalf("purged = %d err=%v", purged, err)
	}
}

func TestStoreDeleteAndCapacity(t *testing.T) {
	store := openTestDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	for i, id := range []string{"a", "b", "c"} {
		at := now.Add(time.Duration(i) * time.Minute)
		if err := store.Upsert(ctx, cache.Entry{
			CacheKey: id, ProviderID: "anyapi", ConnectionID: "int_1", CredentialScope: "scope",
			Operation: "run", Target: "t", ResponseJSON: []byte(`{}`), TTLClass: cache.TTLShort,
			StoredAt: at, CostUSD: 0, SizeBytes: 10,
		}); err != nil {
			t.Fatal(err)
		}
	}
	evicted, err := store.EvictToCapacity(ctx, 20)
	if err != nil || evicted != 1 {
		t.Fatalf("evicted = %d err=%v", evicted, err)
	}
	if _, err := store.Get(ctx, "a", now.Add(time.Hour)); !errors.Is(err, cache.ErrCacheMiss) {
		t.Fatalf("oldest entry should be evicted, err=%v", err)
	}
	deleted, err := store.DeleteByConnection(ctx, "int_1")
	if err != nil || deleted != 2 {
		t.Fatalf("deleted = %d err=%v", deleted, err)
	}
	if ok, err := store.Delete(ctx, "missing"); err != nil || ok {
		t.Fatalf("delete missing = %v,%v", ok, err)
	}
}
