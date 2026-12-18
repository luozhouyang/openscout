package taskengine

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

type captureEvent struct {
	name    string
	payload any
}

type captureSink struct {
	mu     sync.Mutex
	events []captureEvent
}

func (c *captureSink) Emit(name string, payload any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.events = append(c.events, captureEvent{name: name, payload: payload})
}

func (c *captureSink) snapshot() []captureEvent {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]captureEvent, len(c.events))
	copy(out, c.events)
	return out
}

func (c *captureSink) find(name string) []any {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []any
	for _, ev := range c.events {
		if ev.name == name {
			out = append(out, ev.payload)
		}
	}
	return out
}

func setupDB(t *testing.T) *sql.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "taskengine.db")
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })

	schema := []string{
		`CREATE TABLE task_jobs (
			id TEXT PRIMARY KEY NOT NULL,
			kind TEXT NOT NULL,
			name TEXT NOT NULL,
			status TEXT NOT NULL,
			payload_json TEXT DEFAULT '{}' NOT NULL,
			progress REAL DEFAULT 0 NOT NULL,
			started_at TEXT,
			completed_at TEXT,
			last_failure_json TEXT,
			last_stage TEXT,
			last_progress_message TEXT,
			last_activity_at TEXT,
			next_attempt_at TEXT,
			attempt_count INTEGER DEFAULT 0 NOT NULL,
			lease_owner TEXT,
			lease_expires_at TEXT,
			heartbeat_at TEXT,
			created_at TEXT NOT NULL,
			river_job_id INTEGER
		)`,
		`CREATE TABLE task_job_steps (
			id TEXT PRIMARY KEY NOT NULL,
			job_id TEXT NOT NULL,
			name TEXT NOT NULL,
			status TEXT NOT NULL,
			input_json TEXT,
			output_json TEXT,
			started_at TEXT,
			completed_at TEXT,
			error TEXT,
			error_code TEXT,
			failure_json TEXT,
			retry_count INTEGER DEFAULT 0 NOT NULL,
			created_at TEXT NOT NULL
		)`,
		`CREATE TABLE task_job_events (
			id TEXT PRIMARY KEY NOT NULL,
			job_id TEXT NOT NULL,
			attempt_id TEXT,
			at TEXT NOT NULL,
			level TEXT NOT NULL,
			type TEXT NOT NULL,
			code TEXT,
			message TEXT,
			stage TEXT,
			page_index INTEGER,
			url TEXT,
			data_json TEXT DEFAULT '{}' NOT NULL
		)`,
	}
	for _, stmt := range schema {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("create schema: %v", err)
		}
	}
	return db
}

func waitFor(t *testing.T, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func stopEngine(t *testing.T, eng *Engine) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := eng.Stop(ctx); err != nil {
		t.Fatalf("stop engine: %v", err)
	}
}

func TestEngineRunsJobOnSQLite(t *testing.T) {
	db := setupDB(t)
	sink := &captureSink{}
	ctx := context.Background()
	eng, err := New(ctx, db, sink)
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	var ran atomic.Int32
	var gotMessage atomic.Value
	eng.SetHandlers(HandlerFuncs{
		Demo: func(ctx context.Context, args DemoJobArgs) error {
			ran.Add(1)
			gotMessage.Store(args.Message)
			return nil
		},
	})
	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer stopEngine(t, eng)

	res, err := eng.Insert(ctx, DemoJobArgs{Message: "hi"}, nil)
	if err != nil {
		t.Fatalf("Insert: %v", err)
	}
	if res.Job == nil || res.Job.ID == 0 {
		t.Fatalf("expected inserted job id, got %+v", res)
	}
	waitFor(t, 5*time.Second, "demo job run", func() bool { return ran.Load() == 1 })
	if got := gotMessage.Load(); got != "hi" {
		t.Fatalf("handler got message %v, want hi", got)
	}
}

