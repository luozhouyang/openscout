package services

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/order"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"github.com/luozhouyang/openscout/apps/desktop/internal/secrets"
)

// OpsTokenStore is the small credential store surface needed by ops services.
// *secrets.Store satisfies it in production; tests inject a fake implementation.
type OpsTokenStore interface {
	Get(ctx context.Context, id string) (string, error)
	Has(ctx context.Context, id string) (bool, error)
	Set(ctx context.Context, id, value string) error
	Delete(ctx context.Context, id string) error
}

// OpsChannelOptions configures channel adapters and credential storage shared by
// the ops services.
type OpsChannelOptions struct {
	TokenStore     OpsTokenStore
	PIIStore       OpsPIIStore
	SecretPath     string
	DataDir        string
	KeyProvider    secrets.MasterKeyProvider
	Registry       *integration.Registry
	EtsyAPIKey     string
	EtsyBaseURL    string
	EtsyHTTPClient *http.Client
	Now            func() time.Time
}

type opsChannelDeps struct {
	tokens   OpsTokenStore
	pii      OpsPIIStore
	registry *integration.Registry
	apiKey   string
	now      func() time.Time
}

func newOpsChannelDeps(opts OpsChannelOptions) opsChannelDeps {
	tokens := opts.TokenStore
	if tokens == nil {
		path := strings.TrimSpace(opts.SecretPath)
		if path == "" && strings.TrimSpace(opts.DataDir) != "" {
			path = filepath.Join(opts.DataDir, "secrets.json")
		}
		if path != "" {
			provider := opts.KeyProvider
			if provider == nil {
				provider = secrets.NewKeyringProvider(secrets.SystemKeyring{})
			}
			tokens = secrets.NewStore(path, provider)
		}
	}
	pii := opts.PIIStore
	if pii == nil && tokens != nil {
		pii = tokens
	}
	registry := opts.Registry
	if registry == nil {
		baseURL := strings.TrimSpace(opts.EtsyBaseURL)
		if baseURL == "" {
			baseURL = "https://openapi.etsy.com"
		}
		registry = integration.NewRegistry(integration.NewEtsyAdapter(opts.EtsyHTTPClient, baseURL))
	}
	apiKey := strings.TrimSpace(opts.EtsyAPIKey)
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("ETSY_API_KEY"))
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return opsChannelDeps{tokens: tokens, pii: pii, registry: registry, apiKey: apiKey, now: now}
}

func (d opsChannelDeps) nowUTC() time.Time {
	if d.now == nil {
		return time.Now().UTC()
	}
	return d.now().UTC()
}

func opsTokenSecretRef(connectionID string) string {
	return "ops:" + connectionID
}

func opsWrapError(err error) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) {
		return ae
	}
	return internalError(err)
}

func opsNewID(prefix string) string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return prefix + "_" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return prefix + "_" + hex.EncodeToString(buf)
}

func opsStableID(prefix, seed string) string {
	sum := sha256.Sum256([]byte(seed))
	return prefix + "_" + hex.EncodeToString(sum[:8])
}

func opsAuditPayload(payload map[string]any) string {
	data, err := json.Marshal(payload)
	if err != nil {
		return "{}"
	}
	return string(data)
}

func (d opsChannelDeps) adapterFor(platform string) (integration.ChannelAdapter, error) {
	if d.registry == nil {
		return nil, apperr.New(apperr.CodeInvalidInput, "channel adapter registry is not configured")
	}
	adapter, ok := d.registry.Get(platform)
	if !ok {
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported platform: "+strings.TrimSpace(platform),
			apperr.WithContext(map[string]any{"platform": platform}),
		)
	}
	return adapter, nil
}

func (d opsChannelDeps) credentialFor(ctx context.Context, conn *store.Connection) (integration.ConnectionCredential, error) {
	if conn == nil {
		return integration.ConnectionCredential{}, invalidInput("connection is required")
	}
	if d.tokens == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "secure credential storage is not available on this system")
	}
	ref := opsTokenSecretRef(conn.ID)
	if conn.TokenSecretRef != nil && strings.TrimSpace(*conn.TokenSecretRef) != "" {
		ref = strings.TrimSpace(*conn.TokenSecretRef)
	}
	token, err := d.tokens.Get(ctx, ref)
	if err != nil {
		return integration.ConnectionCredential{}, opsWrapError(err)
	}
	if strings.TrimSpace(token) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"connection has no stored access token",
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	return integration.ConnectionCredential{
		ShopID:      conn.ShopExternalID,
		APIKey:      d.apiKey,
		AccessToken: token,
	}, nil
}

