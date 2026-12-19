package services

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
)

type IntegrationsServiceOptions struct {
	Catalog     *catalog.Catalog
	Connections *integrations.ConnectionService
	Cache       *cache.Service
}

type IntegrationsService struct {
	catalog     *catalog.Catalog
	connections *integrations.ConnectionService
	cache       *cache.Service
}

func NewIntegrationsServiceWithOptions(opts IntegrationsServiceOptions) (*IntegrationsService, error) {
	if opts.Catalog == nil || opts.Connections == nil || opts.Cache == nil {
		return nil, errors.New("integrations service: catalog, connections and cache are required")
	}
	return &IntegrationsService{catalog: opts.Catalog, connections: opts.Connections, cache: opts.Cache}, nil
}

type IntegrationPricing struct {
	Model  string `json:"model"`
	Label  string `json:"label"`
	Detail string `json:"detail"`
}

type IntegrationAuthField struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Placeholder string `json:"placeholder"`
	Hint        string `json:"hint"`
	Required    bool   `json:"required"`
	Secret      bool   `json:"secret"`
}

type IntegrationAuth struct {
	Type   string                 `json:"type"`
	Fields []IntegrationAuthField `json:"fields"`
}

type IntegrationCapability struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CategoryID string `json:"categoryId"`
}

type IntegrationProvider struct {
	ID             string                  `json:"id"`
	Name           string                  `json:"name"`
	Vendor         string                  `json:"vendor"`
	Description    string                  `json:"description"`
	Icon           string                  `json:"icon"`
	WebsiteURL     string                  `json:"websiteUrl"`
	DocsURL        string                  `json:"docsUrl"`
	Categories     []string                `json:"categories"`
	Capabilities   []IntegrationCapability `json:"capabilities"`
	Pricing        IntegrationPricing      `json:"pricing"`
	Auth           IntegrationAuth         `json:"auth"`
	Status         string                  `json:"status"`
	CatalogVersion int                     `json:"catalogVersion"`
}

type IntegrationCatalog struct {
	Providers       []IntegrationProvider `json:"providers"`
	Categories      []string              `json:"categories"`
	ConnectedCounts map[string]int        `json:"connectedCounts"`
}

type IntegrationConnection struct {
	ID            string         `json:"id"`
	ProviderID    string         `json:"providerId"`
	Label         string         `json:"label"`
	Enabled       bool           `json:"enabled"`
	CacheEnabled  bool           `json:"cacheEnabled"`
	Config        map[string]any `json:"config"`
	HasAPIKey     bool           `json:"hasApiKey"`
	LastTestedAt  *string        `json:"lastTestedAt,omitempty"`
	LastTestOK    *bool          `json:"lastTestOk,omitempty"`
	LastLatencyMs *int64         `json:"lastLatencyMs,omitempty"`
	LastError     string         `json:"lastError"`
	CreatedAt     string         `json:"createdAt"`
	UpdatedAt     string         `json:"updatedAt"`
}

type IntegrationSaveConnectionInput struct {
	ID          string            `json:"id,omitempty"`
	ProviderID  string            `json:"providerId"`
	Label       string            `json:"label"`
	APIKey      *string           `json:"apiKey,omitempty"`
	Credentials map[string]string `json:"credentials,omitempty"`
}

type IntegrationIDInput struct {
	ID string `json:"id"`
}

type IntegrationDeleteOutput struct {
	Deleted bool `json:"deleted"`
}

type IntegrationTestConnectionInput struct {
	ConnectionID string            `json:"connectionId,omitempty"`
	ProviderID   string            `json:"providerId,omitempty"`
	APIKey       *string           `json:"apiKey,omitempty"`
	Credentials  map[string]string `json:"credentials,omitempty"`
}

type IntegrationTestConnectionResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latencyMs,omitempty"`
	Error     string `json:"error,omitempty"`
}

type IntegrationToggleInput struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"`
}

