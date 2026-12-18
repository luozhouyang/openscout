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

const researchISOLayout = "2006-01-02T15:04:05.000Z"

// ResearchTaskRecord mirrors a row in the generic task_jobs table for the
// research/collection domain.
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

// ResearchTaskStepRecord mirrors a row in task_job_steps.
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
}

// ResearchTaskEventRecord mirrors a row in task_job_events.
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

// Research provides SQL access to task_jobs, task_job_steps and task_job_events
// for research/collection tasks.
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

const researchTaskColumns = "id, kind, name, status, payload_json, progress," +
	" started_at, completed_at, last_failure_json, last_stage, last_progress_message," +
	" last_activity_at, next_attempt_at, attempt_count, lease_owner, lease_expires_at," +
	" heartbeat_at, created_at, river_job_id"

const researchStepColumns = "id, job_id, name, status, input_json, output_json," +
	" started_at, completed_at, error, error_code, failure_json, retry_count, created_at"

const researchEventColumns = "id, job_id, attempt_id, at, level, type, code," +
	" message, stage, page_index, url, data_json"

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

func researchNullIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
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

func researchIntValue(v *int) any {
	if v == nil {
		return nil
	}
	return *v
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

func scanResearchStep(scanner interface{ Scan(...any) error }) (*ResearchTaskStepRecord, error) {
	var (
		rec                                                                        ResearchTaskStepRecord
		input, output, startedAt, completedAt, errMsg, errCode, failure, createdAt sql.NullString
	)
	if err := scanner.Scan(
		&rec.ID, &rec.TaskID, &rec.Name, &rec.Status, &input, &output,
		&startedAt, &completedAt, &errMsg, &errCode, &failure, &rec.RetryCount, &createdAt,
	); err != nil {
		return nil, err
	}
	rec.InputJSON = researchNullStringPtr(input)
	rec.OutputJSON = researchNullStringPtr(output)
	rec.StartedAt = researchNullStringPtr(startedAt)
	rec.CompletedAt = researchNullStringPtr(completedAt)
	rec.Error = researchNullStringPtr(errMsg)
	rec.ErrorCode = researchNullStringPtr(errCode)
	rec.FailureJSON = researchNullStringPtr(failure)
	rec.CreatedAt = createdAt.String
	return &rec, nil
}

func scanResearchEvent(scanner interface{ Scan(...any) error }) (*ResearchTaskEventRecord, error) {
	var (
		rec                                            ResearchTaskEventRecord
		attemptID, code, message, stage, url, dataJSON sql.NullString
		pageIndex                                      sql.NullInt64
	)
	if err := scanner.Scan(
		&rec.ID, &rec.TaskID, &attemptID, &rec.At, &rec.Level, &rec.Type,
		&code, &message, &stage, &pageIndex, &url, &dataJSON,
	); err != nil {
		return nil, err
	}
	rec.AttemptID = researchNullStringPtr(attemptID)
	rec.Code = researchNullStringPtr(code)
	rec.Message = researchNullStringPtr(message)
	rec.Stage = researchNullStringPtr(stage)
	rec.PageIndex = researchNullIntPtr(pageIndex)
	rec.URL = researchNullStringPtr(url)
	rec.DataJSON = dataJSON.String
	if rec.DataJSON == "" {
		rec.DataJSON = "{}"
	}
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
	conditions = append(conditions, "kind IN ("+strings.Join(placeholders, ",")+")")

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
		conditions = append(conditions, "status IN ("+strings.Join(statusPlaceholders, ",")+")")
	}
	query := "SELECT " + researchTaskColumns + " FROM task_jobs WHERE " + strings.Join(conditions, " AND ")
	query += " ORDER BY created_at DESC, id ASC"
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
	row := r.db.QueryRowContext(ctx, "SELECT "+researchTaskColumns+" FROM task_jobs WHERE id = ?", id)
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

// CreateTask inserts a task_jobs row.
func (r *Research) CreateTask(ctx context.Context, rec ResearchTaskRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	rec = normalizeResearchTaskRecord(rec)
	_, err := r.db.ExecContext(ctx, `INSERT INTO task_jobs (
			id, kind, name, status, payload_json, progress,
			started_at, completed_at, last_failure_json, last_stage,
			last_progress_message, last_activity_at, next_attempt_at,
			attempt_count, lease_owner, lease_expires_at, heartbeat_at,
			created_at, river_job_id
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.Kind, rec.Name, rec.Status, rec.PayloadJSON, rec.Progress,
		researchStringValue(rec.StartedAt), researchStringValue(rec.CompletedAt),
		researchStringValue(rec.LastFailureJSON), researchStringValue(rec.LastStage),
		researchStringValue(rec.LastProgressMessage), researchStringValue(rec.LastActivityAt),
		researchStringValue(rec.NextAttemptAt), rec.AttemptCount,
		researchStringValue(rec.LeaseOwner), researchStringValue(rec.LeaseExpiresAt),
		researchStringValue(rec.HeartbeatAt), rec.CreatedAt, researchInt64Value(rec.RiverJobID),
	)
	if err != nil {
		return fmt.Errorf("create research task %q: %w", rec.ID, err)
	}
	return nil
}

// UpdateTask overwrites all mutable task fields for rec.ID.
func (r *Research) UpdateTask(ctx context.Context, rec ResearchTaskRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	res, err := r.db.ExecContext(ctx, `UPDATE task_jobs SET
			kind = ?, name = ?, status = ?, payload_json = ?, progress = ?,
			started_at = ?, completed_at = ?, last_failure_json = ?, last_stage = ?,
			last_progress_message = ?, last_activity_at = ?, next_attempt_at = ?,
			attempt_count = ?, lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
			river_job_id = ?
		WHERE id = ?`,
		rec.Kind, rec.Name, rec.Status, rec.PayloadJSON, rec.Progress,
		researchStringValue(rec.StartedAt), researchStringValue(rec.CompletedAt),
		researchStringValue(rec.LastFailureJSON), researchStringValue(rec.LastStage),
		researchStringValue(rec.LastProgressMessage), researchStringValue(rec.LastActivityAt),
		researchStringValue(rec.NextAttemptAt), rec.AttemptCount,
		researchStringValue(rec.LeaseOwner), researchStringValue(rec.LeaseExpiresAt),
		researchStringValue(rec.HeartbeatAt), researchInt64Value(rec.RiverJobID), rec.ID,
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
	return nil
}

// UpdateTaskName renames a task and returns the updated row.
func (r *Research) UpdateTaskName(ctx context.Context, id, name string) (*ResearchTaskRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	res, err := r.db.ExecContext(ctx, "UPDATE task_jobs SET name = ? WHERE id = ?", name, id)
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

// DeleteTask deletes one task with its execution records and report rows.
func (r *Research) DeleteTask(ctx context.Context, id string) (bool, error) {
	deleted, err := r.DeleteTasks(ctx, []string{id})
	return deleted > 0, err
}

// DeleteTasks permanently deletes tasks and their execution records (events,
// steps, collection result chunks, reports and linked River jobs). Captured
// domain data such as listings and observations is intentionally preserved.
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
		var riverJobID sql.NullInt64
		if err := tx.QueryRowContext(ctx, "SELECT river_job_id FROM task_jobs WHERE id = ?", id).Scan(&riverJobID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return 0, fmt.Errorf("delete research task %q: %w", id, err)
		}
		statements := []struct {
			label string
			query string
			arg   string
		}{
			{"events", "DELETE FROM task_job_events WHERE job_id = ?", id},
			{"steps", "DELETE FROM task_job_steps WHERE job_id = ?", id},
			{"result chunks", "DELETE FROM collection_result_chunks WHERE task_id = ?", id},
			{"reports", "DELETE FROM research_reports WHERE task_id = ?", id},
			{"task row", "DELETE FROM task_jobs WHERE id = ?", id},
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(ctx, statement.query, statement.arg); err != nil {
				return 0, fmt.Errorf("delete research task %q %s: %w", id, statement.label, err)
			}
		}
		if riverJobID.Valid {
			riverJobIDs = append(riverJobIDs, riverJobID.Int64)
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

// ListSteps returns a task's steps ordered by creation time.
func (r *Research) ListSteps(ctx context.Context, taskID string) ([]ResearchTaskStepRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+researchStepColumns+" FROM task_job_steps WHERE job_id = ? ORDER BY created_at ASC, rowid ASC",
		taskID,
	)
	if err != nil {
		return nil, fmt.Errorf("list research steps: %w", err)
	}
	defer rows.Close()
	steps := make([]ResearchTaskStepRecord, 0)
	for rows.Next() {
		step, err := scanResearchStep(rows)
		if err != nil {
			return nil, fmt.Errorf("scan research step: %w", err)
		}
		steps = append(steps, *step)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list research steps: %w", err)
	}
	return steps, nil
}

// GetStep loads a step by id.
func (r *Research) GetStep(ctx context.Context, stepID string) (*ResearchTaskStepRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	row := r.db.QueryRowContext(ctx, "SELECT "+researchStepColumns+" FROM task_job_steps WHERE id = ?", stepID)
	step, err := scanResearchStep(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get research step %q: %w", stepID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get research step %q: %w", stepID, err)
	}
	return step, nil
}

// CreateStep inserts a task_job_steps row.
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
	_, err := r.db.ExecContext(ctx, `INSERT INTO task_job_steps (
			id, job_id, name, status, input_json, output_json, started_at,
			completed_at, error, error_code, failure_json, retry_count, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		step.ID, step.TaskID, step.Name, step.Status,
		researchStringValue(step.InputJSON), researchStringValue(step.OutputJSON),
		researchStringValue(step.StartedAt), researchStringValue(step.CompletedAt),
		researchStringValue(step.Error), researchStringValue(step.ErrorCode),
		researchStringValue(step.FailureJSON), step.RetryCount, step.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("create research step %q: %w", step.ID, err)
	}
	return nil
}

// UpdateStep overwrites all mutable step fields for step.ID.
func (r *Research) UpdateStep(ctx context.Context, step ResearchTaskStepRecord) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	res, err := r.db.ExecContext(ctx, `UPDATE task_job_steps SET
			name = ?, status = ?, input_json = ?, output_json = ?, started_at = ?,
			completed_at = ?, error = ?, error_code = ?, failure_json = ?, retry_count = ?
		WHERE id = ?`,
		step.Name, step.Status, researchStringValue(step.InputJSON),
		researchStringValue(step.OutputJSON), researchStringValue(step.StartedAt),
		researchStringValue(step.CompletedAt), researchStringValue(step.Error),
		researchStringValue(step.ErrorCode), researchStringValue(step.FailureJSON),
		step.RetryCount, step.ID,
	)
	if err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update research step %q: %w", step.ID, err)
	}
	if n == 0 {
		return fmt.Errorf("update research step %q: %w", step.ID, sql.ErrNoRows)
	}
	return nil
}

