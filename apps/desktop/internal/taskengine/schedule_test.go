package taskengine

import (
	"context"
	"database/sql"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/riverqueue/river/rivertype"
)

type fakeDueProvider struct {
	mu        sync.Mutex
	rows      map[string]DueTask
	listCalls int
	claims    int
	releases  int
}

func newFakeDueProvider(rows ...DueTask) *fakeDueProvider {
	p := &fakeDueProvider{rows: make(map[string]DueTask)}
	for _, r := range rows {
		p.rows[r.ProductID] = r
	}
	return p
}

func (p *fakeDueProvider) ListDue(_ context.Context, now time.Time) ([]DueTask, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.listCalls++
	nowStr := now.UTC().Format(isoLayout)
	var out []DueTask
	for _, r := range p.rows {
		if r.Cadence == cadenceManual {
			continue
		}
		if r.NextRunAt == "" || r.NextRunAt > nowStr {
			continue
		}
		if r.LastStatus == trackingStatusRunning {
			continue
		}
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].NextRunAt != out[j].NextRunAt {
			return out[i].NextRunAt < out[j].NextRunAt
		}
		return out[i].ProductID < out[j].ProductID
	})
	return out, nil
}

func (p *fakeDueProvider) ClaimDue(_ context.Context, task DueTask, update DueUpdate) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	cur, ok := p.rows[task.ProductID]
	if !ok {
		return false, nil
	}
	if cur.Cadence == cadenceManual || cur.LastStatus == trackingStatusRunning {
		return false, nil
	}
	if cur.NextRunAt != task.NextRunAt {
		return false, nil
	}
	cur.NextRunAt = update.NextRunAt
	cur.LastStatus = update.Status
	cur.LastError = update.Error
	if update.TaskID != "" {
		cur.TaskID = update.TaskID
	}
	p.rows[task.ProductID] = cur
	p.claims++
	return true, nil
}

func (p *fakeDueProvider) ReleaseDue(_ context.Context, task DueTask, claimedNextRunAt, _ string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	cur, ok := p.rows[task.ProductID]
	if !ok || cur.NextRunAt != claimedNextRunAt {
		return nil
	}
	cur.NextRunAt = task.NextRunAt
	cur.LastStatus = task.LastStatus
	cur.LastError = task.LastError
	cur.TaskID = task.TaskID
	p.rows[task.ProductID] = cur
	p.releases++
	return nil
}

func (p *fakeDueProvider) get(productID string) DueTask {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.rows[productID]
}

func newSchedulerTestEngine(t *testing.T) (*Engine, *sql.DB) {
	t.Helper()
	db := setupDB(t)
	ctx := context.Background()
	eng, err := New(ctx, db, &captureSink{})
	if err != nil {
		t.Fatalf("New engine: %v", err)
	}
	return eng, db
}

