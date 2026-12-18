package connect

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

const (
	defaultFlowTTL     = 10 * time.Minute
	defaultRedirectURI = "http://127.0.0.1:47832/oauth/callback"

	flowStatusAwaitingCredentials = "awaiting_credentials"
	flowStatusAwaitingOAuth       = "awaiting_oauth"
	flowStatusAwaitingOption      = "awaiting_option"
	flowStatusCompleted           = "completed"
	flowStatusFailed              = "failed"
	flowStatusCancelled           = "cancelled"

	stepTypeCredentials    = "credentials"
	stepTypeOAuthAuthorize = "oauth_authorize"
	stepTypeSelectOption   = "select_option"
	stepTypeCompleted      = "completed"
	stepTypeFailed         = "failed"
)

type flowSession struct {
	flowID       string
	platform     string
	methodID     string
	methodKind   string
	fields       []integration.AuthField
	scopes       []string
	state        string
	codeVerifier string
	redirectURI  string
	createdAt    time.Time
	expiresAt    time.Time

	status         string
	stepType       string
	authorizeURL   string
	options        []ShopOption
	identities     []integration.ShopIdentity
	token          integration.OAuthToken
	tokenExpiresAt int64

	reconnectID  string
	connection   *store.Connection
	errorCode    string
	errorMessage string
}

func isTerminalFlowStatus(status string) bool {
	return status == flowStatusCompleted || status == flowStatusFailed || status == flowStatusCancelled
}

func (s *flowSession) clearSensitive() {
	s.state = ""
	s.codeVerifier = ""
	s.authorizeURL = ""
	s.token = integration.OAuthToken{}
	s.tokenExpiresAt = 0
	s.identities = nil
	s.options = nil
	s.fields = nil
	s.connection = nil
}

func (s *flowSession) markFailed(code, message string) {
	s.status = flowStatusFailed
	s.stepType = stepTypeFailed
	s.errorCode = code
	s.errorMessage = message
	s.clearSensitive()
}

func (s *flowSession) markCompleted(conn *store.Connection) {
	s.status = flowStatusCompleted
	s.stepType = stepTypeCompleted
	s.errorCode = ""
	s.errorMessage = ""
	scopes := []string{}
	if conn != nil {
		scopes = append(scopes, conn.Scopes...)
	}
	s.clearSensitive()
	s.scopes = scopes
	s.connection = conn
}

func (s *flowSession) markCancelled() {
	s.status = flowStatusCancelled
	s.stepType = stepTypeFailed
	s.errorCode = "cancelled"
	s.errorMessage = "authorization cancelled"
	s.clearSensitive()
}

func (s *flowSession) toStep() Step {
	return Step{
		FlowID:       s.flowID,
		Platform:     s.platform,
		Status:       s.status,
		StepType:     s.stepType,
		AuthorizeURL: s.authorizeURL,
		Scopes:       copyStringSlice(s.scopes),
		Fields:       copyAuthFields(s.fields),
		Options:      copyShopOptions(s.options),
		Connection:   cloneConnection(s.connection),
		ErrorCode:    s.errorCode,
		ErrorMessage: s.errorMessage,
	}
}

// Manager owns in-memory connection flows, the loopback OAuth callback server,
// and credential persistence via SecretStore.
type Manager struct {
	cfg     Config
	now     func() time.Time
	flowTTL time.Duration
	apiKeys map[string]string

	mu         sync.Mutex
	sessions   map[string]*flowSession
	stateIndex map[string]string

	refreshMu      sync.Mutex
	refreshFlights map[string]*refreshFlight

	stopCh    chan struct{}
	doneCh    chan struct{}
	closeOnce sync.Once

	serverMu sync.Mutex
	server   *http.Server
	listener net.Listener
}

const maxConnectSessions = 1024