func (d opsChannelDeps) hasToken(ctx context.Context, conn *store.Connection) bool {
	if conn == nil || d.tokens == nil || conn.TokenSecretRef == nil || strings.TrimSpace(*conn.TokenSecretRef) == "" {
		return false
	}
	ok, err := d.tokens.Has(ctx, strings.TrimSpace(*conn.TokenSecretRef))
	return err == nil && ok
}

// OpsListInput is shared by ops connection and supplier list endpoints.
type OpsListInput struct {
	Query    string `json:"query,omitempty"`
	Platform string `json:"platform,omitempty"`
	Status   string `json:"status,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// OpsIDInput identifies a single ops aggregate by id.
type OpsIDInput struct {
	ID string `json:"id"`
}

// OpsCapabilities mirrors the declared channel capability matrix.
type OpsCapabilities struct {
	ProductsRead     bool `json:"productsRead"`
	ProductsWrite    bool `json:"productsWrite"`
	OrdersRead       bool `json:"ordersRead"`
	FulfillmentWrite bool `json:"fulfillmentWrite"`
	AdsRead          bool `json:"adsRead"`
}

func opsCapabilitiesFromIntegration(caps integration.Capabilities) OpsCapabilities {
	return OpsCapabilities{
		ProductsRead:     caps.ProductsRead,
		ProductsWrite:    caps.ProductsWrite,
		OrdersRead:       caps.OrdersRead,
		FulfillmentWrite: caps.FulfillmentWrite,
		AdsRead:          caps.AdsRead,
	}
}

func opsParseScopes(raw string) []string {
	scopes := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return scopes
	}
	if err := json.Unmarshal([]byte(raw), &scopes); err != nil {
		return make([]string, 0)
	}
	if scopes == nil {
		scopes = make([]string, 0)
	}
	return scopes
}

func opsParseCapabilities(raw string) OpsCapabilities {
	var caps OpsCapabilities
	if strings.TrimSpace(raw) == "" {
		return caps
	}
	_ = json.Unmarshal([]byte(raw), &caps)
	return caps
}

// OpsConnection is the safe connection representation returned to the UI. It
// never contains tokens or secret references.
type OpsConnection struct {
	ID             string          `json:"id"`
	Platform       string          `json:"platform"`
	ShopExternalID string          `json:"shopExternalId"`
	ShopName       string          `json:"shopName"`
	Status         string          `json:"status"`
	Scopes         []string        `json:"scopes"`
	Capabilities   OpsCapabilities `json:"capabilities"`
	HasToken       bool            `json:"hasToken"`
	LastSyncedAt   *string         `json:"lastSyncedAt"`
	LastError      *string         `json:"lastError"`
	CreatedAt      string          `json:"createdAt"`
	UpdatedAt      string          `json:"updatedAt"`
}

// OpsConnectionListResult is the list response for connections.
type OpsConnectionListResult struct {
	Connections []OpsConnection `json:"connections"`
}

// OpsSaveConnectionInput creates or updates a connection. AccessToken (or the
// Token alias) is stored encrypted and is never returned to the UI.
type OpsSaveConnectionInput struct {
	ID             string           `json:"id,omitempty"`
	Platform       string           `json:"platform"`
	ShopExternalID string           `json:"shopExternalId"`
	ShopName       string           `json:"shopName,omitempty"`
	Status         string           `json:"status,omitempty"`
	Scopes         []string         `json:"scopes,omitempty"`
	Capabilities   *OpsCapabilities `json:"capabilities,omitempty"`
	AccessToken    string           `json:"accessToken,omitempty"`
	Token          string           `json:"token,omitempty"`
}

// OpsSyncResult summarizes one connection sync run.
type OpsSyncResult struct {
	ConnectionID   string `json:"connectionId"`
	Status         string `json:"status"`
	ProductsSynced int    `json:"productsSynced"`
	OrdersSynced   int    `json:"ordersSynced"`
	LastSyncedAt   string `json:"lastSyncedAt"`
}

// OpsStoresService exposes channel connections and sync to Wails.
type OpsStoresService struct {
	repo *store.Repository
	db   *sql.DB
	deps opsChannelDeps
}

// OpsStoresServiceOptions configures OpsStoresService; mainly useful for tests.
type OpsStoresServiceOptions struct {
	DB *sql.DB
	OpsChannelOptions
}

// NewOpsStoresService creates a stores service with default options.
func NewOpsStoresService(db *sql.DB) *OpsStoresService {
	return NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: db})
}

// NewOpsStoresServiceWithOptions creates a stores service with injectable
// adapters, token storage and clock.
func NewOpsStoresServiceWithOptions(opts OpsStoresServiceOptions) *OpsStoresService {
	return &OpsStoresService{
		repo: store.New(opts.DB),
		db:   opts.DB,
		deps: newOpsChannelDeps(opts.OpsChannelOptions),
	}
}

func (s *OpsStoresService) toConnection(ctx context.Context, conn store.Connection, hasTokenOverride *bool) OpsConnection {
	hasToken := s.deps.hasToken(ctx, &conn)
	if hasTokenOverride != nil {
		hasToken = *hasTokenOverride
	}
	return OpsConnection{
		ID:             conn.ID,
		Platform:       conn.Platform,
		ShopExternalID: conn.ShopExternalID,
		ShopName:       conn.ShopName,
		Status:         conn.Status,
		Scopes:         opsParseScopes(conn.ScopesJSON),
		Capabilities:   opsParseCapabilities(conn.CapabilitiesJSON),
		HasToken:       hasToken,
		LastSyncedAt:   conn.LastSyncedAt,
		LastError:      conn.LastError,
		CreatedAt:      conn.CreatedAt,
		UpdatedAt:      conn.UpdatedAt,
	}
}

// ListConnections lists connections without exposing token material.
func (s *OpsStoresService) ListConnections(input OpsListInput) (OpsConnectionListResult, error) {
	if s == nil || s.repo == nil {
		return OpsConnectionListResult{}, apperr.New(apperr.CodeInternal, "ops stores service is not configured")
	}
	ctx := context.Background()
	connections, err := s.repo.ListConnections(ctx, store.ConnectionFilter{
		Platform: input.Platform,
		Status:   input.Status,
		Query:    input.Query,
		Limit:    input.Limit,
		Offset:   input.Offset,
	})
	if err != nil {
		return OpsConnectionListResult{}, opsWrapError(err)
	}
	result := OpsConnectionListResult{Connections: make([]OpsConnection, 0, len(connections))}
	for _, conn := range connections {
		result.Connections = append(result.Connections, s.toConnection(ctx, conn, nil))
	}
	return result, nil
}

// SaveConnection creates or updates a connection and optionally stores its
// access token in the encrypted token store.
func (s *OpsStoresService) SaveConnection(input OpsSaveConnectionInput) (OpsConnection, error) {
	if s == nil || s.repo == nil {
		return OpsConnection{}, apperr.New(apperr.CodeInternal, "ops stores service is not configured")
	}
	ctx := context.Background()
	platform := strings.ToLower(strings.TrimSpace(input.Platform))
	shopExternalID := strings.TrimSpace(input.ShopExternalID)
	if platform == "" {
		return OpsConnection{}, invalidInput("platform is required")
	}
	if shopExternalID == "" {
		return OpsConnection{}, invalidInput("shopExternalId is required")
	}

	existingID := strings.TrimSpace(input.ID)
	if s.db != nil {
		var byShopID string
		err := s.db.QueryRowContext(ctx,
			"SELECT id FROM ops_channel_connections WHERE platform = ? AND shop_external_id = ?",
			platform, shopExternalID,
		).Scan(&byShopID)
		if err == nil && strings.TrimSpace(byShopID) != "" {
			existingID = strings.TrimSpace(byShopID)
		} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return OpsConnection{}, internalError(err)
		}
	}
	var existing *store.Connection
	if existingID != "" {
		found, err := s.repo.GetConnection(ctx, existingID)
		if err == nil {
			existing = found
		} else if !isOpsNotFound(err) {
			return OpsConnection{}, opsWrapError(err)
		}
	}
	if existingID == "" {
		existingID = opsNewID("conn")
	}

	now := s.deps.nowUTC()
	nowText := now.Format(time.RFC3339)
	createdAt := nowText
	if existing != nil && strings.TrimSpace(existing.CreatedAt) != "" {
		createdAt = existing.CreatedAt
	}
	updatedAt := nowText

	scopesJSON := "[]"
	if input.Scopes != nil {
		data, err := json.Marshal(input.Scopes)
		if err != nil {
			return OpsConnection{}, invalidInput("scopes must be a string array")
		}
		scopesJSON = string(data)
	} else if existing != nil && strings.TrimSpace(existing.ScopesJSON) != "" {
		scopesJSON = existing.ScopesJSON
	}

	capabilitiesJSON := "{}"
	adapter, adapterErr := s.deps.registry.Get(platform)
	if adapterErr {
		caps := adapter.Capabilities()
		data, err := json.Marshal(opsCapabilitiesFromIntegration(caps))
		if err != nil {
			return OpsConnection{}, internalError(err)
		}
		capabilitiesJSON = string(data)
	} else if input.Capabilities != nil {
		data, err := json.Marshal(*input.Capabilities)
		if err != nil {
			return OpsConnection{}, internalError(err)
		}
		capabilitiesJSON = string(data)
	} else if existing != nil && strings.TrimSpace(existing.CapabilitiesJSON) != "" {
		capabilitiesJSON = existing.CapabilitiesJSON
	}

	status := strings.TrimSpace(input.Status)
	if status == "" {
		if existing != nil && strings.TrimSpace(existing.Status) != "" {
			status = existing.Status
		} else if strings.TrimSpace(input.AccessToken) != "" || strings.TrimSpace(input.Token) != "" {
			status = "connected"
		} else {
			status = "disconnected"
		}
	}

	tokenValue := strings.TrimSpace(input.AccessToken)
	if tokenValue == "" {
		tokenValue = strings.TrimSpace(input.Token)
	}
	var tokenRef *string
	if existing != nil && existing.TokenSecretRef != nil && strings.TrimSpace(*existing.TokenSecretRef) != "" {
		ref := strings.TrimSpace(*existing.TokenSecretRef)
		tokenRef = &ref
	}
	if tokenValue != "" {
		if s.deps.tokens == nil {
			return OpsConnection{}, apperr.New(apperr.CodeInternal, "secure credential storage is not available on this system")
		}
		ref := opsTokenSecretRef(existingID)
		if err := s.deps.tokens.Set(ctx, ref, tokenValue); err != nil {
			return OpsConnection{}, opsWrapError(err)
		}
		tokenRef = &ref
	}

	var lastSyncedAt, lastError *string
	if existing != nil {
		lastSyncedAt = existing.LastSyncedAt
		lastError = existing.LastError
	}
	saved, err := s.repo.UpsertConnection(ctx, store.Connection{
		ID:               existingID,
		Platform:         platform,
		ShopExternalID:   shopExternalID,
		ShopName:         strings.TrimSpace(input.ShopName),
		Status:           status,
		ScopesJSON:       scopesJSON,
		CapabilitiesJSON: capabilitiesJSON,
		TokenSecretRef:   tokenRef,
		LastSyncedAt:     lastSyncedAt,
		LastError:        lastError,
		CreatedAt:        createdAt,
		UpdatedAt:        updatedAt,
	})
	if err != nil {
		return OpsConnection{}, opsWrapError(err)
	}

	var hasTokenOverride *bool
	if tokenValue != "" {
		has := true
		hasTokenOverride = &has
	}
	converted := s.toConnection(ctx, *saved, hasTokenOverride)
	if err := s.repo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "channel_connection",
		AggregateID:   saved.ID,
		Action:        "connection.saved",
		PayloadJSON: opsAuditPayload(map[string]any{
			"platform":       saved.Platform,
			"shopExternalId": saved.ShopExternalID,
			"status":         saved.Status,
			"hasToken":       converted.HasToken,
		}),
		CreatedAt: nowText,
	}); err != nil {
		return OpsConnection{}, opsWrapError(err)
	}
	return converted, nil
}

// DeleteConnection removes a connection and its stored access token.
func (s *OpsStoresService) DeleteConnection(input OpsIDInput) (bool, error) {
	if s == nil || s.repo == nil {
		return false, apperr.New(apperr.CodeInternal, "ops stores service is not configured")
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return false, invalidInput("id is required")
	}
	conn, err := s.repo.GetConnection(ctx, id)
	if err != nil {
		if isOpsNotFound(err) {
			return false, apperr.New(apperr.CodeNotFound, "connection not found")
		}
		return false, opsWrapError(err)
	}
	if err := s.repo.DeleteConnection(ctx, id); err != nil {
		return false, opsWrapError(err)
	}
	if s.deps.tokens != nil {
		ref := opsTokenSecretRef(id)
		if conn.TokenSecretRef != nil && strings.TrimSpace(*conn.TokenSecretRef) != "" {
			ref = strings.TrimSpace(*conn.TokenSecretRef)
		}
		_ = s.deps.tokens.Delete(ctx, ref)
	}
	if err := s.repo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "channel_connection",
		AggregateID:   id,
		Action:        "connection.deleted",
		PayloadJSON:   opsAuditPayload(map[string]any{"platform": conn.Platform}),
		CreatedAt:     s.deps.nowUTC().Format(time.RFC3339),
	}); err != nil {
		return false, opsWrapError(err)
	}
	return true, nil
}

// SyncConnection synchronizes listings and orders for one connection. Failures
// are recorded on the connection and never affect other connections.
func (s *OpsStoresService) SyncConnection(input OpsIDInput) (OpsSyncResult, error) {
	if s == nil || s.repo == nil {
		return OpsSyncResult{}, apperr.New(apperr.CodeInternal, "ops stores service is not configured")
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsSyncResult{}, invalidInput("id is required")
	}
	conn, err := s.repo.GetConnection(ctx, id)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsSyncResult{}, apperr.New(apperr.CodeNotFound, "connection not found")
		}
		return OpsSyncResult{}, opsWrapError(err)
	}
	result, err := s.syncConnection(ctx, conn)
	if err != nil {
		wrapped := opsWrapError(err)
		recordErr := s.recordSyncFailure(ctx, conn, wrapped)
		if recordErr != nil {
			return OpsSyncResult{}, errors.Join(wrapped, recordErr)
		}
		return OpsSyncResult{}, wrapped
	}
	return result, nil
}

func (s *OpsStoresService) recordSyncFailure(ctx context.Context, conn *store.Connection, syncErr error) error {
	if s.repo == nil || conn == nil || syncErr == nil {
		return nil
	}
	at := s.deps.nowUTC().Format(time.RFC3339)
	updateErr := s.repo.UpdateConnectionSyncFailure(ctx, conn.ID, "error", syncErr.Error(), at)
	if updateErr != nil {
		updateErr = opsWrapError(updateErr)
	}
	auditErr := s.repo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "channel_connection",
		AggregateID:   conn.ID,
		Action:        "connection.sync_failed",
		PayloadJSON:   opsAuditPayload(map[string]any{"platform": conn.Platform, "error": syncErr.Error()}),
		CreatedAt:     at,
	})
	if auditErr != nil {
		auditErr = opsWrapError(auditErr)
	}
	return errors.Join(updateErr, auditErr)
}

func (s *OpsStoresService) syncConnection(ctx context.Context, conn *store.Connection) (OpsSyncResult, error) {
	adapter, err := s.deps.adapterFor(conn.Platform)
	if err != nil {
		return OpsSyncResult{}, err
	}
	caps := adapter.Capabilities()
	if !caps.ProductsRead && !caps.OrdersRead {
		return OpsSyncResult{}, integration.CapabilityUnavailableError("sync")
	}
	cred, err := s.deps.credentialFor(ctx, conn)
	if err != nil {
		return OpsSyncResult{}, err
	}
	syncedAt := s.deps.nowUTC().Format(time.RFC3339)
	productsSynced := 0
	ordersSynced := 0

	if caps.ProductsRead {
		count, err := s.syncProducts(ctx, conn, adapter, cred, syncedAt)
		if err != nil {
			cursorErr := s.recordCursorError(ctx, conn.ID, "products", err, syncedAt)
			if cursorErr != nil {
				return OpsSyncResult{}, errors.Join(err, cursorErr)
			}
			return OpsSyncResult{}, err
		}
		productsSynced = count
	}
	if caps.OrdersRead {
		count, err := s.syncOrders(ctx, conn, adapter, cred, syncedAt)
		if err != nil {
			cursorErr := s.recordCursorError(ctx, conn.ID, "orders", err, syncedAt)
			if cursorErr != nil {
				return OpsSyncResult{}, errors.Join(err, cursorErr)
			}
			return OpsSyncResult{}, err
		}
		ordersSynced = count
	}

	status := "connected"
	if err := s.repo.UpdateConnectionSyncSuccess(ctx, conn.ID, status, syncedAt); err != nil {
		return OpsSyncResult{}, opsWrapError(err)
	}
	if err := s.repo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "channel_connection",
		AggregateID:   conn.ID,
		Action:        "connection.synced",
		PayloadJSON: opsAuditPayload(map[string]any{
			"platform":       conn.Platform,
			"productsSynced": productsSynced,
			"ordersSynced":   ordersSynced,
		}),
		CreatedAt: syncedAt,
	}); err != nil {
		return OpsSyncResult{}, opsWrapError(err)
	}
	return OpsSyncResult{
		ConnectionID:   conn.ID,
		Status:         status,
		ProductsSynced: productsSynced,
		OrdersSynced:   ordersSynced,
		LastSyncedAt:   syncedAt,
	}, nil
}

func (s *OpsStoresService) existingCursorValue(ctx context.Context, connectionID, resource string) (string, *store.Cursor) {
	cursor, err := s.repo.GetCursor(ctx, connectionID, resource)
	if err != nil || cursor == nil {
		return "", nil
	}
	if cursor.Cursor == nil {
		return "", cursor
	}
	return *cursor.Cursor, cursor
}

func (s *OpsStoresService) recordCursorError(ctx context.Context, connectionID, resource string, syncErr error, at string) error {
	existing, _ := s.repo.GetCursor(ctx, connectionID, resource)
	cur := store.Cursor{ConnectionID: connectionID, Resource: resource, UpdatedAt: at}
	if existing != nil {
		cur.Cursor = existing.Cursor
		cur.Watermark = existing.Watermark
		cur.LastSuccessAt = existing.LastSuccessAt
	}
	msg := syncErr.Error()
	cur.LastError = &msg
	if _, err := s.repo.UpsertCursor(ctx, cur); err != nil {
		return opsWrapError(err)
	}
	return nil
}

func (s *OpsStoresService) syncProducts(ctx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential, syncedAt string) (int, error) {
	cursorValue, existing := s.existingCursorValue(ctx, conn.ID, "products")
	nextCursor := cursorValue
	count := 0
	for page := 0; page < 100; page++ {
		result, err := adapter.ListListings(ctx, cred, nextCursor)
		if err != nil {
			return count, err
		}
		for _, listing := range result.Listings {
			raw, err := json.Marshal(listing)
			if err != nil {
				return count, internalError(err)
			}
			title := strings.TrimSpace(listing.Title)
			if title == "" {
				title = listing.ExternalID
			}
			product := catalog.Product{
				ID:                opsStableID("prod", conn.ID+":"+listing.ExternalID),
				ConnectionID:      conn.ID,
				ExternalListingID: listing.ExternalID,
				Title:             title,
				Status:            listing.Status,
				PriceMinor:        listing.PriceMinor,
				Currency:          listing.Currency,
				RawSnapshotJSON:   string(raw),
				SyncedAt:          syncedAt,
				CreatedAt:         syncedAt,
				UpdatedAt:         syncedAt,
			}
			if _, err := catalog.New(s.db).UpsertProduct(ctx, product); err != nil {
				return count, opsWrapError(err)
			}
			count++
		}
		if result.NextCursor == "" || result.NextCursor == nextCursor {
			nextCursor = ""
			break
		}
		nextCursor = result.NextCursor
	}
	cur := store.Cursor{
		ConnectionID:  conn.ID,
		Resource:      "products",
		LastSuccessAt: &syncedAt,
		UpdatedAt:     syncedAt,
	}
	if existing != nil {
		cur.Watermark = existing.Watermark
	}
	if nextCursor != "" {
		value := nextCursor
		cur.Cursor = &value
	}
	if _, err := s.repo.UpsertCursor(ctx, cur); err != nil {
		return count, opsWrapError(err)
	}
	return count, nil
}

func (s *OpsStoresService) syncOrders(ctx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential, syncedAt string) (int, error) {
	cursorValue, existing := s.existingCursorValue(ctx, conn.ID, "orders")
	startCursor := cursorValue
	since := time.Time{}
	if existing != nil && existing.Watermark != nil && strings.TrimSpace(*existing.Watermark) != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(*existing.Watermark)); err == nil {
			since = parsed
		} else if parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(*existing.Watermark)); err == nil {
			since = parsed
		}
	}
	nextCursor := startCursor
	count := 0
	for page := 0; page < 100; page++ {
		result, err := adapter.ListOrders(ctx, cred, since, nextCursor)
		if err != nil {
			return count, err
		}
		for _, externalOrder := range result.Orders {
			items := make([]order.OrderItem, 0, len(externalOrder.Items))
			for _, item := range externalOrder.Items {
				var skuPtr *string
				if strings.TrimSpace(item.SKU) != "" {
					sku := item.SKU
					skuPtr = &sku
				}
				items = append(items, order.OrderItem{
					ExternalLineID: item.ExternalLineID,
					Title:          item.Title,
					SKU:            skuPtr,
					Quantity:       item.Quantity,
					UnitPriceMinor: item.UnitPriceMinor,
				})
			}
			addressJSON, err := json.Marshal(externalOrder.ShippingAddress)
			if err != nil {
				return count, internalError(err)
			}
			orderID := opsStableID("ord", conn.ID+":"+externalOrder.ExternalID)
			if s.db != nil {
				var existingID string
				err := s.db.QueryRowContext(ctx,
					"SELECT id FROM orders WHERE connection_id = ? AND external_order_id = ?",
					conn.ID, externalOrder.ExternalID,
				).Scan(&existingID)
				if err == nil && strings.TrimSpace(existingID) != "" {
					orderID = strings.TrimSpace(existingID)
				} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return count, opsWrapError(err)
				}
			}
			storedAddress, err := opsEncryptShippingAddress(ctx, s.deps.pii, orderID, string(addressJSON))
			if err != nil {
				return count, err
			}
			if _, err := order.New(s.db).UpsertOrder(ctx, order.Order{
				ID:                  orderID,
				ConnectionID:        conn.ID,
				ExternalOrderID:     externalOrder.ExternalID,
				Status:              externalOrder.Status,
				Currency:            externalOrder.Currency,
				SubtotalMinor:       externalOrder.SubtotalMinor,
				ShippingMinor:       externalOrder.ShippingMinor,
				TaxMinor:            externalOrder.TaxMinor,
				TotalMinor:          externalOrder.TotalMinor,
				BuyerName:           externalOrder.BuyerName,
				ShippingAddressJSON: storedAddress,
				PlacedAt:            externalOrder.PlacedAt,
				SyncedAt:            syncedAt,
				CreatedAt:           syncedAt,
				UpdatedAt:           syncedAt,
			}, items); err != nil {
				return count, opsWrapError(err)
			}
			count++
		}
		if result.NextCursor == "" || result.NextCursor == nextCursor {
			nextCursor = ""
			break
		}
		nextCursor = result.NextCursor
	}
	cur := store.Cursor{
		ConnectionID:  conn.ID,
		Resource:      "orders",
		LastSuccessAt: &syncedAt,
		UpdatedAt:     syncedAt,
	}
	watermark := syncedAt
	cur.Watermark = &watermark
	if nextCursor != "" {
		value := nextCursor
		cur.Cursor = &value
	}
	if _, err := s.repo.UpsertCursor(ctx, cur); err != nil {
		return count, opsWrapError(err)
	}
	return count, nil
}

func isOpsNotFound(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, sql.ErrNoRows) {
		return true
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae.Code == apperr.CodeNotFound {
		return true
	}
	return false
}