type IntegrationCacheStatsInput struct {
	ConnectionID string `json:"connectionId,omitempty"`
	ProviderID   string `json:"providerId,omitempty"`
}

type IntegrationCacheStats struct {
	Entries    int64   `json:"entries"`
	TotalBytes int64   `json:"totalBytes"`
	Hits       int64   `json:"hits"`
	SavedUSD   float64 `json:"savedUsd"`
	LastHitAt  *string `json:"lastHitAt,omitempty"`
}

type IntegrationCacheClearInput struct {
	ConnectionID string `json:"connectionId,omitempty"`
	ProviderID   string `json:"providerId,omitempty"`
}

type IntegrationClearCacheOutput struct {
	Deleted int64 `json:"deleted"`
}

func formatTimePtr(t *time.Time) *string {
	if t == nil {
		return nil
	}
	formatted := t.UTC().Format(time.RFC3339)
	return &formatted
}

func decodeConfig(raw string) map[string]any {
	config := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := json.Unmarshal([]byte(raw), &config); err != nil || config == nil {
		return map[string]any{}
	}
	return config
}

func (s *IntegrationsService) toProvider(provider catalog.Provider) IntegrationProvider {
	capabilities := make([]IntegrationCapability, 0, len(provider.Capabilities))
	for _, capability := range provider.Capabilities {
		capabilities = append(capabilities, IntegrationCapability{
			ID: capability.ID, Name: capability.Name, CategoryID: capability.CategoryID,
		})
	}
	fields := make([]IntegrationAuthField, 0, len(provider.Auth.Fields))
	for _, field := range provider.Auth.Fields {
		fields = append(fields, IntegrationAuthField{
			Key: field.Key, Label: field.Label, Placeholder: field.Placeholder,
			Hint: field.Hint, Required: field.Required, Secret: field.Secret,
		})
	}
	return IntegrationProvider{
		ID: provider.ID, Name: provider.Name, Vendor: provider.Vendor,
		Description: provider.Description, Icon: provider.Icon,
		WebsiteURL: provider.WebsiteURL, DocsURL: provider.DocsURL,
		Categories: append([]string(nil), provider.Categories...), Capabilities: capabilities,
		Pricing: IntegrationPricing{Model: provider.Pricing.Model, Label: provider.Pricing.Label, Detail: provider.Pricing.Detail},
		Auth:    IntegrationAuth{Type: provider.Auth.Type, Fields: fields},
		Status:  provider.Status, CatalogVersion: provider.CatalogVersion,
	}
}

