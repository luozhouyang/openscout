package taskengine

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/robfig/cron/v3"
)

const (
	cadenceManual = "manual"
	cadenceDaily  = "daily"
	cadenceWeekly = "weekly"

	trackingStatusRunning              = "running"
	trackingStatusWaitingForBrowser    = "waiting_for_browser"
	trackingErrorExtensionDisconnected = "tracking_extension_disconnected"

	// disconnectedRetryDelay mirrors the desktop TrackingService: when the
	// browser extension is not paired, retry the due check in 15 minutes
	// instead of fabricating a refresh result.
	disconnectedRetryDelay = 15 * time.Minute
)

// DueTask describes a tracked product whose automatic refresh is due.
// NextRunAt is the exact ISO timestamp from product_tracking_settings used
// for optimistic (compare-and-set) claiming.
type DueTask struct {
	ProductID  string
	ListingID  string
	Cadence    string
	NextRunAt  string
	TaskID     string // previous last_refresh_task_id, may be empty
	LastStatus string
	LastError  string
}

// DueUpdate is the state written when a due task is claimed.
type DueUpdate struct {
	NextRunAt string
	Status    string
	Error     string
	TaskID    string
	UpdatedAt string
}

// DueTaskProvider is the minimal persistence contract needed by Scheduler.
// ListDue returns due tracking rows; ClaimDue atomically advances next_run_at
// only when the row still has the expected NextRunAt (and is not already
// running). ClaimDue reports false when another ticker already claimed it.
type DueTaskProvider interface {
	ListDue(ctx context.Context, now time.Time) ([]DueTask, error)
	ClaimDue(ctx context.Context, task DueTask, update DueUpdate) (bool, error)
}

// dueClaimReleaser is an optional capability allowing Scheduler to roll back
// a claim if enqueuing the River job fails, so the cycle is retried later.
type dueClaimReleaser interface {
	ReleaseDue(ctx context.Context, task DueTask, claimedNextRunAt, updatedAt string) error
}

// SchedulerOptions configures Scheduler. Zero values use production defaults:
// SQL-backed provider, always-connected, wall clock.
type SchedulerOptions struct {
	Provider DueTaskProvider
	// Connected reports whether the browser extension is paired. Nil means
	// connected (the caller opted in without a transport probe). When it
	// returns false due rows are marked waiting_for_browser and no task is
	// enqueued.
	Connected func() bool
	Clock     func() time.Time
	OnError   func(error)
}

// Scheduler checks due tracking refreshes once a minute and on startup.
// Manual cadence rows are never selected; daily and weekly rows are enqueued
// as tracking_refresh tasks and their next_refresh_at is advanced atomically
// before enqueue to keep ticks idempotent.
type Scheduler struct {
	cron      *cron.Cron
	engine    *Engine
	provider  DueTaskProvider
	connected func() bool
	clock     func() time.Time
	onError   func(error)
	extraTick func(context.Context) error

	tickMu      sync.Mutex
	lifecycleMu sync.Mutex
	started     bool
}

// NewScheduler builds a Scheduler backed by the engine's SQLite database.
func NewScheduler(e *Engine) *Scheduler {
	return NewSchedulerWithOptions(e, SchedulerOptions{})
}

// NewSchedulerWithOptions builds a Scheduler with injected dependencies.
func NewSchedulerWithOptions(e *Engine, opts SchedulerOptions) *Scheduler {
	provider := opts.Provider
	if provider == nil && e != nil && e.db != nil {
		provider = NewSQLDueTaskProvider(e.db)
	}
	connected := opts.Connected
	if connected == nil {
		connected = func() bool { return true }
	}
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	c := cron.New(cron.WithParser(cron.NewParser(
		cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow,
	)))
	return &Scheduler{
		cron:      c,
		engine:    e,
		provider:  provider,
		connected: connected,
		clock:     clock,
		onError:   opts.OnError,
	}
}

// SetExtraTick registers an additional idempotent job run with each tick.
// The market-watch service uses it to detect persisted changes on cadence.
func (s *Scheduler) SetExtraTick(fn func(context.Context) error) {
	if s == nil {
		return
	}
	s.tickMu.Lock()
	s.extraTick = fn
	s.tickMu.Unlock()
}

