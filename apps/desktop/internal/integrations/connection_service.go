package integrations

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
)

type ConnectionServiceOptions struct {
	Repo         ConnectionRepository
	Credentials  CredentialService
	Catalog      CatalogReader
	Adapters     *Registry
	CacheCleaner CacheService
	Now          func() time.Time
	NewID        func() string
}

type ConnectionService struct {
	repo         ConnectionRepository
	credentials  CredentialService
	catalog      CatalogReader
	adapters     *Registry
	cacheCleaner CacheService
	now          func() time.Time
	newID        func() string
}

func NewConnectionService(opts ConnectionServiceOptions) *ConnectionService {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	newID := opts.NewID
	if newID == nil {
		newID = newConnectionID
	}
	return &ConnectionService{
		repo: opts.Repo, credentials: opts.Credentials, catalog: opts.Catalog,
		adapters: opts.Adapters, cacheCleaner: opts.CacheCleaner, now: now, newID: newID,
	}
}

func newConnectionID() string {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("int_%d", time.Now().UnixNano())
	}
	return "int_" + hex.EncodeToString(raw[:])
}

type ConnectionInfo struct {
	Record    connections.Record
	HasAPIKey bool
}

type ConnectionSaveInput struct {
	ID          string            `json:"id,omitempty"`
	ProviderID  string            `json:"providerId"`
	Label       string            `json:"label"`
	APIKey      *string           `json:"apiKey,omitempty"`
	Credentials map[string]string `json:"credentials,omitempty"`
}

type TestConnectionInput struct {
	ConnectionID string            `json:"connectionId,omitempty"`
	ProviderID   string            `json:"providerId,omitempty"`
	APIKey       *string           `json:"apiKey,omitempty"`
	Credentials  map[string]string `json:"credentials,omitempty"`
}

type TestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latencyMs,omitempty"`
	Error     string `json:"error,omitempty"`
}

func (s *ConnectionService) info(ctx context.Context, rec connections.Record) (ConnectionInfo, error) {
	provider, ok := s.catalog.Provider(rec.ProviderID)
	if !ok {
		has, err := s.credentials.Has(ctx, rec.ID, "apiKey")
		if err != nil {
			return ConnectionInfo{}, err
		}
		return ConnectionInfo{Record: rec, HasAPIKey: has}, nil
	}
	values, err := loadProviderCredentials(ctx, s.credentials, rec.ID, provider)
	if err != nil {
		return ConnectionInfo{}, err
	}
	return ConnectionInfo{Record: rec, HasAPIKey: credentialsConfigured(provider, values)}, nil
}

func (s *ConnectionService) ListConnections(ctx context.Context) ([]ConnectionInfo, error) {
	records, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ConnectionInfo, 0, len(records))
	for _, rec := range records {
		info, err := s.info(ctx, rec)
		if err != nil {
			return nil, err
		}
		out = append(out, info)
	}
	return out, nil
}

func (s *ConnectionService) GetConnection(ctx context.Context, id string) (ConnectionInfo, error) {
	rec, err := s.repo.Get(ctx, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ConnectionInfo{}, apperr.New(CodeNotFound, "integration connection not found")
		}
		return ConnectionInfo{}, err
	}
	return s.info(ctx, *rec)
}

