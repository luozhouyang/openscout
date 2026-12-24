package taskengine

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
)

const isoLayout = "2006-01-02T15:04:05.000Z"

// Business task statuses persisted in tasks.status.
const (
	StatusQueued          = "queued"
	StatusScheduled       = "scheduled"
	StatusRetrying        = "retrying"
	StatusRunning         = "running"
	StatusPaused          = "paused"
	StatusCancelRequested = "cancel_requested"
	StatusCompleted       = "completed"
	StatusPartial         = "partial"
	StatusBlocked         = "blocked"
	StatusFailed          = "failed"
	StatusCancelled       = "cancelled"
)

// ErrStepNotFound is returned when a task step id does not exist.
var ErrStepNotFound = errors.New("task step not found")

// TaskRecord is the UI-facing projection of a tasks row plus the latest
// attempt's River job id.
type TaskRecord struct {
	ID                  string          `json:"id"`
	Kind                string          `json:"kind"`
	Name                string          `json:"name"`
	Status              string          `json:"status"`
	Payload             json.RawMessage `json:"payload"`
	Progress            float64         `json:"progress"`
	StartedAt           *string         `json:"startedAt,omitempty"`
	CompletedAt         *string         `json:"completedAt,omitempty"`
	LastFailure         json.RawMessage `json:"lastFailure,omitempty"`
	LastStage           *string         `json:"lastStage,omitempty"`
	LastProgressMessage *string         `json:"lastProgressMessage,omitempty"`
	LastActivityAt      *string         `json:"lastActivityAt,omitempty"`
	NextAttemptAt       *string         `json:"nextAttemptAt,omitempty"`
	AttemptCount        int             `json:"attemptCount"`
	LeaseOwner          *string         `json:"leaseOwner,omitempty"`
	LeaseExpiresAt      *string         `json:"leaseExpiresAt,omitempty"`
	HeartbeatAt         *string         `json:"heartbeatAt,omitempty"`
	CreatedAt           string          `json:"createdAt"`
	RiverJobID          *int64          `json:"riverJobId,omitempty"`
}

// TaskStep is a compatibility projection folded from task_execution_events.
type TaskStep struct {
	ID          string          `json:"id"`
	TaskID      string          `json:"taskId"`
	Name        string          `json:"name"`
	Status      string          `json:"status"`
	Input       json.RawMessage `json:"input,omitempty"`
	Output      json.RawMessage `json:"output,omitempty"`
	StartedAt   *string         `json:"startedAt,omitempty"`
	CompletedAt *string         `json:"completedAt,omitempty"`
	Error       *string         `json:"error,omitempty"`
	ErrorCode   *string         `json:"errorCode,omitempty"`
	Failure     json.RawMessage `json:"failure,omitempty"`
	RetryCount  int             `json:"retryCount"`
	CreatedAt   string          `json:"createdAt"`
}

// TaskEvent is the UI-facing projection of a task_execution_events row.
type TaskEvent struct {
	ID        string          `json:"id"`
	TaskID    string          `json:"taskId"`
	AttemptID *string         `json:"attemptId,omitempty"`
	At        string          `json:"at"`
	Level     string          `json:"level"`
	Type      string          `json:"type"`
	Code      *string         `json:"code,omitempty"`
	Message   *string         `json:"message,omitempty"`
	Stage     *string         `json:"stage,omitempty"`
	PageIndex *int            `json:"pageIndex,omitempty"`
	URL       *string         `json:"url,omitempty"`
	Data      json.RawMessage `json:"data"`
}

// ResearchTaskProgressEvent is the typed payload for research.task.progress.
type ResearchTaskProgressEvent struct {
	TaskID   string  `json:"taskId"`
	Status   string  `json:"status"`
	Progress float64 `json:"progress"`
	Message  string  `json:"message,omitempty"`
}

// CreateTaskInput describes a business task and the River job to enqueue with
// it atomically.
type CreateTaskInput struct {
	ID         string
	Kind       string
	Name       string
	Payload    any
	JobArgs    river.JobArgs
	InsertOpts *river.InsertOpts
}

type taskFailure struct {
	Error   string `json:"error"`
	Attempt int    `json:"attempt"`
	At      string `json:"at"`
}

// AddTaskEventInput describes a persisted task timeline event.
type AddTaskEventInput struct {
	ID          string
	TaskID      string
	AttemptID   string
	ExecutionID string
	At          string
	Level       string
	Type        string
	Code        string
	Message     string
	Stage       string
	PageIndex   *int
	URL         string
	Data        any
}

// MapRiverStatus maps River job states to UI-facing task statuses.
func MapRiverStatus(state rivertype.JobState) string {
	switch state {
	case rivertype.JobStateAvailable:
		return StatusQueued
	case rivertype.JobStateRunning:
		return StatusRunning
	case rivertype.JobStateCompleted:
		return StatusCompleted
	case rivertype.JobStateDiscarded:
		return StatusFailed
	case rivertype.JobStateCancelled:
		return StatusCancelled
	case rivertype.JobStateRetryable:
		return StatusRetrying
	case rivertype.JobStateScheduled:
		return StatusScheduled
	case rivertype.JobStatePending:
		return StatusQueued
	default:
		return string(state)
	}
}

func nowISO() string {
	return time.Now().UTC().Format(isoLayout)
}

func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("task_%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func newTaskID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
	}
	return prefix + "_" + hex.EncodeToString(b[:])
}

func marshalJSON(v any) (string, error) {
	if v == nil {
		return "{}", nil
	}
	switch x := v.(type) {
	case json.RawMessage:
		if len(x) == 0 {
			return "{}", nil
		}
		return string(x), nil
	case []byte:
		if len(x) == 0 {
			return "{}", nil
		}
		return string(x), nil
	case string:
		if x == "" {
			return "{}", nil
		}
		if json.Valid([]byte(x)) {
			return x, nil
		}
		b, err := json.Marshal(x)
		return string(b), err
	default:
		b, err := json.Marshal(v)
		if err != nil {
			return "", err
		}
		return string(b), nil
	}
}

func rawOrNil(s sql.NullString) json.RawMessage {
	if !s.Valid || s.String == "" {
		return nil
	}
	return json.RawMessage(s.String)
}

func nullStr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	v := s.String
	return &v
}

func withAttemptID(args river.JobArgs, attemptID string) river.JobArgs {
	if attemptID == "" {
		return args
	}
	switch a := args.(type) {
	case CollectionJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case *CollectionJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case SocialCaptureJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case *SocialCaptureJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case TrackingRefreshJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case *TrackingRefreshJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case ReviewAnalysisJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	case *ReviewAnalysisJobArgs:
		if a.AttemptID == "" {
			a.AttemptID = attemptID
		}
		return a
	default:
		return args
	}
}

func (e *Engine) insertOpts(opts *river.InsertOpts) *river.InsertOpts {
	if opts == nil {
		opts = &river.InsertOpts{}
	} else {
		copied := *opts
		opts = &copied
	}
	if opts.MaxAttempts == 0 {
		opts.MaxAttempts = e.attempts
	}
	if opts.Queue == "" {
		opts.Queue = river.QueueDefault
	}
	return opts
}

// CreateTask inserts tasks, its first pending task_attempts row and the River
// job in one transaction, then links river_job_id onto the attempt.
func (e *Engine) CreateTask(ctx context.Context, input CreateTaskInput) (*TaskRecord, error) {
	if input.JobArgs == nil {
		return nil, errors.New("taskengine: JobArgs is required")
	}
	kind := input.Kind
	if kind == "" {
		kind = input.JobArgs.Kind()
	}
	if kind == "" || kind != input.JobArgs.Kind() {
		return nil, fmt.Errorf("taskengine: kind %q does not match job args kind %q", kind, input.JobArgs.Kind())
	}
	name := input.Name
	if name == "" {
		name = kind
	}
	payloadJSON, err := marshalJSON(input.Payload)
	if err != nil {
		return nil, fmt.Errorf("taskengine: marshal payload: %w", err)
	}
	taskID := input.ID
	if taskID == "" {
		taskID = newID()
	}

	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	now := nowISO()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO tasks (
			id, type, legacy_kind, name, status, payload_json, progress,
			last_activity_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
		taskID, kind, kind, name, StatusQueued, payloadJSON, now, now, now); err != nil {
		return nil, fmt.Errorf("taskengine: insert task: %w", err)
	}
	attemptID := newTaskID("att")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
		VALUES (?, ?, 1, 'pending', ?)`,
		attemptID, taskID, now); err != nil {
		return nil, fmt.Errorf("taskengine: insert task attempt: %w", err)
	}

	opts := e.insertOpts(input.InsertOpts)
	jobResult, err := e.river.InsertTx(ctx, tx, withAttemptID(input.JobArgs, attemptID), opts)
	if err != nil {
		return nil, fmt.Errorf("taskengine: insert river job: %w", err)
	}
	if jobResult == nil || jobResult.Job == nil {
		return nil, errors.New("taskengine: river returned empty job result")
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE task_attempts SET river_job_id = ? WHERE id = ?`, jobResult.Job.ID, attemptID); err != nil {
		return nil, fmt.Errorf("taskengine: link river job: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit task creation: %w", err)
	}

	task, err := e.GetTask(ctx, taskID)
	if err != nil {
		return nil, err
	}
	e.emit("research.task.updated", task)
	return task, nil
}