func TestMapRiverStatus(t *testing.T) {
	cases := map[rivertype.JobState]string{
		rivertype.JobStateAvailable: StatusQueued,
		rivertype.JobStateRunning:   StatusRunning,
		rivertype.JobStateCompleted: StatusCompleted,
		rivertype.JobStateDiscarded: StatusFailed,
		rivertype.JobStateCancelled: StatusCancelled,
		rivertype.JobStateRetryable: StatusRetrying,
		rivertype.JobStateScheduled: StatusScheduled,
	}
	for state, want := range cases {
		if got := MapRiverStatus(state); got != want {
			t.Fatalf("state %s: got %s want %s", state, got, want)
		}
	}
}

func TestCreateTaskAtomicSuccess(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	eng, err := New(ctx, db, &captureSink{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	task, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-ok",
		Kind:    KindCollection,
		Name:    "Collect prices",
		Payload: map[string]any{"goal": "test"},
		JobArgs: CollectionJobArgs{TaskID: "task-ok"},
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if task.ID != "task-ok" || task.Kind != KindCollection || task.Status != StatusQueued {
		t.Fatalf("unexpected task: %+v", task)
	}
	if task.Progress != 0 || task.AttemptCount != 0 {
		t.Fatalf("unexpected initial progress/attempt: %+v", task)
	}
	if task.RiverJobID == nil || *task.RiverJobID == 0 {
		t.Fatalf("expected river_job_id to be set: %+v", task)
	}
	if !strings.Contains(string(task.Payload), "test") {
		t.Fatalf("unexpected payload: %s", task.Payload)
	}
	job, err := eng.JobGet(ctx, *task.RiverJobID)
	if err != nil {
		t.Fatalf("JobGet: %v", err)
	}
	if job.Kind != KindCollection || job.State != rivertype.JobStateAvailable {
		t.Fatalf("unexpected river job: kind=%s state=%s", job.Kind, job.State)
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_jobs WHERE id = 'task-ok'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("task_jobs count = %d, want 1", count)
	}
}

func TestCreateTaskRollbackOnJobInsertError(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	eng, err := New(ctx, db, &captureSink{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	_, err = eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-rollback",
		Kind:    "unknown_kind",
		Name:    "Should roll back",
		JobArgs: unknownJobArgs{},
	})
	if err == nil {
		t.Fatal("expected CreateTask to fail for unknown job kind")
	}
	var tasks, jobs int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_jobs WHERE id = 'task-rollback'`).Scan(&tasks); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM river_job`).Scan(&jobs); err != nil {
		t.Fatal(err)
	}
	if tasks != 0 || jobs != 0 {
		t.Fatalf("expected rollback with no rows, got tasks=%d river_jobs=%d", tasks, jobs)
	}
}

type unknownJobArgs struct{}

func (unknownJobArgs) Kind() string { return "unknown_kind" }

func TestCreateTaskValidatesArgs(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	eng, err := New(ctx, db, &captureSink{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{Name: "missing args"}); err == nil {
		t.Fatal("expected error for nil JobArgs")
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		Kind:    KindCollection,
		JobArgs: DemoJobArgs{Message: "mismatch"},
	}); err == nil {
		t.Fatal("expected error for mismatched kind")
	}
}

func TestProgressStepsEvents(t *testing.T) {
	db := setupDB(t)
	sink := &captureSink{}
	ctx := context.Background()
	eng, err := New(ctx, db, sink)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-p",
		Name:    "Progress task",
		Payload: map[string]any{"goal": "progress"},
		JobArgs: CollectionJobArgs{TaskID: "task-p"},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	step, err := eng.StartTaskStep(ctx, "task-p", "collect", map[string]any{"page": 1})
	if err != nil {
		t.Fatalf("StartTaskStep: %v", err)
	}
	steps, err := eng.ListSteps(ctx, "task-p")
	if err != nil {
		t.Fatalf("ListSteps: %v", err)
	}
	if len(steps) != 1 || steps[0].ID != step.ID || steps[0].Status != StatusRunning || steps[0].StartedAt == nil {
		t.Fatalf("unexpected steps: %+v", steps)
	}

	if err := eng.UpdateTaskProgress(ctx, "task-p", 0.5, "collecting", "halfway"); err != nil {
		t.Fatalf("UpdateTaskProgress: %v", err)
	}
	task, err := eng.GetTask(ctx, "task-p")
	if err != nil {
		t.Fatalf("GetTask: %v", err)
	}
	if task.Progress != 0.5 || task.LastStage == nil || *task.LastStage != "collecting" {
		t.Fatalf("progress not persisted: %+v", task)
	}
	if task.LastProgressMessage == nil || *task.LastProgressMessage != "halfway" {
		t.Fatalf("progress message not persisted: %+v", task)
	}
	if task.LastActivityAt == nil || task.HeartbeatAt == nil {
		t.Fatalf("activity/heartbeat timestamps not set: %+v", task)
	}
	progressEvents := sink.find("research.task.progress")
	if len(progressEvents) != 1 {
		t.Fatalf("progress events = %d, want 1", len(progressEvents))
	}
	pe, ok := progressEvents[0].(ResearchTaskProgressEvent)
	if !ok {
		t.Fatalf("progress payload type %T", progressEvents[0])
	}
	if pe.TaskID != "task-p" || pe.Progress != 0.5 || pe.Status != StatusQueued || pe.Message != "halfway" {
		t.Fatalf("unexpected progress event: %+v", pe)
	}

	if err := eng.CompleteTaskStep(ctx, step.ID, map[string]any{"items": 3}); err != nil {
		t.Fatalf("CompleteTaskStep: %v", err)
	}
	step2, err := eng.StartTaskStep(ctx, "task-p", "analyze")
	if err != nil {
		t.Fatalf("StartTaskStep 2: %v", err)
	}
	if err := eng.FailTaskStep(ctx, step2.ID, errors.New("bad page")); err != nil {
		t.Fatalf("FailTaskStep: %v", err)
	}
	steps, err = eng.ListSteps(ctx, "task-p")
	if err != nil {
		t.Fatalf("ListSteps: %v", err)
	}
	if len(steps) != 2 {
		t.Fatalf("steps count = %d, want 2", len(steps))
	}
	var completed, failed *TaskStep
	for i := range steps {
		switch steps[i].ID {
		case step.ID:
			completed = &steps[i]
		case step2.ID:
			failed = &steps[i]
		}
	}
	if completed == nil || completed.Status != StatusCompleted || completed.CompletedAt == nil || !strings.Contains(string(completed.Output), "items") {
		t.Fatalf("completed step wrong: %+v", completed)
	}
	if failed == nil || failed.Status != StatusFailed || failed.Error == nil || *failed.Error != "bad page" || failed.Failure == nil {
		t.Fatalf("failed step wrong: %+v", failed)
	}

	ev, err := eng.AddTaskEvent(ctx, AddTaskEventInput{
		TaskID:  "task-p",
		Level:   "warn",
		Type:    "collection.page_retry",
		Message: "retrying page",
		Stage:   "collecting",
		Data:    map[string]any{"page": 1},
	})
	if err != nil {
		t.Fatalf("AddTaskEvent: %v", err)
	}
	var eventCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_job_events WHERE job_id = 'task-p'`).Scan(&eventCount); err != nil {
		t.Fatal(err)
	}
	if eventCount != 1 || ev.Type != "collection.page_retry" || ev.Level != "warn" {
		t.Fatalf("unexpected event row: count=%d ev=%+v", eventCount, ev)
	}
	if !strings.Contains(string(ev.Data), "page") {
		t.Fatalf("unexpected event data: %s", ev.Data)
	}

	if err := eng.UpdateTaskStatus(ctx, "task-p", StatusRunning); err != nil {
		t.Fatalf("UpdateTaskStatus: %v", err)
	}
	updatedEvents := sink.find("research.task.updated")
	if len(updatedEvents) == 0 {
		t.Fatal("expected research.task.updated events")
	}
	last, ok := updatedEvents[len(updatedEvents)-1].(*TaskRecord)
	if !ok {
		t.Fatalf("updated payload type %T", updatedEvents[len(updatedEvents)-1])
	}
	if last.ID != "task-p" || last.Status != StatusRunning {
		t.Fatalf("unexpected updated payload: %+v", last)
	}

	if err := eng.UpdateTaskProgress(ctx, "missing", 0.2, "x"); !errors.Is(err, ErrTaskNotFound) {
		t.Fatalf("expected ErrTaskNotFound, got %v", err)
	}
}

func TestCancelTask(t *testing.T) {
	db := setupDB(t)
	sink := &captureSink{}
	ctx := context.Background()
	eng, err := New(ctx, db, sink)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	task, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-cancel",
		Name:    "Cancel me",
		JobArgs: SocialCaptureJobArgs{TaskID: "task-cancel", RunID: "run-1"},
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if task.RiverJobID == nil {
		t.Fatal("expected river job id")
	}

	// Start after cancellation should not run the job.
	var ran atomic.Int32
	eng.SetHandlers(HandlerFuncs{
		SocialCapture: func(ctx context.Context, args SocialCaptureJobArgs) error {
			ran.Add(1)
			return nil
		},
	})

	cancelled, err := eng.CancelTask(ctx, "task-cancel")
	if err != nil {
		t.Fatalf("CancelTask: %v", err)
	}
	if cancelled.Status != StatusCancelled || cancelled.CompletedAt == nil {
		t.Fatalf("unexpected cancelled task: %+v", cancelled)
	}
	job, err := eng.JobGet(ctx, *task.RiverJobID)
	if err != nil {
		t.Fatalf("JobGet: %v", err)
	}
	if job.State != rivertype.JobStateCancelled {
		t.Fatalf("river job state = %s, want cancelled", job.State)
	}

	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer stopEngine(t, eng)
	time.Sleep(150 * time.Millisecond)
	if ran.Load() != 0 {
		t.Fatalf("cancelled job ran %d times", ran.Load())
	}

	found := false
	for _, ev := range sink.find("research.task.updated") {
		if tr, ok := ev.(*TaskRecord); ok && tr.ID == "task-cancel" && tr.Status == StatusCancelled {
			found = true
		}
	}
	if !found {
		t.Fatal("expected cancelled updated event")
	}

	if _, err := eng.CancelTask(ctx, "does-not-exist"); !errors.Is(err, ErrTaskNotFound) {
		t.Fatalf("expected ErrTaskNotFound, got %v", err)
	}
}

type immediateRetryPolicy struct{}

func (immediateRetryPolicy) NextRetry(*rivertype.JobRow) time.Time {
	return time.Now().Add(10 * time.Millisecond)
}

func TestRetryFirstAttemptErrorThenSuccess(t *testing.T) {
	db := setupDB(t)
	sink := &captureSink{}
	ctx := context.Background()

	var attempts atomic.Int32
	opts := Options{
		RetryPolicy:       immediateRetryPolicy{},
		FetchCooldown:     5 * time.Millisecond,
		FetchPollInterval: 10 * time.Millisecond,
		Handlers: HandlerFuncs{
			Collection: func(ctx context.Context, args CollectionJobArgs) error {
				n := attempts.Add(1)
				if n == 1 {
					return errors.New("boom")
				}
				return nil
			},
		},
	}
	eng, err := NewWithOptions(ctx, db, sink, opts)
	if err != nil {
		t.Fatalf("NewWithOptions: %v", err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:         "task-retry",
		Name:       "Retry task",
		JobArgs:    CollectionJobArgs{TaskID: "task-retry"},
		InsertOpts: &river.InsertOpts{MaxAttempts: 3},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer stopEngine(t, eng)

	var task *TaskRecord
	waitFor(t, 10*time.Second, "task completed after retry", func() bool {
		var err error
		task, err = eng.GetTask(ctx, "task-retry")
		return err == nil && task.Status == StatusCompleted
	})
	if attempts.Load() != 2 {
		t.Fatalf("attempts = %d, want 2", attempts.Load())
	}
	if task.AttemptCount != 2 || task.Progress != 1 || task.CompletedAt == nil {
		t.Fatalf("unexpected final task: %+v", task)
	}
	if task.LastFailure == nil || !strings.Contains(string(task.LastFailure), "boom") {
		t.Fatalf("expected last failure recorded, got %v", task.LastFailure)
	}

	sawRetrying := false
	for _, ev := range sink.find("research.task.updated") {
		if tr, ok := ev.(*TaskRecord); ok && tr.ID == "task-retry" && tr.Status == StatusRetrying {
			sawRetrying = true
		}
	}
	if !sawRetrying {
		t.Fatal("expected a retrying task updated event")
	}
}

func TestPermanentHandlerErrorFailsImmediately(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	var attempts atomic.Int32
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		RetryPolicy:       immediateRetryPolicy{},
		FetchCooldown:     5 * time.Millisecond,
		FetchPollInterval: 10 * time.Millisecond,
		Handlers: HandlerFuncs{
			Collection: func(ctx context.Context, args CollectionJobArgs) error {
				attempts.Add(1)
				return Permanent(errors.New("market mismatch"))
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:         "task-permanent",
		Name:       "Permanent failure",
		JobArgs:    CollectionJobArgs{TaskID: "task-permanent"},
		InsertOpts: &river.InsertOpts{MaxAttempts: 3},
	}); err != nil {
		t.Fatal(err)
	}
	if err := eng.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer stopEngine(t, eng)

	var task *TaskRecord
	waitFor(t, 10*time.Second, "permanent failure marks the task failed immediately", func() bool {
		var err error
		task, err = eng.GetTask(ctx, "task-permanent")
		return err == nil && task.Status == StatusFailed
	})
	if attempts.Load() != 1 || task.AttemptCount != 1 {
		t.Fatalf("permanent failure retried: attempts=%d task=%+v", attempts.Load(), task)
	}
	if task.CompletedAt == nil || task.LastFailure == nil || !strings.Contains(string(task.LastFailure), "market mismatch") {
		t.Fatalf("unexpected permanent failure state: %+v", task)
	}
}

func TestCollectionWorkerFailsWhenHandlerMissing(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		RetryPolicy:       immediateRetryPolicy{},
		FetchCooldown:     5 * time.Millisecond,
		FetchPollInterval: 10 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:         "task-no-handler",
		Name:       "Missing handler",
		JobArgs:    CollectionJobArgs{TaskID: "task-no-handler"},
		InsertOpts: &river.InsertOpts{MaxAttempts: 1},
	}); err != nil {
		t.Fatal(err)
	}
	if err := eng.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer stopEngine(t, eng)

	var task *TaskRecord
	waitFor(t, 10*time.Second, "task fails without a collection handler", func() bool {
		var err error
		task, err = eng.GetTask(ctx, "task-no-handler")
		return err == nil && task.Status == StatusFailed
	})
	if task.CompletedAt == nil {
		t.Fatalf("failed task must have completedAt: %+v", task)
	}
	if task.LastFailure == nil || !strings.Contains(string(task.LastFailure), "handler") {
		t.Fatalf("expected missing-handler failure, got %v", task.LastFailure)
	}
}

func TestTaskFailsAfterMaxAttempts(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	var attempts atomic.Int32
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		RetryPolicy:       immediateRetryPolicy{},
		FetchCooldown:     5 * time.Millisecond,
		FetchPollInterval: 10 * time.Millisecond,
		Handlers: HandlerFuncs{
			ReviewAnalysis: func(ctx context.Context, args ReviewAnalysisJobArgs) error {
				attempts.Add(1)
				return errors.New("permanent failure")
			},
		},
	})
	if err != nil {
		t.Fatalf("NewWithOptions: %v", err)
	}
	task, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:         "task-fail",
		Name:       "Always fails",
		JobArgs:    ReviewAnalysisJobArgs{TaskID: "task-fail"},
		InsertOpts: &river.InsertOpts{MaxAttempts: 2},
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer stopEngine(t, eng)

	var final *TaskRecord
	waitFor(t, 10*time.Second, "task failed after max attempts", func() bool {
		var err error
		final, err = eng.GetTask(ctx, "task-fail")
		return err == nil && final.Status == StatusFailed
	})
	if attempts.Load() != 2 || final.AttemptCount != 2 || final.CompletedAt == nil {
		t.Fatalf("unexpected failure state: attempts=%d task=%+v", attempts.Load(), final)
	}
	var job *rivertype.JobRow
	waitFor(t, 5*time.Second, "river job discarded", func() bool {
		var err error
		job, err = eng.JobGet(context.Background(), *task.RiverJobID)
		return err == nil && job.State == rivertype.JobStateDiscarded
	})
}

var _ events.Sink = (*captureSink)(nil)