func (s *ConnectionService) SaveConnection(ctx context.Context, input ConnectionSaveInput) (ConnectionInfo, error) {
	label := strings.TrimSpace(input.Label)
	providerID := strings.TrimSpace(input.ProviderID)
	var existing *connections.Record
	if input.ID != "" {
		rec, err := s.repo.Get(ctx, input.ID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ConnectionInfo{}, apperr.New(CodeNotFound, "integration connection not found")
			}
			return ConnectionInfo{}, err
		}
		existing = rec
		if providerID == "" {
			providerID = rec.ProviderID
		} else if providerID != rec.ProviderID {
			return ConnectionInfo{}, invalidInput("provider cannot be changed for an existing connection")
		}
	}
	provider, ok := s.catalog.Provider(providerID)
	if !ok {
		return ConnectionInfo{}, apperr.New(CodeProviderNotFound, "integration provider not found")
	}
	if label == "" {
		if existing != nil {
			label = existing.Label
		} else {
			label = provider.Name
		}
	}
	if label == "" {
		return ConnectionInfo{}, invalidInput("connection label is required")
	}
	values, err := normalizeCredentialInput(provider, input.APIKey, input.Credentials)
	if err != nil {
		return ConnectionInfo{}, err
	}
	now := s.now().UTC()
	if existing == nil {
		if len(values) == 0 {
			return ConnectionInfo{}, missingCredentialsInputError(provider, missingRequiredCredentialFields(provider, values))
		}
		if missing := missingRequiredCredentialFields(provider, values); len(missing) > 0 {
			return ConnectionInfo{}, missingCredentialsInputError(provider, missing)
		}
		id := s.newID()
		stored := make([]string, 0, len(values))
		for key, value := range values {
			if err := s.credentials.Set(ctx, id, key, value); err != nil {
				for _, storedKey := range stored {
					_ = s.credentials.Delete(ctx, id, storedKey)
				}
				return ConnectionInfo{}, err
			}
			stored = append(stored, key)
		}
		rec := connections.Record{
			ID: id, ProviderID: providerID, Label: label, Enabled: true, CacheEnabled: true,
			ConfigJSON: "{}", CreatedAt: now, UpdatedAt: now,
		}
		if err := s.repo.Create(ctx, rec); err != nil {
			for _, storedKey := range stored {
				_ = s.credentials.Delete(ctx, id, storedKey)
			}
			return ConnectionInfo{}, err
		}
		return s.info(ctx, rec)
	}
	oldValues, err := loadProviderCredentials(ctx, s.credentials, existing.ID, provider)
	if err != nil {
		return ConnectionInfo{}, err
	}
	if len(values) > 0 {
		merged := make(map[string]string, len(oldValues)+len(values))
		for key, value := range oldValues {
			merged[key] = value
		}
		for key, value := range values {
			merged[key] = value
		}
		if missing := missingRequiredCredentialFields(provider, merged); len(missing) > 0 {
			return ConnectionInfo{}, missingCredentialsInputError(provider, missing)
		}
	}
	changed := make([]string, 0, len(values))
	for key, value := range values {
		if err := s.credentials.Set(ctx, existing.ID, key, value); err != nil {
			for _, changedKey := range changed {
				restoreCredential(ctx, s.credentials, existing.ID, changedKey, oldValues[changedKey])
			}
			return ConnectionInfo{}, err
		}
		changed = append(changed, key)
	}
	updated := *existing
	updated.ProviderID = providerID
	updated.Label = label
	updated.UpdatedAt = now
	if err := s.repo.Update(ctx, updated); err != nil {
		for _, changedKey := range changed {
			restoreCredential(ctx, s.credentials, existing.ID, changedKey, oldValues[changedKey])
		}
		return ConnectionInfo{}, err
	}
	return s.info(ctx, updated)
}

func restoreCredential(ctx context.Context, credentials CredentialService, connectionID, key, oldValue string) {
	if strings.TrimSpace(oldValue) == "" {
		_ = credentials.Delete(ctx, connectionID, key)
		return
	}
	_ = credentials.Set(ctx, connectionID, key, oldValue)
}

