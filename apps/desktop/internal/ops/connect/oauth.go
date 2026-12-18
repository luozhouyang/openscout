package connect

import (
	"context"
	"html"
	"net/http"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"golang.org/x/oauth2"
)

func (m *Manager) startOAuth(adapter integration.ChannelAdapter, platform string, method integration.AuthMethodDescriptor, reconnectID string) (Step, error) {
	oauthAdapter, ok := adapter.(integration.OAuthFlowAdapter)
	if !ok {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "platform adapter does not support oauth")
	}
	if err := m.ensureCallbackServer(); err != nil {
		return Step{}, wrapAppError(err)
	}
	flowID, err := randomHex("flow_", 12)
	if err != nil {
		return Step{}, err
	}
	state, err := randomHex("state_", 32)
	if err != nil {
		return Step{}, err
	}
	verifier := oauth2.GenerateVerifier()
	redirectURI := m.redirectURI()
	apiKey := m.APIKey(platform)
	authorizeURL := oauthAdapter.BuildAuthorizeURL(apiKey, redirectURI, method.Scopes, state, verifier)
	if strings.TrimSpace(authorizeURL) == "" {
		return Step{}, apperr.New(apperr.CodeInternal, "platform returned an empty authorization url")
	}
	now := m.nowUTC()
	scopes := make([]string, len(method.Scopes))
	copy(scopes, method.Scopes)
	sess := &flowSession{
		flowID:       flowID,
		platform:     platform,
		methodID:     strings.TrimSpace(method.ID),
		methodKind:   "oauth",
		fields:       copyAuthFields(method.Fields),
		scopes:       scopes,
		state:        state,
		codeVerifier: verifier,
		redirectURI:  redirectURI,
		createdAt:    now,
		expiresAt:    now.Add(m.flowTTL),
		status:       flowStatusAwaitingOAuth,
		stepType:     stepTypeOAuthAuthorize,
		authorizeURL: authorizeURL,
		reconnectID:  reconnectID,
	}
	m.mu.Lock()
	m.sessions[flowID] = sess
	m.stateIndex[state] = flowID
	step := sess.toStep()
	m.mu.Unlock()
	return step, nil
}

// CallbackHandler returns the HTTP handler for the loopback OAuth callback.
func (m *Manager) CallbackHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/callback" {
			http.NotFound(w, r)
			return
		}
		m.handleOAuthCallback(w, r)
	})
}