// Start performs an immediate due check (catching up the startup window),
// registers the once-per-minute cron job, and starts the cron runner. It is
// idempotent; calling Start twice does not register a duplicate job.
func (s *Scheduler) Start() {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	if s.started {
		return
	}
	// Startup catch-up: Tick is serialized and claims rows atomically, so this
	// can never duplicate a job with the cron tick.
	if err := s.Tick(context.Background()); err != nil {
		s.reportError(err)
	}
	_, _ = s.cron.AddFunc("* * * * *", func() {
		if err := s.Tick(context.Background()); err != nil {
			s.reportError(err)
		}
	})
	s.cron.Start()
	s.started = true
}

// Stop stops the cron runner and waits for any in-flight tick to finish, or
// for ctx to be cancelled. It is safe to call before Start or twice.
func (s *Scheduler) Stop(ctx context.Context) error {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	if !s.started {
		return nil
	}
	done := s.cron.Stop().Done()
	s.started = false
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Scheduler) reportError(err error) {
	if err != nil && s.onError != nil {
		s.onError(err)
	}
}

// NextCadenceAt computes the next automatic run after from for daily/weekly
// cadences in UTC. Manual and unknown cadences return false.
func NextCadenceAt(cadence string, from time.Time) (time.Time, bool) {
	var d time.Duration
	switch cadence {
	case cadenceDaily:
		d = 24 * time.Hour
	case cadenceWeekly:
		d = 7 * 24 * time.Hour
	default:
		return time.Time{}, false
	}
	return from.UTC().Add(d), true
}

// Tick processes all due tracking settings once. For each row it atomically
// claims/advances next_refresh_at, then enqueues one tracking_refresh task via
// Engine.CreateTask. Repeated or concurrent calls therefore enqueue at most
// once per due window. Disconnected extensions mark the row
// waiting_for_browser and retry later without enqueueing a task.
func (s *Scheduler) Tick(ctx context.Context) error {
	s.tickMu.Lock()
	defer s.tickMu.Unlock()

	if s.provider == nil {
		return errors.New("taskengine: scheduler has no due task provider")
	}
	if s.engine == nil {
		return errors.New("taskengine: scheduler has no engine")
	}
	now := s.clock().UTC()
	due, err := s.provider.ListDue(ctx, now)
	if err != nil {
		return fmt.Errorf("taskengine: list due tracking tasks: %w", err)
	}

	connected := true
	if s.connected != nil {
		connected = s.connected()
	}
	nowISOStr := now.Format(isoLayout)
	var errs []error
	for _, task := range due {
		if ctxErr := ctx.Err(); ctxErr != nil {
			errs = append(errs, ctxErr)
			break
		}
		if task.ProductID == "" {
			continue
		}
		if task.Cadence == cadenceManual {
			continue
		}
		if !connected {
			nextAt := now.Add(disconnectedRetryDelay).UTC().Format(isoLayout)
			update := DueUpdate{
				NextRunAt: nextAt,
				Status:    trackingStatusWaitingForBrowser,
				Error:     trackingErrorExtensionDisconnected,
				UpdatedAt: nowISOStr,
			}
			if _, err := s.provider.ClaimDue(ctx, task, update); err != nil {
				errs = append(errs, fmt.Errorf("taskengine: defer due tracking task %s: %w", task.ProductID, err))
			}
			continue
		}
		nextTime, ok := NextCadenceAt(task.Cadence, now)
		if !ok {
			// Unknown cadence: do not enqueue or advance; leave for inspection.
			continue
		}
		nextAt := nextTime.Format(isoLayout)
		taskID := newID()
		update := DueUpdate{
			NextRunAt: nextAt,
			Status:    trackingStatusRunning,
			TaskID:    taskID,
			UpdatedAt: nowISOStr,
		}
		claimed, err := s.provider.ClaimDue(ctx, task, update)
		if err != nil {
			errs = append(errs, fmt.Errorf("taskengine: claim due tracking task %s: %w", task.ProductID, err))
			continue
		}
		if !claimed {
			// Another ticker claimed/advanced this row first.
			continue
		}
		_, err = s.engine.CreateTask(ctx, CreateTaskInput{
			ID:   taskID,
			Kind: KindTrackingRefresh,
			Name: "Tracking refresh: " + task.ProductID,
			Payload: map[string]any{
				"productId": task.ProductID,
				"listingId": task.ListingID,
				"cadence":   task.Cadence,
			},
			JobArgs: TrackingRefreshJobArgs{
				TaskID:    taskID,
				ProductID: task.ProductID,
				ListingID: task.ListingID,
			},
		})
		if err != nil {
			errs = append(errs, fmt.Errorf("taskengine: enqueue tracking refresh for %s: %w", task.ProductID, err))
			if releaser, ok := s.provider.(dueClaimReleaser); ok {
				if releaseErr := releaser.ReleaseDue(ctx, task, nextAt, nowISOStr); releaseErr != nil {
					errs = append(errs, fmt.Errorf("taskengine: release tracking claim for %s: %w", task.ProductID, releaseErr))
				}
			}
		}
	}
	if s.extraTick != nil {
		if err := s.extraTick(ctx); err != nil {
			errs = append(errs, fmt.Errorf("taskengine: extra tick: %w", err))
		}
	}
	return errors.Join(errs...)
}

