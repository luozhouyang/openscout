package integrations

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
)

type InvocationRequest struct {
	ConnectionID  string         `json:"connectionId"`
	Operation     string         `json:"operation"`
	CategoryID    string         `json:"categoryId,omitempty"`
	Target        string         `json:"target"`
	SchemaVersion string         `json:"schemaVersion,omitempty"`
	Input         map[string]any `json:"input,omitempty"`
	ForceRefresh  bool           `json:"forceRefresh,omitempty"`
	NoCache       bool           `json:"noCache,omitempty"`
}

type InvocationResult struct {
	Payload         json.RawMessage `json:"payload"`
	Cached          bool            `json:"cached"`
	CachedAt        *time.Time      `json:"cachedAt,omitempty"`
	FetchedAt       time.Time       `json:"fetchedAt"`
	OriginalCostUSD float64         `json:"originalCostUsd"`
	SavedUSD        float64         `json:"savedUsd"`
}

type CachedInvokerOptions struct {
	Connections ConnectionRepository
	Credentials CredentialService
	Catalog     CatalogReader
	Adapters    *Registry
	Cache       CacheService
	Policy      cache.PolicyResolver
	Now         func() time.Time
}

type CachedInvoker struct {
	connections ConnectionRepository
	credentials CredentialService
	catalog     CatalogReader
	adapters    *Registry
	cache       CacheService
	policy      cache.PolicyResolver
	now         func() time.Time
	group       callGroup
}

func NewCachedInvoker(opts CachedInvokerOptions) *CachedInvoker {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &CachedInvoker{
		connections: opts.Connections, credentials: opts.Credentials, catalog: opts.Catalog,
		adapters: opts.Adapters, cache: opts.Cache, policy: opts.Policy, now: now,
	}
}

func (inv *CachedInvoker) Call(ctx context.Context, req InvocationRequest) (InvocationResult, error) {
	if strings.TrimSpace(req.ConnectionID) == "" || strings.TrimSpace(req.Operation) == "" || strings.TrimSpace(req.Target) == "" {
		return InvocationResult{}, invalidInput("connectionId, operation and target are required")
	}
	rec, err := inv.connections.Get(ctx, req.ConnectionID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return InvocationResult{}, apperr.New(CodeNotFound, "integration connection not found")
		}
		return InvocationResult{}, err
	}
	if !rec.Enabled {
		return InvocationResult{}, invalidInput("integration connection is disabled")
	}
	provider, ok := inv.catalog.Provider(rec.ProviderID)
	if !ok {
		return InvocationResult{}, apperr.New(CodeProviderNotFound, "integration provider not found")
	}
	adapter, ok := inv.adapters.Adapter(rec.ProviderID)
	if !ok {
		return InvocationResult{}, apperr.New(CodeProviderNotFound, "integration provider adapter not found")
	}
	credentials, err := loadProviderCredentials(ctx, inv.credentials, rec.ID, provider)
	if err != nil {
		return InvocationResult{}, err
	}
	if missing := missingRequiredCredentialFields(provider, credentials); len(missing) > 0 {
		return InvocationResult{}, missingCredentialsError(provider, missing)
	}
	secret := primaryCredential(credentials)
	scope, err := inv.credentials.Fingerprint(ctx, rec.ProviderID, credentialsFingerprint(provider, credentials))
	if err != nil {
		return InvocationResult{}, err
	}
	key, err := cache.BuildKey(cache.KeyDescriptor{
		ProviderID: rec.ProviderID, AdapterVersion: adapter.AdapterVersion(),
		ConnectionID: rec.ID, CredentialScope: scope, Operation: req.Operation,
		Target: req.Target, SchemaVersion: req.SchemaVersion, Input: req.Input,
	})
	if err != nil {
		return InvocationResult{}, invalidInput("failed to build integration cache key")
	}
	policy := inv.policy.ResolvePolicy(cache.PolicyRequest{
		ProviderID: rec.ProviderID, CategoryID: req.CategoryID, Operation: req.Operation, Target: req.Target,
	})
	useCache := rec.CacheEnabled && !req.NoCache && policy.Cacheable
	if useCache && !req.ForceRefresh {
		entry, hit, err := inv.cache.Get(ctx, key)
		if err != nil {
			return InvocationResult{}, err
		}
		if hit {
			hitAt := inv.now().UTC()
			return InvocationResult{
				Payload: json.RawMessage(append([]byte(nil), entry.ResponseJSON...)),
				Cached:  true, CachedAt: &hitAt, FetchedAt: entry.StoredAt,
				OriginalCostUSD: entry.CostUSD, SavedUSD: entry.CostUSD,
			}, nil
		}
	}
	fetch := func() (InvocationResult, error) {
		resp, err := adapter.Invoke(ctx, ProviderCallRequest{
			ConnectionID: rec.ID, Credential: secret, Credentials: credentials,
			Operation: req.Operation, Target: req.Target, Input: req.Input,
		})
		if err != nil {
			return InvocationResult{}, err
		}
		fetchedAt := resp.FetchedAt
		if fetchedAt.IsZero() {
			fetchedAt = inv.now().UTC()
		}
		result := InvocationResult{
			Payload: json.RawMessage(append([]byte(nil), resp.Payload...)),
			Cached:  false, FetchedAt: fetchedAt, OriginalCostUSD: resp.CostUSD,
		}
		if useCache {
			entry := cache.Entry{
				CacheKey: key, ProviderID: rec.ProviderID, ConnectionID: rec.ID,
				CredentialScope: scope, Operation: req.Operation, Target: req.Target,
				SchemaVersion: req.SchemaVersion, ResponseJSON: resp.Payload,
				TTLClass: policy.Class, StoredAt: fetchedAt, ExpiresAt: policy.ExpiresAt(fetchedAt),
				CostUSD: resp.CostUSD,
			}
			if err := inv.cache.Put(ctx, entry); err != nil {
				// 缓存写入失败不应让已经成功的上游调用失败。
				_ = err
			}
		}
		return result, nil
	}
	if !useCache {
		return fetch()
	}
	return inv.group.Do(key, fetch)
}
