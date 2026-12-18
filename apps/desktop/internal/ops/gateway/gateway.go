package gateway

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	defaultTimeout       = 30 * time.Second
	defaultMaxConcurrent = 1
	defaultMaxAttempts   = 1
)

// ExecutorOptions configures a platform-agnostic request Executor.
type ExecutorOptions struct {
	// Timeout bounds a single execution of fn. Non-positive disables the
	// extra timeout and relies on the caller context (the zero value uses
	// a conservative default in NewExecutor).
	Timeout time.Duration
	// MaxConcurrent is the per-key number of in-flight requests.
	MaxConcurrent int
	// MinInterval is the minimum delay between request starts for one key.
	MinInterval time.Duration
	// MaxAttempts is the total number of attempts for DoRead (including the
	// first). DoWrite always executes exactly once.
	MaxAttempts int
	// BaseBackoff is the initial exponential backoff delay for DoRead.
	BaseBackoff time.Duration
	// Now and Sleep are injectable clock primitives, primarily for tests.
	Now   func() time.Time
	Sleep func(time.Duration)
}

// UpstreamError is a normalized platform/upstream error.
//
// Note: Go does not allow a struct field and a method with the same name, so
// the retryable flag is the Retryable field and IsRetryable performs the
// classification.
type UpstreamError struct {
	Code       string
	Message    string
	Retryable  bool
	RetryAfter time.Duration
}

func (e UpstreamError) Error() string {
	code := strings.TrimSpace(e.Code)
	msg := strings.TrimSpace(e.Message)
	switch {
	case code == "" && msg == "":
		return "upstream error"
	case code == "":
		return msg
	case msg == "":
		return code
	default:
		return fmt.Sprintf("%s: %s", code, msg)
	}
}

type retryAfterProvider interface {
	RetryAfter() time.Duration
}

type keyState struct {
	sem     chan struct{}
	limiter chan struct{}
	nextAt  time.Time
}

// Executor orchestrates requests per key with bounded concurrency, rate
// limiting, timeout/cancellation, and bounded retries for idempotent reads.
type Executor struct {
	opts   ExecutorOptions
	now    func() time.Time
	sleep  func(time.Duration)
	mu     sync.Mutex
	states map[string]*keyState
}