// SQLDueTaskProvider reads and claims due rows from product_tracking_settings.
type SQLDueTaskProvider struct {
	db *sql.DB
}

// NewSQLDueTaskProvider returns a provider over the desktop SQLite database.
func NewSQLDueTaskProvider(db *sql.DB) *SQLDueTaskProvider {
	return &SQLDueTaskProvider{db: db}
}

// ListDue returns automatic (non-manual) rows whose next_refresh_at is due and
// that are not already running, ordered deterministically.
func (p *SQLDueTaskProvider) ListDue(ctx context.Context, now time.Time) ([]DueTask, error) {
	if p == nil || p.db == nil {
		return nil, errors.New("taskengine: nil database")
	}
	nowStr := now.UTC().Format(isoLayout)
	rows, err := p.db.QueryContext(ctx, `
		SELECT product_id,
		       COALESCE(primary_listing_id, ''),
		       cadence,
		       next_refresh_at,
		       COALESCE(last_refresh_task_id, ''),
		       COALESCE(last_refresh_status, ''),
		       COALESCE(last_refresh_error, '')
		FROM product_tracking_settings
		WHERE cadence != 'manual'
		  AND next_refresh_at IS NOT NULL
		  AND next_refresh_at != ''
		  AND next_refresh_at <= ?
		  AND (last_refresh_status IS NULL OR last_refresh_status != 'running')
		ORDER BY next_refresh_at ASC, product_id ASC`, nowStr)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DueTask
	for rows.Next() {
		var t DueTask
		if err := rows.Scan(&t.ProductID, &t.ListingID, &t.Cadence, &t.NextRunAt, &t.TaskID, &t.LastStatus, &t.LastError); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ClaimDue atomically advances next_refresh_at and status only if the row is
// still due at the expected timestamp and is not already running.
func (p *SQLDueTaskProvider) ClaimDue(ctx context.Context, task DueTask, update DueUpdate) (bool, error) {
	if p == nil || p.db == nil {
		return false, errors.New("taskengine: nil database")
	}
	var errVal any
	if update.Error != "" {
		errVal = update.Error
	}
	var taskVal any
	if update.TaskID != "" {
		taskVal = update.TaskID
	}
	res, err := p.db.ExecContext(ctx, `
		UPDATE product_tracking_settings
		SET next_refresh_at = ?,
		    last_refresh_status = ?,
		    last_refresh_error = ?,
		    last_refresh_task_id = COALESCE(?, last_refresh_task_id),
		    updated_at = ?
		WHERE product_id = ?
		  AND cadence != 'manual'
		  AND next_refresh_at = ?
		  AND (last_refresh_status IS NULL OR last_refresh_status != 'running')`,
		update.NextRunAt, update.Status, errVal, taskVal, update.UpdatedAt,
		task.ProductID, task.NextRunAt)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// ReleaseDue restores a due row after a failed enqueue, guarded by the claimed
// next_refresh_at so it never clobbers a newer state.
func (p *SQLDueTaskProvider) ReleaseDue(ctx context.Context, task DueTask, claimedNextRunAt, updatedAt string) error {
	if p == nil || p.db == nil {
		return errors.New("taskengine: nil database")
	}
	var lastStatus, lastError, lastTask any
	if task.LastStatus != "" {
		lastStatus = task.LastStatus
	}
	if task.LastError != "" {
		lastError = task.LastError
	}
	if task.TaskID != "" {
		lastTask = task.TaskID
	}
	_, err := p.db.ExecContext(ctx, `
		UPDATE product_tracking_settings
		SET next_refresh_at = ?,
		    last_refresh_status = ?,
		    last_refresh_error = ?,
		    last_refresh_task_id = ?,
		    updated_at = ?
		WHERE product_id = ?
		  AND next_refresh_at = ?`,
		task.NextRunAt, lastStatus, lastError, lastTask, updatedAt,
		task.ProductID, claimedNextRunAt)
	return err
}
