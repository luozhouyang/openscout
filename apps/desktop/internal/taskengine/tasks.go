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
)

const isoLayout = "2006-01-02T15:04:05.000Z"

// Business task statuses persisted in task_jobs.status.
const (
	StatusQueued    = "queued"
	StatusScheduled = "scheduled"
	StatusRetrying  = "retrying"
	StatusRunning   = "running"
	StatusCompleted = "completed"
	StatusFailed    = "failed"
	StatusCancelled = "cancelled"
)

// ErrStepNotFound is returned when a task step id does not exist.
var ErrStepNotFound = errors.New("task step not found")

// TaskRecord maps a row of task_jobs.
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

// TaskStep maps a row of task_job_steps.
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

// TaskEvent maps a row of task_job_events.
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
	ID        string
	TaskID    string
	AttemptID string
	At        string
	Level     string
	Type      string
	Code      string
	Message   string
	Stage     string
	PageIndex *int
	URL       string
	Data      any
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

// CreateTask inserts task_jobs and its River job in one transaction. If River
// rejects the job, the business row is rolled back as well.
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
		INSERT INTO task_jobs(id, kind, name, status, payload_json, progress, last_activity_at, created_at)
		VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
		taskID, kind, name, StatusQueued, payloadJSON, now, now); err != nil {
		return nil, fmt.Errorf("taskengine: insert task: %w", err)
	}

	opts := input.InsertOpts
	if opts == nil {
		opts = &river.InsertOpts{}
	}
	if opts.MaxAttempts == 0 {
		opts.MaxAttempts = e.attempts
	}
	if opts.Queue == "" {
		opts.Queue = river.QueueDefault
	}
	jobResult, err := e.river.InsertTx(ctx, tx, input.JobArgs, opts)
	if err != nil {
		return nil, fmt.Errorf("taskengine: insert river job: %w", err)
	}
	if jobResult == nil || jobResult.Job == nil {
		return nil, errors.New("taskengine: river returned empty job result")
	}
	if _, err := tx.ExecContext(ctx, `UPDATE task_jobs SET river_job_id = ? WHERE id = ?`, jobResult.Job.ID, taskID); err != nil {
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

// GetTask loads a business task by id.
func (e *Engine) GetTask(ctx context.Context, taskID string) (*TaskRecord, error) {
	row := e.db.QueryRowContext(ctx, `
		SELECT id, kind, name, status, payload_json, progress,
			started_at, completed_at, last_failure_json, last_stage,
			last_progress_message, last_activity_at, next_attempt_at,
			attempt_count, lease_owner, lease_expires_at, heartbeat_at, created_at,
			river_job_id
		FROM task_jobs WHERE id = ?`, taskID)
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
			UPDATE task_jobs
			SET progress = ?, last_stage = ?, last_progress_message = ?,
				last_activity_at = ?, heartbeat_at = ?
			WHERE id = ?`, progress, stage, msg, now, now, taskID)
	} else {
		_, err = e.db.ExecContext(ctx, `
			UPDATE task_jobs
			SET progress = ?, last_stage = ?, last_activity_at = ?, heartbeat_at = ?
			WHERE id = ?`, progress, stage, now, now, taskID)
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
		UPDATE task_jobs
		SET status = ?, last_activity_at = ?, heartbeat_at = ?,
			completed_at = CASE WHEN ? IN (?, ?, ?) THEN COALESCE(completed_at, ?) ELSE completed_at END
		WHERE id = ?`,
		status, now, now, status, StatusCompleted, StatusFailed, StatusCancelled, now, taskID)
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
	if e.sink != nil {
		e.sink.Emit(name, payload)
	}
}

