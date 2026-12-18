package connect

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

func (m *Manager) startCredentials(ctx context.Context, adapter integration.ChannelAdapter, platform string, method integration.AuthMethodDescriptor, credentials map[string]string) (Step, error) {
	flowID, err := randomHex("flow_", 12)
	if err != nil {
		return Step{}, err
	}
	now := m.nowUTC()
	scopes := make([]string, len(method.Scopes))
	copy(scopes, method.Scopes)
	sess := &flowSession{
		flowID:     flowID,
		platform:   platform,
		methodID:   strings.TrimSpace(method.ID),
		methodKind: "credentials",
		fields:     copyAuthFields(method.Fields),
		scopes:     scopes,
		createdAt:  now,
		expiresAt:  now.Add(m.flowTTL),
		status:     flowStatusAwaitingCredentials,
		stepType:   stepTypeCredentials,
	}
	m.mu.Lock()
	m.sessions[flowID] = sess
	step := sess.toStep()
	m.mu.Unlock()
	if len(credentials) == 0 {
		return step, nil
	}
	return m.continueCredentials(ctx, flowID, credentials)
}

func (m *Manager) continueCredentials(ctx context.Context, flowID string, values map[string]string) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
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
	if sess.status != flowStatusAwaitingCredentials || sess.methodKind != "credentials" {
		m.mu.Unlock()
		return Step{}, apperr.New(apperr.CodeInvalidInput, "connect flow is not awaiting credentials")
	}
	platform := sess.platform
	methodID := sess.methodID
	fields := copyAuthFields(sess.fields)
	m.mu.Unlock()

	adapter, ok := m.Adapter(platform)
	if !ok {
		msg := "platform adapter is not available"
		step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, "invalid_input", msg)
		return step, nil
	}
	verifier, ok := adapter.(integration.CredentialVerifier)
	if !ok {
		msg := "platform adapter does not support credential verification"
		step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, "invalid_input", msg)
		return step, nil
	}
	clean := make(map[string]string, len(values))
	for key, value := range values {
		trimmedKey := strings.TrimSpace(key)
		if trimmedKey == "" {
			continue
		}
		clean[trimmedKey] = strings.TrimSpace(value)
	}
	for _, field := range fields {
		key := strings.TrimSpace(field.Key)
		if !field.Required {
			continue
		}
		if strings.TrimSpace(clean[key]) == "" {
			msg := "field " + key + " is required"
			step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, "invalid_input", msg)
			return step, nil
		}
	}
	verificationValues := make(map[string]string, len(clean))
	for key, value := range clean {
		verificationValues[key] = value
	}
	cred, identity, err := verifier.VerifyCredentials(ctx, methodID, verificationValues)
	if err != nil {
		secrets := make([]string, 0, len(clean)+1)
		for _, value := range clean {
			secrets = append(secrets, value)
		}
		secrets = append(secrets, m.APIKey(platform))
		msg := redactMessage(userMessage(err), secrets...)
		if strings.TrimSpace(msg) == "" {
			msg = "credential verification failed"
		}
		step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, flowErrorCode(err, "verification_failed"), msg)
		return step, nil
	}
	if strings.TrimSpace(identity.ShopExternalID) == "" {
		msg := "platform did not return a shop identifier"
		step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, "verification_failed", msg)
		return step, nil
	}
	return m.completeCredentials(ctx, flowID, adapter, platform, methodID, cred, identity, clean)
}

