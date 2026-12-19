package cache

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

type memStore struct {
	entries map[string]Entry
	hit     int
	now     time.Time
}

func (m *memStore) Get(_ context.Context, key string, now time.Time) (*Entry, error) {
	e, ok := m.entries[key]
	if !ok || (e.ExpiresAt != nil && !now.Before(*e.ExpiresAt)) {
		return nil, ErrCacheMiss
	}
	return &e, nil
}
func (m *memStore) Upsert(_ context.Context, e Entry) error                  { m.entries[e.CacheKey] = e; return nil }
func (m *memStore) RecordHit(_ context.Context, _ string, _ time.Time) error { m.hit++; return nil }
func (m *memStore) Delete(_ context.Context, key string) (bool, error) {
	_, ok := m.entries[key]
	delete(m.entries, key)
	return ok, nil
}
func (m *memStore) DeleteByConnection(context.Context, string) (int64, error) { return 0, nil }
func (m *memStore) DeleteByProvider(context.Context, string) (int64, error)   { return 0, nil }
func (m *memStore) DeleteAll(context.Context) (int64, error)                  { return 0, nil }
func (m *memStore) PurgeExpired(context.Context, time.Time) (int64, error)    { return 0, nil }
func (m *memStore) EvictToCapacity(context.Context, int64) (int64, error)     { return 0, nil }
func (m *memStore) Stats(context.Context, StatsFilter) (Stats, error)         { return Stats{}, nil }

func TestServiceHitCountsAndCorruptSelfHeal(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	store := &memStore{entries: map[string]Entry{}, now: now}
	svc := NewService(store, ServiceOptions{Now: func() time.Time { return now }})
	payload := []byte(`{"output":{"ok":true}}`)
	if err := svc.Put(context.Background(), Entry{CacheKey: "k1", ResponseJSON: payload, StoredAt: now}); err != nil {
		t.Fatal(err)
	}
	got, ok, err := svc.Get(context.Background(), "k1")
	if err != nil || !ok || string(got.ResponseJSON) != string(payload) || got.HitCount != 1 || store.hit != 1 {
		t.Fatalf("hit = %+v,%v,%v hitCount=%d", got, ok, err, store.hit)
	}
	store.entries["bad"] = Entry{CacheKey: "bad", ResponseJSON: []byte("not-json")}
	if _, ok, err := svc.Get(context.Background(), "bad"); ok || err != nil {
		t.Fatalf("corrupt entry should self-heal to miss: ok=%v err=%v", ok, err)
	}
	if _, exists := store.entries["bad"]; exists {
		t.Fatal("corrupt entry was not deleted")
	}
	if !json.Valid(payload) {
		t.Fatal("test payload invalid")
	}
}
