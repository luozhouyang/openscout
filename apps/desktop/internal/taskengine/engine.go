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
	Collection      func(ctx context.Context, args CollectionJobArgs) error
	SocialCapture   func(ctx context.Context, args SocialCaptureJobArgs) error
	TrackingRefresh func(ctx context.Context, args TrackingRefreshJobArgs) error
	ReviewAnalysis  func(ctx context.Context, args ReviewAnalysisJobArgs) error
	Demo            func(ctx context.Context, args DemoJobArgs) error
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
		db:          db,
		sink:        sink,
		retryPolicy: retryPolicy,
		attempts:    maxAttempts,
		handlers:    opts.Handlers,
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

// Start starts River's workers and maintenance services.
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
	return nil
}

// Stop gracefully stops River workers.
func (e *Engine) Stop(ctx context.Context) error {
	e.lifecycleMu.Lock()
	defer e.lifecycleMu.Unlock()
	if !e.started {
		return nil
	}
	err := e.river.Stop(ctx)
	e.started = false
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
