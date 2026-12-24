package repositories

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
)

// Task job kinds used by the research/collection domain. New Go tasks use
// "collection" (matching taskengine.KindCollection); legacy migrated tasks may
// still carry the TypeScript kind "research.collection".
const (
	ResearchCollectionKind       = "collection"
	ResearchCollectionLegacyKind = "research.collection"
)

const (
	researchISOLayout      = "2006-01-02T15:04:05.000Z"
	researchStepEventType  = "task.step"
	researchEventPruneSize = 200
)

// ResearchTaskRecord mirrors a tasks row plus the latest attempt's River job.
type ResearchTaskRecord struct {
	ID                  string
	Kind                string
	Name                string
	Status              string
	PayloadJSON         string
	Progress            float64
	StartedAt           *string
	CompletedAt         *string
	LastFailureJSON     *string
	LastStage           *string
	LastProgressMessage *string
	LastActivityAt      *string
	NextAttemptAt       *string
	AttemptCount        int
	LeaseOwner          *string
	LeaseExpiresAt      *string
	HeartbeatAt         *string
	CreatedAt           string
	RiverJobID          *int64
}

// ResearchTaskStepRecord mirrors a projected task step snapshot event.
type ResearchTaskStepRecord struct {
	ID          string
	TaskID      string
	Name        string
	Status      string
	InputJSON   *string
	OutputJSON  *string
	StartedAt   *string
	CompletedAt *string
	Error       *string
	ErrorCode   *string
	FailureJSON *string
	RetryCount  int
	CreatedAt   string
	// ExecutionID is an optional linkage used when updating a step event.
	ExecutionID string
}

// ResearchTaskEventRecord mirrors a projected task_execution_events row.
type ResearchTaskEventRecord struct {
	ID        string
	TaskID    string
	AttemptID *string
	At        string
	Level     string
	Type      string
	Code      *string
	Message   *string
	Stage     *string
	PageIndex *int
	URL       *string
	DataJSON  string
}

// ResearchTaskFilter narrows research task listings.
type ResearchTaskFilter struct {
	Status         string
	Statuses       []string
	Kinds          []string
	CollectionOnly bool
	Limit          int
	Offset         int
}

// Research provides SQL access to the unified tasks, task_attempts,
// task_executions and task_execution_events tables for collection tasks.
type Research struct {
	db *sql.DB
}

// ResearchTasks is an alias for Research.
type ResearchTasks = Research

// NewResearch creates a research repository backed by db.
func NewResearch(db *sql.DB) *Research {
	return &Research{db: db}
}

// NewResearchTasks creates a research repository backed by db.
func NewResearchTasks(db *sql.DB) *Research {
	return NewResearch(db)
}

const researchTaskColumns = `t.id, t.type, t.name, t.status, t.payload_json, t.progress,
	t.started_at, t.completed_at, t.last_failure_json, t.last_stage, t.last_progress_message,
	t.last_activity_at, t.next_attempt_at, t.attempt_count, t.lease_owner, t.lease_expires_at,
	t.heartbeat_at, t.created_at,
	(SELECT a.river_job_id FROM task_attempts a
	  WHERE a.task_id = t.id ORDER BY a.attempt_number DESC LIMIT 1)`

type researchStoredEvent struct {
	Level     string              `json:"level,omitempty"`
	Code      string              `json:"code,omitempty"`
	Message   string              `json:"message,omitempty"`
	Stage     string              `json:"stage,omitempty"`
	PageIndex *int                `json:"pageIndex,omitempty"`
	URL       string              `json:"url,omitempty"`
	Data      json.RawMessage     `json:"data,omitempty"`
	Step      *researchStoredStep `json:"step,omitempty"`
}

type researchStoredStep struct {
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

func researchNowISO() string {
	return time.Now().UTC().Format(researchISOLayout)
}

func researchNewID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

func researchNullStringPtr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	v := s.String
	return &v
}

func researchNullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	n := v.Int64
	return &n
}