// QueueTask attaches a River job to the current attempt (or creates a new
// business attempt when the latest one is terminal) in one transaction.
func (e *Engine) QueueTask(
	ctx context.Context,
	taskID string,
	args river.JobArgs,
	opts *river.InsertOpts,
) (*rivertype.JobInsertResult, error) {
	if args == nil {
		return nil, errors.New("taskengine: JobArgs is required")
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin queue tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM tasks WHERE id = ?`, taskID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, fmt.Errorf("taskengine: lookup task for queue: %w", err)
	}

	var (
		attemptID    string
		attemptNo    int
		attemptStat  string
		riverJobID   sql.NullInt64
		now          = nowISO()
		reuseAttempt bool
	)
	err = tx.QueryRowContext(ctx, `
		SELECT id, attempt_number, status, river_job_id
		FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).
		Scan(&attemptID, &attemptNo, &attemptStat, &riverJobID)
	if errors.Is(err, sql.ErrNoRows) {
		attemptNo = 1
		attemptID = newTaskID("att")
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
			VALUES (?, ?, 1, 'pending', ?)`, attemptID, taskID, now); err != nil {
			return nil, fmt.Errorf("taskengine: create task attempt: %w", err)
		}
	} else if err != nil {
		return nil, fmt.Errorf("taskengine: lookup latest attempt: %w", err)
	} else {
		reuseAttempt = !riverJobID.Valid && !isTerminalAttemptStatus(attemptStat)
		if !reuseAttempt {
			attemptNo++
			attemptID = newTaskID("att")
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
				VALUES (?, ?, ?, 'pending', ?)`, attemptID, taskID, attemptNo, now); err != nil {
				return nil, fmt.Errorf("taskengine: create next task attempt: %w", err)
			}
		} else {
			if _, err := tx.ExecContext(ctx,
				`UPDATE task_attempts SET status = 'pending', error_code = NULL, error_message = NULL WHERE id = ?`,
				attemptID); err != nil {
				return nil, fmt.Errorf("taskengine: reset task attempt: %w", err)
			}
		}
	}

	jobResult, err := e.river.InsertTx(ctx, tx, withAttemptID(args, attemptID), e.insertOpts(opts))
	if err != nil {
		return nil, fmt.Errorf("taskengine: insert river job: %w", err)
	}
	if jobResult == nil || jobResult.Job == nil {
		return nil, errors.New("taskengine: river returned empty job result")
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE task_attempts SET river_job_id = ? WHERE id = ?`, jobResult.Job.ID, attemptID); err != nil {
		return nil, fmt.Errorf("taskengine: link river job to attempt: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET updated_at = ? WHERE id = ?`, now, taskID); err != nil {
		return nil, fmt.Errorf("taskengine: touch task: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit queue task: %w", err)
	}
	return jobResult, nil
}

func isTerminalAttemptStatus(status string) bool {
	switch status {
	case StatusCompleted, StatusPartial, StatusFailed, StatusCancelled:
		return true
	default:
		return false
	}
}

// GetTask loads a business task by id.
func (e *Engine) GetTask(ctx context.Context, taskID string) (*TaskRecord, error) {
	row := e.db.QueryRowContext(ctx, `
		SELECT t.id, t.type, t.name, t.status, t.payload_json, t.progress,
			t.started_at, t.completed_at, t.last_failure_json, t.last_stage,
			t.last_progress_message, t.last_activity_at, t.next_attempt_at,
			t.attempt_count, t.lease_owner, t.lease_expires_at, t.heartbeat_at, t.created_at,
			(SELECT a.river_job_id FROM task_attempts a
			  WHERE a.task_id = t.id ORDER BY a.attempt_number DESC LIMIT 1)
		FROM tasks t WHERE t.id = ?`, taskID)
	var (
		t                                                         TaskRecord
		payload, lastFailure                                      sql.NullString
		startedAt, completedAt, lastStage, lastProgressMessage    sql.NullString
		lastActivityAt, nextAttemptAt, leaseOwner, leaseExpiresAt sql.NullString
		heartbeatAt, createdAt                                    sql.NullString
		riverJobID                                                sql.NullInt64
	)
	err := row.Scan(
		&t.ID, &t.Kind, &t.Name, &t.Status, &payload, &t.Progress,
		&startedAt, &completedAt, &lastFailure, &lastStage,
		&lastProgressMessage, &lastActivityAt, &nextAttemptAt,
		&t.AttemptCount, &leaseOwner, &leaseExpiresAt, &heartbeatAt, &createdAt,
		&riverJobID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrTaskNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("taskengine: get task: %w", err)
	}
	t.Payload = rawOrNil(payload)
	t.StartedAt = nullStr(startedAt)
	t.CompletedAt = nullStr(completedAt)
	t.LastFailure = rawOrNil(lastFailure)
	t.LastStage = nullStr(lastStage)
	t.LastProgressMessage = nullStr(lastProgressMessage)
	t.LastActivityAt = nullStr(lastActivityAt)
	t.NextAttemptAt = nullStr(nextAttemptAt)
	t.LeaseOwner = nullStr(leaseOwner)
	t.LeaseExpiresAt = nullStr(leaseExpiresAt)
	t.HeartbeatAt = nullStr(heartbeatAt)
	t.CreatedAt = createdAt.String
	if riverJobID.Valid {
		id := riverJobID.Int64
		t.RiverJobID = &id
	}
	return &t, nil
}

// UpdateTaskProgress writes progress/stage fields and emits research.task.progress.
func (e *Engine) UpdateTaskProgress(ctx context.Context, taskID string, progress float64, stage string, message ...string) error {
	if progress < 0 {
		progress = 0
	}
	if progress > 1 {
		progress = 1
	}
	msg := ""
	if len(message) > 0 {
		msg = message[0]
	}
	now := nowISO()
	var err error
	if msg != "" {
		_, err = e.db.ExecContext(ctx, `
			UPDATE tasks
			SET progress = ?, last_stage = ?, last_progress_message = ?,
				last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`, progress, stage, msg, now, now, now, taskID)
	} else {
		_, err = e.db.ExecContext(ctx, `
			UPDATE tasks
			SET progress = ?, last_stage = ?, last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`, progress, stage, now, now, now, taskID)
	}
	if err != nil {
		return fmt.Errorf("taskengine: update task progress: %w", err)
	}
	task, err := e.GetTask(ctx, taskID)
	if err != nil {
		return err
	}
	e.emit("research.task.progress", ResearchTaskProgressEvent{
		TaskID:   task.ID,
		Status:   task.Status,
		Progress: task.Progress,
		Message:  msg,
	})
	return nil
}

// UpdateTaskStatus updates a task's status and timestamps and emits updated.
func (e *Engine) UpdateTaskStatus(ctx context.Context, taskID, status string) error {
	now := nowISO()
	_, err := e.db.ExecContext(ctx, `
		UPDATE tasks
		SET status = ?, last_activity_at = ?, heartbeat_at = ?, updated_at = ?,
			completed_at = CASE WHEN ? IN (?, ?, ?) THEN COALESCE(completed_at, ?) ELSE completed_at END,
			cancelled_at = CASE WHEN ? = ? THEN COALESCE(cancelled_at, ?) ELSE cancelled_at END
		WHERE id = ?`,
		status, now, now, now, status, StatusCompleted, StatusFailed, StatusCancelled, now,
		status, StatusCancelled, now, taskID)
	if err != nil {
		return fmt.Errorf("taskengine: update task status: %w", err)
	}
	return e.EmitResearchTaskUpdated(ctx, taskID)
}