func countTaskRows(t *testing.T, db *sql.DB) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM tasks WHERE type = ?`, KindTrackingRefresh).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestScheduleDueOnce(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	dueAt := now.Add(-time.Minute).Format(isoLayout)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-1",
		ListingID: "listing-1",
		Cadence:   cadenceDaily,
		NextRunAt: dueAt,
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})

	ctx := context.Background()
	if err := sched.Tick(ctx); err != nil {
		t.Fatalf("first Tick: %v", err)
	}
	if err := sched.Tick(ctx); err != nil {
		t.Fatalf("second Tick: %v", err)
	}

	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("tracking_refresh task count = %d, want 1", n)
	}
	row := provider.get("prod-1")
	wantNext := now.Add(24 * time.Hour).Format(isoLayout)
	if row.NextRunAt != wantNext {
		t.Fatalf("next run = %q, want %q", row.NextRunAt, wantNext)
	}
	if row.LastStatus != trackingStatusRunning {
		t.Fatalf("last status = %q, want running", row.LastStatus)
	}
	if provider.claims != 1 {
		t.Fatalf("claims = %d, want 1", provider.claims)
	}

	// The spawned task and River job must carry the same generated task id.
	var taskID, payload string
	if err := db.QueryRow(`SELECT id, payload_json FROM tasks WHERE type = ?`, KindTrackingRefresh).Scan(&taskID, &payload); err != nil {
		t.Fatal(err)
	}
	if taskID == "" || row.TaskID != taskID {
		t.Fatalf("task id mismatch: tasks=%q settings=%q", taskID, row.TaskID)
	}
	var riverJobID int64
	if err := db.QueryRow(`SELECT river_job_id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).Scan(&riverJobID); err != nil {
		t.Fatal(err)
	}
	job, err := eng.JobGet(ctx, riverJobID)
	if err != nil {
		t.Fatalf("JobGet: %v", err)
	}
	if job.Kind != KindTrackingRefresh || job.State != rivertype.JobStateAvailable {
		t.Fatalf("river job kind=%q state=%q", job.Kind, job.State)
	}
	// Run the engine and verify the worker receives matching args end-to-end.
	argsCh := make(chan TrackingRefreshJobArgs, 1)
	eng.SetHandlers(HandlerFuncs{
		TrackingRefresh: func(ctx context.Context, args TrackingRefreshJobArgs) error {
			if _, err := eng.GetTask(ctx, args.TaskID); err != nil {
				return err
			}
			argsCh <- args
			return nil
		},
	})
	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Start engine: %v", err)
	}
	defer stopEngine(t, eng)
	select {
	case args := <-argsCh:
		if args.TaskID != taskID || args.ProductID != "prod-1" || args.ListingID != "listing-1" {
			t.Fatalf("unexpected job args: %+v (task id %q)", args, taskID)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for tracking refresh job")
	}
}

func TestScheduleNoDueNoop(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-future",
		ListingID: "l1",
		Cadence:   cadenceDaily,
		NextRunAt: now.Add(time.Hour).Format(isoLayout),
	}, DueTask{
		ProductID: "prod-manual",
		ListingID: "l2",
		Cadence:   cadenceManual,
		NextRunAt: now.Add(-time.Hour).Format(isoLayout),
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatalf("Tick: %v", err)
	}
	if n := countTaskRows(t, db); n != 0 {
		t.Fatalf("tracking_refresh task count = %d, want 0", n)
	}
	if provider.claims != 0 {
		t.Fatalf("claims = %d, want 0", provider.claims)
	}
}

func TestScheduleDisconnectedDoesNotEnqueue(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-1",
		ListingID: "listing-1",
		Cadence:   cadenceDaily,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider:  provider,
		Connected: func() bool { return false },
		Clock:     func() time.Time { return now },
	})
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatalf("Tick: %v", err)
	}
	if n := countTaskRows(t, db); n != 0 {
		t.Fatalf("disconnected tick enqueued %d tasks, want 0", n)
	}
	row := provider.get("prod-1")
	if row.LastStatus != trackingStatusWaitingForBrowser {
		t.Fatalf("status = %q, want %q", row.LastStatus, trackingStatusWaitingForBrowser)
	}
	if row.LastError != trackingErrorExtensionDisconnected {
		t.Fatalf("error = %q, want %q", row.LastError, trackingErrorExtensionDisconnected)
	}
	wantNext := now.Add(15 * time.Minute).Format(isoLayout)
	if row.NextRunAt != wantNext {
		t.Fatalf("next run = %q, want %q", row.NextRunAt, wantNext)
	}
	// Immediate second tick must not enqueue or claim again.
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatalf("second Tick: %v", err)
	}
	if provider.claims != 1 {
		t.Fatalf("claims = %d, want 1", provider.claims)
	}
	// Once reconnected after the 15 minute retry window, refresh enqueues.
	now = now.Add(15 * time.Minute)
	sched.connected = func() bool { return true }
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatalf("third Tick: %v", err)
	}
	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("reconnected tick task count = %d, want 1", n)
	}
}

func TestScheduleWeeklyAndManual(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-weekly",
		ListingID: "listing-1",
		Cadence:   cadenceWeekly,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	}, DueTask{
		ProductID: "prod-manual",
		ListingID: "listing-2",
		Cadence:   cadenceManual,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatalf("Tick: %v", err)
	}
	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("tracking_refresh task count = %d, want 1", n)
	}
	weekly := provider.get("prod-weekly")
	wantWeekly := now.Add(7 * 24 * time.Hour).Format(isoLayout)
	if weekly.NextRunAt != wantWeekly {
		t.Fatalf("weekly next run = %q, want %q", weekly.NextRunAt, wantWeekly)
	}
	manual := provider.get("prod-manual")
	if manual.NextRunAt != now.Add(-time.Minute).Format(isoLayout) {
		t.Fatalf("manual row was modified: %+v", manual)
	}
}