func researchStringValue(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func researchInt64Value(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func researchRawMessage(v *string) json.RawMessage {
	if v == nil || strings.TrimSpace(*v) == "" {
		return nil
	}
	return json.RawMessage(*v)
}

func researchRawString(raw json.RawMessage) *string {
	if len(raw) == 0 {
		return nil
	}
	v := string(raw)
	return &v
}

func researchStoredStepToRecord(step researchStoredStep, executionID string) ResearchTaskStepRecord {
	rec := ResearchTaskStepRecord{
		ID:          step.ID,
		TaskID:      step.TaskID,
		Name:        step.Name,
		Status:      step.Status,
		StartedAt:   step.StartedAt,
		CompletedAt: step.CompletedAt,
		Error:       step.Error,
		ErrorCode:   step.ErrorCode,
		RetryCount:  step.RetryCount,
		CreatedAt:   step.CreatedAt,
		ExecutionID: executionID,
	}
	rec.InputJSON = researchRawString(step.Input)
	rec.OutputJSON = researchRawString(step.Output)
	rec.FailureJSON = researchRawString(step.Failure)
	return rec
}

func researchRecordToStoredStep(rec ResearchTaskStepRecord) researchStoredStep {
	return researchStoredStep{
		ID:          rec.ID,
		TaskID:      rec.TaskID,
		Name:        rec.Name,
		Status:      rec.Status,
		Input:       researchRawMessage(rec.InputJSON),
		Output:      researchRawMessage(rec.OutputJSON),
		StartedAt:   rec.StartedAt,
		CompletedAt: rec.CompletedAt,
		Error:       rec.Error,
		ErrorCode:   rec.ErrorCode,
		Failure:     researchRawMessage(rec.FailureJSON),
		RetryCount:  rec.RetryCount,
		CreatedAt:   rec.CreatedAt,
	}
}

func decodeResearchStoredEvent(payloadJSON string) researchStoredEvent {
	var ev researchStoredEvent
	if payloadJSON == "" {
		return ev
	}
	_ = json.Unmarshal([]byte(payloadJSON), &ev)
	return ev
}

func encodeResearchStoredEvent(ev researchStoredEvent) (string, error) {
	raw, err := json.Marshal(ev)
	if err != nil {
		return "", fmt.Errorf("research: encode stored event: %w", err)
	}
	return string(raw), nil
}

func defaultResearchKinds(kinds []string) []string {
	if len(kinds) > 0 {
		return kinds
	}
	return []string{ResearchCollectionKind, ResearchCollectionLegacyKind}
}

func scanResearchTask(scanner interface{ Scan(...any) error }) (*ResearchTaskRecord, error) {
	var (
		rec                                            ResearchTaskRecord
		payload                                        sql.NullString
		startedAt, completedAt, lastFailure, lastStage sql.NullString
		lastProgress, lastActivity, nextAttempt        sql.NullString
		leaseOwner, leaseExpires, heartbeat, createdAt sql.NullString
		riverJobID                                     sql.NullInt64
	)
	err := scanner.Scan(
		&rec.ID, &rec.Kind, &rec.Name, &rec.Status, &payload, &rec.Progress,
		&startedAt, &completedAt, &lastFailure, &lastStage, &lastProgress,
		&lastActivity, &nextAttempt, &rec.AttemptCount, &leaseOwner, &leaseExpires,
		&heartbeat, &createdAt, &riverJobID,
	)
	if err != nil {
		return nil, err
	}
	rec.PayloadJSON = payload.String
	if rec.PayloadJSON == "" {
		rec.PayloadJSON = "{}"
	}
	rec.StartedAt = researchNullStringPtr(startedAt)
	rec.CompletedAt = researchNullStringPtr(completedAt)
	rec.LastFailureJSON = researchNullStringPtr(lastFailure)
	rec.LastStage = researchNullStringPtr(lastStage)
	rec.LastProgressMessage = researchNullStringPtr(lastProgress)
	rec.LastActivityAt = researchNullStringPtr(lastActivity)
	rec.NextAttemptAt = researchNullStringPtr(nextAttempt)
	rec.LeaseOwner = researchNullStringPtr(leaseOwner)
	rec.LeaseExpiresAt = researchNullStringPtr(leaseExpires)
	rec.HeartbeatAt = researchNullStringPtr(heartbeat)
	rec.CreatedAt = createdAt.String
	rec.RiverJobID = researchNullInt64Ptr(riverJobID)
	return &rec, nil
}

func payloadHasCollectionMode(payloadJSON string) bool {
	var payload map[string]json.RawMessage
	if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
		return false
	}
	var mode string
	if raw, ok := payload["input"]; ok {
		var input map[string]json.RawMessage
		if err := json.Unmarshal(raw, &input); err == nil {
			if rawMode, ok := input["mode"]; ok {
				if err := json.Unmarshal(rawMode, &mode); err == nil && mode != "" {
					return true
				}
			}
		}
	}
	if rawMode, ok := payload["mode"]; ok {
		if err := json.Unmarshal(rawMode, &mode); err == nil && mode != "" {
			return true
		}
	}
	return false
}

func (r *Research) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("research repository: database is nil")
	}
	return nil
}