// NewManager creates a connection flow manager.
func NewManager(cfg Config) *Manager {
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	ttl := cfg.FlowTTL
	if ttl <= 0 {
		ttl = defaultFlowTTL
	}
	keys := make(map[string]string, len(cfg.APIKeys))
	for platform, key := range cfg.APIKeys {
		normalized := normalizePlatform(platform)
		if normalized == "" {
			continue
		}
		keys[normalized] = key
	}
	manager := &Manager{
		cfg:            cfg,
		now:            now,
		flowTTL:        ttl,
		apiKeys:        keys,
		sessions:       map[string]*flowSession{},
		stateIndex:     map[string]string{},
		refreshFlights: map[string]*refreshFlight{},
		stopCh:         make(chan struct{}),
		doneCh:         make(chan struct{}),
	}
	go manager.cleanupLoop()
	return manager
}

func (m *Manager) cleanupLoop() {
	interval := m.flowTTL / 2
	if interval > time.Minute {
		interval = time.Minute
	}
	if interval < 10*time.Millisecond {
		interval = 10 * time.Millisecond
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	defer close(m.doneCh)
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.cleanupSessions()
		}
	}
}

// cleanupSessions actively removes expired and terminal connect sessions,
// clearing any sensitive tokens/verifiers/state and removing stateIndex entries.
func (m *Manager) cleanupSessions() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowUTC()
	for id, sess := range m.sessions {
		if sess == nil {
			delete(m.sessions, id)
			continue
		}
		if !now.Before(sess.expiresAt) || isTerminalFlowStatus(sess.status) {
			m.removeStateIndexLocked(sess)
			sess.clearSensitive()
			delete(m.sessions, id)
		}
	}
	// Bound memory even when many concurrent non-terminal flows are created.
	if len(m.sessions) > maxConnectSessions {
		type candidate struct {
			id        string
			createdAt time.Time
		}
		candidates := make([]candidate, 0, len(m.sessions))
		for id, sess := range m.sessions {
			if sess == nil {
				delete(m.sessions, id)
				continue
			}
			candidates = append(candidates, candidate{id: id, createdAt: sess.createdAt})
		}
		sort.Slice(candidates, func(i, j int) bool { return candidates[i].createdAt.Before(candidates[j].createdAt) })
		for len(m.sessions) > maxConnectSessions && len(candidates) > 0 {
			oldest := candidates[0]
			candidates = candidates[1:]
			if sess := m.sessions[oldest.id]; sess != nil {
				m.removeStateIndexLocked(sess)
				sess.clearSensitive()
				delete(m.sessions, oldest.id)
			}
		}
	}
}

type refreshFlight struct {
	done chan struct{}
	cred integration.ConnectionCredential
	err  error
}

func normalizePlatform(platform string) string {
	return strings.ToLower(strings.TrimSpace(platform))
}

func (m *Manager) nowUTC() time.Time {
	if m == nil || m.now == nil {
		return time.Now().UTC()
	}
	return m.now().UTC()
}