// StartTaskStep creates a running step row for a task.
func (e *Engine) StartTaskStep(ctx context.Context, taskID, name string, input ...any) (*TaskStep, error) {
	id := newID()
	now := nowISO()
	var inputJSON sql.NullString
	if len(input) > 0 && input[0] != nil {
		s, err := marshalJSON(input[0])
		if err != nil {
			return nil, fmt.Errorf("taskengine: marshal step input: %w", err)
		}
		inputJSON = sql.NullString{String: s, Valid: true}
	}
	_, err := e.db.ExecContext(ctx, `
		INSERT INTO task_job_steps(id, job_id, name, status, input_json, started_at, retry_count, created_at)
		VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
		id, taskID, name, StatusRunning, inputJSON, now, now)
	if err != nil {
		return nil, fmt.Errorf("taskengine: start task step: %w", err)
	}
	step := &TaskStep{
		ID:         id,
		TaskID:     taskID,
		Name:       name,
		Status:     StatusRunning,
		StartedAt:  &now,
		RetryCount: 0,
		CreatedAt:  now,
	}
	if inputJSON.Valid {
		step.Input = json.RawMessage(inputJSON.String)
	}
	return step, nil
}

// CompleteTaskStep marks a step completed.
func (e *Engine) CompleteTaskStep(ctx context.Context, stepID string, output ...any) error {
	now := nowISO()
	var outputJSON sql.NullString
	if len(output) > 0 && output[0] != nil {
		s, err := marshalJSON(output[0])
		if err != nil {
			return fmt.Errorf("taskengine: marshal step output: %w", err)
		}
		outputJSON = sql.NullString{String: s, Valid: true}
	}
	res, err := e.db.ExecContext(ctx, `
		UPDATE task_job_steps
		SET status = ?, output_json = ?, completed_at = ?, error = NULL, error_code = NULL
		WHERE id = ?`, StatusCompleted, outputJSON, now, stepID)
	if err != nil {
		return fmt.Errorf("taskengine: complete task step: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrStepNotFound
	}
	return nil
}

// FailTaskStep marks a step failed and records the error/failure payload.
func (e *Engine) FailTaskStep(ctx context.Context, stepID string, stepErr error, failure ...any) error {
	now := nowISO()
	msg := ""
	if stepErr != nil {
		msg = stepErr.Error()
	}
	var failureJSON sql.NullString
	if len(failure) > 0 && failure[0] != nil {
		s, err := marshalJSON(failure[0])
		if err != nil {
			return fmt.Errorf("taskengine: marshal step failure: %w", err)
		}
		failureJSON = sql.NullString{String: s, Valid: true}
	} else if msg != "" {
		f, _ := json.Marshal(map[string]any{"error": msg, "at": now})
		failureJSON = sql.NullString{String: string(f), Valid: true}
	}
	res, err := e.db.ExecContext(ctx, `
		UPDATE task_job_steps
		SET status = ?, error = ?, failure_json = ?, completed_at = ?
		WHERE id = ?`, StatusFailed, msg, failureJSON, now, stepID)
	if err != nil {
		return fmt.Errorf("taskengine: fail task step: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrStepNotFound
	}
	return nil
}

// ListSteps returns a task's steps ordered by creation time.
func (e *Engine) ListSteps(ctx context.Context, taskID string) ([]TaskStep, error) {
	rows, err := e.db.QueryContext(ctx, `
		SELECT id, job_id, name, status, input_json, output_json,
			started_at, completed_at, error, error_code, failure_json,
			retry_count, created_at
		FROM task_job_steps WHERE job_id = ? ORDER BY created_at ASC, id ASC`, taskID)
	if err != nil {
		return nil, fmt.Errorf("taskengine: list steps: %w", err)
	}
	defer rows.Close()
	var steps []TaskStep
	for rows.Next() {
		var (
			s                                         TaskStep
			input, output, failure                    sql.NullString
			startedAt, completedAt, errMsg, errorCode sql.NullString
		)
		if err := rows.Scan(&s.ID, &s.TaskID, &s.Name, &s.Status, &input, &output,
			&startedAt, &completedAt, &errMsg, &errorCode, &failure,
			&s.RetryCount, &s.CreatedAt); err != nil {
			return nil, fmt.Errorf("taskengine: scan step: %w", err)
		}
		s.Input = rawOrNil(input)
		s.Output = rawOrNil(output)
		s.StartedAt = nullStr(startedAt)
		s.CompletedAt = nullStr(completedAt)
		s.Error = nullStr(errMsg)
		s.ErrorCode = nullStr(errorCode)
		s.Failure = rawOrNil(failure)
		steps = append(steps, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("taskengine: rows steps: %w", err)
	}
	return steps, nil
}

// AddTaskEvent appends a row to task_job_events.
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
	at := input.At
	if at == "" {
		at = nowISO()
	}
	level := input.Level
	if level == "" {
		level = "info"
	}
	dataJSON, err := marshalJSON(input.Data)
	if err != nil {
		return nil, fmt.Errorf("taskengine: marshal event data: %w", err)
	}
	var attemptID sql.NullString
	if input.AttemptID != "" {
		attemptID = sql.NullString{String: input.AttemptID, Valid: true}
	}
	var code sql.NullString
	if input.Code != "" {
		code = sql.NullString{String: input.Code, Valid: true}
	}
	var message sql.NullString
	if input.Message != "" {
		message = sql.NullString{String: input.Message, Valid: true}
	}
	var stage sql.NullString
	if input.Stage != "" {
		stage = sql.NullString{String: input.Stage, Valid: true}
	}
	var url sql.NullString
	if input.URL != "" {
		url = sql.NullString{String: input.URL, Valid: true}
	}
	var pageIndex sql.NullInt64
	if input.PageIndex != nil {
		pageIndex = sql.NullInt64{Int64: int64(*input.PageIndex), Valid: true}
	}
	if _, err := e.db.ExecContext(ctx, `
		INSERT INTO task_job_events(id, job_id, attempt_id, at, level, type, code, message, stage, page_index, url, data_json)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, input.TaskID, attemptID, at, level, input.Type, code, message, stage, pageIndex, url, dataJSON); err != nil {
		return nil, fmt.Errorf("taskengine: add task event: %w", err)
	}
	ev := &TaskEvent{
		ID:     id,
		TaskID: input.TaskID,
		At:     at,
		Level:  level,
		Type:   input.Type,
		Data:   json.RawMessage(dataJSON),
	}
	ev.AttemptID = nullStr(attemptID)
	ev.Code = nullStr(code)
	ev.Message = nullStr(message)
	ev.Stage = nullStr(stage)
	if pageIndex.Valid {
		v := int(pageIndex.Int64)
		ev.PageIndex = &v
	}
	ev.URL = nullStr(url)
	return ev, nil
}

// CancelTask cancels the River job and marks the business task cancelled in a
// single transaction.
func (e *Engine) CancelTask(ctx context.Context, taskID string) (*TaskRecord, error) {
	tx, err := e.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("taskengine: begin cancel tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var riverJobID sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT river_job_id FROM task_jobs WHERE id = ?`, taskID).Scan(&riverJobID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrTaskNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("taskengine: lookup task for cancel: %w", err)
	}
	if riverJobID.Valid {
		if _, err := e.river.JobCancelTx(ctx, tx, riverJobID.Int64); err != nil && !errors.Is(err, river.ErrNotFound) {
			return nil, fmt.Errorf("taskengine: cancel river job: %w", err)
		}
	}
	now := nowISO()
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_jobs
		SET status = ?, completed_at = COALESCE(completed_at, ?), last_activity_at = ?, heartbeat_at = ?
		WHERE id = ?`, StatusCancelled, now, now, now, taskID); err != nil {
		return nil, fmt.Errorf("taskengine: mark task cancelled: %w", err)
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