// resolveEventContextTx resolves (creating when absent) task, attempt and
// execution ids required by task_execution_events.
func resolveEventContextTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID, now string,
) (string, string, string, error) {
	var taskStatus string
	err := tx.QueryRowContext(ctx, `SELECT status FROM tasks WHERE id = ?`, taskID).Scan(&taskStatus)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", fmt.Errorf("task %q: %w", taskID, sql.ErrNoRows)
	}
	if err != nil {
		return "", "", "", fmt.Errorf("lookup task context: %w", err)
	}

	if attemptID != "" {
		var owner string
		err := tx.QueryRowContext(ctx, `SELECT task_id FROM task_attempts WHERE id = ?`, attemptID).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != taskID) {
			return "", "", "", fmt.Errorf("attempt %s does not belong to task %s", attemptID, taskID)
		}
		if err != nil {
			return "", "", "", fmt.Errorf("lookup attempt context: %w", err)
		}
	} else if executionID != "" {
		var ownerTask, ownerAttempt string
		err := tx.QueryRowContext(ctx, `SELECT task_id, attempt_id FROM task_executions WHERE id = ?`, executionID).
			Scan(&ownerTask, &ownerAttempt)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && ownerTask != taskID) {
			return "", "", "", fmt.Errorf("execution %s does not belong to task %s", executionID, taskID)
		}
		if err != nil {
			return "", "", "", fmt.Errorf("lookup execution context: %w", err)
		}
		attemptID = ownerAttempt
	} else {
		err := tx.QueryRowContext(ctx,
			`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`,
			taskID,
		).Scan(&attemptID)
		if errors.Is(err, sql.ErrNoRows) {
			attemptID = researchNewID("att")
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
				VALUES (?, ?, 1, 'pending', ?)`, attemptID, taskID, now); err != nil {
				return "", "", "", fmt.Errorf("create task attempt: %w", err)
			}
		} else if err != nil {
			return "", "", "", fmt.Errorf("lookup latest attempt: %w", err)
		}
	}

	if executionID != "" {
		var ownerTask, ownerAttempt string
		err := tx.QueryRowContext(ctx, `SELECT task_id, attempt_id FROM task_executions WHERE id = ?`, executionID).
			Scan(&ownerTask, &ownerAttempt)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (ownerTask != taskID || ownerAttempt != attemptID)) {
			return "", "", "", fmt.Errorf("execution %s does not belong to task %s attempt %s", executionID, taskID, attemptID)
		}
		if err != nil {
			return "", "", "", fmt.Errorf("lookup execution context: %w", err)
		}
		return taskID, attemptID, executionID, nil
	}

	err = tx.QueryRowContext(ctx,
		`SELECT id FROM task_executions WHERE task_id = ? AND attempt_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
		taskID, attemptID,
	).Scan(&executionID)
	if errors.Is(err, sql.ErrNoRows) {
		executionID = researchNewID("exec")
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO task_executions (
				id, task_id, attempt_id, execution_type, platform, collector_type,
				status, created_at, updated_at
			) VALUES (?, ?, ?, 'task', 'desktop', 'task', ?, ?, ?)`,
			executionID, taskID, attemptID, taskStatus, now, now); err != nil {
			return "", "", "", fmt.Errorf("create task execution context: %w", err)
		}
	} else if err != nil {
		return "", "", "", fmt.Errorf("lookup task execution context: %w", err)
	}
	return taskID, attemptID, executionID, nil
}

func insertStepSnapshotTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID string,
	step ResearchTaskStepRecord,
	now string,
) error {
	stored := researchRecordToStoredStep(step)
	payload, err := encodeResearchStoredEvent(researchStoredEvent{
		Level: "info",
		Stage: step.Name,
		Step:  &stored,
	})
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO task_execution_events (
			id, task_id, attempt_id, execution_id, event_type, payload_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		researchNewID("evt"), taskID, attemptID, executionID,
		researchStepEventType, payload, now); err != nil {
		return fmt.Errorf("insert step snapshot: %w", err)
	}
	return nil
}

func insertEventTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID, id, eventType, payloadJSON, createdAt string,
) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO task_execution_events (
			id, task_id, attempt_id, execution_id, event_type, payload_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		id, taskID, attemptID, executionID, eventType, payloadJSON, createdAt)
	if err != nil {
		return fmt.Errorf("insert task execution event: %w", err)
	}
	return nil
}

func normalizeResearchTaskRecord(rec ResearchTaskRecord) ResearchTaskRecord {
	if rec.Kind == "" {
		rec.Kind = ResearchCollectionKind
	}
	if rec.Status == "" {
		rec.Status = "pending"
	}
	if rec.PayloadJSON == "" {
		rec.PayloadJSON = "{}"
	}
	if rec.CreatedAt == "" {
		rec.CreatedAt = researchNowISO()
	}
	return rec
}

func insertResearchTaskTx(ctx context.Context, tx *sql.Tx, rec ResearchTaskRecord) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO tasks (
			id, type, legacy_kind, name, status, payload_json, progress,
			started_at, completed_at, last_failure_json, last_stage,
			last_progress_message, last_activity_at, next_attempt_at,
			attempt_count, lease_owner, lease_expires_at, heartbeat_at,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.Kind, rec.Kind, rec.Name, rec.Status, rec.PayloadJSON, rec.Progress,
		researchStringValue(rec.StartedAt), researchStringValue(rec.CompletedAt),
		researchStringValue(rec.LastFailureJSON), researchStringValue(rec.LastStage),
		researchStringValue(rec.LastProgressMessage), researchStringValue(rec.LastActivityAt),
		researchStringValue(rec.NextAttemptAt), rec.AttemptCount,
		researchStringValue(rec.LeaseOwner), researchStringValue(rec.LeaseExpiresAt),
		researchStringValue(rec.HeartbeatAt), rec.CreatedAt, rec.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", rec.ID, err)
	}
	return nil
}

func isTerminalAttemptStatus(status string) bool {
	switch status {
	case "completed", "failed", "cancelled":
		return true
	default:
		return false
	}
}

func insertInitialAttemptTx(ctx context.Context, tx *sql.Tx, taskID string, riverJobID *int64, now string) (string, error) {
	attemptID := researchNewID("att")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO task_attempts (id, task_id, attempt_number, status, river_job_id, created_at)
		VALUES (?, ?, 1, 'pending', ?, ?)`,
		attemptID, taskID, researchInt64Value(riverJobID), now); err != nil {
		return "", fmt.Errorf("create initial task attempt: %w", err)
	}
	return attemptID, nil
}

func insertTaskLevelExecutionTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, status, now string,
) (string, error) {
	executionID := researchNewID("exec")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, collector_type,
			status, created_at, updated_at
		) VALUES (?, ?, ?, 'task', 'desktop', 'task', ?, ?, ?)`,
		executionID, taskID, attemptID, status, now, now); err != nil {
		return "", fmt.Errorf("create task-level execution: %w", err)
	}
	return executionID, nil
}

// ListTasks lists research tasks newest first. Status/kind filters and
// collectionOnly are applied before pagination.
func (r *Research) ListTasks(ctx context.Context, filter ResearchTaskFilter) ([]ResearchTaskRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	conditions := make([]string, 0, 3)
	args := make([]any, 0, 8)
	kinds := defaultResearchKinds(filter.Kinds)
	placeholders := make([]string, len(kinds))
	for i, kind := range kinds {
		placeholders[i] = "?"
		args = append(args, kind)
	}
	conditions = append(conditions, "t.type IN ("+strings.Join(placeholders, ",")+")")

	statuses := make([]string, 0, len(filter.Statuses)+1)
	if filter.Status != "" {
		statuses = append(statuses, filter.Status)
	}
	for _, status := range filter.Statuses {
		if status != "" {
			statuses = append(statuses, status)
		}
	}
	if len(statuses) > 0 {
		statusPlaceholders := make([]string, len(statuses))
		for i, status := range statuses {
			statusPlaceholders[i] = "?"
			args = append(args, status)
		}
		conditions = append(conditions, "t.status IN ("+strings.Join(statusPlaceholders, ",")+")")
	}
	query := "SELECT " + researchTaskColumns + " FROM tasks t WHERE " + strings.Join(conditions, " AND ")
	query += " ORDER BY t.created_at DESC, t.id ASC"
	if !filter.CollectionOnly && filter.Limit > 0 {
		query += " LIMIT ? OFFSET ?"
		offset := filter.Offset
		if offset < 0 {
			offset = 0
		}
		args = append(args, filter.Limit, offset)
	} else if !filter.CollectionOnly && filter.Offset > 0 {
		query += " LIMIT -1 OFFSET ?"
		args = append(args, filter.Offset)
	}

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list research tasks: %w", err)
	}
	defer rows.Close()

	records := make([]ResearchTaskRecord, 0)
	for rows.Next() {
		rec, err := scanResearchTask(rows)
		if err != nil {
			return nil, fmt.Errorf("scan research task: %w", err)
		}
		records = append(records, *rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list research tasks: %w", err)
	}

	if filter.CollectionOnly {
		filtered := records[:0]
		for _, rec := range records {
			if payloadHasCollectionMode(rec.PayloadJSON) {
				filtered = append(filtered, rec)
			}
		}
		records = filtered
		offset := filter.Offset
		if offset < 0 {
			offset = 0
		}
		if offset > len(records) {
			return []ResearchTaskRecord{}, nil
		}
		records = records[offset:]
		if filter.Limit > 0 && filter.Limit < len(records) {
			records = records[:filter.Limit]
		}
	}
	return records, nil
}

// List is an alias for ListTasks with a filter.
func (r *Research) List(ctx context.Context, filter ResearchTaskFilter) ([]ResearchTaskRecord, error) {
	return r.ListTasks(ctx, filter)
}

// GetTask loads a task row by id.
func (r *Research) GetTask(ctx context.Context, id string) (*ResearchTaskRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx, "SELECT "+researchTaskColumns+" FROM tasks t WHERE t.id = ?", id)
	rec, err := scanResearchTask(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get research task %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get research task %q: %w", id, err)
	}
	return rec, nil
}

// GetResearchTask loads a task row only when its kind is a research kind.
func (r *Research) GetResearchTask(ctx context.Context, id string) (*ResearchTaskRecord, error) {
	rec, err := r.GetTask(ctx, id)
	if err != nil {
		return nil, err
	}
	if rec.Kind != ResearchCollectionKind && rec.Kind != ResearchCollectionLegacyKind {
		return nil, fmt.Errorf("get research task %q: %w", id, sql.ErrNoRows)
	}
	return rec, nil
}

// Get is an alias for GetResearchTask.
func (r *Research) Get(ctx context.Context, id string) (*ResearchTaskRecord, error) {
	return r.GetResearchTask(ctx, id)
}

// CreateTask inserts a tasks row with its initial attempt.
func (r *Research) CreateTask(ctx context.Context, rec ResearchTaskRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	rec = normalizeResearchTaskRecord(rec)
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", rec.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := insertResearchTaskTx(ctx, tx, rec); err != nil {
		return err
	}
	if _, err := insertInitialAttemptTx(ctx, tx, rec.ID, rec.RiverJobID, rec.CreatedAt); err != nil {
		return fmt.Errorf("create research task %q: %w", rec.ID, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("create research task %q: %w", rec.ID, err)
	}
	return nil
}

// UpdateTask overwrites mutable task fields and keeps attempt/execution state
// aligned for status changes.
func (r *Research) UpdateTask(ctx context.Context, rec ResearchTaskRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("update research task %q: %w", rec.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	now := researchNowISO()
	res, err := tx.ExecContext(ctx, `UPDATE tasks SET
			type = ?, name = ?, status = ?, payload_json = ?, progress = ?,
			started_at = ?, completed_at = ?, last_failure_json = ?, last_stage = ?,
			last_progress_message = ?, last_activity_at = ?, next_attempt_at = ?,
			attempt_count = ?, lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
			updated_at = ?
		WHERE id = ?`,
		rec.Kind, rec.Name, rec.Status, rec.PayloadJSON, rec.Progress,
		researchStringValue(rec.StartedAt), researchStringValue(rec.CompletedAt),
		researchStringValue(rec.LastFailureJSON), researchStringValue(rec.LastStage),
		researchStringValue(rec.LastProgressMessage), researchStringValue(rec.LastActivityAt),
		researchStringValue(rec.NextAttemptAt), rec.AttemptCount,
		researchStringValue(rec.LeaseOwner), researchStringValue(rec.LeaseExpiresAt),
		researchStringValue(rec.HeartbeatAt), now, rec.ID,
	)
	if err != nil {
		return fmt.Errorf("update research task %q: %w", rec.ID, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update research task %q: %w", rec.ID, err)
	}
	if n == 0 {
		return fmt.Errorf("update research task %q: %w", rec.ID, sql.ErrNoRows)
	}
	if rec.RiverJobID != nil {
		var (
			attemptID    string
			attemptNo    int
			attemptStat  string
			attemptJobID sql.NullInt64
		)
		err := tx.QueryRowContext(ctx, `
			SELECT id, attempt_number, status, river_job_id
			FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, rec.ID).
			Scan(&attemptID, &attemptNo, &attemptStat, &attemptJobID)
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := insertInitialAttemptTx(ctx, tx, rec.ID, rec.RiverJobID, now); err != nil {
				return fmt.Errorf("update research task %q: %w", rec.ID, err)
			}
		} else if err != nil {
			return fmt.Errorf("update research task %q: %w", rec.ID, err)
		} else if isTerminalAttemptStatus(attemptStat) && (!attemptJobID.Valid || attemptJobID.Int64 != *rec.RiverJobID) {
			attemptID = researchNewID("att")
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO task_attempts (id, task_id, attempt_number, status, river_job_id, created_at)
				VALUES (?, ?, ?, 'pending', ?, ?)`, attemptID, rec.ID, attemptNo+1, *rec.RiverJobID, now); err != nil {
				return fmt.Errorf("update research task %q: %w", rec.ID, err)
			}
		} else if _, err := tx.ExecContext(ctx,
			`UPDATE task_attempts SET river_job_id = ? WHERE id = ?`, *rec.RiverJobID, attemptID); err != nil {
			return fmt.Errorf("update research task %q: %w", rec.ID, err)
		}
	}
	switch rec.Status {
	case "running":
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_attempts
			SET status = 'running', started_at = COALESCE(started_at, ?)
			WHERE task_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`, now, rec.ID); err != nil {
			return fmt.Errorf("update research task %q: %w", rec.ID, err)
		}
	case "completed", "failed", "cancelled":
		attemptStatus := rec.Status
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_attempts
			SET status = ?, completed_at = COALESCE(completed_at, ?)
			WHERE task_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
			attemptStatus, now, rec.ID); err != nil {
			return fmt.Errorf("update research task %q: %w", rec.ID, err)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_executions
			SET status = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?
			WHERE task_id = ? AND status NOT IN ('completed', 'partial', 'failed', 'cancelled', 'lost')`,
			attemptStatus, now, now, rec.ID); err != nil {
			return fmt.Errorf("update research task %q: %w", rec.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("update research task %q: %w", rec.ID, err)
	}
	return nil
}

// UpdateTaskName renames a task and returns the updated row.
func (r *Research) UpdateTaskName(ctx context.Context, id, name string) (*ResearchTaskRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	res, err := r.db.ExecContext(ctx, "UPDATE tasks SET name = ?, updated_at = ? WHERE id = ?",
		name, researchNowISO(), id)
	if err != nil {
		return nil, fmt.Errorf("update research task %q name: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("update research task %q name: %w", id, err)
	}
	if n == 0 {
		return nil, fmt.Errorf("update research task %q name: %w", id, sql.ErrNoRows)
	}
	return r.GetTask(ctx, id)
}

// DeleteTask deletes one task with its execution records.
func (r *Research) DeleteTask(ctx context.Context, id string) (bool, error) {
	deleted, err := r.DeleteTasks(ctx, []string{id})
	return deleted > 0, err
}

// DeleteTasks permanently deletes tasks and their execution records (tasks,
// attempts, executions, events, commands, result batches/raw records and the
// linked River jobs). Captured domain data such as listings is preserved.
func (r *Research) DeleteTasks(ctx context.Context, ids []string) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	if len(ids) == 0 {
		return 0, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("delete research tasks: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	deleted := 0
	riverJobIDs := make([]int64, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM tasks WHERE id = ?`, id).Scan(&exists); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return 0, fmt.Errorf("delete research task %q: %w", id, err)
		}
		rows, err := tx.QueryContext(ctx,
			`SELECT river_job_id FROM task_attempts WHERE task_id = ? AND river_job_id IS NOT NULL`, id)
		if err != nil {
			return 0, fmt.Errorf("delete research task %q: %w", id, err)
		}
		for rows.Next() {
			var riverJobID int64
			if err := rows.Scan(&riverJobID); err != nil {
				_ = rows.Close()
				return 0, fmt.Errorf("delete research task %q: %w", id, err)
			}
			riverJobIDs = append(riverJobIDs, riverJobID)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("delete research task %q: %w", id, err)
		}
		_ = rows.Close()
		if _, err := tx.ExecContext(ctx, `DELETE FROM tasks WHERE id = ?`, id); err != nil {
			return 0, fmt.Errorf("delete research task %q: %w", id, err)
		}
		deleted++
	}
	if len(riverJobIDs) > 0 {
		var hasRiverJobs int
		if err := tx.QueryRowContext(ctx,
			"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'river_job'",
		).Scan(&hasRiverJobs); err != nil {
			return 0, fmt.Errorf("check river job table: %w", err)
		}
		if hasRiverJobs > 0 {
			for _, riverJobID := range riverJobIDs {
				if _, err := tx.ExecContext(ctx, "DELETE FROM river_job WHERE id = ?", riverJobID); err != nil {
					return 0, fmt.Errorf("delete river job %d: %w", riverJobID, err)
				}
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("delete research tasks: %w", err)
	}
	return deleted, nil
}

// ListSteps folds step snapshot events into the latest compatible steps in
// first-seen order.
func (r *Research) ListSteps(ctx context.Context, taskID string) ([]ResearchTaskStepRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT execution_id, payload_json
		FROM task_execution_events
		WHERE task_id = ? AND event_type = ?
		ORDER BY created_at ASC, rowid ASC`, taskID, researchStepEventType)
	if err != nil {
		return nil, fmt.Errorf("list research steps: %w", err)
	}
	defer rows.Close()
	steps := make([]ResearchTaskStepRecord, 0)
	index := make(map[string]int)
	for rows.Next() {
		var executionID, payloadJSON string
		if err := rows.Scan(&executionID, &payloadJSON); err != nil {
			return nil, fmt.Errorf("scan research step: %w", err)
		}
		ev := decodeResearchStoredEvent(payloadJSON)
		if ev.Step == nil {
			continue
		}
		rec := researchStoredStepToRecord(*ev.Step, executionID)
		if i, ok := index[rec.ID]; ok {
			steps[i] = rec
			continue
		}
		index[rec.ID] = len(steps)
		steps = append(steps, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list research steps: %w", err)
	}
	return steps, nil
}

// GetStep loads the latest projected snapshot for a step id.
func (r *Research) GetStep(ctx context.Context, stepID string) (*ResearchTaskStepRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	var executionID, payloadJSON string
	err := r.db.QueryRowContext(ctx, `
		SELECT execution_id, payload_json
		FROM task_execution_events
		WHERE event_type = ?
		  AND json_extract(payload_json, '$.step.id') = ?
		ORDER BY created_at DESC, rowid DESC
		LIMIT 1`, researchStepEventType, stepID).Scan(&executionID, &payloadJSON)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get research step %q: %w", stepID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get research step %q: %w", stepID, err)
	}
	ev := decodeResearchStoredEvent(payloadJSON)
	if ev.Step == nil {
		return nil, fmt.Errorf("get research step %q: %w", stepID, sql.ErrNoRows)
	}
	rec := researchStoredStepToRecord(*ev.Step, executionID)
	return &rec, nil
}

// CreateStep records a projected step snapshot event.
func (r *Research) CreateStep(ctx context.Context, step ResearchTaskStepRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if step.ID == "" {
		step.ID = researchNewID("step")
	}
	if step.Status == "" {
		step.Status = "pending"
	}
	if step.CreatedAt == "" {
		step.CreatedAt = researchNowISO()
	}
	now := researchNowISO()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("create research step %q: %w", step.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	taskID, attemptID, executionID, err := resolveEventContextTx(ctx, tx, step.TaskID, "", step.ExecutionID, now)
	if err != nil {
		return fmt.Errorf("create research step %q: %w", step.ID, err)
	}
	step.TaskID = taskID
	if err := insertStepSnapshotTx(ctx, tx, taskID, attemptID, executionID, step, now); err != nil {
		return fmt.Errorf("create research step %q: %w", step.ID, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("create research step %q: %w", step.ID, err)
	}
	return nil
}

// UpdateStep appends a new projected snapshot for step.ID.
func (r *Research) UpdateStep(ctx context.Context, step ResearchTaskStepRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	now := researchNowISO()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	var (
		rowTaskID, rowAttemptID, rowExecutionID string
		payloadJSON                             string
	)
	err = tx.QueryRowContext(ctx, `
		SELECT task_id, attempt_id, execution_id, payload_json
		FROM task_execution_events
		WHERE event_type = ?
		  AND json_extract(payload_json, '$.step.id') = ?
		ORDER BY created_at DESC, rowid DESC
		LIMIT 1`, researchStepEventType, step.ID).
		Scan(&rowTaskID, &rowAttemptID, &rowExecutionID, &payloadJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("update research step %q: %w", step.ID, sql.ErrNoRows)
	}
	if err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	ev := decodeResearchStoredEvent(payloadJSON)
	if ev.Step == nil {
		return fmt.Errorf("update research step %q: %w", step.ID, sql.ErrNoRows)
	}
	existing := researchStoredStepToRecord(*ev.Step, rowExecutionID)
	if step.TaskID == "" {
		step.TaskID = rowTaskID
	}
	if step.CreatedAt == "" {
		step.CreatedAt = existing.CreatedAt
	}
	if step.Name == "" {
		step.Name = existing.Name
	}
	taskID, attemptID, executionID := rowTaskID, rowAttemptID, rowExecutionID
	if step.ExecutionID != "" && step.ExecutionID != rowExecutionID {
		taskID, attemptID, executionID, err = resolveEventContextTx(ctx, tx, rowTaskID, "", step.ExecutionID, now)
		if err != nil {
			return fmt.Errorf("update research step %q: %w", step.ID, err)
		}
	}
	if err := insertStepSnapshotTx(ctx, tx, taskID, attemptID, executionID, step, now); err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	return nil
}

// ListEvents returns up to the latest 200 task timeline events chronologically.
func (r *Research) ListEvents(ctx context.Context, taskID string, limits ...int) ([]ResearchTaskEventRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	limit := researchEventPruneSize
	if len(limits) > 0 && limits[0] > 0 {
		limit = limits[0]
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, task_id, attempt_id, event_type, payload_json, created_at
		FROM task_execution_events
		WHERE task_id = ? AND event_type <> ?
		ORDER BY created_at DESC, rowid DESC
		LIMIT ?`, taskID, researchStepEventType, limit)
	if err != nil {
		return nil, fmt.Errorf("list research events: %w", err)
	}
	defer rows.Close()
	events := make([]ResearchTaskEventRecord, 0)
	for rows.Next() {
		var (
			rec         ResearchTaskEventRecord
			attemptID   sql.NullString
			payloadJSON string
		)
		if err := rows.Scan(&rec.ID, &rec.TaskID, &attemptID, &rec.Type, &payloadJSON, &rec.At); err != nil {
			return nil, fmt.Errorf("scan research event: %w", err)
		}
		ev := decodeResearchStoredEvent(payloadJSON)
		rec.AttemptID = researchNullStringPtr(attemptID)
		rec.Level = ev.Level
		if rec.Level == "" {
			rec.Level = "info"
		}
		if ev.Code != "" {
			rec.Code = &ev.Code
		}
		if ev.Message != "" {
			rec.Message = &ev.Message
		}
		if ev.Stage != "" {
			rec.Stage = &ev.Stage
		}
		rec.PageIndex = ev.PageIndex
		if ev.URL != "" {
			rec.URL = &ev.URL
		}
		rec.DataJSON = "{}"
		if len(ev.Data) > 0 && string(ev.Data) != "null" {
			rec.DataJSON = string(ev.Data)
		}
		events = append(events, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list research events: %w", err)
	}
	for left, right := 0, len(events)-1; left < right; left, right = left+1, right-1 {
		events[left], events[right] = events[right], events[left]
	}
	return events, nil
}

// AddEvent appends a task_execution_events row and prunes history to 200
// non-step events.
func (r *Research) AddEvent(ctx context.Context, event ResearchTaskEventRecord) (*ResearchTaskEventRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(event.TaskID) == "" {
		return nil, errors.New("research event: task id is required")
	}
	if strings.TrimSpace(event.Type) == "" {
		return nil, errors.New("research event: type is required")
	}
	if event.ID == "" {
		event.ID = researchNewID("evt")
	}
	if event.At == "" {
		event.At = researchNowISO()
	}
	if event.Level == "" {
		event.Level = "info"
	}
	if event.DataJSON == "" {
		event.DataJSON = "{}"
	}
	stored := researchStoredEvent{
		Level:     event.Level,
		Code:      researchStr(event.Code),
		Message:   researchStr(event.Message),
		Stage:     researchStr(event.Stage),
		PageIndex: event.PageIndex,
		URL:       researchStr(event.URL),
		Data:      json.RawMessage(event.DataJSON),
	}
	payloadJSON, err := encodeResearchStoredEvent(stored)
	if err != nil {
		return nil, err
	}
	attemptID := ""
	if event.AttemptID != nil {
		attemptID = *event.AttemptID
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("add research event: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	_, resolvedAttempt, resolvedExecution, err := resolveEventContextTx(ctx, tx, event.TaskID, attemptID, "", event.At)
	if err != nil {
		return nil, fmt.Errorf("add research event: %w", err)
	}
	if err := insertEventTx(ctx, tx, event.TaskID, resolvedAttempt, resolvedExecution,
		event.ID, event.Type, payloadJSON, event.At); err != nil {
		return nil, fmt.Errorf("add research event: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM task_execution_events
		WHERE task_id = ? AND event_type <> ?
		  AND id NOT IN (
			SELECT id FROM task_execution_events
			WHERE task_id = ? AND event_type <> ?
			ORDER BY created_at DESC, rowid DESC LIMIT ?
		  )`,
		event.TaskID, researchStepEventType, event.TaskID, researchStepEventType, researchEventPruneSize); err != nil {
		return nil, fmt.Errorf("prune research events: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("add research event: %w", err)
	}
	event.AttemptID = &resolvedAttempt
	return &event, nil
}

func researchStr(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// AppendEvent is an alias for AddEvent.
func (r *Research) AppendEvent(ctx context.Context, event ResearchTaskEventRecord) (*ResearchTaskEventRecord, error) {
	return r.AddEvent(ctx, event)
}

// CreateTaskWithSteps inserts a task, its initial attempt/execution, initial
// projected step snapshots and an optional event in one transaction.
func (r *Research) CreateTaskWithSteps(ctx context.Context, task ResearchTaskRecord, steps []ResearchTaskStepRecord, event *ResearchTaskEventRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	task = normalizeResearchTaskRecord(task)
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", task.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := insertResearchTaskTx(ctx, tx, task); err != nil {
		return err
	}
	attemptID, err := insertInitialAttemptTx(ctx, tx, task.ID, task.RiverJobID, task.CreatedAt)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", task.ID, err)
	}
	executionID, err := insertTaskLevelExecutionTx(ctx, tx, task.ID, attemptID, task.Status, task.CreatedAt)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", task.ID, err)
	}
	for _, step := range steps {
		if step.ID == "" {
			step.ID = researchNewID("step")
		}
		if step.Status == "" {
			step.Status = "pending"
		}
		if step.CreatedAt == "" {
			step.CreatedAt = task.CreatedAt
		}
		step.TaskID = task.ID
		if err := insertStepSnapshotTx(ctx, tx, task.ID, attemptID, executionID, step, step.CreatedAt); err != nil {
			return fmt.Errorf("create research step %q: %w", step.ID, err)
		}
	}
	if event != nil {
		if event.ID == "" {
			event.ID = researchNewID("evt")
		}
		if event.At == "" {
			event.At = task.CreatedAt
		}
		if event.Level == "" {
			event.Level = "info"
		}
		if event.DataJSON == "" {
			event.DataJSON = "{}"
		}
		event.TaskID = task.ID
		stored := researchStoredEvent{
			Level:     event.Level,
			Code:      researchStr(event.Code),
			Message:   researchStr(event.Message),
			Stage:     researchStr(event.Stage),
			PageIndex: event.PageIndex,
			URL:       researchStr(event.URL),
			Data:      json.RawMessage(event.DataJSON),
		}
		payloadJSON, err := encodeResearchStoredEvent(stored)
		if err != nil {
			return err
		}
		if err := insertEventTx(ctx, tx, task.ID, attemptID, executionID,
			event.ID, event.Type, payloadJSON, event.At); err != nil {
			return fmt.Errorf("create research event %q: %w", event.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("create research task %q: %w", task.ID, err)
	}
	return nil
}

// EnsureAttempt returns the latest task attempt id, creating attempt 1 when
// the task has none yet.
func (r *Research) EnsureAttempt(ctx context.Context, taskID string) (string, error) {
	if err := r.requireDB(); err != nil {
		return "", err
	}
	now := researchNowISO()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("ensure attempt: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM tasks WHERE id = ?`, taskID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("task %q: %w", taskID, sql.ErrNoRows)
		}
		return "", fmt.Errorf("ensure attempt: %w", err)
	}
	var attemptID string
	err = tx.QueryRowContext(ctx,
		`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).
		Scan(&attemptID)
	if errors.Is(err, sql.ErrNoRows) {
		attemptID, err = insertInitialAttemptTx(ctx, tx, taskID, nil, now)
		if err != nil {
			return "", err
		}
	} else if err != nil {
		return "", fmt.Errorf("ensure attempt: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("ensure attempt: %w", err)
	}
	return attemptID, nil
}

// StartExecution inserts a new task_executions row for a collection run.
func (r *Research) StartExecution(
	ctx context.Context,
	taskID, attemptID, platform, executionType, collectorType, status, now string,
) (string, error) {
	if err := r.requireDB(); err != nil {
		return "", err
	}
	if now == "" {
		now = researchNowISO()
	}
	executionID := researchNewID("exec")
	var startedAt any
	if status == "running" || status == "dispatched" || status == "accepted" {
		startedAt = now
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, collector_type,
			status, created_at, updated_at, started_at, last_heartbeat_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		executionID, taskID, attemptID, executionType, platform, collectorType,
		status, now, now, startedAt, startedAt)
	if err != nil {
		return "", fmt.Errorf("start task execution: %w", err)
	}
	return executionID, nil
}

// EnsureCollectionExecution finds the active execution for task/platform or
// creates one and returns both the attempt and execution ids.
func (r *Research) EnsureCollectionExecution(ctx context.Context, taskID, platform string) (string, string, error) {
	if err := r.requireDB(); err != nil {
		return "", "", err
	}
	now := researchNowISO()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", fmt.Errorf("ensure collection execution: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	_, attemptID, executionID, err := resolveEventContextTx(ctx, tx, taskID, "", "", now)
	if err != nil {
		return "", "", err
	}
	var latestID, latestStatus string
	err = tx.QueryRowContext(ctx, `
		SELECT id, status FROM task_executions
		WHERE task_id = ? AND platform = ? AND attempt_id = ?
		ORDER BY created_at DESC, rowid DESC LIMIT 1`, taskID, platform, attemptID).
		Scan(&latestID, &latestStatus)
	if err == nil && latestStatus != "completed" && latestStatus != "partial" &&
		latestStatus != "failed" && latestStatus != "cancelled" && latestStatus != "lost" {
		if err := tx.Commit(); err != nil {
			return "", "", fmt.Errorf("ensure collection execution: %w", err)
		}
		return attemptID, latestID, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", "", fmt.Errorf("ensure collection execution: %w", err)
	}
	executionID = researchNewID("exec")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, collector_type,
			status, created_at, updated_at, started_at, last_heartbeat_at
		) VALUES (?, ?, ?, 'collection', ?, 'extension', 'running', ?, ?, ?, ?)`,
		executionID, taskID, attemptID, platform, now, now, now, now); err != nil {
		return "", "", fmt.Errorf("ensure collection execution: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", "", fmt.Errorf("ensure collection execution: %w", err)
	}
	return attemptID, executionID, nil
}

// LatestExecution returns the most recent attempt/execution for a task,
// optionally filtered by platform.
func (r *Research) LatestExecution(ctx context.Context, taskID, platform string) (string, string, error) {
	if err := r.requireDB(); err != nil {
		return "", "", err
	}
	var (
		attemptID, executionID string
		err                    error
	)
	if platform == "" {
		err = r.db.QueryRowContext(ctx, `
			SELECT attempt_id, id FROM task_executions
			WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, taskID).
			Scan(&attemptID, &executionID)
	} else {
		err = r.db.QueryRowContext(ctx, `
			SELECT attempt_id, id FROM task_executions
			WHERE task_id = ? AND platform = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, taskID, platform).
			Scan(&attemptID, &executionID)
	}
	if err != nil {
		return "", "", err
	}
	return attemptID, executionID, nil
}

// FinishExecution updates an execution's terminal status and timestamps.
func (r *Research) FinishExecution(ctx context.Context, executionID, status, errorCode, errorMessage, now string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if now == "" {
		now = researchNowISO()
	}
	_, err := r.db.ExecContext(ctx, `
		UPDATE task_executions
		SET status = ?,
			error_code = NULLIF(?, ''),
			error_message = NULLIF(?, ''),
			completed_at = CASE WHEN ? IN ('completed', 'partial', 'failed', 'cancelled', 'lost')
				THEN COALESCE(completed_at, ?) ELSE completed_at END,
			last_heartbeat_at = ?,
			updated_at = ?
		WHERE id = ?`,
		status, errorCode, errorMessage, status, now, now, now, executionID)
	if err != nil {
		return fmt.Errorf("finish task execution: %w", err)
	}
	return nil
}