func TestScheduleConcurrentTicksEnqueueOnce(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-1",
		ListingID: "listing-1",
		Cadence:   cadenceDaily,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	var wg sync.WaitGroup
	errCh := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := sched.Tick(context.Background()); err != nil {
				errCh <- err
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("Tick error: %v", err)
	}
	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("concurrent ticks task count = %d, want 1", n)
	}
	if provider.claims != 1 {
		t.Fatalf("claims = %d, want 1", provider.claims)
	}
}

func TestScheduleStartStopLifecycle(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	provider := newFakeDueProvider(DueTask{
		ProductID: "prod-1",
		ListingID: "listing-1",
		Cadence:   cadenceDaily,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	})
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	// Stop before Start is a no-op.
	if err := sched.Stop(context.Background()); err != nil {
		t.Fatalf("Stop before Start: %v", err)
	}
	sched.Start()
	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("startup Tick task count = %d, want 1", n)
	}
	// Start is idempotent and must not register a second cron job or re-tick.
	sched.Start()
	if n := countTaskRows(t, db); n != 1 {
		t.Fatalf("after second Start task count = %d, want 1", n)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := sched.Stop(ctx); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if err := sched.Stop(ctx); err != nil {
		t.Fatalf("second Stop: %v", err)
	}
}

func TestScheduleReleaseOnEnqueueFailure(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	dueAt := now.Add(-time.Minute).Format(isoLayout)
	provider := newFakeDueProvider(DueTask{
		ProductID:  "prod-1",
		ListingID:  "listing-1",
		Cadence:    cadenceDaily,
		NextRunAt:  dueAt,
		LastStatus: "completed",
	})
	// Force CreateTask to fail by closing the DB after engine construction.
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	if err := sched.Tick(context.Background()); err == nil {
		t.Fatal("expected Tick error when CreateTask fails")
	}
	if provider.releases != 1 {
		t.Fatalf("releases = %d, want 1", provider.releases)
	}
	row := provider.get("prod-1")
	if row.NextRunAt != dueAt || row.LastStatus != "completed" || row.TaskID != "" {
		t.Fatalf("claim not restored: %+v", row)
	}
}