// NewExecutor constructs an Executor with defensive defaults.
func NewExecutor(opts ExecutorOptions) *Executor {
	if opts.Timeout == 0 {
		opts.Timeout = defaultTimeout
	}
	if opts.MaxConcurrent <= 0 {
		opts.MaxConcurrent = defaultMaxConcurrent
	}
	if opts.MaxAttempts <= 0 {
		opts.MaxAttempts = defaultMaxAttempts
	}
	if opts.MinInterval < 0 {
		opts.MinInterval = 0
	}
	if opts.BaseBackoff < 0 {
		opts.BaseBackoff = 0
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	sleep := opts.Sleep
	return &Executor{
		opts:   opts,
		now:    now,
		sleep:  sleep,
		states: make(map[string]*keyState),
	}
}

func (e *Executor) stateFor(key string) *keyState {
	e.mu.Lock()
	defer e.mu.Unlock()
	state, ok := e.states[key]
	if ok {
		return state
	}
	state = &keyState{
		sem:     make(chan struct{}, e.opts.MaxConcurrent),
		limiter: make(chan struct{}, 1),
	}
	e.states[key] = state
	return state
}

// Do executes one request for key synchronously in the caller goroutine.
// All requests, regardless of read/write, share the per-key concurrency
// semaphore, rate limit, timeout, and caller cancellation handling. Callers
// must honor the supplied context (HTTP clients do); fn is never left running
// in the background after Do returns.
func (e *Executor) Do(ctx context.Context, key string, fn func(context.Context) error) (retErr error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if fn == nil {
		return errors.New("gateway: request function is nil")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	state := e.stateFor(key)

	// Per-key concurrency semaphore.
	select {
	case state.sem <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-state.sem }()
	defer func() {
		if recovered := recover(); recovered != nil {
			retErr = fmt.Errorf("gateway: request panicked: %v", recovered)
		}
	}()

	if err := e.waitRateLimit(ctx, state); err != nil {
		return err
	}

	callCtx := ctx
	var cancel context.CancelFunc
	if e.opts.Timeout > 0 {
		callCtx, cancel = context.WithTimeout(ctx, e.opts.Timeout)
	} else {
		callCtx, cancel = context.WithCancel(ctx)
	}
	defer cancel()
	return fn(callCtx)
}

// waitRateLimit serializes per-key starts and enforces MinInterval. The
// limiter token is released before the request body runs.
func (e *Executor) waitRateLimit(ctx context.Context, state *keyState) error {
	if e.opts.MinInterval <= 0 {
		return nil
	}
	select {
	case state.limiter <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	release := func() { <-state.limiter }
	defer release()

	if !state.nextAt.IsZero() {
		if wait := state.nextAt.Sub(e.now()); wait > 0 {
			if err := e.wait(ctx, wait); err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
		}
	}
	state.nextAt = e.now().Add(e.opts.MinInterval)
	return nil
}

// wait sleeps for d while respecting context cancellation. The injected
// Sleep hook, when present, is only an observer for tests and never spawns a
// background sleeper; the timer select returns immediately on cancellation.
func (e *Executor) wait(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if e.sleep != nil {
		e.sleep(d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return ctx.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

// DoRead executes an idempotent read with bounded exponential-backoff retries
// for retryable errors and timeouts. RetryAfter is honored when present.
func (e *Executor) DoRead(ctx context.Context, key string, fn func(context.Context) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	maxAttempts := e.opts.MaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = defaultMaxAttempts
	}
	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		err := e.Do(ctx, key, fn)
		if err == nil {
			return nil
		}
		lastErr = err
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if attempt == maxAttempts {
			return err
		}
		if !isRetryableError(err) {
			return err
		}
		waitFor := retryAfterOf(err)
		if waitFor > 0 {
			// If honoring Retry-After would exceed the caller deadline, fail
			// fast with the upstream error instead of waiting until ctx ends.
			if deadline, ok := ctx.Deadline(); ok && !time.Now().Add(waitFor).Before(deadline) {
				return err
			}
		} else {
			waitFor = backoffFor(e.opts.BaseBackoff, attempt)
		}
		if waitErr := e.wait(ctx, waitFor); waitErr != nil {
			return waitErr
		}
	}
	return lastErr
}

// DoWrite executes a mutating request exactly once. It never retries
// automatically.
func (e *Executor) DoWrite(ctx context.Context, key string, fn func(context.Context) error) error {
	return e.Do(ctx, key, fn)
}

// IsRetryable classifies errors from UpstreamError, apperr.Error, and
// standard timeout/cancellation errors.
func IsRetryable(err error) bool {
	return isRetryableError(err)
}

func isRetryableError(err error) bool {
	if err == nil {
		return false
	}
	var upstreamPtr *UpstreamError
	if errors.As(err, &upstreamPtr) && upstreamPtr != nil {
		return upstreamRetryable(*upstreamPtr)
	}
	var upstreamVal UpstreamError
	if errors.As(err, &upstreamVal) {
		return upstreamRetryable(upstreamVal)
	}
	var appErrPtr *apperr.Error
	if errors.As(err, &appErrPtr) && appErrPtr != nil {
		if appErrPtr.Retryable {
			return true
		}
		if retryAfterOf(err) > 0 {
			return true
		}
		return false
	}
	var rae retryAfterProvider
	if errors.As(err, &rae) {
		// Any error carrying RetryAfter is treated as a rate-limit response.
		return true
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	if errors.Is(err, context.Canceled) {
		return false
	}
	return false
}

func upstreamRetryable(e UpstreamError) bool {
	if e.Retryable || e.RetryAfter > 0 {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(e.Code)) {
	case "429", "rate_limited", "rate_limited_exceeded", "5xx", "500", "502", "503", "504",
		"timeout", "timed_out", "upstream_unavailable", "temporarily_unavailable":
		return true
	}
	return false
}

func retryAfterOf(err error) time.Duration {
	if err == nil {
		return 0
	}
	var rae retryAfterProvider
	if errors.As(err, &rae) {
		if d := rae.RetryAfter(); d > 0 {
			return d
		}
	}
	var upstreamPtr *UpstreamError
	if errors.As(err, &upstreamPtr) && upstreamPtr != nil && upstreamPtr.RetryAfter > 0 {
		return upstreamPtr.RetryAfter
	}
	var upstreamVal UpstreamError
	if errors.As(err, &upstreamVal) && upstreamVal.RetryAfter > 0 {
		return upstreamVal.RetryAfter
	}
	var appErrPtr *apperr.Error
	if errors.As(err, &appErrPtr) && appErrPtr != nil {
		if d := retryAfterFromContext(appErrPtr.Context); d > 0 {
			return d
		}
	}
	return 0
}

func retryAfterFromContext(ctx map[string]any) time.Duration {
	if len(ctx) == 0 {
		return 0
	}
	value, ok := ctx["retryAfter"]
	if !ok {
		value, ok = ctx["retry_after"]
	}
	if !ok || value == nil {
		return 0
	}
	switch typed := value.(type) {
	case time.Duration:
		if typed > 0 {
			return typed
		}
	case int:
		if typed > 0 {
			return time.Duration(typed) * time.Second
		}
	case int64:
		if typed > 0 {
			return time.Duration(typed) * time.Second
		}
	case float64:
		if typed > 0 {
			return time.Duration(typed * float64(time.Second))
		}
	case string:
		trimmed := strings.TrimSpace(typed)
		if trimmed == "" {
			return 0
		}
		if seconds, err := strconv.ParseFloat(trimmed, 64); err == nil && seconds > 0 {
			return time.Duration(seconds * float64(time.Second))
		}
		if at, err := http.ParseTime(trimmed); err == nil {
			if wait := time.Until(at); wait > 0 {
				return wait
			}
		}
	}
	return 0
}

func backoffFor(base time.Duration, attempt int) time.Duration {
	if base <= 0 {
		return 0
	}
	delay := base
	for i := 1; i < attempt; i++ {
		if delay > (time.Duration(1)<<62)/2 {
			return time.Duration(1) << 62
		}
		delay *= 2
	}
	return delay
}