func (s *ConnectionService) DeleteConnection(ctx context.Context, id string) (bool, error) {
	rec, err := s.repo.Get(ctx, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	keys := []string{"apiKey"}
	if provider, ok := s.catalog.Provider(rec.ProviderID); ok {
		keys = credentialFieldKeys(provider)
		hasAPIKeyField := false
		for _, key := range keys {
			if key == "apiKey" {
				hasAPIKeyField = true
			}
		}
		if !hasAPIKeyField {
			keys = append(keys, "apiKey")
		}
	}
	for _, key := range keys {
		if err := s.credentials.Delete(ctx, id, key); err != nil {
			return false, err
		}
	}
	deleted, err := s.repo.Delete(ctx, id)
	if err != nil || !deleted {
		return deleted, err
	}
	if s.cacheCleaner != nil {
		if _, err := s.cacheCleaner.DeleteByConnection(ctx, id); err != nil {
			return false, err
		}
	}
	return true, nil
}

func hasDraftCredentials(input TestConnectionInput) bool {
	if input.APIKey != nil && strings.TrimSpace(*input.APIKey) != "" {
		return true
	}
	for _, value := range input.Credentials {
		if strings.TrimSpace(value) != "" {
			return true
		}
	}
	return false
}

func (s *ConnectionService) TestConnection(ctx context.Context, input TestConnectionInput) (TestResult, error) {
	if input.ConnectionID != "" && !hasDraftCredentials(input) {
		return s.testSavedConnection(ctx, input.ConnectionID)
	}
	providerID := strings.TrimSpace(input.ProviderID)
	if input.ConnectionID != "" && providerID == "" {
		rec, err := s.repo.Get(ctx, input.ConnectionID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return TestResult{}, apperr.New(CodeNotFound, "integration connection not found")
			}
			return TestResult{}, err
		}
		providerID = rec.ProviderID
	}
	provider, ok := s.catalog.Provider(providerID)
	if !ok {
		return TestResult{}, apperr.New(CodeProviderNotFound, "integration provider not found")
	}
	values, err := normalizeCredentialInput(provider, input.APIKey, input.Credentials)
	if err != nil {
		return TestResult{}, err
	}
	if len(values) == 0 {
		return TestResult{}, invalidInput("credentials are required")
	}
	if missing := missingRequiredCredentialFields(provider, values); len(missing) > 0 {
		return TestResult{}, missingCredentialsInputError(provider, missing)
	}
	adapter, ok := s.adapters.Adapter(providerID)
	if !ok {
		return TestResult{}, apperr.New(CodeProviderNotFound, "integration provider adapter not found")
	}
	return s.runTest(ctx, adapter, providerID, input.ConnectionID, primaryCredential(values), values, false)
}

func (s *ConnectionService) testSavedConnection(ctx context.Context, connectionID string) (TestResult, error) {
	rec, err := s.repo.Get(ctx, connectionID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return TestResult{}, apperr.New(CodeNotFound, "integration connection not found")
		}
		return TestResult{}, err
	}
	provider, ok := s.catalog.Provider(rec.ProviderID)
	if !ok {
		return TestResult{}, apperr.New(CodeProviderNotFound, "integration provider not found")
	}
	values, err := loadProviderCredentials(ctx, s.credentials, connectionID, provider)
	if err != nil {
		return TestResult{}, err
	}
	if missing := missingRequiredCredentialFields(provider, values); len(missing) > 0 {
		return TestResult{}, missingCredentialsError(provider, missing)
	}
	adapter, ok := s.adapters.Adapter(rec.ProviderID)
	if !ok {
		return TestResult{}, apperr.New(CodeProviderNotFound, "integration provider adapter not found")
	}
	return s.runTest(ctx, adapter, rec.ProviderID, connectionID, primaryCredential(values), values, true)
}

func (s *ConnectionService) runTest(ctx context.Context, adapter ProviderAdapter, providerID, connectionID, credential string, credentials map[string]string, persist bool) (TestResult, error) {
	start := s.now()
	_, err := adapter.TestConnection(ctx, TestConnectionRequest{ConnectionID: connectionID, Credential: credential, Credentials: credentials})
	latency := s.now().Sub(start).Milliseconds()
	if latency < 0 {
		latency = 0
	}
	result := TestResult{OK: err == nil, LatencyMs: latency}
	if err != nil {
		result.Error = errorMessage(err)
	}
	if persist && connectionID != "" {
		lastError := ""
		if err != nil {
			lastError = result.Error
		}
		if updateErr := s.repo.UpdateTest(ctx, connectionID, s.now().UTC(), err == nil, latency, lastError); updateErr != nil {
			return result, updateErr
		}
	}
	return result, nil
}

func (s *ConnectionService) SetConnectionEnabled(ctx context.Context, id string, enabled bool) (ConnectionInfo, error) {
	if err := s.repo.SetEnabled(ctx, id, enabled, s.now().UTC()); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ConnectionInfo{}, apperr.New(CodeNotFound, "integration connection not found")
		}
		return ConnectionInfo{}, err
	}
	return s.GetConnection(ctx, id)
}

func (s *ConnectionService) SetCacheEnabled(ctx context.Context, id string, enabled bool) (ConnectionInfo, error) {
	if err := s.repo.SetCacheEnabled(ctx, id, enabled, s.now().UTC()); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ConnectionInfo{}, apperr.New(CodeNotFound, "integration connection not found")
		}
		return ConnectionInfo{}, err
	}
	return s.GetConnection(ctx, id)
}