func (m *Manager) completeCredentials(ctx context.Context, flowID string, adapter integration.ChannelAdapter, platform string, methodID string, cred integration.ConnectionCredential, identity integration.ShopIdentity, values map[string]string) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	bundle := buildCredentialsBundle(cred, values)
	encoded, err := marshalBundle(bundle)
	if err != nil {
		step, _ := m.failPendingSession(flowID, flowStatusAwaitingCredentials, "internal_error", "failed to encode connection credentials")
		return step, nil
	}
	nowStr := m.nowUTC().Format(time.RFC3339)
	nowPtr := nowStr
	platformName := adapterPlatformName(adapter, platform)
	identity.ShopExternalID = strings.TrimSpace(identity.ShopExternalID)
	identity.ShopName = strings.TrimSpace(identity.ShopName)
	identity.Marketplace = strings.TrimSpace(identity.Marketplace)
	identity.Currency = defaultCurrency(identity.Currency)

	m.mu.Lock()
	defer m.mu.Unlock()
	sess := m.sessions[flowID]
	if sess == nil {
		return Step{}, apperr.New(apperr.CodeNotFound, "connect session not found", apperr.WithContext(map[string]any{"flowId": flowID}))
	}
	if isTerminalFlowStatus(sess.status) {
		return sess.toStep(), nil
	}
	if sess.status != flowStatusAwaitingCredentials || sess.methodKind != "credentials" {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "connect flow is not awaiting credentials")
	}
	if !m.nowUTC().Before(sess.expiresAt) {
		return m.failSessionLocked(sess, "flow_expired", "authorization session expired; start a new connection flow"), nil
	}
	if m.cfg.Secrets == nil {
		return m.failSessionLocked(sess, "secret_store_failed", "secure credential storage is not available"), nil
	}
	if m.cfg.Connections == nil {
		return m.failSessionLocked(sess, "connection_save_failed", "connection storage is not available"), nil
	}
	secrets := make([]string, 0, len(values)+1)
	for _, value := range values {
		secrets = append(secrets, value)
	}
	secrets = append(secrets, m.APIKey(platform), cred.APIKey, cred.AccessToken, cred.RefreshToken)
	if existing, err := m.cfg.Connections.GetConnectionByNaturalKey(ctx, platformName, identity.ShopExternalID, identity.Marketplace); err == nil && existing != nil {
		return m.failSessionLocked(sess, "conflict", "a connection for this shop already exists; reauthorize or verify the existing connection instead"), nil
	} else if err != nil && !isNotFoundError(err) {
		msg := redactMessage(userMessage(err), secrets...)
		if strings.TrimSpace(msg) == "" {
			msg = "failed to check existing connections"
		}
		return m.failSessionLocked(sess, "connection_save_failed", msg), nil
	}
	connID, err := randomHex("conn_", 12)
	if err != nil {
		return m.failSessionLocked(sess, "internal_error", "failed to generate connection identifier"), nil
	}
	ref := "ops:" + connID
	refPtr := ref
	scopes := copyStringSlice(sess.scopes)
	if scopes == nil {
		scopes = []string{}
	}
	if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
		_ = m.cfg.Secrets.Delete(ctx, ref)
		msg := redactMessage("failed to store connection credentials", secrets...)
		return m.failSessionLocked(sess, "secret_store_failed", msg), nil
	}
	conn := store.Connection{
		ID:             connID,
		Platform:       platformName,
		AuthMethod:     strings.TrimSpace(methodID),
		ShopExternalID: identity.ShopExternalID,
		ShopName:       identity.ShopName,
		Marketplace:    identity.Marketplace,
		Currency:       identity.Currency,
		Status:         "connected",
		Scopes:         scopes,
		Capabilities:   capabilitiesMap(adapter.Capabilities()),
		TokenSecretRef: &refPtr,
		LastVerifiedAt: &nowPtr,
		LastError:      nil,
	}
	saved, err := m.cfg.Connections.UpsertConnection(ctx, conn)
	if err != nil {
		_ = m.cfg.Secrets.Delete(ctx, ref)
		msg := redactMessage(userMessage(err), secrets...)
		if strings.TrimSpace(msg) == "" {
			msg = "failed to save connection"
		}
		return m.failSessionLocked(sess, "connection_save_failed", msg), nil
	}
	if saved != nil && saved.ID != connID {
		_ = m.cfg.Secrets.Delete(ctx, ref)
		return m.failSessionLocked(sess, "conflict", "a connection for this shop already exists; reauthorize or verify the existing connection instead"), nil
	}
	sess.markCompleted(saved)
	return sess.toStep(), nil
}

