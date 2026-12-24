package taskengine

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riversqlite"
	"github.com/riverqueue/river/rivermigrate"
	"github.com/riverqueue/river/rivertype"

	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

// ErrTaskNotFound is returned when a task id does not exist.
var ErrTaskNotFound = errors.New("task not found")

// ErrTaskCancelled is returned to River when a task was cancelled by the user.
var ErrTaskCancelled = errors.New("task cancelled")

// ErrHandlerNotConfigured is returned when a worker runs without a domain
// handler; a task must never be reported as completed when nothing ran.
var ErrHandlerNotConfigured = errors.New("taskengine: handler is not configured")

const defaultReconcileInterval = 30 * time.Second

type permanentTaskError struct {
	err error
}

func (e *permanentTaskError) Error() string { return e.err.Error() }
func (e *permanentTaskError) Unwrap() error { return e.err }

// Permanent marks a handler failure as non-retryable so the task is failed
// immediately and its River job is cancelled instead of being retried.
func Permanent(err error) error {
	if err == nil {
		return nil
	}
	return &permanentTaskError{err: err}
}

func isPermanent(err error) bool {
	var permanent *permanentTaskError
	return errors.As(err, &permanent)
}

// HandlerFuncs lets domain services plug their execution logic into the
// engine. Nil domain handlers return ErrHandlerNotConfigured instead of
// silently succeeding; the demo worker remains a no-op.
type HandlerFuncs struct {
	Collection       func(ctx context.Context, args CollectionJobArgs) error
	CollectionIngest func(ctx context.Context, args CollectionIngestJobArgs) error
	SocialCapture    func(ctx context.Context, args SocialCaptureJobArgs) error
	TrackingRefresh  func(ctx context.Context, args TrackingRefreshJobArgs) error
	ReviewAnalysis   func(ctx context.Context, args ReviewAnalysisJobArgs) error
	Demo             func(ctx context.Context, args DemoJobArgs) error
}

// Options configures the Engine. The zero value is valid and uses River
// defaults plus a 5-attempt retry limit.
type Options struct {
	Handlers          HandlerFuncs
	RetryPolicy       river.ClientRetryPolicy
	Queues            map[string]river.QueueConfig
	MaxAttempts       int
	FetchCooldown     time.Duration
	FetchPollInterval time.Duration
	JobTimeout        time.Duration

	// CommandTransport sends persisted task commands to the browser extension.
	CommandTransport CommandTransport
	// CommandTimeout bounds how long a pending/sent command remains
	// outstanding before reconciliation expires it. Defaults to 30s.
	CommandTimeout time.Duration
	// ExecutionHeartbeatTimeout bounds how long an execution may go without a
	// heartbeat or lease before reconciliation marks it lost. Defaults to 60s.
	ExecutionHeartbeatTimeout time.Duration
	// ReconcileInterval controls the periodic command/execution reconciliation
	// loop started by Start. Defaults to 30s; non-positive values also default.
	ReconcileInterval time.Duration
	// Now overrides the clock for command/reconciliation bookkeeping.
	Now func() time.Time
}

// Engine owns the River client and the business task tables in the same
// SQLite database.
type Engine struct {
	db          *sql.DB
	river       *river.Client[*sql.Tx]
	sink        events.Sink
	retryPolicy river.ClientRetryPolicy
	attempts    int

	handlersMu sync.RWMutex
	handlers   HandlerFuncs

	lifecycleMu sync.Mutex
	started     bool

	cmdMu            sync.RWMutex
	commandTransport CommandTransport
	commandTimeout   time.Duration
	heartbeatTimeout time.Duration
	now              func() time.Time

	reconcileInterval time.Duration
	reconcileCancel   context.CancelFunc
	reconcileDone     chan struct{}
}

// New creates a task engine, applies River migrations, and registers workers.
func New(ctx context.Context, db *sql.DB, sink events.Sink) (*Engine, error) {
	return NewWithOptions(ctx, db, sink, Options{})
}

// NewWithOptions is New with additional configuration for workers and tests.
func NewWithOptions(ctx context.Context, db *sql.DB, sink events.Sink, opts Options) (*Engine, error) {
	if db == nil {
		return nil, errors.New("taskengine: nil database")
	}
	if sink == nil {
		sink = events.NopSink{}
	}

	// Apply River's bundled SQLite migrations before creating the client.
	migrator, err := rivermigrate.New(riversqlite.New(db), nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: create river migrator: %w", err)
	}
	if _, err := migrator.Migrate(ctx, rivermigrate.DirectionUp, nil); err != nil {
		return nil, fmt.Errorf("taskengine: migrate river schema: %w", err)
	}

	retryPolicy := opts.RetryPolicy
	if retryPolicy == nil {
		retryPolicy = &river.DefaultClientRetryPolicy{}
	}
	maxAttempts := opts.MaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = 5
	}
	queues := opts.Queues
	if len(queues) == 0 {
		queues = map[string]river.QueueConfig{
			river.QueueDefault:  {MaxWorkers: 4},
			ReviewAnalysisQueue: {MaxWorkers: 1},
		}
	}

	e := &Engine{
		db:                db,
		sink:              sink,
		retryPolicy:       retryPolicy,
		attempts:          maxAttempts,
		handlers:          opts.Handlers,
		commandTransport:  opts.CommandTransport,
		commandTimeout:    opts.CommandTimeout,
		heartbeatTimeout:  opts.ExecutionHeartbeatTimeout,
		now:               opts.Now,
		reconcileInterval: opts.ReconcileInterval,
	}

	workers := river.NewWorkers()
	registerWorkers(e, workers)

	cfg := &river.Config{
		Queues:            queues,
		Workers:           workers,
		RetryPolicy:       retryPolicy,
		MaxAttempts:       maxAttempts,
		FetchCooldown:     opts.FetchCooldown,
		FetchPollInterval: opts.FetchPollInterval,
		JobTimeout:        opts.JobTimeout,
	}
	client, err := river.NewClient(riversqlite.New(db), cfg)
	if err != nil {
		return nil, fmt.Errorf("taskengine: create river client: %w", err)
	}
	e.river = client
	return e, nil
}