func (m *Manager) handleOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeCallbackFailure(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	query := r.URL.Query()
	state := strings.TrimSpace(query.Get("state"))
	if state == "" {
		writeCallbackFailure(w, http.StatusBadRequest, "missing authorization state")
		return
	}

	m.mu.Lock()
	flowID, ok := m.stateIndex[state]
	if !ok {
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, "invalid or expired authorization state")
		return
	}
	delete(m.stateIndex, state)
	sess := m.sessions[flowID]
	if sess == nil {
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, "authorization session not found")
		return
	}
	if m.expireIfNeededLocked(sess) {
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, "authorization session expired")
		return
	}
	if sess.status != flowStatusAwaitingOAuth {
		cancelled := sess.status == flowStatusCancelled
		m.mu.Unlock()
		if cancelled {
			writeCallbackFailure(w, http.StatusBadRequest, "authorization was cancelled")
		} else {
			writeCallbackFailure(w, http.StatusBadRequest, "authorization flow is not awaiting a callback")
		}
		return
	}
	sess.state = ""
	if errParam := strings.TrimSpace(query.Get("error")); errParam != "" {
		errDesc := strings.TrimSpace(query.Get("error_description"))
		msg := "authorization failed: " + errParam
		if errDesc != "" {
			safeDesc := redactMessage(errDesc, m.APIKey(sess.platform), sess.codeVerifier)
			msg = "authorization failed: " + safeDesc
		}
		m.failSessionLocked(sess, callbackErrorCode(errParam), msg)
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}
	code := strings.TrimSpace(query.Get("code"))
	if code == "" {
		msg := "authorization code is missing"
		m.failSessionLocked(sess, "invalid_callback", msg)
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}
	platform := sess.platform
	redirectURI := sess.redirectURI
	verifier := sess.codeVerifier
	baseScopes := append([]string{}, sess.scopes...)
	m.mu.Unlock()

	adapter, ok := m.Adapter(platform)
	if !ok {
		msg := "platform adapter is not available"
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, "oauth_failed", msg)
		writeCallbackFailure(w, http.StatusInternalServerError, msg)
		return
	}
	oauthAdapter, ok := adapter.(integration.OAuthFlowAdapter)
	if !ok {
		msg := "platform adapter does not support oauth"
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, "oauth_failed", msg)
		writeCallbackFailure(w, http.StatusInternalServerError, msg)
		return
	}
	apiKey := m.APIKey(platform)
	token, err := oauthAdapter.ExchangeOAuthCode(r.Context(), apiKey, redirectURI, code, verifier)
	if err != nil {
		msg := redactMessage(userMessage(err), apiKey, code, verifier)
		if strings.TrimSpace(msg) == "" {
			msg = "oauth token exchange failed"
		}
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, flowErrorCode(err, "oauth_failed"), msg)
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}
	if strings.TrimSpace(token.AccessToken) == "" {
		msg := "oauth token response is missing an access token"
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, "oauth_failed", msg)
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}
	expiresAt := int64(0)
	if token.ExpiresIn > 0 {
		expiresAt = m.nowUTC().Add(time.Duration(token.ExpiresIn) * time.Second).Unix()
	}
	cred := integration.ConnectionCredential{
		Platform:     platform,
		AccessToken:  token.AccessToken,
		RefreshToken: token.RefreshToken,
		ExpiresAt:    expiresAt,
		APIKey:       apiKey,
	}
	discovered, err := oauthAdapter.DiscoverShops(r.Context(), cred)
	if err != nil {
		msg := redactMessage(userMessage(err), token.AccessToken, token.RefreshToken, apiKey)
		if strings.TrimSpace(msg) == "" {
			msg = "shop discovery failed"
		}
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, flowErrorCode(err, "shop_discovery_failed"), msg)
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}
	shops := make([]integration.ShopIdentity, 0, len(discovered))
	for _, shop := range discovered {
		shop.ShopExternalID = strings.TrimSpace(shop.ShopExternalID)
		if shop.ShopExternalID == "" {
			continue
		}
		shop.ShopName = strings.TrimSpace(shop.ShopName)
		shop.Marketplace = strings.TrimSpace(shop.Marketplace)
		shop.Region = strings.TrimSpace(shop.Region)
		shop.Currency = strings.TrimSpace(shop.Currency)
		shops = append(shops, shop)
	}
	if len(shops) == 0 {
		msg := "no shops were found for the authorized account"
		_, _ = m.failPendingSession(flowID, flowStatusAwaitingOAuth, "no_shop_found", msg)
		writeCallbackFailure(w, http.StatusBadRequest, msg)
		return
	}

	m.mu.Lock()
	sess = m.sessions[flowID]
	if sess == nil {
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, "authorization session not found")
		return
	}
	if m.expireIfNeededLocked(sess) {
		m.mu.Unlock()
		writeCallbackFailure(w, http.StatusBadRequest, "authorization session expired")
		return
	}
	if sess.status != flowStatusAwaitingOAuth {
		cancelled := sess.status == flowStatusCancelled
		m.mu.Unlock()
		if cancelled {
			writeCallbackFailure(w, http.StatusBadRequest, "authorization was cancelled")
		} else {
			writeCallbackFailure(w, http.StatusBadRequest, "authorization flow is no longer active")
		}
		return
	}
	sess.codeVerifier = ""
	sess.token = token
	sess.tokenExpiresAt = expiresAt
	sess.identities = append([]integration.ShopIdentity(nil), shops...)
	if len(shops) == 1 {
		m.mu.Unlock()
		step, finishErr := m.finishOAuth(r.Context(), flowID, shops[0])
		if finishErr != nil {
			msg := redactMessage(userMessage(finishErr), token.AccessToken, token.RefreshToken, apiKey)
			if strings.TrimSpace(msg) == "" {
				msg = "failed to complete connection"
			}
			writeCallbackFailure(w, http.StatusInternalServerError, msg)
			return
		}
		if step.Status == flowStatusCompleted {
			writeCallbackSuccess(w, "Authorization complete. You can return to the desktop app.")
			return
		}
		msg := strings.TrimSpace(step.ErrorMessage)
		if msg == "" {
			msg = "connection could not be completed"
		}
		status := http.StatusBadRequest
		if step.ErrorCode == "connection_save_failed" || step.ErrorCode == "secret_store_failed" || step.ErrorCode == "internal_error" {
			status = http.StatusInternalServerError
		}
		writeCallbackFailure(w, status, msg)
		return
	}
	sess.options = buildShopOptions(shops)
	sess.status = flowStatusAwaitingOption
	sess.stepType = stepTypeSelectOption
	sess.authorizeURL = ""
	sess.errorCode = ""
	sess.errorMessage = ""
	sess.scopes = baseScopes
	m.mu.Unlock()
	writeCallbackSuccess(w, "Authorization complete. Return to the desktop app to select your shop.")
}