// ForceRefreshCredential ignores the locally stored ExpiresAt and forces an
// OAuth refresh-token exchange with per-connection single-flight semantics. It
// persists the new token bundle and returns the refreshed credential.
func (m *Manager) ForceRefreshCredential(ctx context.Context, conn store.Connection) (integration.ConnectionCredential, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "connect manager is not configured")
	}
	if conn.TokenSecretRef == nil || strings.TrimSpace(*conn.TokenSecretRef) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"connection has no stored credentials",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	if m.cfg.Secrets == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "secure credential storage is not configured")
	}
	byID := strings.TrimSpace(conn.ID) != ""
	ref := strings.TrimSpace(*conn.TokenSecretRef)
	adapter, ok := m.Adapter(conn.Platform)
	if !ok {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported platform: "+strings.TrimSpace(conn.Platform),
		)
	}
	oauthAdapter, ok := adapter.(integration.OAuthFlowAdapter)
	if !ok {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"connection does not support oauth refresh; reauthorization required",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	appKey := m.APIKey(conn.Platform)
	flightKey := "force:" + ref
	if byID {
		flightKey = "force:" + strings.TrimSpace(conn.ID)
	}
	m.refreshMu.Lock()
	if m.refreshFlights == nil {
		m.refreshFlights = map[string]*refreshFlight{}
	}
	if existing, ok := m.refreshFlights[flightKey]; ok {
		m.refreshMu.Unlock()
		select {
		case <-existing.done:
			if existing.err != nil {
				return integration.ConnectionCredential{}, existing.err
			}
			return existing.cred, nil
		case <-ctx.Done():
			return integration.ConnectionCredential{}, ctx.Err()
		}
	}
	flight := &refreshFlight{done: make(chan struct{})}
	m.refreshFlights[flightKey] = flight
	m.refreshMu.Unlock()

	refreshed, refreshErr := m.forceRefreshCredentialOnce(ctx, conn, ref, oauthAdapter, appKey)
	flight.cred = refreshed
	flight.err = refreshErr
	m.refreshMu.Lock()
	if m.refreshFlights[flightKey] == flight {
		delete(m.refreshFlights, flightKey)
	}
	m.refreshMu.Unlock()
	close(flight.done)
	return refreshed, refreshErr
}

func (m *Manager) forceRefreshCredentialOnce(ctx context.Context, conn store.Connection, ref string, oauthAdapter integration.OAuthFlowAdapter, appKey string) (integration.ConnectionCredential, error) {
	raw, err := m.cfg.Secrets.Get(ctx, ref)
	if err != nil {
		return integration.ConnectionCredential{}, wrapAppError(err)
	}
	if strings.TrimSpace(raw) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"stored connection credentials are missing",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	var bundle credentialBundle
	if err := json.Unmarshal([]byte(raw), &bundle); err != nil {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeInternal,
			"stored connection credentials are invalid",
			apperr.WithContext(map[string]any{"connectionId": conn.ID}),
		)
	}
	cred := credentialFromBundle(conn, bundle, appKey)
	refreshToken := strings.TrimSpace(cred.RefreshToken)
	if refreshToken == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"oauth refresh token is missing; reauthorization required",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": conn.Platform, "connectionId": conn.ID}),
		)
	}
	token, err := oauthAdapter.RefreshOAuthToken(ctx, appKey, refreshToken)
	if err != nil {
		msg := redactMessage(userMessage(err), refreshToken, cred.AccessToken, appKey)
		if strings.TrimSpace(msg) == "" {
			msg = "oauth token refresh failed"
		}
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"oauth token refresh failed; reauthorization required: "+msg,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": conn.Platform, "connectionId": conn.ID}),
		)
	}
	if strings.TrimSpace(token.AccessToken) == "" {
		return integration.ConnectionCredential{}, apperr.New(
			apperr.CodeUnauthorized,
			"oauth token refresh returned an empty access token; reauthorization required",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": conn.Platform, "connectionId": conn.ID}),
		)
	}
	newBundle := bundle
	newBundle.Kind = "oauth"
	newBundle.APIKey = ""
	newBundle.Credentials = nil
	newBundle.BaseURL = ""
	newBundle.Region = ""
	newBundle.AccessToken = token.AccessToken
	if strings.TrimSpace(token.RefreshToken) != "" {
		newBundle.RefreshToken = token.RefreshToken
	}
	if strings.TrimSpace(token.TokenType) != "" {
		newBundle.TokenType = token.TokenType
	}
	if strings.TrimSpace(token.Scope) != "" {
		newBundle.Scope = token.Scope
	}
	if token.ExpiresIn > 0 {
		newBundle.ExpiresAt = m.nowUTC().Add(time.Duration(token.ExpiresIn) * time.Second).Unix()
	} else {
		newBundle.ExpiresAt = 0
	}
	encoded, err := marshalBundle(newBundle)
	if err != nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "failed to encode refreshed credentials")
	}
	if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "failed to store refreshed credentials")
	}
	if err := m.syncRefreshedCapabilities(ctx, conn, oauthAdapter, newBundle); err != nil {
		return integration.ConnectionCredential{}, err
	}
	return credentialFromBundle(conn, newBundle, appKey), nil
}