// Close stops the cleanup goroutine, clears pending session/refresh state and
// shuts down the loopback callback listener, if it was started.
func (m *Manager) Close() error {
	if m == nil {
		return nil
	}
	m.closeOnce.Do(func() {
		if m.stopCh != nil {
			close(m.stopCh)
		}
		if m.doneCh != nil {
			<-m.doneCh
		}
	})
	m.mu.Lock()
	for id, sess := range m.sessions {
		if sess != nil {
			m.removeStateIndexLocked(sess)
			sess.clearSensitive()
		}
		delete(m.sessions, id)
	}
	m.sessions = map[string]*flowSession{}
	m.stateIndex = map[string]string{}
	m.mu.Unlock()
	m.refreshMu.Lock()
	for key := range m.refreshFlights {
		delete(m.refreshFlights, key)
	}
	m.refreshFlights = map[string]*refreshFlight{}
	m.refreshMu.Unlock()

	m.serverMu.Lock()
	srv := m.server
	listener := m.listener
	m.server = nil
	m.listener = nil
	m.serverMu.Unlock()
	if srv != nil {
		err := srv.Close()
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
	if listener != nil {
		return listener.Close()
	}
	return nil
}

// Adapter returns the registered adapter for a platform.
func (m *Manager) Adapter(platform string) (integration.ChannelAdapter, bool) {
	if m == nil || m.cfg.Registry == nil {
		return nil, false
	}
	return m.cfg.Registry.Get(platform)
}

// Platforms returns the configured known platform list.
func (m *Manager) Platforms() []string {
	if m == nil {
		return []string{}
	}
	out := make([]string, len(m.cfg.Platforms))
	copy(out, m.cfg.Platforms)
	return out
}

// APIKey returns the configured application API key for a platform.
func (m *Manager) APIKey(platform string) string {
	if m == nil {
		return ""
	}
	return m.apiKeys[normalizePlatform(platform)]
}

// Readiness reports whether a platform is configured to start a connection.
func (m *Manager) Readiness(platform string) (bool, string) {
	adapter, ok := m.Adapter(platform)
	if !ok {
		return false, "unsupported platform: " + strings.TrimSpace(platform)
	}
	ready, reason := adapter.Readiness(integration.AuthConfig{APIKey: m.APIKey(platform)})
	if ready {
		return true, reason
	}
	if strings.TrimSpace(reason) == "" {
		reason = "platform is not ready for connection"
	}
	return false, reason
}

func adapterPlatformName(adapter integration.ChannelAdapter, fallback string) string {
	if adapter != nil {
		if name := strings.TrimSpace(adapter.Platform()); name != "" {
			return name
		}
	}
	return normalizePlatform(fallback)
}

func findAuthMethod(adapter integration.ChannelAdapter, methodID string) (integration.AuthMethodDescriptor, error) {
	if adapter == nil {
		return integration.AuthMethodDescriptor{}, apperr.New(apperr.CodeInvalidInput, "platform adapter is not available")
	}
	methods := adapter.AuthMethods()
	if len(methods) == 0 {
		return integration.AuthMethodDescriptor{}, apperr.New(apperr.CodeInvalidInput, "platform has no supported auth methods")
	}
	requested := strings.TrimSpace(methodID)
	if requested == "" {
		return methods[0], nil
	}
	for _, method := range methods {
		if strings.EqualFold(strings.TrimSpace(method.ID), requested) {
			return method, nil
		}
	}
	return integration.AuthMethodDescriptor{}, apperr.New(
		apperr.CodeInvalidInput,
		"unsupported auth method: "+requested,
		apperr.WithContext(map[string]any{"authMethod": requested}),
	)
}

func connectionUsesOAuth(adapter integration.ChannelAdapter, conn store.Connection) bool {
	methodID := strings.TrimSpace(conn.AuthMethod)
	if methodID == "" {
		if adapter == nil {
			return false
		}
		for _, method := range adapter.AuthMethods() {
			if method.Kind == "oauth" {
				return true
			}
		}
		return false
	}
	if adapter != nil {
		for _, method := range adapter.AuthMethods() {
			if strings.EqualFold(strings.TrimSpace(method.ID), methodID) {
				return method.Kind == "oauth"
			}
		}
	}
	return strings.Contains(strings.ToLower(methodID), "oauth")
}

// Start starts a new connection flow.
func (m *Manager) Start(ctx context.Context, input StartInput) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return Step{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	platform := strings.TrimSpace(input.Platform)
	if platform == "" {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "platform is required")
	}
	adapter, ok := m.Adapter(platform)
	if !ok {
		return Step{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported platform: "+platform,
			apperr.WithContext(map[string]any{"platform": platform}),
		)
	}
	method, err := findAuthMethod(adapter, input.AuthMethod)
	if err != nil {
		return Step{}, err
	}
	adapterPlatform := adapterPlatformName(adapter, platform)
	ready, reason := adapter.Readiness(integration.AuthConfig{APIKey: m.APIKey(platform)})
	if !ready {
		if strings.TrimSpace(reason) == "" {
			reason = "platform is not ready for connection"
		}
		step := Step{
			Platform:     adapterPlatform,
			Status:       flowStatusFailed,
			StepType:     stepTypeFailed,
			ErrorCode:    "platform_unavailable",
			ErrorMessage: reason,
		}
		return step, apperr.New(apperr.CodeInvalidInput, reason, apperr.WithContext(map[string]any{"platform": adapterPlatform}))
	}
	reconnectID := strings.TrimSpace(input.ReconnectConnectionID)
	switch method.Kind {
	case "oauth":
		if reconnectID != "" {
			if m.cfg.Connections == nil {
				return Step{}, apperr.New(apperr.CodeInternal, "connection repository is not configured")
			}
			conn, err := m.cfg.Connections.GetConnection(ctx, reconnectID)
			if err != nil {
				return Step{}, wrapAppError(err)
			}
			if !strings.EqualFold(strings.TrimSpace(conn.Platform), adapterPlatform) {
				return Step{}, apperr.New(apperr.CodeInvalidInput, "connection platform does not match requested platform")
			}
			if !connectionUsesOAuth(adapter, *conn) {
				return Step{}, apperr.New(apperr.CodeInvalidInput, "connection does not use oauth; reauthorization is not supported")
			}
		}
		return m.startOAuth(adapter, adapterPlatform, method, reconnectID)
	case "credentials":
		if reconnectID != "" {
			return Step{}, apperr.New(apperr.CodeInvalidInput, "reconnect is only supported for oauth connections")
		}
		if _, ok := adapter.(integration.CredentialVerifier); !ok {
			return Step{}, apperr.New(apperr.CodeInvalidInput, "platform adapter does not support credential verification")
		}
		return m.startCredentials(ctx, adapter, adapterPlatform, method, input.Credentials)
	default:
		return Step{}, apperr.New(apperr.CodeInvalidInput, "unsupported auth method kind: "+method.Kind)
	}
}