func callbackErrorCode(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 64 {
		return "oauth_error"
	}
	for _, r := range trimmed {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return "oauth_error"
	}
	return trimmed
}

func buildShopOptions(shops []integration.ShopIdentity) []ShopOption {
	options := make([]ShopOption, 0, len(shops))
	for _, shop := range shops {
		value := strings.TrimSpace(shop.ShopExternalID)
		name := strings.TrimSpace(shop.ShopName)
		marketplace := strings.TrimSpace(shop.Marketplace)
		label := name
		if label == "" {
			label = value
		}
		if marketplace != "" {
			label = label + " (" + marketplace + ")"
		}
		options = append(options, ShopOption{Value: value, Label: label})
	}
	return options
}

func (m *Manager) finishOAuth(ctx context.Context, flowID string, identity integration.ShopIdentity) (Step, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	sess := m.sessions[flowID]
	if sess == nil {
		return Step{}, apperr.New(apperr.CodeNotFound, "connect session not found", apperr.WithContext(map[string]any{"flowId": flowID}))
	}
	if isTerminalFlowStatus(sess.status) {
		return sess.toStep(), nil
	}
	if sess.status != flowStatusAwaitingOAuth && sess.status != flowStatusAwaitingOption {
		return Step{}, apperr.New(apperr.CodeInvalidInput, "connect flow is not ready to complete")
	}
	if !m.nowUTC().Before(sess.expiresAt) {
		return m.failSessionLocked(sess, "flow_expired", "authorization session expired; start a new connection flow"), nil
	}
	adapter, ok := m.Adapter(sess.platform)
	if !ok {
		return m.failSessionLocked(sess, "oauth_failed", "platform adapter is not available"), nil
	}
	identity.ShopExternalID = strings.TrimSpace(identity.ShopExternalID)
	identity.ShopName = strings.TrimSpace(identity.ShopName)
	identity.Marketplace = strings.TrimSpace(identity.Marketplace)
	identity.Currency = strings.TrimSpace(identity.Currency)
	if identity.ShopExternalID == "" {
		return m.failSessionLocked(sess, "invalid_callback", "shop identity is missing shopExternalId"), nil
	}
	token := sess.token
	if strings.TrimSpace(token.AccessToken) == "" {
		return m.failSessionLocked(sess, "oauth_failed", "oauth token is missing"), nil
	}
	platform := adapterPlatformName(adapter, sess.platform)
	apiKey := m.APIKey(sess.platform)
	scopes := parseOAuthScopes(token.Scope, sess.scopes)
	effectiveCaps := capabilitiesMap(integration.ResolveEffectiveCapabilities(adapter, token.Scope, sess.scopes))
	bundle := credentialBundle{
		Kind:         "oauth",
		AccessToken:  token.AccessToken,
		RefreshToken: token.RefreshToken,
		TokenType:    token.TokenType,
		ExpiresAt:    sess.tokenExpiresAt,
		Scope:        token.Scope,
	}
	encoded, err := marshalBundle(bundle)
	if err != nil {
		return m.failSessionLocked(sess, "internal_error", "failed to encode connection credentials"), nil
	}
	now := m.nowUTC()
	nowStr := now.Format(time.RFC3339)
	nowPtr := nowStr

	if sess.reconnectID != "" {
		if m.cfg.Connections == nil {
			return m.failSessionLocked(sess, "connection_save_failed", "connection storage is not available"), nil
		}
		existing, err := m.cfg.Connections.GetConnection(ctx, sess.reconnectID)
		if err != nil {
			msg := strings.TrimSpace(userMessage(err))
			if msg == "" {
				msg = "connection was not found"
			}
			return m.failSessionLocked(sess, flowErrorCode(err, "connection_not_found"), redactMessage(msg, token.AccessToken, token.RefreshToken, apiKey)), nil
		}
		if !strings.EqualFold(strings.TrimSpace(existing.Platform), platform) {
			return m.failSessionLocked(sess, "shop_mismatch", "connection platform does not match authorized platform"), nil
		}
		existingShopID := strings.TrimSpace(existing.ShopExternalID)
		existingMarketplace := strings.TrimSpace(existing.Marketplace)
		marketplaceMismatch := existingMarketplace != "" && !strings.EqualFold(existingMarketplace, identity.Marketplace)
		if existingShopID != identity.ShopExternalID || marketplaceMismatch {
			return m.failSessionLocked(sess, "shop_mismatch", "authorized shop does not match the connection being reauthorized"), nil
		}
		if m.cfg.Secrets == nil {
			return m.failSessionLocked(sess, "secret_store_failed", "secure credential storage is not available"), nil
		}
		ref := "ops:" + existing.ID
		if existing.TokenSecretRef != nil && strings.TrimSpace(*existing.TokenSecretRef) != "" {
			ref = strings.TrimSpace(*existing.TokenSecretRef)
		}
		previousRaw, previousErr := m.cfg.Secrets.Get(ctx, ref)
		if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
			if previousErr == nil && strings.TrimSpace(previousRaw) != "" {
				_ = m.cfg.Secrets.Set(ctx, ref, previousRaw)
			}
			msg := redactMessage("failed to store connection credentials", token.AccessToken, token.RefreshToken, apiKey)
			return m.failSessionLocked(sess, "secret_store_failed", msg), nil
		}
		shopName := identity.ShopName
		if shopName == "" {
			shopName = existing.ShopName
		}
		authMethod := strings.TrimSpace(sess.methodID)
		if authMethod == "" {
			authMethod = existing.AuthMethod
		}
		currency := strings.TrimSpace(existing.Currency)
		if currency == "" {
			currency = defaultCurrency(identity.Currency)
		}
		caps := effectiveCaps
		updated := store.Connection{
			ID:             existing.ID,
			Platform:       existing.Platform,
			AuthMethod:     authMethod,
			ShopExternalID: existing.ShopExternalID,
			ShopName:       shopName,
			Marketplace:    existing.Marketplace,
			Currency:       currency,
			Status:         "connected",
			Scopes:         scopes,
			Capabilities:   caps,
			TokenSecretRef: &ref,
			LastVerifiedAt: &nowPtr,
			LastError:      nil,
			CreatedAt:      existing.CreatedAt,
			UpdatedAt:      nowStr,
		}
		saved, err := m.cfg.Connections.UpsertConnection(ctx, updated)
		if err != nil {
			if previousErr == nil && strings.TrimSpace(previousRaw) != "" {
				_ = m.cfg.Secrets.Set(ctx, ref, previousRaw)
			} else {
				_ = m.cfg.Secrets.Delete(ctx, ref)
			}
			msg := redactMessage(userMessage(err), token.AccessToken, token.RefreshToken, apiKey)
			if strings.TrimSpace(msg) == "" {
				msg = "failed to save connection"
			}
			return m.failSessionLocked(sess, "connection_save_failed", msg), nil
		}
		sess.markCompleted(saved)
		return sess.toStep(), nil
	}

	if m.cfg.Secrets == nil {
		return m.failSessionLocked(sess, "secret_store_failed", "secure credential storage is not available"), nil
	}
	if m.cfg.Connections == nil {
		return m.failSessionLocked(sess, "connection_save_failed", "connection storage is not available"), nil
	}
	if existing, err := m.cfg.Connections.GetConnectionByNaturalKey(ctx, platform, identity.ShopExternalID, identity.Marketplace); err == nil && existing != nil {
		return m.failSessionLocked(sess, "conflict", "a connection for this shop already exists; reauthorize or verify the existing connection instead"), nil
	} else if err != nil && !isNotFoundError(err) {
		msg := redactMessage(userMessage(err), token.AccessToken, token.RefreshToken, apiKey)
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
	if err := m.cfg.Secrets.Set(ctx, ref, encoded); err != nil {
		_ = m.cfg.Secrets.Delete(ctx, ref)
		msg := redactMessage("failed to store connection credentials", token.AccessToken, token.RefreshToken, apiKey)
		return m.failSessionLocked(sess, "secret_store_failed", msg), nil
	}
	conn := store.Connection{
		ID:             connID,
		Platform:       platform,
		AuthMethod:     strings.TrimSpace(sess.methodID),
		ShopExternalID: identity.ShopExternalID,
		ShopName:       identity.ShopName,
		Marketplace:    identity.Marketplace,
		Currency:       defaultCurrency(identity.Currency),
		Status:         "connected",
		Scopes:         scopes,
		Capabilities:   effectiveCaps,
		TokenSecretRef: &ref,
		LastVerifiedAt: &nowPtr,
		LastError:      nil,
	}
	saved, err := m.cfg.Connections.UpsertConnection(ctx, conn)
	if err != nil {
		_ = m.cfg.Secrets.Delete(ctx, ref)
		msg := redactMessage(userMessage(err), token.AccessToken, token.RefreshToken, apiKey)
		if strings.TrimSpace(msg) == "" {
			msg = "failed to save connection"
		}
		return m.failSessionLocked(sess, "connection_save_failed", msg), nil
	}
	if saved != nil && saved.ID != connID {
		// A concurrent insert won the natural-key conflict; never leave the
		// losing secret behind or point the existing row at it.
		_ = m.cfg.Secrets.Delete(ctx, ref)
		return m.failSessionLocked(sess, "conflict", "a connection for this shop already exists; reauthorize or verify the existing connection instead"), nil
	}
	sess.markCompleted(saved)
	return sess.toStep(), nil
}

