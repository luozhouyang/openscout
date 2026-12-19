package cache

import (
	"testing"
	"time"
)

func TestPolicyExpiresAt(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	got := Policy{Cacheable: true, Class: TTLShort, TTL: time.Hour}.ExpiresAt(now)
	if got == nil || !got.Equal(now.Add(time.Hour)) {
		t.Fatalf("expiresAt = %v", got)
	}
	if ref := (Policy{Cacheable: true, Class: TTLReference, NoExpire: true}).ExpiresAt(now); ref != nil {
		t.Fatalf("reference no-expire should return nil, got %v", ref)
	}
	if noCache := (Policy{Cacheable: false}).ExpiresAt(now); noCache != nil {
		t.Fatalf("non-cacheable should return nil, got %v", noCache)
	}
}