func (s *IntegrationsService) toConnection(info integrations.ConnectionInfo) IntegrationConnection {
	rec := info.Record
	return IntegrationConnection{
		ID: rec.ID, ProviderID: rec.ProviderID, Label: rec.Label,
		Enabled: rec.Enabled, CacheEnabled: rec.CacheEnabled, Config: decodeConfig(rec.ConfigJSON),
		HasAPIKey: info.HasAPIKey, LastTestedAt: formatTimePtr(rec.LastTestedAt),
		LastTestOK: rec.LastTestOK, LastLatencyMs: rec.LastLatencyMs,
		LastError: rec.LastError, CreatedAt: rec.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt: rec.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func (s *IntegrationsService) ListIntegrationCatalog() (IntegrationCatalog, error) {
	records, err := s.connections.ListConnections(context.Background())
	if err != nil {
		return IntegrationCatalog{}, err
	}
	counts := map[string]int{}
	for _, info := range records {
		counts[info.Record.ProviderID]++
	}
	providers := s.catalog.Providers()
	dto := make([]IntegrationProvider, 0, len(providers))
	for _, provider := range providers {
		dto = append(dto, s.toProvider(provider))
	}
	return IntegrationCatalog{Providers: dto, Categories: s.catalog.Categories(), ConnectedCounts: counts}, nil
}

func (s *IntegrationsService) ListIntegrationConnections() ([]IntegrationConnection, error) {
	records, err := s.connections.ListConnections(context.Background())
	if err != nil {
		return nil, err
	}
	out := make([]IntegrationConnection, 0, len(records))
	for _, info := range records {
		out = append(out, s.toConnection(info))
	}
	return out, nil
}

func (s *IntegrationsService) SaveIntegrationConnection(input IntegrationSaveConnectionInput) (IntegrationConnection, error) {
	info, err := s.connections.SaveConnection(context.Background(), integrations.ConnectionSaveInput{
		ID: input.ID, ProviderID: input.ProviderID, Label: input.Label, APIKey: input.APIKey,
		Credentials: input.Credentials,
	})
	if err != nil {
		return IntegrationConnection{}, err
	}
	return s.toConnection(info), nil
}

func (s *IntegrationsService) DeleteIntegrationConnection(input IntegrationIDInput) (IntegrationDeleteOutput, error) {
	deleted, err := s.connections.DeleteConnection(context.Background(), strings.TrimSpace(input.ID))
	if err != nil {
		return IntegrationDeleteOutput{}, err
	}
	return IntegrationDeleteOutput{Deleted: deleted}, nil
}

func (s *IntegrationsService) TestIntegrationConnection(input IntegrationTestConnectionInput) (IntegrationTestConnectionResult, error) {
	result, err := s.connections.TestConnection(context.Background(), integrations.TestConnectionInput{
		ConnectionID: input.ConnectionID, ProviderID: input.ProviderID, APIKey: input.APIKey,
		Credentials: input.Credentials,
	})
	if err != nil {
		return IntegrationTestConnectionResult{}, err
	}
	return IntegrationTestConnectionResult{OK: result.OK, LatencyMs: result.LatencyMs, Error: result.Error}, nil
}

func (s *IntegrationsService) SetIntegrationConnectionEnabled(input IntegrationToggleInput) (IntegrationConnection, error) {
	info, err := s.connections.SetConnectionEnabled(context.Background(), strings.TrimSpace(input.ID), input.Enabled)
	if err != nil {
		return IntegrationConnection{}, err
	}
	return s.toConnection(info), nil
}

func (s *IntegrationsService) SetIntegrationCacheEnabled(input IntegrationToggleInput) (IntegrationConnection, error) {
	info, err := s.connections.SetCacheEnabled(context.Background(), strings.TrimSpace(input.ID), input.Enabled)
	if err != nil {
		return IntegrationConnection{}, err
	}
	return s.toConnection(info), nil
}

func (s *IntegrationsService) GetIntegrationCacheStats(input IntegrationCacheStatsInput) (IntegrationCacheStats, error) {
	stats, err := s.cache.Stats(context.Background(), cache.StatsFilter{
		ConnectionID: strings.TrimSpace(input.ConnectionID), ProviderID: strings.TrimSpace(input.ProviderID),
	})
	if err != nil {
		return IntegrationCacheStats{}, err
	}
	return IntegrationCacheStats{
		Entries: stats.Entries, TotalBytes: stats.TotalBytes, Hits: stats.Hits,
		SavedUSD: stats.SavedUSD, LastHitAt: formatTimePtr(stats.LastHitAt),
	}, nil
}

func (s *IntegrationsService) ClearIntegrationCache(input IntegrationCacheClearInput) (IntegrationClearCacheOutput, error) {
	connectionID := strings.TrimSpace(input.ConnectionID)
	providerID := strings.TrimSpace(input.ProviderID)
	if connectionID != "" && providerID != "" {
		return IntegrationClearCacheOutput{}, invalidInput("specify either connectionId or providerId")
	}
	var (
		deleted int64
		err     error
	)
	switch {
	case connectionID != "":
		deleted, err = s.cache.DeleteByConnection(context.Background(), connectionID)
	case providerID != "":
		deleted, err = s.cache.DeleteByProvider(context.Background(), providerID)
	default:
		deleted, err = s.cache.DeleteAll(context.Background())
	}
	if err != nil {
		return IntegrationClearCacheOutput{}, err
	}
	return IntegrationClearCacheOutput{Deleted: deleted}, nil
}