// Continue advances an awaiting_credentials or awaiting_option flow.
func (m *Manager) Continue(ctx context.Context, input ContinueInput) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return Step{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	flowID := strings.TrimSpace(input.FlowID)
	if flowID == "" {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "flowId is required")
	}
	m.mu.Lock()
	sess, err := m.getSessionLocked(flowID)
	if err != nil {
		m.mu.Unlock()
		return Step{}, err
	}
	if isTerminalFlowStatus(sess.status) {
		step := sess.toStep()
		m.mu.Unlock()
		return step, nil
	}
	switch sess.status {
	case flowStatusAwaitingCredentials:
		m.mu.Unlock()
		return m.continueCredentials(ctx, flowID, input.Values)
	case flowStatusAwaitingOption:
		selected := strings.TrimSpace(input.SelectedOption)
		if selected == "" {
			m.mu.Unlock()
			return Step{}, apperr.New(apperr.CodeInvalidInput, "selectedOption is required")
		}
		var chosen integration.ShopIdentity
		foundOption := false
		for _, option := range sess.options {
			if option.Value == selected {
				foundOption = true
				break
			}
		}
		if !foundOption {
			m.mu.Unlock()
			return Step{}, apperr.New(apperr.CodeInvalidInput, "selectedOption is not valid")
		}
		foundIdentity := false
		for _, identity := range sess.identities {
			if strings.TrimSpace(identity.ShopExternalID) == selected {
				chosen = identity
				foundIdentity = true
				break
			}
		}
		if !foundIdentity {
			m.mu.Unlock()
			return Step{}, apperr.New(apperr.CodeInvalidInput, "selected shop is not available")
		}
		m.mu.Unlock()
		return m.finishOAuth(ctx, flowID, chosen)
	case flowStatusAwaitingOAuth:
		m.mu.Unlock()
		return Step{}, apperr.New(apperr.CodeInvalidInput, "authorization is still pending")
	default:
		m.mu.Unlock()
		return Step{}, apperr.New(apperr.CodeInvalidInput, "connect flow cannot be continued")
	}
}