// EmitResearchTaskUpdated reloads the task and emits research.task.updated.
func (e *Engine) EmitResearchTaskUpdated(ctx context.Context, taskID string) error {
	task, err := e.GetTask(ctx, taskID)
	if err != nil {
		return err
	}
	e.emit("research.task.updated", task)
	return nil
}

func (e *Engine) emit(name string, payload any) {
	if e.sink == nil {
		return
	}
	e.sink.Emit(name, payload)
	// Compatibility projection: legacy subscribers keep receiving
	// research.task.* while unified task.* consumers receive the same payload.
	switch name {
	case "research.task.updated":
		e.sink.Emit("task.updated", payload)
	case "research.task.progress":
		e.sink.Emit("task.progress", payload)
	}
}

func appendStepSnapshotTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID string,
	step TaskStep,
	now string,
) error {
	stored := taskStepToStored(step)
	payload, err := encodeStoredTaskEvent(storedTaskEvent{
		Level: "info",
		Stage: step.Name,
		Step:  &stored,
	})
	if err != nil {
		return err
	}
	return insertTaskExecutionEventTx(ctx, tx, newTaskID("evt"), taskID, attemptID, executionID,
		stepEventType, payload, now)
}

// StartTaskStep records a running step snapshot event for a task.
func (e *Engine) StartTaskStep(ctx context.Context, taskID, name string, input ...any) (*TaskStep, error) {
	id := newID()
	now := nowISO()
	var inputRaw json.RawMessage
	if len(input) > 0 && input[0] != nil {
		s, err := marshalJSON(input[0])
		if err != nil {
			return nil, fmt.Errorf("taskengine: marshal step input: %w", err)
		}
		inputRaw = json.RawMessage(s)
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin start step tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	resolvedTask, attemptID, executionID, err := resolveEventContextTx(ctx, tx, taskID, "", "", now)
	if err != nil {
		return nil, err
	}
	step := TaskStep{
		ID:         id,
		TaskID:     resolvedTask,
		Name:       name,
		Status:     StatusRunning,
		Input:      inputRaw,
		StartedAt:  &now,
		RetryCount: 0,
		CreatedAt:  now,
	}
	if err := appendStepSnapshotTx(ctx, tx, resolvedTask, attemptID, executionID, step, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit start step: %w", err)
	}
	return &step, nil
}

// CompleteTaskStep records a completed snapshot for a step.
func (e *Engine) CompleteTaskStep(ctx context.Context, stepID string, output ...any) error {
	now := nowISO()
	var outputRaw json.RawMessage
	if len(output) > 0 && output[0] != nil {
		s, err := marshalJSON(output[0])
		if err != nil {
			return fmt.Errorf("taskengine: marshal step output: %w", err)
		}
		outputRaw = json.RawMessage(s)
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("taskengine: begin complete step tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	taskID, attemptID, executionID, step, found, err := latestStepSnapshotTx(ctx, tx, stepID)
	if err != nil {
		return err
	}
	if !found {
		return ErrStepNotFound
	}
	step.Status = StatusCompleted
	step.Output = outputRaw
	step.CompletedAt = &now
	step.Error = nil
	step.ErrorCode = nil
	step.Failure = nil
	if err := appendStepSnapshotTx(ctx, tx, taskID, attemptID, executionID, step, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("taskengine: commit complete step: %w", err)
	}
	return nil
}

// FailTaskStep records a failed snapshot for a step.
func (e *Engine) FailTaskStep(ctx context.Context, stepID string, stepErr error, failure ...any) error {
	now := nowISO()
	msg := ""
	if stepErr != nil {
		msg = stepErr.Error()
	}
	var failureRaw json.RawMessage
	if len(failure) > 0 && failure[0] != nil {
		s, err := marshalJSON(failure[0])
		if err != nil {
			return fmt.Errorf("taskengine: marshal step failure: %w", err)
		}
		failureRaw = json.RawMessage(s)
	} else if msg != "" {
		f, _ := json.Marshal(map[string]any{"error": msg, "at": now})
		failureRaw = f
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("taskengine: begin fail step tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	taskID, attemptID, executionID, step, found, err := latestStepSnapshotTx(ctx, tx, stepID)
	if err != nil {
		return err
	}
	if !found {
		return ErrStepNotFound
	}
	step.Status = StatusFailed
	if msg != "" {
		step.Error = &msg
	}
	step.Failure = failureRaw
	step.CompletedAt = &now
	if err := appendStepSnapshotTx(ctx, tx, taskID, attemptID, executionID, step, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("taskengine: commit fail step: %w", err)
	}
	return nil
}

// ListSteps folds step snapshot events into the latest compatible TaskStep
// records in first-seen order.
func (e *Engine) ListSteps(ctx context.Context, taskID string) ([]TaskStep, error) {
	rows, err := e.db.QueryContext(ctx, `
		SELECT payload_json
		FROM task_execution_events
		WHERE task_id = ? AND event_type = ?
		ORDER BY created_at ASC, rowid ASC`, taskID, stepEventType)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list steps: %w", err)
	}
	defer rows.Close()
	index := make(map[string]int)
	steps := make([]TaskStep, 0)
	for rows.Next() {
		var payloadJSON string
		if err := rows.Scan(&payloadJSON); err != nil {
			return nil, fmt.Errorf("taskengine: scan step: %w", err)
		}
		ev := decodeStoredTaskEvent(payloadJSON)
		if ev.Step == nil {
			continue
		}
		step := storedTaskStepToTask(*ev.Step)
		if i, ok := index[step.ID]; ok {
			steps[i] = step
			continue
		}
		index[step.ID] = len(steps)
		steps = append(steps, step)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("taskengine: rows steps: %w", err)
	}
	return steps, nil
}

// AddTaskEvent appends a task_execution_events row.
func (e *Engine) AddTaskEvent(ctx context.Context, input AddTaskEventInput) (*TaskEvent, error) {
	if strings.TrimSpace(input.TaskID) == "" {
		return nil, errors.New("taskengine: task id is required")
	}
	if strings.TrimSpace(input.Type) == "" {
		return nil, errors.New("taskengine: event type is required")
	}
	id := input.ID
	if id == "" {
		id = newID()
	}
	now := nowISO()
	at := input.At
	if at == "" {
		at = now
	}
	level := input.Level
	if level == "" {
		level = "info"
	}
	dataJSON, err := marshalJSON(input.Data)
	if err != nil {
		return nil, fmt.Errorf("taskengine: marshal event data: %w", err)
	}
	stored := storedTaskEvent{
		Level:     level,
		Code:      input.Code,
		Message:   input.Message,
		Stage:     input.Stage,
		PageIndex: input.PageIndex,
		URL:       input.URL,
		Data:      json.RawMessage(dataJSON),
	}
	payloadJSON, err := encodeStoredTaskEvent(stored)
	if err != nil {
		return nil, err
	}

	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin add event tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	_, attemptID, executionID, err := resolveEventContextTx(ctx, tx, input.TaskID, input.AttemptID, input.ExecutionID, at)
	if err != nil {
		return nil, err
	}
	if err := insertTaskExecutionEventTx(ctx, tx, id, input.TaskID, attemptID, executionID,
		input.Type, payloadJSON, at); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit task event: %w", err)
	}

	ev := &TaskEvent{
		ID:        id,
		TaskID:    input.TaskID,
		AttemptID: &attemptID,
		At:        at,
		Level:     level,
		Type:      input.Type,
		Data:      json.RawMessage(dataJSON),
	}
	if input.Code != "" {
		ev.Code = &input.Code
	}
	if input.Message != "" {
		ev.Message = &input.Message
	}
	if input.Stage != "" {
		ev.Stage = &input.Stage
	}
	if input.PageIndex != nil {
		v := *input.PageIndex
		ev.PageIndex = &v
	}
	if input.URL != "" {
		ev.URL = &input.URL
	}
	return ev, nil
}

// CancelTask cancels the latest attempt's River job and either dispatches
// persisted cancel commands to active executions or (when no execution or
// command transport is available) marks the task, attempt and active
// executions cancelled immediately in one transaction.
func (e *Engine) CancelTask(ctx context.Context, taskID string) (*TaskRecord, error) {
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin cancel tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var currentStatus string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM tasks WHERE id = ?`, taskID).Scan(&currentStatus); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, fmt.Errorf("taskengine: lookup task for cancel: %w", err)
	}
	if isTerminalTaskStatus(currentStatus) {
		_ = tx.Rollback()
		task, getErr := e.GetTask(ctx, taskID)
		if getErr != nil {
			return nil, getErr
		}
		return task, nil
	}
	var riverJobID sql.NullInt64
	err = tx.QueryRowContext(ctx, `
		SELECT river_job_id FROM task_attempts
		WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).Scan(&riverJobID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("taskengine: lookup attempt for cancel: %w", err)
	}
	if riverJobID.Valid {
		if _, err := e.river.JobCancelTx(ctx, tx, riverJobID.Int64); err != nil && !errors.Is(err, river.ErrNotFound) {
			return nil, fmt.Errorf("taskengine: cancel river job: %w", err)
		}
	}

	transport := e.commandTransportSnapshot()
	activeExecs, err := activeExecutionTargetsTx(ctx, tx, taskID)
	if err != nil {
		return nil, err
	}
	if transport != nil && len(activeExecs) > 0 {
		nowTime := e.nowTime()
		now := nowTime.Format(isoLayout)
		expiresAt := nowTime.Add(e.commandTimeoutOrDefault()).Format(isoLayout)
		commands := make([]*TaskCommand, 0, len(activeExecs))
		for _, target := range activeExecs {
			cmd, _, createErr := e.createExecutionCommandTx(ctx, tx, commandCreateSpec{
				TaskID:      taskID,
				AttemptID:   target.AttemptID,
				ExecutionID: target.ID,
				Platform:    target.Platform,
				CommandType: CommandTypeCancel,
				Payload:     map[string]any{"reason": "user_cancel"},
				CreatedAt:   now,
				ExpiresAt:   expiresAt,
			})
			if createErr != nil {
				return nil, createErr
			}
			if _, execErr := tx.ExecContext(ctx, `
				UPDATE task_executions
				SET status = 'cancel_requested', updated_at = ?
				WHERE id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
				now, target.ID); execErr != nil {
				return nil, fmt.Errorf("taskengine: mark execution cancel_requested: %w", execErr)
			}
			commands = append(commands, cmd)
		}
		wasRequested := currentStatus == StatusCancelRequested
		if _, err := tx.ExecContext(ctx, `
			UPDATE tasks
			SET status = ?, last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`, StatusCancelRequested, now, now, now, taskID); err != nil {
			return nil, fmt.Errorf("taskengine: mark task cancel_requested: %w", err)
		}
		if !wasRequested {
			first := activeExecs[0]
			if err := insertTaskEventTx(ctx, tx, taskID, first.AttemptID, first.ID,
				"task.cancel_requested", map[string]any{"reason": "user_cancel"}, "info", now); err != nil {
				return nil, err
			}
		}
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("taskengine: commit cancel request tx: %w", err)
		}
		if _, err := e.deliverTaskCommands(ctx, commands); err != nil {
			return nil, err
		}
		task, err := e.GetTask(ctx, taskID)
		if err != nil {
			return nil, err
		}
		e.emit("research.task.updated", task)
		return task, nil
	}

	now := e.nowStamp()
	if _, err := tx.ExecContext(ctx, `
		UPDATE tasks
		SET status = ?, completed_at = COALESCE(completed_at, ?),
			cancelled_at = COALESCE(cancelled_at, ?),
			last_activity_at = ?, heartbeat_at = ?, updated_at = ?
		WHERE id = ?`, StatusCancelled, now, now, now, now, now, taskID); err != nil {
		return nil, fmt.Errorf("taskengine: mark task cancelled: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_attempts
		SET status = 'cancelled', completed_at = COALESCE(completed_at, ?)
		WHERE task_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`, now, taskID); err != nil {
		return nil, fmt.Errorf("taskengine: mark attempts cancelled: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_executions
		SET status = 'cancelled', completed_at = COALESCE(completed_at, ?), updated_at = ?
		WHERE task_id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
		now, now, taskID); err != nil {
		return nil, fmt.Errorf("taskengine: mark executions cancelled: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit cancel tx: %w", err)
	}
	task, err := e.GetTask(ctx, taskID)
	if err != nil {
		return nil, err
	}
	e.emit("research.task.updated", task)
	return task, nil
}

func isTerminalTaskStatus(status string) bool {
	switch status {
	case StatusCompleted, StatusPartial, StatusFailed, StatusCancelled:
		return true
	default:
		return false
	}
}

// Task command types persisted in task_execution_commands.command_type.
const (
	CommandTypeCancel = "cancel"
	CommandTypePause  = "pause"
	CommandTypeResume = "resume"
)

// Task command states persisted in task_execution_commands.state.
const (
	CommandStatePending = "pending"
	CommandStateSent    = "sent"
	CommandStateAcked   = "acked"
	CommandStateExpired = "expired"
	CommandStateFailed  = "failed"
)

const (
	defaultCommandTimeout            = 30 * time.Second
	defaultExecutionHeartbeatTimeout = 60 * time.Second
	extensionTaskSeparator           = "::"
)

// Errors returned by the task command store.
var (
	ErrTaskCommandNotFound = errors.New("task command not found")
	ErrTaskCommandConflict = errors.New("task command id conflict")
)

// CommandTransport sends extension protocol frames such as collect.cancel.
type CommandTransport interface {
	Send(v any) error
}

type commandTransportStatus interface {
	Status() channel.ExtensionStatus
}

// TaskCommand is a persisted command row for a task execution.
type TaskCommand struct {
	ID          string          `json:"id"`
	TaskID      string          `json:"taskId"`
	AttemptID   string          `json:"attemptId,omitempty"`
	ExecutionID string          `json:"executionId,omitempty"`
	Type        string          `json:"type"`
	Payload     json.RawMessage `json:"payload,omitempty"`
	State       string          `json:"state"`
	CreatedAt   string          `json:"createdAt"`
	SentAt      *string         `json:"sentAt,omitempty"`
	AckedAt     *string         `json:"ackedAt,omitempty"`
	ExpiresAt   *string         `json:"expiresAt,omitempty"`
}

// TaskCommandInput describes a command to persist.
type TaskCommandInput struct {
	ID          string
	TaskID      string
	AttemptID   string
	ExecutionID string
	Type        string
	Payload     any
	CreatedAt   string
	ExpiresAt   string
}

// TaskCommandRequest dispatches a command to every active execution of a task.
type TaskCommandRequest struct {
	TaskID      string
	CommandType string
	Payload     any
	CommandID   string
	ExecutionID string
	ExpiresAt   string
}

type commandTarget struct {
	ID        string
	AttemptID string
	Platform  string
}

type commandCreateSpec struct {
	TaskID      string
	AttemptID   string
	ExecutionID string
	Platform    string
	CommandType string
	Payload     any
	ExplicitID  string
	CreatedAt   string
	ExpiresAt   string
}

const taskCommandColumns = `id, task_id, attempt_id, execution_id, command_type,
	payload_json, state, created_at, sent_at, acked_at, expires_at`

func normalizeCommandType(commandType string) string {
	switch strings.TrimSpace(commandType) {
	case "cancel", "collect.cancel", "task.cancel":
		return CommandTypeCancel
	case "pause", "collect.pause", "task.pause":
		return CommandTypePause
	case "resume", "collect.resume", "task.resume":
		return CommandTypeResume
	default:
		return strings.TrimSpace(commandType)
	}
}

func extensionTargetID(taskID, platform string) string {
	platform = strings.TrimSpace(platform)
	if platform == "" {
		return taskID
	}
	return taskID + extensionTaskSeparator + platform
}

func scanTaskCommand(scanner interface{ Scan(...any) error }) (*TaskCommand, error) {
	var (
		cmd                        TaskCommand
		payloadJSON                string
		sentAt, ackedAt, expiresAt sql.NullString
	)
	if err := scanner.Scan(
		&cmd.ID, &cmd.TaskID, &cmd.AttemptID, &cmd.ExecutionID, &cmd.Type,
		&payloadJSON, &cmd.State, &cmd.CreatedAt, &sentAt, &ackedAt, &expiresAt,
	); err != nil {
		return nil, err
	}
	if strings.TrimSpace(payloadJSON) == "" {
		payloadJSON = "{}"
	}
	cmd.Payload = json.RawMessage(payloadJSON)
	cmd.SentAt = nullStr(sentAt)
	cmd.AckedAt = nullStr(ackedAt)
	cmd.ExpiresAt = nullStr(expiresAt)
	return &cmd, nil
}

func getTaskCommandQuery(ctx context.Context, queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, query string, args ...any) (*TaskCommand, error) {
	cmd, err := scanTaskCommand(queryer.QueryRowContext(ctx, query, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrTaskCommandNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("taskengine: query task command: %w", err)
	}
	return cmd, nil
}

// GetTaskCommand loads one persisted command by id.
func (e *Engine) GetTaskCommand(ctx context.Context, id string) (*TaskCommand, error) {
	return getTaskCommandQuery(ctx, e.db,
		"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE id = ?", id)
}

// ListTaskCommands returns a task's commands oldest first.
func (e *Engine) ListTaskCommands(ctx context.Context, taskID string) ([]TaskCommand, error) {
	rows, err := e.db.QueryContext(ctx,
		"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE task_id = ? ORDER BY created_at ASC, rowid ASC",
		taskID)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list task commands: %w", err)
	}
	defer rows.Close()
	commands := make([]TaskCommand, 0)
	for rows.Next() {
		cmd, scanErr := scanTaskCommand(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("taskengine: scan task command: %w", scanErr)
		}
		commands = append(commands, *cmd)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("taskengine: iterate task commands: %w", err)
	}
	return commands, nil
}

// ListPendingTaskCommands returns commands that have not been delivered yet.
func (e *Engine) ListPendingTaskCommands(ctx context.Context) ([]TaskCommand, error) {
	rows, err := e.db.QueryContext(ctx,
		"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE state = ? ORDER BY created_at ASC, rowid ASC",
		CommandStatePending)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list pending task commands: %w", err)
	}
	defer rows.Close()
	return scanTaskCommands(rows)
}

// ListDueTaskCommands returns pending/sent commands whose expiry is at or
// before now.
func (e *Engine) ListDueTaskCommands(ctx context.Context, now time.Time) ([]TaskCommand, error) {
	if now.IsZero() {
		now = e.nowTime()
	}
	nowStr := now.UTC().Format(isoLayout)
	rows, err := e.db.QueryContext(ctx,
		"SELECT "+taskCommandColumns+` FROM task_execution_commands
		 WHERE state IN (?, ?) AND expires_at IS NOT NULL AND expires_at <= ?
		 ORDER BY created_at ASC, rowid ASC`,
		CommandStatePending, CommandStateSent, nowStr)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list due task commands: %w", err)
	}
	defer rows.Close()
	return scanTaskCommands(rows)
}

func scanTaskCommands(rows *sql.Rows) ([]TaskCommand, error) {
	defer rows.Close()
	commands := make([]TaskCommand, 0)
	for rows.Next() {
		cmd, err := scanTaskCommand(rows)
		if err != nil {
			return nil, fmt.Errorf("taskengine: scan task command: %w", err)
		}
		commands = append(commands, *cmd)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("taskengine: iterate task commands: %w", err)
	}
	return commands, nil
}

func buildCommandPayload(taskID, platform, commandID, attemptID, executionID string, extra any) (json.RawMessage, error) {
	payload := make(map[string]any)
	if extra != nil {
		raw, err := json.Marshal(extra)
		if err != nil {
			return nil, fmt.Errorf("taskengine: marshal command payload: %w", err)
		}
		var merged map[string]any
		if err := json.Unmarshal(raw, &merged); err == nil {
			for key, value := range merged {
				payload[key] = value
			}
		} else {
			payload["payload"] = extra
		}
	}
	payload["taskId"] = extensionTargetID(taskID, platform)
	payload["commandId"] = commandID
	payload["platform"] = platform
	payload["attemptId"] = attemptID
	payload["executionId"] = executionID
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("taskengine: marshal command payload: %w", err)
	}
	return json.RawMessage(raw), nil
}

func insertTaskEventTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID, eventType string,
	data any,
	level, now string,
) error {
	dataJSON, err := marshalJSON(data)
	if err != nil {
		return fmt.Errorf("taskengine: marshal task event data: %w", err)
	}
	stored := storedTaskEvent{
		Level: level,
		Data:  json.RawMessage(dataJSON),
	}
	payloadJSON, err := encodeStoredTaskEvent(stored)
	if err != nil {
		return err
	}
	return insertTaskExecutionEventTx(ctx, tx, newTaskID("evt"),
		taskID, attemptID, executionID, eventType, payloadJSON, now)
}

func insertCommandEventTx(
	ctx context.Context,
	tx *sql.Tx,
	cmd *TaskCommand,
	eventType, now string,
) error {
	data := map[string]any{
		"commandId":   cmd.ID,
		"commandType": cmd.Type,
		"executionId": cmd.ExecutionID,
		"attemptId":   cmd.AttemptID,
		"state":       cmd.State,
	}
	if len(cmd.Payload) > 0 {
		data["payload"] = json.RawMessage(cmd.Payload)
	}
	return insertTaskEventTx(ctx, tx, cmd.TaskID, cmd.AttemptID, cmd.ExecutionID,
		eventType, data, "info", now)
}

func createTaskCommandTx(ctx context.Context, tx *sql.Tx, cmd TaskCommand, now string) (*TaskCommand, bool, error) {
	if cmd.ID != "" {
		existing, err := getTaskCommandQuery(ctx, tx,
			"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE id = ?", cmd.ID)
		if err == nil {
			if existing.TaskID != cmd.TaskID || existing.Type != cmd.Type {
				return nil, false, ErrTaskCommandConflict
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrTaskCommandNotFound) {
			return nil, false, err
		}
	} else {
		cmd.ID = newTaskID("cmd")
	}
	if cmd.Payload == nil {
		cmd.Payload = json.RawMessage("{}")
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO task_execution_commands (
			id, task_id, attempt_id, execution_id, command_type,
			payload_json, state, created_at, expires_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		cmd.ID, cmd.TaskID, cmd.AttemptID, cmd.ExecutionID, cmd.Type,
		string(cmd.Payload), cmd.State, cmd.CreatedAt, cmd.ExpiresAt)
	if err != nil {
		return nil, false, fmt.Errorf("taskengine: insert task command: %w", err)
	}
	if err := insertCommandEventTx(ctx, tx, &cmd, "task.command.created", now); err != nil {
		return nil, false, err
	}
	return &cmd, true, nil
}

func (e *Engine) createExecutionCommandTx(
	ctx context.Context,
	tx *sql.Tx,
	spec commandCreateSpec,
) (*TaskCommand, bool, error) {
	cmdType := normalizeCommandType(spec.CommandType)
	if cmdType == "" {
		return nil, false, errors.New("taskengine: command type is required")
	}
	if spec.ExplicitID != "" {
		existing, err := getTaskCommandQuery(ctx, tx,
			"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE id = ?", spec.ExplicitID)
		if err == nil {
			if existing.TaskID != spec.TaskID || existing.Type != cmdType {
				return nil, false, ErrTaskCommandConflict
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrTaskCommandNotFound) {
			return nil, false, err
		}
	} else {
		existing, err := getTaskCommandQuery(ctx, tx,
			"SELECT "+taskCommandColumns+` FROM task_execution_commands
			 WHERE execution_id = ? AND command_type = ? AND state IN (?, ?)
			 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
			spec.ExecutionID, cmdType, CommandStatePending, CommandStateSent)
		if err == nil {
			return existing, false, nil
		}
		if !errors.Is(err, ErrTaskCommandNotFound) {
			return nil, false, err
		}
	}
	now := spec.CreatedAt
	if now == "" {
		now = e.nowStamp()
	}
	expiresAt := spec.ExpiresAt
	if expiresAt == "" {
		expiresAt = e.nowTime().Add(e.commandTimeoutOrDefault()).Format(isoLayout)
	}
	cmdID := spec.ExplicitID
	if cmdID == "" {
		cmdID = newTaskID("cmd")
	}
	payload, err := buildCommandPayload(spec.TaskID, spec.Platform, cmdID,
		spec.AttemptID, spec.ExecutionID, spec.Payload)
	if err != nil {
		return nil, false, err
	}
	cmd := TaskCommand{
		ID:          cmdID,
		TaskID:      spec.TaskID,
		AttemptID:   spec.AttemptID,
		ExecutionID: spec.ExecutionID,
		Type:        cmdType,
		Payload:     payload,
		State:       CommandStatePending,
		CreatedAt:   now,
		ExpiresAt:   &expiresAt,
	}
	return createTaskCommandTx(ctx, tx, cmd, now)
}

// CreateTaskCommand persists a command idempotently by command id. The
// command starts pending until sent by a transport.
func (e *Engine) CreateTaskCommand(ctx context.Context, input TaskCommandInput) (*TaskCommand, error) {
	taskID := strings.TrimSpace(input.TaskID)
	if taskID == "" {
		return nil, errors.New("taskengine: task id is required")
	}
	cmdType := normalizeCommandType(input.Type)
	if cmdType == "" {
		return nil, errors.New("taskengine: command type is required")
	}
	payloadRaw := json.RawMessage("{}")
	if input.Payload != nil {
		serialized, err := marshalJSON(input.Payload)
		if err != nil {
			return nil, fmt.Errorf("taskengine: marshal task command payload: %w", err)
		}
		payloadRaw = json.RawMessage(serialized)
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin create command tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	now := input.CreatedAt
	if now == "" {
		now = e.nowStamp()
	}
	_, attemptID, executionID, err := resolveEventContextTx(ctx, tx, taskID, input.AttemptID, input.ExecutionID, now)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, err
	}
	expiresAt := input.ExpiresAt
	if expiresAt == "" {
		expiresAt = e.nowTime().Add(e.commandTimeoutOrDefault()).Format(isoLayout)
	}
	cmd := TaskCommand{
		ID:          strings.TrimSpace(input.ID),
		TaskID:      taskID,
		AttemptID:   attemptID,
		ExecutionID: executionID,
		Type:        cmdType,
		Payload:     payloadRaw,
		State:       CommandStatePending,
		CreatedAt:   now,
		ExpiresAt:   &expiresAt,
	}
	created, _, err := createTaskCommandTx(ctx, tx, cmd, now)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit create command: %w", err)
	}
	return e.GetTaskCommand(ctx, created.ID)
}

func activeExecutionTargetsTx(ctx context.Context, tx *sql.Tx, taskID string) ([]commandTarget, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, attempt_id, platform
		FROM task_executions
		WHERE task_id = ? AND execution_type <> 'task'
		  AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')
		ORDER BY created_at ASC, rowid ASC`, taskID)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list active executions: %w", err)
	}
	defer rows.Close()
	targets := make([]commandTarget, 0)
	for rows.Next() {
		var target commandTarget
		if err := rows.Scan(&target.ID, &target.AttemptID, &target.Platform); err != nil {
			return nil, fmt.Errorf("taskengine: scan active execution: %w", err)
		}
		targets = append(targets, target)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("taskengine: iterate active executions: %w", err)
	}
	return targets, nil
}

func (e *Engine) commandEnvelope(cmd *TaskCommand) (channel.MessageEnvelope, error) {
	msgType := strings.TrimSpace(cmd.Type)
	if !strings.HasPrefix(msgType, "collect.") {
		msgType = "collect." + normalizeCommandType(msgType)
	}
	data := cmd.Payload
	if len(data) == 0 {
		data = json.RawMessage("{}")
	}
	correlationID := ""
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err == nil {
		if taskID, ok := payload["taskId"].(string); ok {
			correlationID = taskID
		}
	}
	return channel.MessageEnvelope{
		ID:            newTaskID("env"),
		Version:       "1",
		Type:          msgType,
		Timestamp:     e.nowTime().Format(time.RFC3339),
		Source:        "desktop",
		Target:        "extension",
		CorrelationID: correlationID,
		Data:          data,
	}, nil
}

func (e *Engine) deliverTaskCommands(ctx context.Context, commands []*TaskCommand) ([]*TaskCommand, error) {
	if len(commands) == 0 {
		return nil, nil
	}
	transport := e.commandTransportSnapshot()
	if transport == nil {
		return commands, nil
	}
	if statusTransport, ok := transport.(commandTransportStatus); ok {
		if !statusTransport.Status().Connected {
			return commands, nil
		}
	}
	delivered := make([]*TaskCommand, 0, len(commands))
	for _, cmd := range commands {
		if cmd == nil {
			continue
		}
		updated := cmd
		if cmd.State == CommandStatePending {
			envelope, err := e.commandEnvelope(cmd)
			if err != nil {
				return delivered, err
			}
			if sendErr := transport.Send(envelope); sendErr == nil {
				marked, markErr := e.MarkTaskCommandSent(ctx, cmd.ID, e.nowTime())
				if markErr != nil {
					return delivered, markErr
				}
				updated = marked
			}
		}
		delivered = append(delivered, updated)
	}
	return delivered, nil
}

// DispatchTaskCommand persists and sends a command to every active execution
// of the task. When there is no transport or no active execution it is a
// no-op so callers can keep their direct state-transition fallback.
func (e *Engine) DispatchTaskCommand(ctx context.Context, req TaskCommandRequest) ([]TaskCommand, error) {
	taskID := strings.TrimSpace(req.TaskID)
	if taskID == "" {
		return nil, errors.New("taskengine: task id is required")
	}
	cmdType := normalizeCommandType(req.CommandType)
	if cmdType == "" {
		return nil, errors.New("taskengine: command type is required")
	}
	if e.commandTransportSnapshot() == nil {
		return nil, nil
	}
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin dispatch command tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM tasks WHERE id = ?`, taskID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, fmt.Errorf("taskengine: lookup task for command: %w", err)
	}
	targets, err := activeExecutionTargetsTx(ctx, tx, taskID)
	if err != nil {
		return nil, err
	}
	if req.ExecutionID != "" {
		filtered := targets[:0]
		for _, target := range targets {
			if target.ID == req.ExecutionID {
				filtered = append(filtered, target)
			}
		}
		targets = filtered
	}
	if len(targets) == 0 {
		return nil, nil
	}
	nowTime := e.nowTime()
	now := nowTime.Format(isoLayout)
	expiresAt := req.ExpiresAt
	if expiresAt == "" {
		expiresAt = nowTime.Add(e.commandTimeoutOrDefault()).Format(isoLayout)
	}
	commands := make([]*TaskCommand, 0, len(targets))
	for i, target := range targets {
		explicitID := ""
		if i == 0 {
			explicitID = strings.TrimSpace(req.CommandID)
		}
		cmd, _, createErr := e.createExecutionCommandTx(ctx, tx, commandCreateSpec{
			TaskID:      taskID,
			AttemptID:   target.AttemptID,
			ExecutionID: target.ID,
			Platform:    target.Platform,
			CommandType: cmdType,
			Payload:     req.Payload,
			ExplicitID:  explicitID,
			CreatedAt:   now,
			ExpiresAt:   expiresAt,
		})
		if createErr != nil {
			return nil, createErr
		}
		commands = append(commands, cmd)
	}
	switch cmdType {
	case CommandTypePause:
		for _, target := range targets {
			if _, execErr := tx.ExecContext(ctx, `
				UPDATE task_executions
				SET status = 'paused', updated_at = ?
				WHERE id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
				now, target.ID); execErr != nil {
				return nil, fmt.Errorf("taskengine: mark execution paused: %w", execErr)
			}
		}
	case CommandTypeResume:
		for _, target := range targets {
			if _, execErr := tx.ExecContext(ctx, `
				UPDATE task_executions
				SET status = 'running', started_at = COALESCE(started_at, ?),
					last_heartbeat_at = ?, updated_at = ?
				WHERE id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
				now, now, now, target.ID); execErr != nil {
				return nil, fmt.Errorf("taskengine: mark execution running: %w", execErr)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit dispatch command: %w", err)
	}
	delivered, err := e.deliverTaskCommands(ctx, commands)
	if err != nil {
		return nil, err
	}
	result := make([]TaskCommand, 0, len(delivered))
	for _, cmd := range delivered {
		if cmd != nil {
			result = append(result, *cmd)
		}
	}
	return result, nil
}

func (e *Engine) transitionTaskCommand(
	ctx context.Context,
	id, targetState, eventType string,
	at time.Time,
) (*TaskCommand, error) {
	if at.IsZero() {
		at = e.nowTime()
	}
	now := at.UTC().Format(isoLayout)
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin command transition tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	cmd, err := getTaskCommandQuery(ctx, tx,
		"SELECT "+taskCommandColumns+" FROM task_execution_commands WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	var res sql.Result
	switch targetState {
	case CommandStateSent:
		res, err = tx.ExecContext(ctx, `
			UPDATE task_execution_commands
			SET state = ?, sent_at = COALESCE(sent_at, ?)
			WHERE id = ? AND state = ?`,
			CommandStateSent, now, id, CommandStatePending)
	case CommandStateAcked:
		res, err = tx.ExecContext(ctx, `
			UPDATE task_execution_commands
			SET state = ?, acked_at = COALESCE(acked_at, ?)
			WHERE id = ? AND state IN (?, ?)`,
			CommandStateAcked, now, id, CommandStatePending, CommandStateSent)
	case CommandStateExpired:
		res, err = tx.ExecContext(ctx, `
			UPDATE task_execution_commands SET state = ?
			WHERE id = ? AND state IN (?, ?)`,
			CommandStateExpired, id, CommandStatePending, CommandStateSent)
	case CommandStateFailed:
		res, err = tx.ExecContext(ctx, `
			UPDATE task_execution_commands SET state = ?
			WHERE id = ? AND state IN (?, ?)`,
			CommandStateFailed, id, CommandStatePending, CommandStateSent)
	default:
		return nil, fmt.Errorf("taskengine: unsupported command state %q", targetState)
	}
	if err != nil {
		return nil, fmt.Errorf("taskengine: update command state: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("taskengine: command rows affected: %w", err)
	}
	if affected > 0 {
		cmd.State = targetState
		switch targetState {
		case CommandStateSent:
			if cmd.SentAt == nil {
				cmd.SentAt = &now
			}
		case CommandStateAcked:
			if cmd.AckedAt == nil {
				cmd.AckedAt = &now
			}
		}
		if err := insertCommandEventTx(ctx, tx, cmd, eventType, now); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("taskengine: commit command transition: %w", err)
	}
	updated, err := e.GetTaskCommand(ctx, id)
	if err != nil {
		return nil, err
	}
	if affected > 0 && updated.Type == CommandTypeCancel &&
		(targetState == CommandStateAcked || targetState == CommandStateExpired || targetState == CommandStateFailed) {
		if _, convergeErr := e.convergeCancelRequestedTask(ctx, updated.TaskID, at); convergeErr != nil {
			return nil, convergeErr
		}
		if reloaded, getErr := e.GetTaskCommand(ctx, id); getErr == nil {
			updated = reloaded
		}
	}
	return updated, nil
}

// MarkTaskCommandSent marks a pending command as sent.
func (e *Engine) MarkTaskCommandSent(ctx context.Context, id string, at time.Time) (*TaskCommand, error) {
	return e.transitionTaskCommand(ctx, id, CommandStateSent, "task.command.sent", at)
}

// MarkTaskCommandAcked marks a command acknowledged and converges cancellation.
func (e *Engine) MarkTaskCommandAcked(ctx context.Context, id string, at time.Time) (*TaskCommand, error) {
	return e.transitionTaskCommand(ctx, id, CommandStateAcked, "task.command.acked", at)
}

// AcknowledgeTaskCommand is an alias for MarkTaskCommandAcked.
func (e *Engine) AcknowledgeTaskCommand(ctx context.Context, id string, at time.Time) (*TaskCommand, error) {
	return e.MarkTaskCommandAcked(ctx, id, at)
}

// MarkTaskCommandExpired marks a pending/sent command expired.
func (e *Engine) MarkTaskCommandExpired(ctx context.Context, id string, at time.Time) (*TaskCommand, error) {
	return e.transitionTaskCommand(ctx, id, CommandStateExpired, "task.command.expired", at)
}

// MarkTaskCommandFailed marks a pending/sent command failed.
func (e *Engine) MarkTaskCommandFailed(ctx context.Context, id string, at time.Time) (*TaskCommand, error) {
	return e.transitionTaskCommand(ctx, id, CommandStateFailed, "task.command.failed", at)
}

// ResendPendingTaskCommands retries delivery of pending commands that have not
// expired yet.
func (e *Engine) ResendPendingTaskCommands(ctx context.Context, now time.Time) error {
	if now.IsZero() {
		now = e.nowTime()
	}
	transport := e.commandTransportSnapshot()
	if transport == nil {
		return nil
	}
	if statusTransport, ok := transport.(commandTransportStatus); ok && !statusTransport.Status().Connected {
		return nil
	}
	nowStr := now.UTC().Format(isoLayout)
	rows, err := e.db.QueryContext(ctx,
		"SELECT "+taskCommandColumns+` FROM task_execution_commands
		 WHERE state = ? AND (expires_at IS NULL OR expires_at > ?)
		 ORDER BY created_at ASC, rowid ASC`, CommandStatePending, nowStr)
	if err != nil {
		return fmt.Errorf("taskengine: list resendable commands: %w", err)
	}
	commands, err := scanTaskCommands(rows)
	if err != nil {
		return err
	}
	for i := range commands {
		cmd := &commands[i]
		envelope, envErr := e.commandEnvelope(cmd)
		if envErr != nil {
			continue
		}
		if sendErr := transport.Send(envelope); sendErr == nil {
			if _, markErr := e.MarkTaskCommandSent(ctx, cmd.ID, now); markErr != nil {
				return markErr
			}
		}
	}
	return nil
}

// ReconcileCommands resends deliverable pending commands, expires commands
// past their deadline, records task.command.expired, and converges
// cancel_requested tasks once every cancel command is acked/expired/failed.
func (e *Engine) ReconcileCommands(ctx context.Context, now time.Time) error {
	if now.IsZero() {
		now = e.nowTime()
	}
	if err := e.ResendPendingTaskCommands(ctx, now); err != nil {
		return err
	}
	nowStr := now.UTC().Format(isoLayout)
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("taskengine: begin reconcile commands tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx,
		"SELECT "+taskCommandColumns+` FROM task_execution_commands
		 WHERE state IN (?, ?) AND expires_at IS NOT NULL AND expires_at <= ?
		 ORDER BY created_at ASC, rowid ASC`,
		CommandStatePending, CommandStateSent, nowStr)
	if err != nil {
		return fmt.Errorf("taskengine: query expiring commands: %w", err)
	}
	due, err := scanTaskCommands(rows)
	if err != nil {
		return err
	}
	taskIDs := make(map[string]struct{})
	for i := range due {
		cmd := due[i]
		res, execErr := tx.ExecContext(ctx, `
			UPDATE task_execution_commands SET state = ?
			WHERE id = ? AND state IN (?, ?)`,
			CommandStateExpired, cmd.ID, CommandStatePending, CommandStateSent)
		if execErr != nil {
			return fmt.Errorf("taskengine: expire task command: %w", execErr)
		}
		affected, rowsErr := res.RowsAffected()
		if rowsErr != nil {
			return fmt.Errorf("taskengine: expire command rows: %w", rowsErr)
		}
		if affected == 0 {
			continue
		}
		cmd.State = CommandStateExpired
		if err := insertCommandEventTx(ctx, tx, &cmd, "task.command.expired", nowStr); err != nil {
			return err
		}
		taskIDs[cmd.TaskID] = struct{}{}
	}
	converged := make([]string, 0)
	for taskID := range taskIDs {
		didConverge, convErr := e.convergeCancelRequestedTaskTx(ctx, tx, taskID, nowStr)
		if convErr != nil {
			return convErr
		}
		if didConverge {
			converged = append(converged, taskID)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("taskengine: commit reconcile commands: %w", err)
	}
	for _, taskID := range converged {
		if err := e.EmitResearchTaskUpdated(ctx, taskID); err != nil && !errors.Is(err, ErrTaskNotFound) {
			return err
		}
	}
	return nil
}

func (e *Engine) convergeCancelRequestedTask(ctx context.Context, taskID string, at time.Time) (bool, error) {
	if at.IsZero() {
		at = e.nowTime()
	}
	now := at.UTC().Format(isoLayout)
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("taskengine: begin converge cancel tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	converged, err := e.convergeCancelRequestedTaskTx(ctx, tx, taskID, now)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("taskengine: commit converge cancel: %w", err)
	}
	if converged {
		if err := e.EmitResearchTaskUpdated(ctx, taskID); err != nil && !errors.Is(err, ErrTaskNotFound) {
			return false, err
		}
	}
	return converged, nil
}

func (e *Engine) convergeCancelRequestedTaskTx(ctx context.Context, tx *sql.Tx, taskID, now string) (bool, error) {
	var status string
	err := tx.QueryRowContext(ctx, `SELECT status FROM tasks WHERE id = ?`, taskID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("taskengine: lookup task for cancel convergence: %w", err)
	}
	if status != StatusCancelRequested {
		return false, nil
	}
	var outstanding int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM task_execution_commands
		WHERE task_id = ? AND command_type = ? AND state IN (?, ?)`,
		taskID, CommandTypeCancel, CommandStatePending, CommandStateSent).Scan(&outstanding); err != nil {
		return false, fmt.Errorf("taskengine: count outstanding cancel commands: %w", err)
	}
	if outstanding > 0 {
		return false, nil
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tasks
		SET status = ?, completed_at = COALESCE(completed_at, ?),
			cancelled_at = COALESCE(cancelled_at, ?),
			last_activity_at = ?, heartbeat_at = ?, updated_at = ?
		WHERE id = ? AND status = ?`,
		StatusCancelled, now, now, now, now, now, taskID, StatusCancelRequested); err != nil {
		return false, fmt.Errorf("taskengine: converge task cancelled: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_attempts
		SET status = 'cancelled', completed_at = COALESCE(completed_at, ?)
		WHERE task_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'partial')`, now, taskID); err != nil {
		return false, fmt.Errorf("taskengine: converge attempts cancelled: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_executions
		SET status = 'cancelled', completed_at = COALESCE(completed_at, ?), updated_at = ?
		WHERE task_id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
		now, now, taskID); err != nil {
		return false, fmt.Errorf("taskengine: converge executions cancelled: %w", err)
	}
	attemptID, executionID := latestAttemptExecutionTx(ctx, tx, taskID)
	if attemptID != "" && executionID != "" {
		if err := cancelTaskStepsTx(ctx, tx, taskID, attemptID, executionID, now); err != nil {
			return false, err
		}
		if err := insertTaskEventTx(ctx, tx, taskID, attemptID, executionID,
			"task.cancelled", map[string]any{"reason": "cancel_converged"}, "info", now); err != nil {
			return false, err
		}
	}
	return true, nil
}

func latestAttemptExecutionTx(ctx context.Context, tx *sql.Tx, taskID string) (string, string) {
	var attemptID string
	if err := tx.QueryRowContext(ctx,
		`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).
		Scan(&attemptID); err != nil {
		return "", ""
	}
	var executionID string
	if err := tx.QueryRowContext(ctx, `
		SELECT id FROM task_executions
		WHERE task_id = ? AND attempt_id = ?
		ORDER BY created_at DESC, rowid DESC LIMIT 1`, taskID, attemptID).Scan(&executionID); err != nil {
		return attemptID, ""
	}
	return attemptID, executionID
}

func cancelTaskStepsTx(ctx context.Context, tx *sql.Tx, taskID, attemptID, executionID, now string) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT execution_id, payload_json
		FROM task_execution_events
		WHERE task_id = ? AND event_type = ?
		ORDER BY created_at ASC, rowid ASC`, taskID, stepEventType)
	if err != nil {
		return fmt.Errorf("taskengine: list step snapshots for cancel: %w", err)
	}
	steps := make([]TaskStep, 0)
	index := make(map[string]int)
	for rows.Next() {
		var rowExecutionID, payloadJSON string
		if err := rows.Scan(&rowExecutionID, &payloadJSON); err != nil {
			_ = rows.Close()
			return fmt.Errorf("taskengine: scan step snapshot for cancel: %w", err)
		}
		ev := decodeStoredTaskEvent(payloadJSON)
		if ev.Step == nil {
			continue
		}
		step := storedTaskStepToTask(*ev.Step)
		if i, ok := index[step.ID]; ok {
			steps[i] = step
		} else {
			index[step.ID] = len(steps)
			steps = append(steps, step)
		}
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("taskengine: close step snapshots for cancel: %w", err)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("taskengine: iterate step snapshots for cancel: %w", err)
	}
	for _, step := range steps {
		switch step.Status {
		case StatusCompleted, StatusFailed, StatusCancelled, "partial":
			continue
		}
		step.Status = StatusCancelled
		if step.CompletedAt == nil {
			completed := now
			step.CompletedAt = &completed
		}
		if err := appendStepSnapshotTx(ctx, tx, taskID, attemptID, executionID, step, now); err != nil {
			return err
		}
	}
	return nil
}

// ExpireStaleExecutions marks executions whose heartbeat or task lease has
// expired as lost, records execution.lost events, and leaves the owning task
// recoverable. A cancel_requested task converges to cancelled once no cancel
// command remains outstanding.
func (e *Engine) ExpireStaleExecutions(ctx context.Context, now time.Time) error {
	if now.IsZero() {
		now = e.nowTime()
	}
	nowStr := now.UTC().Format(isoLayout)
	timeout := e.heartbeatTimeoutOrDefault()
	cutoff := now.Add(-timeout).UTC().Format(isoLayout)

	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("taskengine: begin expire executions tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	type staleExecution struct {
		id, taskID, attemptID, platform, status, code, message string
	}
	stale := make([]staleExecution, 0)
	rows, err := tx.QueryContext(ctx, `
		SELECT e.id, e.task_id, e.attempt_id, e.platform, e.status,
		       COALESCE(e.last_heartbeat_at, e.updated_at) AS heartbeat_at,
		       t.lease_expires_at
		FROM task_executions e
		JOIN tasks t ON t.id = e.task_id
		WHERE e.execution_type <> 'task'
		  AND e.status IN ('dispatched', 'accepted', 'running', 'cancel_requested')`)
	if err != nil {
		return fmt.Errorf("taskengine: query executions for stale check: %w", err)
	}
	for rows.Next() {
		var (
			id, taskID, attemptID, platform, status, heartbeat string
			leaseExpires                                       sql.NullString
		)
		if err := rows.Scan(&id, &taskID, &attemptID, &platform, &status, &heartbeat, &leaseExpires); err != nil {
			_ = rows.Close()
			return fmt.Errorf("taskengine: scan stale execution candidate: %w", err)
		}
		leaseExpired := leaseExpires.Valid && leaseExpires.String != "" && leaseExpires.String <= nowStr
		heartbeatExpired := heartbeat != "" && heartbeat <= cutoff
		if !heartbeatExpired && !leaseExpired {
			continue
		}
		code := "EXECUTION_HEARTBEAT_TIMEOUT"
		message := "execution heartbeat expired"
		if leaseExpired && !heartbeatExpired {
			code = "EXECUTION_RUNTIME_LOST"
			message = "execution lease expired"
		}
		stale = append(stale, staleExecution{
			id: id, taskID: taskID, attemptID: attemptID,
			platform: platform, status: status, code: code, message: message,
		})
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("taskengine: close stale execution query: %w", err)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("taskengine: iterate stale executions: %w", err)
	}
	affectedTasks := make(map[string]struct{})
	for _, exec := range stale {
		res, execErr := tx.ExecContext(ctx, `
			UPDATE task_executions
			SET status = 'lost', error_code = ?, error_message = ?,
				completed_at = COALESCE(completed_at, ?), updated_at = ?
			WHERE id = ? AND status IN ('dispatched', 'accepted', 'running', 'cancel_requested')`,
			exec.code, exec.message, nowStr, nowStr, exec.id)
		if execErr != nil {
			return fmt.Errorf("taskengine: mark execution lost: %w", execErr)
		}
		n, rowsErr := res.RowsAffected()
		if rowsErr != nil {
			return fmt.Errorf("taskengine: lost execution rows: %w", rowsErr)
		}
		if n == 0 {
			continue
		}
		affectedTasks[exec.taskID] = struct{}{}
		if err := insertTaskEventTx(ctx, tx, exec.taskID, exec.attemptID, exec.id,
			"execution.lost", map[string]any{
				"executionId": exec.id,
				"platform":    exec.platform,
				"code":        exec.code,
				"message":     exec.message,
			}, "warning", nowStr); err != nil {
			return err
		}
		cmdRows, cmdErr := tx.QueryContext(ctx,
			"SELECT "+taskCommandColumns+`
			 FROM task_execution_commands
			 WHERE execution_id = ? AND state IN (?, ?)
			 ORDER BY created_at ASC, rowid ASC`,
			exec.id, CommandStatePending, CommandStateSent)
		if cmdErr != nil {
			return fmt.Errorf("taskengine: query commands for lost execution: %w", cmdErr)
		}
		lostCommands, scanErr := scanTaskCommands(cmdRows)
		if scanErr != nil {
			return scanErr
		}
		for i := range lostCommands {
			cmd := lostCommands[i]
			if _, execErr := tx.ExecContext(ctx,
				`UPDATE task_execution_commands SET state = ? WHERE id = ? AND state IN (?, ?)`,
				CommandStateFailed, cmd.ID, CommandStatePending, CommandStateSent); execErr != nil {
				return fmt.Errorf("taskengine: fail lost execution command: %w", execErr)
			}
			cmd.State = CommandStateFailed
			if err := insertCommandEventTx(ctx, tx, &cmd, "task.command.failed", nowStr); err != nil {
				return err
			}
		}
	}
	for taskID := range affectedTasks {
		if _, err := e.convergeCancelRequestedTaskTx(ctx, tx, taskID, nowStr); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("taskengine: commit expire executions: %w", err)
	}
	return nil
}

// Reconcile runs both command and execution reconciliation at now.
func (e *Engine) Reconcile(ctx context.Context, now time.Time) error {
	if err := e.ExpireStaleExecutions(ctx, now); err != nil {
		return err
	}
	return e.ReconcileCommands(ctx, now)
}