func createTrackingSettingsTable(t *testing.T, db *sql.DB) {
	t.Helper()
	if _, err := db.Exec(`CREATE TABLE product_tracking_settings (
		product_id TEXT PRIMARY KEY NOT NULL,
		cadence TEXT DEFAULT 'manual' NOT NULL,
		primary_listing_id TEXT,
		started_at TEXT,
		last_refresh_at TEXT,
		next_refresh_at TEXT,
		last_refresh_status TEXT,
		last_refresh_error TEXT,
		last_refresh_task_id TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatalf("create product_tracking_settings: %v", err)
	}
	if _, err := db.Exec(`CREATE INDEX idx_product_tracking_next_refresh ON product_tracking_settings (next_refresh_at)`); err != nil {
		t.Fatalf("create index: %v", err)
	}
}

func insertTrackingSetting(t *testing.T, db *sql.DB, productID, cadence, listingID, nextRun, status string) {
	t.Helper()
	var listing, next, statusVal any
	if listingID != "" {
		listing = listingID
	}
	if nextRun != "" {
		next = nextRun
	}
	if status != "" {
		statusVal = status
	}
	now := "2026-12-01T00:00:00.000Z"
	if _, err := db.Exec(`INSERT INTO product_tracking_settings(
		product_id, cadence, primary_listing_id, next_refresh_at, last_refresh_status, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?)`, productID, cadence, listing, next, statusVal, now, now); err != nil {
		t.Fatalf("insert tracking setting %s: %v", productID, err)
	}
}

func TestSQLDueTaskProviderListClaimRelease(t *testing.T) {
	eng, db := newSchedulerTestEngine(t)
	createTrackingSettingsTable(t, db)
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	insertTrackingSetting(t, db, "prod-due", cadenceDaily, "listing-1", now.Add(-time.Minute).Format(isoLayout), "completed")
	insertTrackingSetting(t, db, "prod-manual", cadenceManual, "listing-2", now.Add(-time.Hour).Format(isoLayout), "")
	insertTrackingSetting(t, db, "prod-future", cadenceDaily, "listing-3", now.Add(time.Hour).Format(isoLayout), "")
	insertTrackingSetting(t, db, "prod-running", cadenceDaily, "listing-4", now.Add(-time.Hour).Format(isoLayout), trackingStatusRunning)
	insertTrackingSetting(t, db, "prod-null-next", cadenceDaily, "listing-5", "", "")

	provider := NewSQLDueTaskProvider(db)
	due, err := provider.ListDue(context.Background(), now)
	if err != nil {
		t.Fatalf("ListDue: %v", err)
	}
	if len(due) != 1 || due[0].ProductID != "prod-due" || due[0].ListingID != "listing-1" || due[0].Cadence != cadenceDaily {
		t.Fatalf("unexpected due rows: %+v", due)
	}

	advanced := now.Add(24 * time.Hour).Format(isoLayout)
	update := DueUpdate{
		NextRunAt: advanced,
		Status:    trackingStatusRunning,
		TaskID:    "task-1",
		UpdatedAt: now.Format(isoLayout),
	}
	claimed, err := provider.ClaimDue(context.Background(), due[0], update)
	if err != nil || !claimed {
		t.Fatalf("first claim = %v, err %v; want true", claimed, err)
	}
	claimed, err = provider.ClaimDue(context.Background(), due[0], update)
	if err != nil || claimed {
		t.Fatalf("second claim = %v, err %v; want false", claimed, err)
	}
	due, err = provider.ListDue(context.Background(), now)
	if err != nil || len(due) != 0 {
		t.Fatalf("due after claim = %+v, err %v; want none", due, err)
	}

	// Release restores the previous due state for retry.
	if err := provider.ReleaseDue(context.Background(), dueTaskFromRow(t, db, "prod-due", now), advanced, now.Format(isoLayout)); err != nil {
		t.Fatalf("ReleaseDue: %v", err)
	}
	// Simpler direct check after restoring row fields through provider.
	var nextRun string
	var status, errVal, taskID sql.NullString
	if err := db.QueryRow(`SELECT next_refresh_at, last_refresh_status, last_refresh_error, last_refresh_task_id
		FROM product_tracking_settings WHERE product_id = 'prod-due'`).Scan(&nextRun, &status, &errVal, &taskID); err != nil {
		t.Fatal(err)
	}
	if nextRun != now.Add(-time.Minute).Format(isoLayout) {
		t.Fatalf("next_run_at after release = %q", nextRun)
	}
	if status.Valid || errVal.Valid || taskID.Valid {
		t.Fatalf("expected restored nulls, got status=%v err=%v task=%v", status, errVal, taskID)
	}
	_ = eng
}

func dueTaskFromRow(t *testing.T, db *sql.DB, productID string, now time.Time) DueTask {
	t.Helper()
	// Claimed row currently has advanced state; construct the original DueTask
	// snapshot (empty last fields, original due timestamp).
	return DueTask{
		ProductID: productID,
		ListingID: "listing-1",
		Cadence:   cadenceDaily,
		NextRunAt: now.Add(-time.Minute).Format(isoLayout),
	}
}

func TestScheduleRunsExtraTickWithoutDueRows(t *testing.T) {
	eng, _ := newSchedulerTestEngine(t)
	provider := newFakeDueProvider()
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	sched := NewSchedulerWithOptions(eng, SchedulerOptions{
		Provider: provider,
		Clock:    func() time.Time { return now },
	})
	calls := 0
	sched.SetExtraTick(func(context.Context) error {
		calls++
		return nil
	})
	if err := sched.Tick(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || provider.listCalls != 1 {
		t.Fatalf("extra tick calls = %d, listCalls = %d", calls, provider.listCalls)
	}
}
