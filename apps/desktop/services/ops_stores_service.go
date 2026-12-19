package services

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/connect"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsConnection is the safe connection representation returned to the UI. It
// never contains tokens, secrets, or secret references.
type OpsConnection struct {
	ID             string                   `json:"id"`
	Platform       string                   `json:"platform"`
	AuthMethod     string                   `json:"authMethod"`
	ShopExternalID string                   `json:"shopExternalId"`
	ShopName       string                   `json:"shopName"`
	Marketplace    string                   `json:"marketplace"`
	Currency       string                   `json:"currency"`
	Status         string                   `json:"status"`
	Scopes         []string                 `json:"scopes"`
	Capabilities   integration.Capabilities `json:"capabilities"`
	HasCredentials bool                     `json:"hasCredentials"`
	LastVerifiedAt *string                  `json:"lastVerifiedAt"`
	LastError      *string                  `json:"lastError"`
	CreatedAt      string                   `json:"createdAt"`
	UpdatedAt      string                   `json:"updatedAt"`
}

// OpsConnectionListResult is the list response for connections.
type OpsConnectionListResult struct {
	Connections []OpsConnection `json:"connections"`
	Total       int             `json:"total"`
}

// OpsPlatformDescriptor describes how a platform can be connected.
type OpsPlatformDescriptor struct {
	Platform          string                             `json:"platform"`
	DisplayName       string                             `json:"displayName"`
	Available         bool                               `json:"available"`
	UnavailableReason string                             `json:"unavailableReason"`
	AuthMethods       []integration.AuthMethodDescriptor `json:"authMethods"`
	Capabilities      integration.Capabilities           `json:"capabilities"`
}

// OpsConnectOption is one selectable shop option in a connect step.
type OpsConnectOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// OpsConnectStep is the UI-safe state of a connection flow.
type OpsConnectStep struct {
	FlowID       string                  `json:"flowId"`
	Platform     string                  `json:"platform"`
	Status       string                  `json:"status"`
	StepType     string                  `json:"stepType"`
	AuthorizeURL string                  `json:"authorizeUrl"`
	Scopes       []string                `json:"scopes"`
	Fields       []integration.AuthField `json:"fields"`
	Options      []OpsConnectOption      `json:"options"`
	Connection   *OpsConnection          `json:"connection"`
	ErrorCode    string                  `json:"errorCode"`
	ErrorMessage string                  `json:"errorMessage"`
}