func (m *Manager) syncRefreshedCapabilities(ctx context.Context, conn store.Connection, oauthAdapter integration.OAuthFlowAdapter, bundle credentialBundle) error {
	if m == nil || m.cfg.Connections == nil {
		return nil
	}
	adapter, ok := oauthAdapter.(integration.ChannelAdapter)
	if !ok || adapter == nil {
		return nil
	}
	scopeRaw := strings.TrimSpace(bundle.Scope)
	fallbackScopes := conn.Scopes
	if scopeRaw == "" {
		scopeRaw = strings.Join(conn.Scopes, " ")
	}
	effective := capabilitiesMap(integration.ResolveEffectiveCapabilities(adapter, scopeRaw, fallbackScopes))
	scopes := conn.Scopes
	if strings.TrimSpace(bundle.Scope) != "" {
		scopes = parseOAuthScopes(bundle.Scope, conn.Scopes)
	}
	existing, err := m.cfg.Connections.GetConnection(ctx, conn.ID)
	if err != nil {
		return wrapAppError(err)
	}
	scopesChanged := len(existing.Scopes) != len(scopes)
	if !scopesChanged {
		for i := range scopes {
			if existing.Scopes[i] != scopes[i] {
				scopesChanged = true
				break
			}
		}
	}
	if capabilitiesEqual(existing.Capabilities, effective) && !scopesChanged {
		return nil
	}
	existing.Scopes = copyStringSlice(scopes)
	if existing.Scopes == nil {
		existing.Scopes = []string{}
	}
	existing.Capabilities = effective
	existing.UpdatedAt = m.nowUTC().Format(time.RFC3339)
	if _, err := m.cfg.Connections.UpsertConnection(ctx, *existing); err != nil {
		return wrapAppError(err)
	}
	return nil
}