// Session returns the current state of a connection flow, expiring it if its
// TTL has elapsed.
func (m *Manager) Session(ctx context.Context, flowID string) (Step, error) {
	if m == nil {
		return Step{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	_ = ctx
	m.mu.Lock()
	defer m.mu.Unlock()
	sess, err := m.getSessionLocked(flowID)
	if err != nil {
		return Step{}, err
	}
	return sess.toStep(), nil
}

// Cancel marks a pending flow cancelled and ignores later callbacks.
func (m *Manager) Cancel(ctx context.Context, flowID string) (bool, error) {
	if m == nil {
		return false, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	_ = ctx
	id := strings.TrimSpace(flowID)
	if id == "" {
		return false, apperr.New(apperr.CodeInvalidInput, "flowId is required")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	sess, err := m.getSessionLocked(id)
	if err != nil {
		return false, err
	}
	if isTerminalFlowStatus(sess.status) {
		return false, nil
	}
	m.removeStateIndexLocked(sess)
	sess.markCancelled()
	return true, nil
}

// Reauthorize starts an OAuth reconnect flow for an existing OAuth connection.
func (m *Manager) Reauthorize(ctx context.Context, connectionID string) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil || m.cfg.Connections == nil {
		return Step{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "connectionId is required")
	}
	conn, err := m.cfg.Connections.GetConnection(ctx, id)
	if err != nil {
		return Step{}, wrapAppError(err)
	}
	adapter, ok := m.Adapter(conn.Platform)
	if !ok {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "unsupported platform: "+strings.TrimSpace(conn.Platform))
	}
	if !connectionUsesOAuth(adapter, *conn) {
		return Step{}, apperr.New(
			apperr.CodeInvalidInput,
			"connection does not use oauth; reauthorization is not supported",
			apperr.WithContext(map[string]any{"connectionId": id}),
		)
	}
	if _, ok := adapter.(integration.OAuthFlowAdapter); !ok {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "platform adapter does not support oauth")
	}
	authMethod := strings.TrimSpace(conn.AuthMethod)
	if authMethod == "" {
		for _, method := range adapter.AuthMethods() {
			if method.Kind == "oauth" {
				authMethod = method.ID
				break
			}
		}
	}
	return m.Start(ctx, StartInput{Platform: conn.Platform, AuthMethod: authMethod, ReconnectConnectionID: conn.ID})
}

// ForgetSecret deletes a stored credential bundle and clears any pending or
// completed connect sessions associated with it.
func (m *Manager) ForgetSecret(ctx context.Context, ref string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	trimmed := strings.TrimSpace(ref)
	if trimmed == "" {
		return apperr.New(apperr.CodeInvalidInput, "secret ref is required")
	}
	if m.cfg.Secrets == nil {
		return apperr.New(apperr.CodeInternal, "secure credential storage is not configured")
	}
	m.mu.Lock()
	for id, sess := range m.sessions {
		if sess == nil {
			delete(m.sessions, id)
			continue
		}
		matches := false
		if sess.connection != nil {
			if sess.connection.TokenSecretRef != nil && strings.TrimSpace(*sess.connection.TokenSecretRef) == trimmed {
				matches = true
			}
			if strings.TrimSpace(sess.connection.ID) != "" && "ops:"+strings.TrimSpace(sess.connection.ID) == trimmed {
				matches = true
			}
		}
		if sess.reconnectID != "" && "ops:"+strings.TrimSpace(sess.reconnectID) == trimmed {
			matches = true
		}
		if !matches && sess.reconnectID != "" && m.cfg.Connections != nil {
			if existing, err := m.cfg.Connections.GetConnection(ctx, sess.reconnectID); err == nil && existing != nil && existing.TokenSecretRef != nil {
				if strings.TrimSpace(*existing.TokenSecretRef) == trimmed {
					matches = true
				}
			}
		}
		if matches {
			m.removeStateIndexLocked(sess)
			sess.clearSensitive()
			delete(m.sessions, id)
		}
	}
	m.mu.Unlock()
	if err := m.cfg.Secrets.Delete(ctx, trimmed); err != nil {
		return wrapAppError(err)
	}
	return nil
}

func (m *Manager) getSessionLocked(flowID string) (*flowSession, error) {
	id := strings.TrimSpace(flowID)
	if id == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "flowId is required")
	}
	sess, ok := m.sessions[id]
	if !ok {
		return nil, apperr.New(apperr.CodeNotFound, "connect session not found", apperr.WithContext(map[string]any{"flowId": id}))
	}
	m.expireIfNeededLocked(sess)
	return sess, nil
}

func (m *Manager) removeStateIndexLocked(sess *flowSession) {
	if sess == nil || sess.state == "" {
		return
	}
	if flowID, ok := m.stateIndex[sess.state]; ok && flowID == sess.flowID {
		delete(m.stateIndex, sess.state)
	}
	sess.state = ""
}

