package integrations

import (
	"context"
	"encoding/json"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
)

type TestConnectionRequest struct {
	ConnectionID string
	Credential   string
	Credentials  map[string]string
}

type TestConnectionResult struct{ LatencyMs int64 }

type ProviderCallRequest struct {
	ConnectionID string
	Credential   string
	Credentials  map[string]string
	Operation    string
	Target       string
	Input        map[string]any
}

type ProviderCallResponse struct {
	Payload   json.RawMessage
	CostUSD   float64
	FetchedAt time.Time
}

type ProviderAdapter interface {
	ProviderID() string
	AdapterVersion() string
	TestConnection(ctx context.Context, req TestConnectionRequest) (TestConnectionResult, error)
	Invoke(ctx context.Context, req ProviderCallRequest) (ProviderCallResponse, error)
}

type CredentialService interface {
	Has(ctx context.Context, connectionID, field string) (bool, error)
	Get(ctx context.Context, connectionID, field string) (string, error)
	Set(ctx context.Context, connectionID, field, value string) error
	Delete(ctx context.Context, connectionID, field string) error
	Fingerprint(ctx context.Context, providerID, credential string) (string, error)
}

type CacheService interface {
	Get(ctx context.Context, key string) (*cache.Entry, bool, error)
	Put(ctx context.Context, entry cache.Entry) error
	DeleteByConnection(ctx context.Context, connectionID string) (int64, error)
}

type CatalogReader interface {
	Provider(id string) (catalog.Provider, bool)
}

type ConnectionRepository interface {
	List(ctx context.Context) ([]connections.Record, error)
	Get(ctx context.Context, id string) (*connections.Record, error)
	Create(ctx context.Context, rec connections.Record) error
	Update(ctx context.Context, rec connections.Record) error
	UpdateTest(ctx context.Context, id string, testedAt time.Time, ok bool, latencyMs int64, lastError string) error
	SetEnabled(ctx context.Context, id string, enabled bool, updatedAt time.Time) error
	SetCacheEnabled(ctx context.Context, id string, enabled bool, updatedAt time.Time) error
	Delete(ctx context.Context, id string) (bool, error)
}