func parseOAuthScopes(raw string, fallback []string) []string {
	fields := strings.FieldsFunc(strings.TrimSpace(raw), func(r rune) bool {
		switch r {
		case ' ', ',', '\t', '\n', '\r':
			return true
		default:
			return false
		}
	})
	if len(fields) == 0 {
		out := make([]string, 0, len(fallback))
		out = append(out, fallback...)
		return out
	}
	out := make([]string, 0, len(fields))
	seen := map[string]struct{}{}
	for _, field := range fields {
		scope := strings.TrimSpace(field)
		if scope == "" {
			continue
		}
		if _, ok := seen[scope]; ok {
			continue
		}
		seen[scope] = struct{}{}
		out = append(out, scope)
	}
	if len(out) == 0 {
		out = append(out, fallback...)
	}
	return out
}

func writeCallbackSuccess(w http.ResponseWriter, message string) {
	body := "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>授权完成</title></head>" +
		"<body style=\"font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.5rem;line-height:1.6\">" +
		"<h1>授权完成</h1><p>" + html.EscapeString(message) + "</p><p>请返回桌面应用继续操作。</p></body></html>"
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(body))
}

func writeCallbackFailure(w http.ResponseWriter, status int, message string) {
	if status == 0 {
		status = http.StatusBadRequest
	}
	safe := strings.TrimSpace(message)
	if safe == "" {
		safe = "authorization failed"
	}
	body := "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>授权失败</title></head>" +
		"<body style=\"font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.5rem;line-height:1.6\">" +
		"<h1>授权失败</h1><p>Authorization failed. You can close this page and try again in the desktop app.</p>" +
		"<p>" + html.EscapeString(safe) + "</p></body></html>"
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}