func (m *Manager) expireIfNeededLocked(sess *flowSession) bool {
	if sess == nil || isTerminalFlowStatus(sess.status) {
		return false
	}
	if m.nowUTC().Before(sess.expiresAt) {
		return false
	}
	m.removeStateIndexLocked(sess)
	sess.markFailed("flow_expired", "authorization session expired; start a new connection flow")
	return true
}

func (m *Manager) failSessionLocked(sess *flowSession, code, message string) Step {
	if sess == nil {
		return Step{}
	}
	m.removeStateIndexLocked(sess)
	sess.markFailed(code, message)
	return sess.toStep()
}

func (m *Manager) failPendingSession(flowID, expectedStatus, code, message string) (Step, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sess := m.sessions[flowID]
	if sess == nil {
		return Step{}, apperr.New(apperr.CodeNotFound, "connect session not found", apperr.WithContext(map[string]any{"flowId": flowID}))
	}
	if isTerminalFlowStatus(sess.status) || sess.status != expectedStatus {
		return sess.toStep(), nil
	}
	if !m.nowUTC().Before(sess.expiresAt) {
		return m.failSessionLocked(sess, "flow_expired", "authorization session expired; start a new connection flow"), nil
	}
	return m.failSessionLocked(sess, code, message), nil
}

// Verify performs a live read-only verification of a connection and updates
// its status/last_verified_at/last_error columns.
func (m *Manager) Verify(ctx context.Context, connectionID string) (*store.Connection, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil || m.cfg.Connections == nil {
		return nil, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "connectionId is required")
	}
	conn, err := m.cfg.Connections.GetConnection(ctx, id)
	if err != nil {
		return nil, wrapAppError(err)
	}
	nowStr := m.nowUTC().Format(time.RFC3339)
	fail := func(err error, secrets ...string) (*store.Connection, error) {
		if err == nil {
			err = apperr.New(apperr.CodeInternal, "verification failed")
		}
		sanitized := sanitizeError(err, secrets...)
		status := "error"
		if isUnauthorizedError(sanitized) {
			status = "needs_reauth"
		}
		msg := strings.TrimSpace(userMessage(sanitized))
		if msg == "" {
			msg = "verification failed"
		}
		updateCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		updateErr := m.cfg.Connections.UpdateConnectionStatus(updateCtx, conn.ID, status, msg, nil, nowStr)
		cancel()
		if updateErr != nil {
			return nil, errors.Join(sanitized, updateErr)
		}
		return nil, sanitized
	}
	adapter, ok := m.Adapter(conn.Platform)
	if !ok {
		return fail(apperr.New(apperr.CodeInvalidInput, "unsupported platform: "+strings.TrimSpace(conn.Platform)))
	}
	ready, reason := adapter.Readiness(integration.AuthConfig{APIKey: m.APIKey(conn.Platform)})
	if !ready {
		if strings.TrimSpace(reason) == "" {
			reason = "platform is not ready for connection"
		}
		return fail(apperr.New(apperr.CodeInvalidInput, reason, apperr.WithContext(map[string]any{"platform": conn.Platform})), m.APIKey(conn.Platform))
	}
	cred, err := m.Credential(ctx, *conn)
	if err != nil {
		return fail(err)
	}
	if oauthAdapter, ok := adapter.(integration.OAuthFlowAdapter); ok {
		shops, err := oauthAdapter.DiscoverShops(ctx, cred)
		if err != nil {
			return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
		}
		if strings.TrimSpace(conn.ShopExternalID) != "" {
			matched := false
			for _, shop := range shops {
				if strings.TrimSpace(shop.ShopExternalID) == strings.TrimSpace(conn.ShopExternalID) {
					matched = true
					break
				}
			}
			if !matched {
				return fail(apperr.New(
					apperr.CodeInvalidInput,
					"authorized shops do not match connection shopExternalId",
					apperr.WithContext(map[string]any{"connectionId": conn.ID}),
				), cred.AccessToken, cred.RefreshToken, cred.APIKey)
			}
		}
	} else if verifier, ok := adapter.(StoredCredentialVerifier); ok {
		if err := verifier.VerifyConnection(ctx, cred); err != nil {
			return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
		}
	} else if verifier, ok := adapter.(interface {
		VerifyCredential(context.Context, integration.ConnectionCredential) error
	}); ok {
		if err := verifier.VerifyCredential(ctx, cred); err != nil {
			return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
		}
	} else if verifier, ok := adapter.(interface {
		VerifyStoredCredential(context.Context, integration.ConnectionCredential) error
	}); ok {
		if err := verifier.VerifyStoredCredential(ctx, cred); err != nil {
			return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
		}
	} else if verifier, ok := adapter.(integration.CredentialVerifier); ok {
		values := map[string]string{}
		if m.cfg.Secrets != nil && conn.TokenSecretRef != nil && strings.TrimSpace(*conn.TokenSecretRef) != "" {
			raw, err := m.cfg.Secrets.Get(ctx, strings.TrimSpace(*conn.TokenSecretRef))
			if err != nil {
				return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
			}
			if strings.TrimSpace(raw) != "" {
				var bundle credentialBundle
				if err := json.Unmarshal([]byte(raw), &bundle); err != nil {
					return fail(apperr.New(apperr.CodeInternal, "stored connection credentials are invalid"), cred.AccessToken, cred.RefreshToken, cred.APIKey)
				}
				for key, value := range bundle.Credentials {
					values[key] = value
				}
			}
		}
		if _, _, err := verifier.VerifyCredentials(ctx, conn.AuthMethod, values); err != nil {
			return fail(err, cred.AccessToken, cred.RefreshToken, cred.APIKey)
		}
	} else {
		return fail(apperr.New(
			apperr.CodeInvalidInput,
			"platform adapter does not support credential verification",
			apperr.WithContext(map[string]any{"platform": conn.Platform}),
		))
	}
	verifiedAt := nowStr
	if err := m.cfg.Connections.UpdateConnectionStatus(ctx, conn.ID, "connected", "", &verifiedAt, nowStr); err != nil {
		return nil, wrapAppError(err)
	}
	updated, err := m.cfg.Connections.GetConnection(ctx, conn.ID)
	if err != nil {
		return nil, wrapAppError(err)
	}
	effectiveCaps := capabilitiesMap(integration.ResolveEffectiveCapabilities(adapter, strings.Join(conn.Scopes, " "), conn.Scopes))
	if !capabilitiesEqual(updated.Capabilities, effectiveCaps) {
		updated.Capabilities = effectiveCaps
		updated.UpdatedAt = nowStr
		saved, err := m.cfg.Connections.UpsertConnection(ctx, *updated)
		if err != nil {
			return nil, wrapAppError(err)
		}
		verifiedAt := nowStr
		if err := m.cfg.Connections.UpdateConnectionStatus(ctx, conn.ID, "connected", "", &verifiedAt, nowStr); err != nil {
			return nil, wrapAppError(err)
		}
		updated = saved
	}
	return updated, nil
}