// ListEvents returns up to the latest 200 events for a task chronologically.
func (r *Research) ListEvents(ctx context.Context, taskID string, limits ...int) ([]ResearchTaskEventRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	limit := 200
	if len(limits) > 0 && limits[0] > 0 {
		limit = limits[0]
	}
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+researchEventColumns+" FROM task_job_events WHERE job_id = ? ORDER BY at DESC, rowid DESC LIMIT ?",
		taskID, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("list research events: %w", err)
	}
	defer rows.Close()
	events := make([]ResearchTaskEventRecord, 0)
	for rows.Next() {
		ev, err := scanResearchEvent(rows)
		if err != nil {
			return nil, fmt.Errorf("scan research event: %w", err)
		}
		events = append(events, *ev)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list research events: %w", err)
	}
	for left, right := 0, len(events)-1; left < right; left, right = left+1, right-1 {
		events[left], events[right] = events[right], events[left]
	}
	return events, nil
}

// AddEvent appends a task_job_events row and prunes history to 200 events.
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
	_, err := r.db.ExecContext(ctx, `INSERT INTO task_job_events (
			id, job_id, attempt_id, at, level, type, code, message, stage,
			page_index, url, data_json
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		event.ID, event.TaskID, researchStringValue(event.AttemptID), event.At,
		event.Level, event.Type, researchStringValue(event.Code),
		researchStringValue(event.Message), researchStringValue(event.Stage),
		researchIntValue(event.PageIndex), researchStringValue(event.URL), event.DataJSON,
	)
	if err != nil {
		return nil, fmt.Errorf("add research event: %w", err)
	}
	_, _ = r.db.ExecContext(ctx, `DELETE FROM task_job_events
		WHERE job_id = ? AND id NOT IN (
			SELECT id FROM task_job_events WHERE job_id = ? ORDER BY at DESC, rowid DESC LIMIT 200
		)`, event.TaskID, event.TaskID)
	return &event, nil
}

// AppendEvent is an alias for AddEvent.
func (r *Research) AppendEvent(ctx context.Context, event ResearchTaskEventRecord) (*ResearchTaskEventRecord, error) {
	return r.AddEvent(ctx, event)
}

// CreateTaskWithSteps inserts a task, its initial steps and an optional event
// in a single transaction.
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

	if _, err := tx.ExecContext(ctx, `INSERT INTO task_jobs (
			id, kind, name, status, payload_json, progress,
			started_at, completed_at, last_failure_json, last_stage,
			last_progress_message, last_activity_at, next_attempt_at,
			attempt_count, lease_owner, lease_expires_at, heartbeat_at,
			created_at, river_job_id
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		task.ID, task.Kind, task.Name, task.Status, task.PayloadJSON, task.Progress,
		researchStringValue(task.StartedAt), researchStringValue(task.CompletedAt),
		researchStringValue(task.LastFailureJSON), researchStringValue(task.LastStage),
		researchStringValue(task.LastProgressMessage), researchStringValue(task.LastActivityAt),
		researchStringValue(task.NextAttemptAt), task.AttemptCount,
		researchStringValue(task.LeaseOwner), researchStringValue(task.LeaseExpiresAt),
		researchStringValue(task.HeartbeatAt), task.CreatedAt, researchInt64Value(task.RiverJobID),
	); err != nil {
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
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_job_steps (
				id, job_id, name, status, input_json, output_json, started_at,
				completed_at, error, error_code, failure_json, retry_count, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			step.ID, task.ID, step.Name, step.Status,
			researchStringValue(step.InputJSON), researchStringValue(step.OutputJSON),
			researchStringValue(step.StartedAt), researchStringValue(step.CompletedAt),
			researchStringValue(step.Error), researchStringValue(step.ErrorCode),
			researchStringValue(step.FailureJSON), step.RetryCount, step.CreatedAt,
		); err != nil {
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
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_job_events (
				id, job_id, attempt_id, at, level, type, code, message, stage,
				page_index, url, data_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			event.ID, task.ID, researchStringValue(event.AttemptID), event.At,
			event.Level, event.Type, researchStringValue(event.Code),
			researchStringValue(event.Message), researchStringValue(event.Stage),
			researchIntValue(event.PageIndex), researchStringValue(event.URL), event.DataJSON,
		); err != nil {
			return fmt.Errorf("create research event %q: %w", event.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("create research task %q: %w", task.ID, err)
	}
	return nil
}