// DB returns the underlying SQLite pool.
func (e *Engine) DB() *sql.DB { return e.db }

// SetCommandTransport attaches (or replaces) the transport used to deliver
// persisted task cancel/pause/resume commands to the browser extension.
func (e *Engine) SetCommandTransport(transport CommandTransport) {
	e.cmdMu.Lock()
	e.commandTransport = transport
	e.cmdMu.Unlock()
}

func (e *Engine) commandTransportSnapshot() CommandTransport {
	e.cmdMu.RLock()
	defer e.cmdMu.RUnlock()
	return e.commandTransport
}

func (e *Engine) nowTime() time.Time {
	if e != nil && e.now != nil {
		return e.now().UTC()
	}
	return time.Now().UTC()
}

func (e *Engine) nowStamp() string {
	return e.nowTime().Format(isoLayout)
}

func (e *Engine) commandTimeoutOrDefault() time.Duration {
	if e != nil && e.commandTimeout > 0 {
		return e.commandTimeout
	}
	return defaultCommandTimeout
}

func (e *Engine) heartbeatTimeoutOrDefault() time.Duration {
	if e != nil && e.heartbeatTimeout > 0 {
		return e.heartbeatTimeout
	}
	return defaultExecutionHeartbeatTimeout
}

// Start starts River's workers and the periodic reconciliation loop.
func (e *Engine) Start(ctx context.Context) error {
	e.lifecycleMu.Lock()
	defer e.lifecycleMu.Unlock()
	if e.started {
		return nil
	}
	if err := e.river.Start(ctx); err != nil {
		return fmt.Errorf("taskengine: start river: %w", err)
	}
	e.started = true
	e.startReconcilerLocked()
	return nil
}

// startReconcilerLocked launches the periodic reconcile loop. Caller holds
// lifecycleMu.
func (e *Engine) startReconcilerLocked() {
	interval := e.reconcileInterval
	if interval <= 0 {
		interval = defaultReconcileInterval
	}
	loopCtx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	e.reconcileCancel = cancel
	e.reconcileDone = done
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				timeout := interval
				if timeout < 5*time.Second {
					timeout = 5 * time.Second
				}
				reconcileCtx, reconcileCancel := context.WithTimeout(loopCtx, timeout)
				_ = e.Reconcile(reconcileCtx, e.nowTime())
				reconcileCancel()
			}
		}
	}()
}

// Stop gracefully stops River workers and the reconciliation loop.
func (e *Engine) Stop(ctx context.Context) error {
	e.lifecycleMu.Lock()
	defer e.lifecycleMu.Unlock()
	if !e.started {
		return nil
	}
	cancel := e.reconcileCancel
	done := e.reconcileDone
	e.reconcileCancel = nil
	e.reconcileDone = nil
	if cancel != nil {
		cancel()
	}
	err := e.river.Stop(ctx)
	e.started = false
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			if err == nil {
				err = ctx.Err()
			}
		}
	}
	if err != nil {
		return fmt.Errorf("taskengine: stop river: %w", err)
	}
	return nil
}

// SetHandlers plugs in domain handlers. Nil fields leave existing handlers
// untouched. It is safe to call before or after Start.
func (e *Engine) SetHandlers(h HandlerFuncs) {
	e.handlersMu.Lock()
	defer e.handlersMu.Unlock()
	if h.Collection != nil {
		e.handlers.Collection = h.Collection
	}
	if h.CollectionIngest != nil {
		e.handlers.CollectionIngest = h.CollectionIngest
	}
	if h.SocialCapture != nil {
		e.handlers.SocialCapture = h.SocialCapture
	}
	if h.TrackingRefresh != nil {
		e.handlers.TrackingRefresh = h.TrackingRefresh
	}
	if h.ReviewAnalysis != nil {
		e.handlers.ReviewAnalysis = h.ReviewAnalysis
	}
	if h.Demo != nil {
		e.handlers.Demo = h.Demo
	}
}

func (e *Engine) snapshotHandlers() HandlerFuncs {
	e.handlersMu.RLock()
	defer e.handlersMu.RUnlock()
	return e.handlers
}

// Insert enqueues a job outside any transaction.
func (e *Engine) Insert(ctx context.Context, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error) {
	return e.river.Insert(ctx, args, opts)
}

// InsertTx enqueues a job using the caller's transaction.
func (e *Engine) InsertTx(ctx context.Context, tx *sql.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error) {
	return e.river.InsertTx(ctx, tx, args, opts)
}

// JobGet returns the River job row for an id.
func (e *Engine) JobGet(ctx context.Context, id int64) (*rivertype.JobRow, error) {
	return e.river.JobGet(ctx, id)
}