// UpdateCredentials updates an existing API-key/direct-credential connection
// in place. Empty/missing fields keep their stored values, required fields are
// validated, and the secret is replaced only after verification succeeds.
func (m *Manager) UpdateCredentials(ctx context.Context, connectionID string, values map[string]string) (*store.Connection, error) {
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
	if m.cfg.Secrets == nil {
		return nil, apperr.New(apperr.CodeInternal, "secure credential storage is not configured")
	}
	conn, err := m.cfg.Connections.GetConnection(ctx, id)
	if err != nil {
		return nil, wrapAppError(err)
	}
	adapter, ok := m.Adapter(conn.Platform)
	if !ok {
		return nil, apperr.New(apperr.CodeInvalidInput, "unsupported platform: "+strings.TrimSpace(conn.Platform))
	}
	method, err := findConnectionAuthMethod(adapter, *conn)
	if err != nil {
		return nil, err
	}
	if method.Kind != "credentials" || connectionUsesOAuth(adapter, *conn) {
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"only credential-based connections support credential updates",
			apperr.WithContext(map[string]any{"connectionId": id}),
		)
	}
	verifier, ok := adapter.(integration.CredentialVerifier)
	if !ok {
		return nil, apperr.New(apperr.CodeInvalidInput, "platform adapter does not support credential verification")
	}
	if conn.TokenSecretRef == nil || strings.TrimSpace(*conn.TokenSecretRef) == "" {
		return nil, apperr.New(apperr.CodeInternal, "connection has no stored credentials", apperr.WithContext(map[string]any{"connectionId": id}))
	}
	ref := strings.TrimSpace(*conn.TokenSecretRef)
	oldRaw, err := m.cfg.Secrets.Get(ctx, ref)
	if err != nil {
		return nil, wrapAppError(err)
	}
	var existingBundle credentialBundle
	if strings.TrimSpace(oldRaw) != "" {
		if err := json.Unmarshal([]byte(oldRaw), &existingBundle); err != nil {
			return nil, apperr.New(apperr.CodeInternal, "stored connection credentials are invalid", apperr.WithContext(map[string]any{"connectionId": id}))
		}
	}
	merged := make(map[string]string, len(existingBundle.Credentials)+len(values))
	for key, value := range existingBundle.Credentials {
		trimmedKey := strings.TrimSpace(key)
		trimmedValue := strings.TrimSpace(value)
		if trimmedKey != "" && trimmedValue != "" {
			merged[trimmedKey] = trimmedValue
		}
	}
	for key, value := range values {
		trimmedKey := strings.TrimSpace(key)
		trimmedValue := strings.TrimSpace(value)
		if trimmedKey == "" || trimmedValue == "" {
			continue
		}
		merged[trimmedKey] = trimmedValue
	}
	for _, field := range method.Fields {
		key := strings.TrimSpace(field.Key)
		if field.Required && strings.TrimSpace(merged[key]) == "" {
			return nil, apperr.New(
				apperr.CodeInvalidInput,
				"field "+key+" is required",
				apperr.WithContext(map[string]any{"field": key}),
			)
		}
	}
	verificationValues := make(map[string]string, len(merged))
	for key, value := range merged {
		verificationValues[key] = value
	}
	cred, identity, err := verifier.VerifyCredentials(ctx, method.ID, verificationValues)
	if err != nil {
		secrets := make([]string, 0, len(merged)+4)
		for _, value := range merged {
			secrets = append(secrets, value)
		}
		secrets = append(secrets, m.APIKey(conn.Platform), cred.APIKey, cred.AccessToken, cred.RefreshToken)
		return nil, sanitizeError(err, secrets...)
	}
	newBundle := buildCredentialsBundle(cred, merged)
	encoded, err := marshalBundle(newBundle)
	if err != nil {
		return nil, apperr.New(apperr.CodeInternal, "failed to encode connection credentials")
	}
	nowStr := m.nowUTC().Format(time.RFC3339)
	nowPtr := nowStr
	updated := cloneConnection(conn)
	updated.AuthMethod = strings.TrimSpace(conn.AuthMethod)
	if updated.AuthMethod == "" {
		updated.AuthMethod = strings.TrimSpace(method.ID)
	}
	if shopName := strings.TrimSpace(identity.ShopName); shopName != "" {
		updated.ShopName = shopName
	}
	if marketplace := strings.TrimSpace(identity.Marketplace); marketplace != "" {
		updated.Marketplace = marketplace
	}
	if currency := strings.TrimSpace(identity.Currency); currency != "" {
		updated.Currency = currency
	}
	if strings.TrimSpace(updated.Currency) == "" {
		updated.Currency = defaultCurrency("")
	}
	if strings.TrimSpace(updated.ShopExternalID) == "" && strings.TrimSpace(identity.ShopExternalID) != "" {
		updated.ShopExternalID = strings.TrimSpace(identity.ShopExternalID)
	}
	scopes := copyStringSlice(method.Scopes)
	if scopes == nil {
		scopes = []string{}
	}
	updated.Scopes = scopes
	updated.Capabilities = capabilitiesMap(adapter.Capabilities())
	updated.Status = "connected"
	updated.LastVerifiedAt = &nowPtr
	updated.LastError = nil
	updated.UpdatedAt = nowStr
	if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
		var restoreErr error
		if strings.TrimSpace(oldRaw) != "" {
			restoreErr = m.cfg.Secrets.Set(ctx, ref, oldRaw)
		} else {
			restoreErr = m.cfg.Secrets.Delete(ctx, ref)
		}
		if restoreErr != nil {
			return nil, errors.Join(apperr.New(apperr.CodeInternal, "failed to store updated connection credentials"), restoreErr)
		}
		return nil, apperr.New(apperr.CodeInternal, "failed to store updated connection credentials")
	}
	saved, err := m.cfg.Connections.UpsertConnection(ctx, *updated)
	if err != nil {
		var restoreErr error
		if strings.TrimSpace(oldRaw) != "" {
			restoreErr = m.cfg.Secrets.Set(ctx, ref, oldRaw)
		} else {
			restoreErr = m.cfg.Secrets.Delete(ctx, ref)
		}
		if restoreErr != nil {
			return nil, errors.Join(wrapAppError(err), restoreErr)
		}
		return nil, wrapAppError(err)
	}
	return saved, nil
}

func findConnectionAuthMethod(adapter integration.ChannelAdapter, conn store.Connection) (integration.AuthMethodDescriptor, error) {
	if adapter == nil {
		return integration.AuthMethodDescriptor{}, apperr.New(apperr.CodeInvalidInput, "platform adapter is not available")
	}
	methods := adapter.AuthMethods()
	requested := strings.TrimSpace(conn.AuthMethod)
	if requested != "" {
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
	for _, method := range methods {
		if method.Kind == "credentials" {
			return method, nil
		}
	}
	if len(methods) > 0 {
		return methods[0], nil
	}
	return integration.AuthMethodDescriptor{}, apperr.New(apperr.CodeInvalidInput, "platform has no supported auth methods")
}
