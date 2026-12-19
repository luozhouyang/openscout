package cache

import (
	"context"
	"errors"
	"time"
)

var ErrCacheMiss = errors.New("integration cache miss")

type Entry struct {
	CacheKey        string
	ProviderID      string
	ConnectionID    string
	CredentialScope string
	Operation       string
	Target          string
	SchemaVersion   string
	ResponseJSON    []byte
	TTLClass        TTLClass
	StoredAt        time.Time
	ExpiresAt       *time.Time
	CostUSD         float64
	SizeBytes       int64
	HitCount        int64
	LastHitAt       *time.Time
}

type StatsFilter struct {
	ConnectionID string
	ProviderID   string
}

type Stats struct {
	Entries    int64
	TotalBytes int64
	Hits       int64
	SavedUSD   float64
	LastHitAt  *time.Time
}

type Store interface {
	Get(ctx context.Context, key string, now time.Time) (*Entry, error)
	Upsert(ctx context.Context, entry Entry) error
	RecordHit(ctx context.Context, key string, hitAt time.Time) error
	Delete(ctx context.Context, key string) (bool, error)
	DeleteByConnection(ctx context.Context, connectionID string) (int64, error)
	DeleteByProvider(ctx context.Context, providerID string) (int64, error)
	DeleteAll(ctx context.Context) (int64, error)
	PurgeExpired(ctx context.Context, now time.Time) (int64, error)
	EvictToCapacity(ctx context.Context, maxBytes int64) (int64, error)
	Stats(ctx context.Context, filter StatsFilter) (Stats, error)
}