func isNotFoundError(err error) bool {
	var ae *apperr.Error
	return errors.As(err, &ae) && ae != nil && ae.Code == apperr.CodeNotFound
}

func wrapAppError(err error) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) {
		return ae
	}
	return apperr.New(apperr.CodeInternal, err.Error())
}

func isUnauthorizedError(err error) bool {
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		return ae.Code == apperr.CodeUnauthorized
	}
	return false
}

func userMessage(err error) string {
	if err == nil {
		return ""
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		return ae.Message
	}
	return err.Error()
}

func flowErrorCode(err error, fallback string) string {
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		switch ae.Code {
		case apperr.CodeUnauthorized:
			return "unauthorized"
		case apperr.CodeInvalidInput:
			return "invalid_input"
		case apperr.CodeNotFound:
			return "not_found"
		case apperr.CodeConflict:
			return "conflict"
		case apperr.CodeRateLimited:
			return "rate_limited"
		case integration.CodeCapabilityUnavailable:
			return integration.CodeCapabilityUnavailable
		}
	}
	return fallback
}

func sanitizeError(err error, secrets ...string) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		msg := redactMessage(ae.Message, secrets...)
		if msg == ae.Message {
			return ae
		}
		return apperr.New(ae.Code, msg, apperr.WithRetryable(ae.Retryable), apperr.WithContext(ae.Context))
	}
	msg := redactMessage(err.Error(), secrets...)
	return apperr.New(apperr.CodeInternal, msg)
}

