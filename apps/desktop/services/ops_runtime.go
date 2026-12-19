package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// opsConnectionManager is the connection/adapter surface used by the live ops
// services. *connect.Manager satisfies it in production.
type opsConnectionManager interface {
	Adapter(platform string) (integration.ChannelAdapter, bool)
	Credential(ctx context.Context, conn store.Connection) (integration.ConnectionCredential, error)
}

// opsForcedCredentialRefresher is optionally implemented by managers that can
// force an OAuth refresh independent of the local token expiry.
type opsForcedCredentialRefresher interface {
	ForceRefreshCredential(ctx context.Context, conn store.Connection) (integration.ConnectionCredential, error)
}

const opsRTConnectionUpdateTimeout = 5 * time.Second

var (
	opsRTSecretKVPattern = regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)\s*[:=]\s*[^\s,;]+`)
	opsRTBearerPattern   = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)
)

// OpsChannelOptions configures live channel access shared by the ops services.
// Manager may be *connect.Manager; the interface keeps services testable.
type OpsChannelOptions struct {
	DB       *sql.DB
	Manager  opsConnectionManager
	Executor *gateway.Executor
}

type opsRuntime struct {
	db          *sql.DB
	manager     opsConnectionManager
	executor    *gateway.Executor
	connections *store.Repository
	now         func() time.Time
}

func newOpsRTExecutor() *gateway.Executor {
	return gateway.NewExecutor(gateway.ExecutorOptions{
		Timeout:       30 * time.Second,
		MaxConcurrent: 4,
		MinInterval:   100 * time.Millisecond,
		MaxAttempts:   3,
		BaseBackoff:   250 * time.Millisecond,
	})
}

func newOpsRuntime(opts OpsChannelOptions) *opsRuntime {
	executor := opts.Executor
	if executor == nil {
		executor = newOpsRTExecutor()
	}
	return &opsRuntime{
		db:          opts.DB,
		manager:     opts.Manager,
		executor:    executor,
		connections: store.New(opts.DB),
		now:         time.Now,
	}
}

func (r *opsRuntime) nowUTC() string {
	now := time.Now
	if r != nil && r.now != nil {
		now = r.now
	}
	return now().UTC().Format(time.RFC3339)
}

func (r *opsRuntime) loadConnection(ctx context.Context, id string) (*store.Connection, error) {
	if r == nil || r.connections == nil {
		return nil, apperr.New(apperr.CodeInternal, "ops runtime is not configured", apperr.WithRetryable(false))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "connectionId is required", apperr.WithRetryable(false))
	}
	conn, err := r.connections.GetConnection(ctx, id)
	if err != nil {
		return nil, opsRTWrapError(err)
	}
	return conn, nil
}

func (r *opsRuntime) adapterFor(platform string) (integration.ChannelAdapter, error) {
	if r == nil || r.manager == nil {
		return nil, apperr.New(apperr.CodeInternal, "ops connection manager is not configured", apperr.WithRetryable(false))
	}
	platform = strings.TrimSpace(platform)
	if platform == "" {
		return nil, apperr.New(apperr.CodeInvalidInput, "platform is required", apperr.WithRetryable(false))
	}
	adapter, ok := r.manager.Adapter(platform)
	if !ok || adapter == nil {
		return nil, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported platform: "+platform,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"platform": platform}),
		)
	}
	return adapter, nil
}

func (r *opsRuntime) credential(ctx context.Context, conn *store.Connection) (integration.ConnectionCredential, error) {
	if r == nil || r.manager == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInternal, "ops connection manager is not configured", apperr.WithRetryable(false))
	}
	if conn == nil {
		return integration.ConnectionCredential{}, apperr.New(apperr.CodeInvalidInput, "connection is required", apperr.WithRetryable(false))
	}
	cred, err := r.manager.Credential(ctx, *conn)
	if err != nil {
		return integration.ConnectionCredential{}, opsRTWrapError(err)
	}
	return cred, nil
}

func opsRTIsUnauthorized(err error) bool {
	if err == nil {
		return false
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil && ae.Code == apperr.CodeUnauthorized {
		return true
	}
	var up gateway.UpstreamError
	if errors.As(err, &up) {
		code := strings.ToLower(strings.TrimSpace(up.Code))
		if code == "unauthorized" || code == "401" {
			return true
		}
	}
	var upp *gateway.UpstreamError
	if errors.As(err, &upp) && upp != nil {
		code := strings.ToLower(strings.TrimSpace(upp.Code))
		if code == "unauthorized" || code == "401" {
			return true
		}
	}
	return false
}

func opsRTWrapError(err error) error {
	if err == nil {
		return nil
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		return ae
	}
	message := strings.TrimSpace(err.Error())
	if message == "" {
		message = "ops operation failed"
	}
	return apperr.New(apperr.CodeInternal, message, apperr.WithRetryable(gateway.IsRetryable(err)))
}

func opsRTUnauthorizedError(err error) error {
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		return ae
	}
	message := strings.TrimSpace(err.Error())
	if message == "" {
		message = "unauthorized"
	}
	return apperr.New(apperr.CodeUnauthorized, message, apperr.WithRetryable(false))
}

func opsRTErrorMessage(err error) string {
	if err == nil {
		return ""
	}
	var ae *apperr.Error
	if errors.As(err, &ae) && ae != nil {
		if msg := opsRTSanitizeMessage(ae.Message); msg != "" {
			return msg
		}
	}
	var up gateway.UpstreamError
	if errors.As(err, &up) {
		if msg := opsRTSanitizeMessage(up.Message); msg != "" {
			return msg
		}
		if msg := opsRTSanitizeMessage(up.Error()); msg != "" {
			return msg
		}
	}
	var upp *gateway.UpstreamError
	if errors.As(err, &upp) && upp != nil {
		if msg := opsRTSanitizeMessage(upp.Message); msg != "" {
			return msg
		}
		if msg := opsRTSanitizeMessage(upp.Error()); msg != "" {
			return msg
		}
	}
	return opsRTSanitizeMessage(err.Error())
}

func opsRTSanitizeMessage(message string) string {
	trimmed := strings.TrimSpace(message)
	if idx := strings.Index(trimmed, apperr.IPCErrorPrefix); idx >= 0 {
		payload := trimmed[idx+len(apperr.IPCErrorPrefix):]
		var parsed struct {
			Message string `json:"message"`
		}
		if json.Unmarshal([]byte(payload), &parsed) == nil {
			if msg := strings.TrimSpace(parsed.Message); msg != "" {
				trimmed = msg
			} else {
				trimmed = trimmed[:idx]
			}
		}
	}
	trimmed = opsRTBearerPattern.ReplaceAllString(trimmed, "Bearer [redacted]")
	trimmed = opsRTSecretKVPattern.ReplaceAllString(trimmed, "${1}=[redacted]")
	trimmed = strings.Join(strings.Fields(trimmed), " ")
	runes := []rune(trimmed)
	if len(runes) > 500 {
		trimmed = string(runes[:500])
	}
	return trimmed
}

func (r *opsRuntime) updateConnectionStatus(connectionID, status, lastError string, lastVerifiedAt *string) error {
	if r == nil || r.connections == nil {
		return nil
	}
	updateCtx, cancel := context.WithTimeout(context.Background(), opsRTConnectionUpdateTimeout)
	defer cancel()
	if err := r.connections.UpdateConnectionStatus(updateCtx, connectionID, status, lastError, lastVerifiedAt, r.nowUTC()); err != nil {
		return fmt.Errorf("update connection status: %w", err)
	}
	return nil
}

func opsRTConnectionUsesOAuth(adapter integration.ChannelAdapter, conn *store.Connection) bool {
	if conn == nil {
		return false
	}
	methodID := strings.TrimSpace(conn.AuthMethod)
	if methodID != "" {
		if adapter != nil {
			for _, method := range adapter.AuthMethods() {
				if strings.EqualFold(strings.TrimSpace(method.ID), methodID) {
					return strings.EqualFold(strings.TrimSpace(method.Kind), "oauth")
				}
			}
		}
		return strings.Contains(strings.ToLower(methodID), "oauth")
	}
	if adapter != nil {
		for _, method := range adapter.AuthMethods() {
			if strings.EqualFold(strings.TrimSpace(method.Kind), "oauth") {
				return true
			}
		}
	}
	return false
}

func opsRTExecute[T any](
	ctx context.Context,
	rt *opsRuntime,
	conn *store.Connection,
	resource string,
	write bool,
	fn func(context.Context, integration.ChannelAdapter, integration.ConnectionCredential) (T, error),
) (T, error) {
	var zero T
	if rt == nil {
		return zero, apperr.New(apperr.CodeInternal, "ops runtime is not configured", apperr.WithRetryable(false))
	}
	if conn == nil {
		return zero, apperr.New(apperr.CodeInvalidInput, "connectionId is required", apperr.WithRetryable(false))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if fn == nil {
		return zero, apperr.New(apperr.CodeInternal, "ops request function is nil", apperr.WithRetryable(false))
	}
	key := conn.ID + ":" + strings.TrimSpace(resource)
	var result T
	execute := func(callCtx context.Context, override *integration.ConnectionCredential) error {
		adapter, err := rt.adapterFor(conn.Platform)
		if err != nil {
			return err
		}
		var cred integration.ConnectionCredential
		if override != nil {
			cred = *override
		} else {
			cred, err = rt.credential(callCtx, conn)
			if err != nil {
				return err
			}
		}
		value, err := fn(callCtx, adapter, cred)
		if err != nil {
			return err
		}
		result = value
		return nil
	}
	run := func(callCtx context.Context) error {
		return execute(callCtx, nil)
	}

	var err error
	switch {
	case rt.executor == nil:
		err = run(ctx)
	case write:
		err = rt.executor.DoWrite(ctx, key, run)
	default:
		err = rt.executor.DoRead(ctx, key, run)
	}
	if err == nil {
		return result, nil
	}
	if !opsRTIsUnauthorized(err) {
		return zero, opsRTWrapError(err)
	}
	primaryErr := opsRTUnauthorizedError(err)
	markNeedsReauth := func(cause error) error {
		msg := opsRTErrorMessage(cause)
		if msg == "" {
			msg = opsRTErrorMessage(err)
		}
		if msg == "" {
			msg = "unauthorized"
		}
		updateErr := rt.updateConnectionStatus(conn.ID, "needs_reauth", msg, conn.LastVerifiedAt)
		if updateErr != nil {
			return errors.Join(primaryErr, updateErr)
		}
		return primaryErr
	}
	adapter, adapterErr := rt.adapterFor(conn.Platform)
	if adapterErr == nil && opsRTConnectionUsesOAuth(adapter, conn) {
		if refresher, ok := rt.manager.(opsForcedCredentialRefresher); ok {
			refreshed, refreshErr := refresher.ForceRefreshCredential(ctx, *conn)
			if refreshErr != nil {
				if opsRTIsUnauthorized(refreshErr) {
					outErr := opsRTUnauthorizedError(refreshErr)
					msg := opsRTErrorMessage(refreshErr)
					if msg == "" {
						msg = opsRTErrorMessage(err)
					}
					if msg == "" {
						msg = "unauthorized"
					}
					if updateErr := rt.updateConnectionStatus(conn.ID, "needs_reauth", msg, conn.LastVerifiedAt); updateErr != nil {
						outErr = errors.Join(outErr, updateErr)
					}
					return zero, outErr
				}
				return zero, markNeedsReauth(refreshErr)
			}
			retryRun := func(callCtx context.Context) error {
				return execute(callCtx, &refreshed)
			}
			var retryErr error
			if rt.executor == nil {
				retryErr = retryRun(ctx)
			} else {
				retryErr = rt.executor.Do(ctx, key, retryRun)
			}
			if retryErr == nil {
				nowStr := rt.nowUTC()
				if updateErr := rt.updateConnectionStatus(conn.ID, "connected", "", &nowStr); updateErr != nil {
					return zero, opsRTWrapError(updateErr)
				}
				return result, nil
			}
			if opsRTIsUnauthorized(retryErr) {
				msg := opsRTErrorMessage(retryErr)
				if msg == "" {
					msg = opsRTErrorMessage(err)
				}
				outErr := opsRTUnauthorizedError(retryErr)
				if updateErr := rt.updateConnectionStatus(conn.ID, "needs_reauth", msg, conn.LastVerifiedAt); updateErr != nil {
					outErr = errors.Join(outErr, updateErr)
				}
				return zero, outErr
			}
			return zero, opsRTWrapError(retryErr)
		}
	}
	return zero, markNeedsReauth(err)
}

func opsRTRead[T any](
	ctx context.Context,
	rt *opsRuntime,
	connectionID string,
	resource string,
	fn func(context.Context, *store.Connection, integration.ChannelAdapter, integration.ConnectionCredential) (T, error),
) (T, error) {
	var zero T
	if rt == nil {
		return zero, apperr.New(apperr.CodeInternal, "ops runtime is not configured", apperr.WithRetryable(false))
	}
	conn, err := rt.loadConnection(ctx, connectionID)
	if err != nil {
		return zero, err
	}
	return opsRTExecute(ctx, rt, conn, resource, false, func(callCtx context.Context, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (T, error) {
		return fn(callCtx, conn, adapter, cred)
	})
}

func opsRTWrite[T any](
	ctx context.Context,
	rt *opsRuntime,
	connectionID string,
	resource string,
	fn func(context.Context, *store.Connection, integration.ChannelAdapter, integration.ConnectionCredential) (T, error),
) (T, error) {
	var zero T
	if rt == nil {
		return zero, apperr.New(apperr.CodeInternal, "ops runtime is not configured", apperr.WithRetryable(false))
	}
	conn, err := rt.loadConnection(ctx, connectionID)
	if err != nil {
		return zero, err
	}
	return opsRTExecute(ctx, rt, conn, resource, true, func(callCtx context.Context, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (T, error) {
		return fn(callCtx, conn, adapter, cred)
	})
}

func opsRTNewID(prefix string) string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
	}
	return prefix + "_" + hex.EncodeToString(buf)
}

func opsRTConnectionCapability(conn *store.Connection, capability string) bool {
	if conn == nil || conn.Capabilities == nil {
		return false
	}
	if value, ok := conn.Capabilities[capability]; ok {
		return value
	}
	switch capability {
	case "productsRead":
		return conn.Capabilities["products_read"]
	case "productsWrite":
		return conn.Capabilities["products_write"]
	case "productsCreate":
		return conn.Capabilities["products_create"]
	case "ordersRead":
		return conn.Capabilities["orders_read"]
	case "ordersDetail":
		return conn.Capabilities["orders_detail"]
	case "fulfillmentWrite":
		return conn.Capabilities["fulfillment_write"]
	case "adsRead":
		return conn.Capabilities["ads_read"]
	}
	return false
}

func opsRTStringPtr(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func opsRTInvalidInput(message string) error {
	return apperr.New(apperr.CodeInvalidInput, message, apperr.WithRetryable(false))
}
