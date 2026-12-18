package services

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	settingsstore "github.com/luozhouyang/openscout/apps/desktop/internal/settings"
)

// AiProvider mirrors AiProviderSchema. API keys are never returned.
type AiProvider struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Kind      string  `json:"kind"`
	BaseURL   *string `json:"baseUrl,omitempty"`
	Model     string  `json:"model"`
	Enabled   bool    `json:"enabled"`
	HasApiKey bool    `json:"hasApiKey"`
}

// AiProviderUpsert mirrors AiProviderUpsertSchema.
type AiProviderUpsert struct {
	ID      string  `json:"id,omitempty"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	BaseURL *string `json:"baseUrl,omitempty"`
	Model   string  `json:"model"`
	ApiKey  *string `json:"apiKey,omitempty"`
	Enabled *bool   `json:"enabled,omitempty"`
}

// AiProviderIdInput identifies one provider for delete/test actions.
type AiProviderIdInput struct {
	ProviderID string `json:"providerId"`
}

// AiTestProviderInput mirrors AiTestProviderInputSchema.
type AiTestProviderInput struct {
	ProviderID string `json:"providerId"`
}

// AiTestProviderResult mirrors AiTestProviderResultSchema.
type AiTestProviderResult struct {
	Ok        bool   `json:"ok"`
	LatencyMs int    `json:"latencyMs,omitempty"`
	Error     string `json:"error,omitempty"`
}

type aiProviderRecord struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	BaseURL   string `json:"baseUrl,omitempty"`
	Model     string `json:"model"`
	Enabled   bool   `json:"enabled"`
	CreatedAt string `json:"createdAt"`
}

type aiProvidersDocument struct {
	Version   int                `json:"version" validate:"eq=1"`
	Providers []aiProviderRecord `json:"providers"`
}

// aiSecretStore is the subset of secrets.Store used by AI providers.
type aiSecretStore interface {
	Get(ctx context.Context, id string) (string, error)
	Has(ctx context.Context, id string) (bool, error)
	Set(ctx context.Context, id, value string) error
	Delete(ctx context.Context, id string) error
}

// AIProviderServiceOptions configures AIProviderService.
type AIProviderServiceOptions struct {
	MetadataPath string
	Secrets      aiSecretStore
	HTTPClient   *http.Client
	Now          func() time.Time
}

// AIProviderService stores provider configuration and encrypted API keys, and
// performs structured OpenAI-compatible / Anthropic / Ollama requests.
type AIProviderService struct {
	store   *settingsstore.JSONStore[aiProvidersDocument]
	secrets aiSecretStore
	client  *http.Client
	now     func() time.Time
}

// NewAIProviderServiceWithOptions creates an AIProviderService.
func NewAIProviderServiceWithOptions(opts AIProviderServiceOptions) *AIProviderService {
	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &AIProviderService{
		store:   settingsstore.NewJSONStore[aiProvidersDocument](opts.MetadataPath),
		secrets: opts.Secrets,
		client:  client,
		now:     now,
	}
}

var aiProviderKinds = map[string]bool{
	"openai":            true,
	"anthropic":         true,
	"opencode":          true,
	"openai_compatible": true,
	"ollama":            true,
}

var aiProviderKeyRequired = map[string]bool{
	"openai":    true,
	"anthropic": true,
}

var aiProviderDefaultBaseURL = map[string]string{
	"openai":            "https://api.openai.com/v1",
	"anthropic":         "https://api.anthropic.com/v1",
	"openai_compatible": "",
	"ollama":            "http://127.0.0.1:11434/v1",
	"opencode":          "https://opencode.ai/v1",
}

func aiProviderSecretID(id string) string {
	return "ai-provider:" + id
}

func newAiProviderID() string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("aip_%d", time.Now().UnixNano())
	}
	return "aip_" + hex.EncodeToString(b[:])
}

func (s *AIProviderService) load(ctx context.Context) (aiProvidersDocument, error) {
	doc, err := s.store.Load(ctx)
	if err != nil {
		return aiProvidersDocument{}, err
	}
	if doc.Version == 0 {
		doc.Version = 1
	}
	if doc.Providers == nil {
		doc.Providers = make([]aiProviderRecord, 0)
	}
	return doc, nil
}

func (s *AIProviderService) save(ctx context.Context, doc aiProvidersDocument) error {
	doc.Version = 1
	if doc.Providers == nil {
		doc.Providers = make([]aiProviderRecord, 0)
	}
	sort.SliceStable(doc.Providers, func(i, j int) bool {
		if doc.Providers[i].CreatedAt != doc.Providers[j].CreatedAt {
			return doc.Providers[i].CreatedAt < doc.Providers[j].CreatedAt
		}
		return doc.Providers[i].ID < doc.Providers[j].ID
	})
	return s.store.Save(ctx, doc)
}

func (s *AIProviderService) toPublic(ctx context.Context, record aiProviderRecord) AiProvider {
	out := AiProvider{
		ID:      record.ID,
		Name:    record.Name,
		Kind:    record.Kind,
		Model:   record.Model,
		Enabled: record.Enabled,
	}
	if strings.TrimSpace(record.BaseURL) != "" {
		value := record.BaseURL
		out.BaseURL = &value
	}
	if s.secrets != nil {
		if has, err := s.secrets.Has(ctx, aiProviderSecretID(record.ID)); err == nil {
			out.HasApiKey = has
		}
	}
	return out
}

// ListProviders returns configured providers without exposing API keys.
func (s *AIProviderService) ListProviders() ([]AiProvider, error) {
	if s == nil || s.store == nil {
		return []AiProvider{}, nil
	}
	ctx := context.Background()
	doc, err := s.load(ctx)
	if err != nil {
		return nil, mapSettingsRepoErr(err)
	}
	out := make([]AiProvider, 0, len(doc.Providers))
	for _, record := range doc.Providers {
		out = append(out, s.toPublic(ctx, record))
	}
	return out, nil
}

// SaveProvider creates or updates a provider and stores any supplied API key encrypted.
func (s *AIProviderService) SaveProvider(input AiProviderUpsert) (AiProvider, error) {
	if s == nil || s.store == nil {
		return AiProvider{}, internalError(errors.New("ai provider service is not configured"))
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return AiProvider{}, invalidInput("name is required")
	}
	kind := strings.ToLower(strings.TrimSpace(input.Kind))
	if !aiProviderKinds[kind] {
		return AiProvider{}, invalidInput("unsupported provider kind")
	}
	model := strings.TrimSpace(input.Model)
	if model == "" {
		return AiProvider{}, invalidInput("model is required")
	}
	baseURL := ""
	if input.BaseURL != nil {
		baseURL = strings.TrimRight(strings.TrimSpace(*input.BaseURL), "/")
	}
	if baseURL != "" {
		parsed, err := url.Parse(baseURL)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
			return AiProvider{}, invalidInput("baseUrl must be a valid http(s) URL")
		}
	}
	if kind == "openai_compatible" && baseURL == "" {
		return AiProvider{}, invalidInput("baseUrl is required for openai_compatible providers")
	}
	ctx := context.Background()
	doc, err := s.load(ctx)
	if err != nil {
		return AiProvider{}, mapSettingsRepoErr(err)
	}
	id := strings.TrimSpace(input.ID)
	index := -1
	for i := range doc.Providers {
		if doc.Providers[i].ID == id && id != "" {
			index = i
			break
		}
	}
	record := aiProviderRecord{
		ID:        id,
		Name:      name,
		Kind:      kind,
		BaseURL:   baseURL,
		Model:     model,
		Enabled:   true,
		CreatedAt: s.now().UTC().Format(time.RFC3339Nano),
	}
	if input.Enabled != nil {
		record.Enabled = *input.Enabled
	}
	if index >= 0 {
		record.ID = doc.Providers[index].ID
		record.CreatedAt = doc.Providers[index].CreatedAt
		if input.Enabled == nil {
			record.Enabled = doc.Providers[index].Enabled
		}
		doc.Providers[index] = record
	} else {
		if id == "" {
			record.ID = newAiProviderID()
		}
		doc.Providers = append(doc.Providers, record)
	}
	if input.ApiKey != nil && strings.TrimSpace(*input.ApiKey) != "" {
		if s.secrets == nil {
			return AiProvider{}, internalError(errors.New("secure storage is not available"))
		}
		if err := s.secrets.Set(ctx, aiProviderSecretID(record.ID), strings.TrimSpace(*input.ApiKey)); err != nil {
			return AiProvider{}, mapAIProviderSecretError(err)
		}
	}
	if err := s.save(ctx, doc); err != nil {
		return AiProvider{}, mapSettingsRepoErr(err)
	}
	return s.toPublic(ctx, record), nil
}

// DeleteProvider removes a provider and deletes its stored API key.
func (s *AIProviderService) DeleteProvider(input AiProviderIdInput) error {
	if s == nil || s.store == nil {
		return internalError(errors.New("ai provider service is not configured"))
	}
	id := strings.TrimSpace(input.ProviderID)
	if id == "" {
		return invalidInput("providerId is required")
	}
	ctx := context.Background()
	doc, err := s.load(ctx)
	if err != nil {
		return mapSettingsRepoErr(err)
	}
	next := make([]aiProviderRecord, 0, len(doc.Providers))
	found := false
	for _, record := range doc.Providers {
		if record.ID == id {
			found = true
			continue
		}
		next = append(next, record)
	}
	if !found {
		return invalidInput("provider not found")
	}
	doc.Providers = next
	if err := s.save(ctx, doc); err != nil {
		return mapSettingsRepoErr(err)
	}
	if s.secrets != nil {
		_ = s.secrets.Delete(ctx, aiProviderSecretID(id))
	}
	return nil
}

// TestProvider sends a minimal JSON request using the resolved provider.
func (s *AIProviderService) TestProvider(input AiTestProviderInput) (AiTestProviderResult, error) {
	if s == nil || s.store == nil {
		return AiTestProviderResult{}, internalError(errors.New("ai provider service is not configured"))
	}
	id := strings.TrimSpace(input.ProviderID)
	if id == "" {
		return AiTestProviderResult{}, invalidInput("providerId is required")
	}
	ctx := context.Background()
	resolved, err := s.resolveProvider(ctx, id)
	if err != nil {
		return AiTestProviderResult{}, mapAIProviderLookupError(err)
	}
	start := s.now()
	requestCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if _, _, err := s.completeJSONWithProvider(requestCtx, resolved, "Return strict JSON only.", `Return {"ok":true}.`); err != nil {
		return AiTestProviderResult{Ok: false, Error: s.sanitizeProviderError(resolved, err)}, nil
	}
	latency := int(s.now().Sub(start).Milliseconds())
	if latency < 0 {
		latency = 0
	}
	return AiTestProviderResult{Ok: true, LatencyMs: latency}, nil
}

// enabled reports whether at least one enabled provider is configured.
func (s *AIProviderService) enabled(ctx context.Context) bool {
	if s == nil || s.store == nil {
		return false
	}
	doc, err := s.load(ctx)
	if err != nil {
		return false
	}
	for _, record := range doc.Providers {
		if record.Enabled {
			return true
		}
	}
	return false
}

type resolvedAiProvider struct {
	Record aiProviderRecord
	APIKey string
}

var (
	errAiProviderUnavailable = errors.New("AI provider is not configured")
	errAiProviderAuth        = errors.New("AI provider authentication failed")
	errAiProviderQuota       = errors.New("AI provider quota or billing failed")
)

type aiProviderHTTPError struct {
	StatusCode int
	Message    string
}

func (e *aiProviderHTTPError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("AI provider returned HTTP %d", e.StatusCode)
	}
	return fmt.Sprintf("AI provider returned HTTP %d: %s", e.StatusCode, e.Message)
}

func (s *AIProviderService) resolveDefaultProvider(ctx context.Context) (*resolvedAiProvider, error) {
	if s == nil || s.store == nil {
		return nil, errAiProviderUnavailable
	}
	doc, err := s.load(ctx)
	if err != nil {
		return nil, err
	}
	for _, record := range doc.Providers {
		if record.Enabled {
			return s.resolveProviderRecord(ctx, record)
		}
	}
	return nil, errAiProviderUnavailable
}

func (s *AIProviderService) resolveProvider(ctx context.Context, providerID string) (*resolvedAiProvider, error) {
	doc, err := s.load(ctx)
	if err != nil {
		return nil, err
	}
	for _, record := range doc.Providers {
		if record.ID == providerID {
			return s.resolveProviderRecord(ctx, record)
		}
	}
	return nil, errAiProviderUnavailable
}

func (s *AIProviderService) resolveProviderRecord(ctx context.Context, record aiProviderRecord) (*resolvedAiProvider, error) {
	apiKey := ""
	if s.secrets != nil {
		value, err := s.secrets.Get(ctx, aiProviderSecretID(record.ID))
		if err != nil {
			return nil, mapAIProviderSecretError(err)
		}
		apiKey = strings.TrimSpace(value)
	}
	if aiProviderKeyRequired[record.Kind] && apiKey == "" {
		return nil, fmt.Errorf("%w: API key is required", errAiProviderAuth)
	}
	return &resolvedAiProvider{Record: record, APIKey: apiKey}, nil
}

// completeJSON calls the default enabled provider and returns response text
// and the model id that produced it.
func (s *AIProviderService) completeJSON(ctx context.Context, systemPrompt, userPrompt string) (string, string, error) {
	resolved, err := s.resolveDefaultProvider(ctx)
	if err != nil {
		return "", "", err
	}
	return s.completeJSONWithProvider(ctx, resolved, systemPrompt, userPrompt)
}

func (s *AIProviderService) completeJSONWithProvider(ctx context.Context, provider *resolvedAiProvider, systemPrompt, userPrompt string) (string, string, error) {
	if provider == nil {
		return "", "", errAiProviderUnavailable
	}
	switch provider.Record.Kind {
	case "anthropic":
		content, err := s.completeAnthropic(ctx, provider, systemPrompt, userPrompt)
		return content, provider.Record.Model, err
	default:
		content, err := s.completeOpenAICompatible(ctx, provider, systemPrompt, userPrompt)
		return content, provider.Record.Model, err
	}
}

func aiProviderBaseURL(record aiProviderRecord) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(record.BaseURL), "/")
	if base == "" {
		base = strings.TrimRight(aiProviderDefaultBaseURL[record.Kind], "/")
	}
	if base == "" {
		return "", invalidInput("baseUrl is required for provider " + record.Kind)
	}
	return base, nil
}

func aiProviderEndpoint(base, path string) string {
	if strings.HasSuffix(base, path) {
		return base
	}
	return base + path
}

func (s *AIProviderService) completeOpenAICompatible(
	ctx context.Context,
	provider *resolvedAiProvider,
	systemPrompt, userPrompt string,
) (string, error) {
	base, err := aiProviderBaseURL(provider.Record)
	if err != nil {
		return "", err
	}
	payload := map[string]any{
		"model": provider.Record.Model,
		"messages": []map[string]string{
			{"role": "system", "content": systemPrompt},
			{"role": "user", "content": userPrompt},
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	endpoint := aiProviderEndpoint(base, "/chat/completions")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if provider.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if readErr != nil {
		return "", readErr
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", s.newHTTPError(provider, resp.StatusCode, raw)
	}
	var decoded struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return "", fmt.Errorf("decode AI provider response: %w", err)
	}
	if len(decoded.Choices) == 0 || strings.TrimSpace(decoded.Choices[0].Message.Content) == "" {
		return "", errors.New("AI provider returned an empty response")
	}
	return decoded.Choices[0].Message.Content, nil
}

func (s *AIProviderService) completeAnthropic(
	ctx context.Context,
	provider *resolvedAiProvider,
	systemPrompt, userPrompt string,
) (string, error) {
	base, err := aiProviderBaseURL(provider.Record)
	if err != nil {
		return "", err
	}
	payload := map[string]any{
		"model":      provider.Record.Model,
		"max_tokens": 2048,
		"system":     systemPrompt,
		"messages": []map[string]string{
			{"role": "user", "content": userPrompt},
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	endpoint := aiProviderEndpoint(base, "/messages")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("anthropic-version", "2023-06-01")
	req.Header.Set("x-api-key", provider.APIKey)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if readErr != nil {
		return "", readErr
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", s.newHTTPError(provider, resp.StatusCode, raw)
	}
	var decoded struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return "", fmt.Errorf("decode Anthropic response: %w", err)
	}
	var out strings.Builder
	for _, part := range decoded.Content {
		if part.Type == "text" {
			out.WriteString(part.Text)
		}
	}
	content := strings.TrimSpace(out.String())
	if content == "" {
		return "", errors.New("AI provider returned an empty response")
	}
	return content, nil
}

func (s *AIProviderService) newHTTPError(provider *resolvedAiProvider, status int, raw []byte) error {
	message := ""
	var decoded struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &decoded) == nil {
		message = strings.TrimSpace(decoded.Error.Message)
	}
	if message == "" {
		message = strings.TrimSpace(string(raw))
	}
	if len(message) > 240 {
		message = message[:240]
	}
	if provider != nil && provider.APIKey != "" {
		message = strings.ReplaceAll(message, provider.APIKey, "[redacted]")
	}
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Errorf("%w: %s", errAiProviderAuth, message)
	case http.StatusPaymentRequired:
		return fmt.Errorf("%w: %s", errAiProviderQuota, message)
	default:
		return &aiProviderHTTPError{StatusCode: status, Message: message}
	}
}

func (s *AIProviderService) sanitizeProviderError(provider *resolvedAiProvider, err error) string {
	if err == nil {
		return ""
	}
	message := err.Error()
	if provider != nil && provider.APIKey != "" {
		message = strings.ReplaceAll(message, provider.APIKey, "[redacted]")
	}
	if len(message) > 300 {
		message = message[:300]
	}
	return message
}

func mapAIProviderSecretError(err error) error {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return err
	}
	return internalError(err)
}

func mapAIProviderLookupError(err error) error {
	if errors.Is(err, errAiProviderUnavailable) {
		return invalidInput("provider not found or unavailable")
	}
	return mapAIProviderSecretError(err)
}