// OpsStoreListInput filters and paginates connections.
type OpsStoreListInput struct {
	Platform string `json:"platform,omitempty"`
	Status   string `json:"status,omitempty"`
	Query    string `json:"query,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// OpsStartConnectInput starts a connection flow.
type OpsStartConnectInput struct {
	Platform              string            `json:"platform"`
	AuthMethod            string            `json:"authMethod,omitempty"`
	Credentials           map[string]string `json:"credentials,omitempty"`
	ReconnectConnectionID string            `json:"reconnectConnectionId,omitempty"`
}

// OpsContinueConnectInput advances a pending connection flow.
type OpsContinueConnectInput struct {
	FlowID         string            `json:"flowId"`
	Values         map[string]string `json:"values,omitempty"`
	SelectedOption string            `json:"selectedOption,omitempty"`
}

// OpsConnectSessionInput queries a connection flow session.
type OpsConnectSessionInput struct {
	FlowID string `json:"flowId"`
}

// OpsConnectionIDInput identifies a connection.
type OpsConnectionIDInput struct {
	ID string `json:"id"`
}

// OpsUpdateConnectionInput updates non-sensitive connection fields.
type OpsUpdateConnectionInput struct {
	ID       string `json:"id"`
	ShopName string `json:"shopName"`
}

// OpsUpdateConnectionCredentialsInput updates stored API-key/direct
// credentials for an existing connection without exposing secret values.
type OpsUpdateConnectionCredentialsInput struct {
	ID     string            `json:"id"`
	Values map[string]string `json:"values,omitempty"`
}

// OpsStoresService exposes connection authorization and management to Wails.
type OpsStoresService struct {
	repo    *store.Repository
	manager *connect.Manager
}

// OpsStoresServiceOptions configures OpsStoresService.
type OpsStoresServiceOptions struct {
	DB      *sql.DB
	Manager *connect.Manager
}

// NewOpsStoresService creates a stores service with default options.
func NewOpsStoresService(db *sql.DB) *OpsStoresService {
	return NewOpsStoresServiceWithOptions(OpsStoresServiceOptions{DB: db})
}

// NewOpsStoresServiceWithOptions creates a stores service with an injected
// connect manager.
func NewOpsStoresServiceWithOptions(opts OpsStoresServiceOptions) *OpsStoresService {
	return &OpsStoresService{
		repo:    store.New(opts.DB),
		manager: opts.Manager,
	}
}

func opsStoreWrapError(err error) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) {
		return ae
	}
	return internalError(err)
}

func opsStoreEnsureManager(s *OpsStoresService) error {
	if s == nil || s.manager == nil {
		return apperr.New(apperr.CodeInternal, "ops connect manager is not configured")
	}
	return nil
}

func opsStoreEnsureRepo(s *OpsStoresService) error {
	if s == nil || s.repo == nil {
		return apperr.New(apperr.CodeInternal, "ops stores service is not configured")
	}
	return nil
}

func opsStoreCloneStringPtr(v *string) *string {
	if v == nil {
		return nil
	}
	out := *v
	return &out
}

func opsStoreCopyStrings(in []string) []string {
	out := make([]string, 0, len(in))
	out = append(out, in...)
	return out
}

func opsStoreCopyAuthOptions(in []integration.AuthOption) []integration.AuthOption {
	if in == nil {
		return nil
	}
	out := make([]integration.AuthOption, len(in))
	copy(out, in)
	return out
}

func opsStoreCopyAuthFields(in []integration.AuthField) []integration.AuthField {
	out := make([]integration.AuthField, 0, len(in))
	for _, field := range in {
		copied := field
		copied.Options = opsStoreCopyAuthOptions(field.Options)
		out = append(out, copied)
	}
	return out
}

func opsStoreCopyAuthMethods(in []integration.AuthMethodDescriptor) []integration.AuthMethodDescriptor {
	out := make([]integration.AuthMethodDescriptor, 0, len(in))
	for _, method := range in {
		copied := method
		copied.Fields = opsStoreCopyAuthFields(method.Fields)
		copied.Scopes = opsStoreCopyStrings(method.Scopes)
		out = append(out, copied)
	}
	return out
}

func opsStoreBoolValue(values map[string]bool, keys ...string) bool {
	for _, key := range keys {
		if value, ok := values[key]; ok {
			return value
		}
	}
	return false
}

func opsStoreCapabilitiesFromMap(values map[string]bool) integration.Capabilities {
	return integration.Capabilities{
		ProductsRead:     opsStoreBoolValue(values, "productsRead", "products_read"),
		ProductsWrite:    opsStoreBoolValue(values, "productsWrite", "products_write"),
		ProductsCreate:   opsStoreBoolValue(values, "productsCreate", "products_create"),
		OrdersRead:       opsStoreBoolValue(values, "ordersRead", "orders_read"),
		OrdersDetail:     opsStoreBoolValue(values, "ordersDetail", "orders_detail"),
		FulfillmentWrite: opsStoreBoolValue(values, "fulfillmentWrite", "fulfillment_write"),
		AdsRead:          opsStoreBoolValue(values, "adsRead", "ads_read"),
	}
}

func (s *OpsStoresService) opsStoreConnection(conn store.Connection) OpsConnection {
	capabilities := opsStoreCapabilitiesFromMap(conn.Capabilities)
	if len(conn.Capabilities) == 0 && s != nil && s.manager != nil {
		if adapter, ok := s.manager.Adapter(conn.Platform); ok {
			capabilities = adapter.Capabilities()
		}
	}
	hasCredentials := conn.TokenSecretRef != nil && strings.TrimSpace(*conn.TokenSecretRef) != ""
	return OpsConnection{
		ID:             conn.ID,
		Platform:       conn.Platform,
		AuthMethod:     conn.AuthMethod,
		ShopExternalID: conn.ShopExternalID,
		ShopName:       conn.ShopName,
		Marketplace:    conn.Marketplace,
		Currency:       conn.Currency,
		Status:         conn.Status,
		Scopes:         opsStoreCopyStrings(conn.Scopes),
		Capabilities:   capabilities,
		HasCredentials: hasCredentials,
		LastVerifiedAt: opsStoreCloneStringPtr(conn.LastVerifiedAt),
		LastError:      opsStoreCloneStringPtr(conn.LastError),
		CreatedAt:      conn.CreatedAt,
		UpdatedAt:      conn.UpdatedAt,
	}
}

func (s *OpsStoresService) opsStoreConnectStep(step connect.Step) OpsConnectStep {
	mapped := OpsConnectStep{
		FlowID:       step.FlowID,
		Platform:     step.Platform,
		Status:       step.Status,
		StepType:     step.StepType,
		AuthorizeURL: step.AuthorizeURL,
		Scopes:       opsStoreCopyStrings(step.Scopes),
		Fields:       opsStoreCopyAuthFields(step.Fields),
		Options:      make([]OpsConnectOption, 0, len(step.Options)),
		ErrorCode:    step.ErrorCode,
		ErrorMessage: step.ErrorMessage,
	}
	for _, option := range step.Options {
		mapped.Options = append(mapped.Options, OpsConnectOption{Value: option.Value, Label: option.Label})
	}
	if step.Connection != nil {
		connection := s.opsStoreConnection(*step.Connection)
		mapped.Connection = &connection
	}
	return mapped
}

// GetPlatformCatalog returns connection descriptors for configured platforms.
func (s *OpsStoresService) GetPlatformCatalog() ([]OpsPlatformDescriptor, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return nil, err
	}
	platforms := s.manager.Platforms()
	result := make([]OpsPlatformDescriptor, 0, len(platforms))
	for _, platform := range platforms {
		descriptor := OpsPlatformDescriptor{
			Platform:     platform,
			DisplayName:  platform,
			AuthMethods:  []integration.AuthMethodDescriptor{},
			Capabilities: integration.Capabilities{},
		}
		adapter, ok := s.manager.Adapter(platform)
		if !ok {
			descriptor.UnavailableReason = "platform adapter is not available"
			result = append(result, descriptor)
			continue
		}
		if displayName := strings.TrimSpace(adapter.DisplayName()); displayName != "" {
			descriptor.DisplayName = displayName
		}
		descriptor.AuthMethods = opsStoreCopyAuthMethods(adapter.AuthMethods())
		descriptor.Capabilities = adapter.Capabilities()
		ready, reason := s.manager.Readiness(platform)
		descriptor.Available = ready
		if !ready {
			if strings.TrimSpace(reason) == "" {
				reason = "platform is not available"
			}
			descriptor.UnavailableReason = reason
		}
		result = append(result, descriptor)
	}
	return result, nil
}

// StartConnect starts a connection flow.
func (s *OpsStoresService) StartConnect(input OpsStartConnectInput) (OpsConnectStep, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnectStep{}, err
	}
	platform := strings.TrimSpace(input.Platform)
	if platform == "" {
		return OpsConnectStep{}, invalidInput("platform is required")
	}
	step, err := s.manager.Start(context.Background(), connect.StartInput{
		Platform:              platform,
		AuthMethod:            strings.TrimSpace(input.AuthMethod),
		Credentials:           input.Credentials,
		ReconnectConnectionID: strings.TrimSpace(input.ReconnectConnectionID),
	})
	mapped := s.opsStoreConnectStep(step)
	if err != nil {
		return mapped, opsStoreWrapError(err)
	}
	return mapped, nil
}

// ContinueConnect advances a pending connection flow.
func (s *OpsStoresService) ContinueConnect(input OpsContinueConnectInput) (OpsConnectStep, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnectStep{}, err
	}
	flowID := strings.TrimSpace(input.FlowID)
	if flowID == "" {
		return OpsConnectStep{}, invalidInput("flowId is required")
	}
	step, err := s.manager.Continue(context.Background(), connect.ContinueInput{
		FlowID:         flowID,
		Values:         input.Values,
		SelectedOption: strings.TrimSpace(input.SelectedOption),
	})
	mapped := s.opsStoreConnectStep(step)
	if err != nil {
		return mapped, opsStoreWrapError(err)
	}
	return mapped, nil
}

// GetConnectSession returns the current state of a connection flow.
func (s *OpsStoresService) GetConnectSession(input OpsConnectSessionInput) (OpsConnectStep, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnectStep{}, err
	}
	flowID := strings.TrimSpace(input.FlowID)
	if flowID == "" {
		return OpsConnectStep{}, invalidInput("flowId is required")
	}
	step, err := s.manager.Session(context.Background(), flowID)
	if err != nil {
		return OpsConnectStep{}, opsStoreWrapError(err)
	}
	return s.opsStoreConnectStep(step), nil
}

// CancelConnect cancels a pending connection flow.
func (s *OpsStoresService) CancelConnect(input OpsConnectSessionInput) (bool, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return false, err
	}
	flowID := strings.TrimSpace(input.FlowID)
	if flowID == "" {
		return false, invalidInput("flowId is required")
	}
	cancelled, err := s.manager.Cancel(context.Background(), flowID)
	if err != nil {
		return false, opsStoreWrapError(err)
	}
	return cancelled, nil
}

// ListConnections lists stored connections without exposing secrets.
func (s *OpsStoresService) ListConnections(input OpsStoreListInput) (OpsConnectionListResult, error) {
	if err := opsStoreEnsureRepo(s); err != nil {
		return OpsConnectionListResult{}, err
	}
	if input.Limit < 0 {
		return OpsConnectionListResult{}, invalidInput("limit must be >= 0")
	}
	if input.Offset < 0 {
		return OpsConnectionListResult{}, invalidInput("offset must be >= 0")
	}
	filter := store.ConnectionFilter{
		Platform: input.Platform,
		Status:   input.Status,
		Query:    input.Query,
		Limit:    input.Limit,
		Offset:   input.Offset,
	}
	connections, err := s.repo.ListConnections(context.Background(), filter)
	if err != nil {
		return OpsConnectionListResult{}, opsStoreWrapError(err)
	}
	total, err := s.repo.CountConnections(context.Background(), filter)
	if err != nil {
		return OpsConnectionListResult{}, opsStoreWrapError(err)
	}
	result := OpsConnectionListResult{Connections: make([]OpsConnection, 0, len(connections)), Total: total}
	for _, conn := range connections {
		result.Connections = append(result.Connections, s.opsStoreConnection(conn))
	}
	return result, nil
}

// VerifyConnection verifies a connection against the platform.
func (s *OpsStoresService) VerifyConnection(input OpsConnectionIDInput) (OpsConnection, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnection{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsConnection{}, invalidInput("id is required")
	}
	conn, err := s.manager.Verify(context.Background(), id)
	if err != nil {
		return OpsConnection{}, opsStoreWrapError(err)
	}
	if conn == nil {
		return OpsConnection{}, apperr.New(apperr.CodeInternal, "connection verification returned no connection")
	}
	return s.opsStoreConnection(*conn), nil
}

// ReauthorizeConnection starts an OAuth reauthorization flow for a connection.
func (s *OpsStoresService) ReauthorizeConnection(input OpsConnectionIDInput) (OpsConnectStep, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnectStep{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsConnectStep{}, invalidInput("id is required")
	}
	step, err := s.manager.Reauthorize(context.Background(), id)
	mapped := s.opsStoreConnectStep(step)
	if err != nil {
		return mapped, opsStoreWrapError(err)
	}
	return mapped, nil
}

// UpdateConnection updates only the non-sensitive display name.
func (s *OpsStoresService) UpdateConnection(input OpsUpdateConnectionInput) (OpsConnection, error) {
	if err := opsStoreEnsureRepo(s); err != nil {
		return OpsConnection{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsConnection{}, invalidInput("id is required")
	}
	shopName := strings.TrimSpace(input.ShopName)
	if shopName == "" {
		return OpsConnection{}, invalidInput("shopName is required")
	}
	ctx := context.Background()
	existing, err := s.repo.GetConnection(ctx, id)
	if err != nil {
		return OpsConnection{}, opsStoreWrapError(err)
	}
	existing.ShopName = shopName
	existing.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	saved, err := s.repo.UpsertConnection(ctx, *existing)
	if err != nil {
		return OpsConnection{}, opsStoreWrapError(err)
	}
	return s.opsStoreConnection(*saved), nil
}

// UpdateConnectionCredentials updates stored credentials for a credential-based
// connection in place after verifying them with the platform adapter.
func (s *OpsStoresService) UpdateConnectionCredentials(input OpsUpdateConnectionCredentialsInput) (OpsConnection, error) {
	if err := opsStoreEnsureManager(s); err != nil {
		return OpsConnection{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsConnection{}, invalidInput("id is required")
	}
	conn, err := s.manager.UpdateCredentials(context.Background(), id, input.Values)
	if err != nil {
		return OpsConnection{}, opsStoreWrapError(err)
	}
	if conn == nil {
		return OpsConnection{}, apperr.New(apperr.CodeInternal, "credential update returned no connection")
	}
	return s.opsStoreConnection(*conn), nil
}

// DeleteConnection removes a connection and its stored credentials.
func (s *OpsStoresService) DeleteConnection(input OpsConnectionIDInput) (bool, error) {
	if err := opsStoreEnsureRepo(s); err != nil {
		return false, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return false, invalidInput("id is required")
	}
	ctx := context.Background()
	conn, err := s.repo.GetConnection(ctx, id)
	if err != nil {
		return false, opsStoreWrapError(err)
	}
	ref := ""
	if conn.TokenSecretRef != nil {
		ref = strings.TrimSpace(*conn.TokenSecretRef)
	}
	if ref != "" {
		if err := opsStoreEnsureManager(s); err != nil {
			return false, err
		}
		if err := s.manager.ForgetSecret(ctx, ref); err != nil {
			return false, opsStoreWrapError(err)
		}
	}
	if err := s.repo.DeleteConnection(ctx, id); err != nil {
		return false, opsStoreWrapError(err)
	}
	return true, nil
}