func redactMessage(message string, values ...string) string {
	out := message
	candidates := make([]string, 0, len(values))
	seen := map[string]struct{}{}
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if len(trimmed) < 3 {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		candidates = append(candidates, trimmed)
	}
	sort.Slice(candidates, func(i, j int) bool { return len(candidates[i]) > len(candidates[j]) })
	for _, candidate := range candidates {
		out = strings.ReplaceAll(out, candidate, "[redacted]")
	}
	return out
}

func copyStringSlice(in []string) []string {
	if in == nil {
		return nil
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func copyAuthFields(in []integration.AuthField) []integration.AuthField {
	if in == nil {
		return nil
	}
	out := make([]integration.AuthField, len(in))
	for i, field := range in {
		out[i] = field
		if field.Options != nil {
			out[i].Options = make([]integration.AuthOption, len(field.Options))
			copy(out[i].Options, field.Options)
		}
	}
	return out
}

func copyShopOptions(in []ShopOption) []ShopOption {
	if in == nil {
		return nil
	}
	out := make([]ShopOption, len(in))
	copy(out, in)
	return out
}

func cloneStringPtr(v *string) *string {
	if v == nil {
		return nil
	}
	out := *v
	return &out
}

func cloneConnection(conn *store.Connection) *store.Connection {
	if conn == nil {
		return nil
	}
	cloned := *conn
	cloned.Scopes = copyStringSlice(conn.Scopes)
	if conn.Capabilities != nil {
		cloned.Capabilities = make(map[string]bool, len(conn.Capabilities))
		for k, v := range conn.Capabilities {
			cloned.Capabilities[k] = v
		}
	}
	cloned.TokenSecretRef = cloneStringPtr(conn.TokenSecretRef)
	cloned.LastVerifiedAt = cloneStringPtr(conn.LastVerifiedAt)
	cloned.LastError = cloneStringPtr(conn.LastError)
	return &cloned
}

func capabilitiesMap(caps integration.Capabilities) map[string]bool {
	return map[string]bool{
		"productsRead":     caps.ProductsRead,
		"productsWrite":    caps.ProductsWrite,
		"ordersRead":       caps.OrdersRead,
		"ordersDetail":     caps.OrdersDetail,
		"fulfillmentWrite": caps.FulfillmentWrite,
		"adsRead":          caps.AdsRead,
	}
}

func capabilitiesEqual(a, b map[string]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for key, value := range a {
		if other, ok := b[key]; !ok || other != value {
			return false
		}
	}
	return true
}

func defaultCurrency(currency string) string {
	trimmed := strings.TrimSpace(currency)
	if trimmed == "" {
		return "USD"
	}
	return trimmed
}

func randomHex(prefix string, n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", apperr.New(apperr.CodeInternal, "generate identifier failed")
	}
	return prefix + hex.EncodeToString(buf), nil
}

func (m *Manager) redirectURI() string {
	if trimmed := strings.TrimSpace(m.cfg.RedirectURI); trimmed != "" {
		return trimmed
	}
	return defaultRedirectURI
}

func (m *Manager) ensureCallbackServer() error {
	addr := strings.TrimSpace(m.cfg.ListenAddr)
	if addr == "" {
		return nil
	}
	m.serverMu.Lock()
	defer m.serverMu.Unlock()
	if m.server != nil {
		return nil
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return apperr.New(apperr.CodeInternal, "invalid oauth callback listen address: "+addr)
	}
	if host != "127.0.0.1" {
		return apperr.New(apperr.CodeInternal, "oauth callback listener must bind to 127.0.0.1")
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return apperr.New(apperr.CodeInternal, "start oauth callback listener: "+err.Error())
	}
	srv := &http.Server{Handler: m.CallbackHandler()}
	m.listener = ln
	m.server = srv
	go func() {
		_ = srv.Serve(ln)
	}()
	return nil
}

func marshalBundle(bundle credentialBundle) (string, error) {
	data, err := json.Marshal(bundle)
	if err != nil {
		return "", apperr.New(apperr.CodeInternal, "encode credential bundle failed")
	}
	return string(data), nil
}
