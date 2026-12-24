package taskengine

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// stepEventType stores the latest snapshot of a synthetic TaskStep. Steps are
// projected from task_execution_events because the unified task model no
// longer has a dedicated steps table.
const stepEventType = "task.step"

// storedTaskEvent is the JSON envelope written to task_execution_events so
// task-level metadata (level/message/stage/url/data) survives the normalized
// table shape.
type storedTaskEvent struct {
	Level     string          `json:"level,omitempty"`
	Code      string          `json:"code,omitempty"`
	Message   string          `json:"message,omitempty"`
	Stage     string          `json:"stage,omitempty"`
	PageIndex *int            `json:"pageIndex,omitempty"`
	URL       string          `json:"url,omitempty"`
	Data      json.RawMessage `json:"data,omitempty"`
	Step      *storedTaskStep `json:"step,omitempty"`
}

type storedTaskStep struct {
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

func encodeStoredTaskEvent(ev storedTaskEvent) (string, error) {
	raw, err := json.Marshal(ev)
	if err != nil {
		return "", fmt.Errorf("taskengine: encode task event payload: %w", err)
	}
	return string(raw), nil
}

func decodeStoredTaskEvent(payloadJSON string) storedTaskEvent {
	var ev storedTaskEvent
	if payloadJSON == "" {
		return ev
	}
	_ = json.Unmarshal([]byte(payloadJSON), &ev)
	return ev
}

func taskStepToStored(step TaskStep) storedTaskStep {
	return storedTaskStep{
		ID:          step.ID,
		TaskID:      step.TaskID,
		Name:        step.Name,
		Status:      step.Status,
		Input:       step.Input,
		Output:      step.Output,
		StartedAt:   step.StartedAt,
		CompletedAt: step.CompletedAt,
		Error:       step.Error,
		ErrorCode:   step.ErrorCode,
		Failure:     step.Failure,
		RetryCount:  step.RetryCount,
		CreatedAt:   step.CreatedAt,
	}
}

func storedTaskStepToTask(step storedTaskStep) TaskStep {
	return TaskStep{
		ID:          step.ID,
		TaskID:      step.TaskID,
		Name:        step.Name,
		Status:      step.Status,
		Input:       step.Input,
		Output:      step.Output,
		StartedAt:   step.StartedAt,
		CompletedAt: step.CompletedAt,
		Error:       step.Error,
		ErrorCode:   step.ErrorCode,
		Failure:     step.Failure,
		RetryCount:  step.RetryCount,
		CreatedAt:   step.CreatedAt,
	}
}

// resolveEventContextTx resolves (creating when absent) the task, attempt and
// execution identifiers required by task_execution_events.
func resolveEventContextTx(
	ctx context.Context,
	tx *sql.Tx,
	taskID, attemptID, executionID, now string,
) (string, string, string, error) {
	var taskStatus string
	err := tx.QueryRowContext(ctx, `SELECT status FROM tasks WHERE id = ?`, taskID).Scan(&taskStatus)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", ErrTaskNotFound
	}
	if err != nil {
		return "", "", "", fmt.Errorf("taskengine: lookup task context: %w", err)
	}

	if attemptID != "" {
		var owner string
		err := tx.QueryRowContext(ctx, `SELECT task_id FROM task_attempts WHERE id = ?`, attemptID).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != taskID) {
			return "", "", "", fmt.Errorf("taskengine: attempt %s does not belong to task %s", attemptID, taskID)
		}
		if err != nil {
			return "", "", "", fmt.Errorf("taskengine: lookup attempt context: %w", err)
		}
	} else {
		err := tx.QueryRowContext(ctx,
			`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`,
			taskID,
		).Scan(&attemptID)
		if errors.Is(err, sql.ErrNoRows) {
			attemptID = newTaskID("att")
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
				VALUES (?, ?, 1, 'pending', ?)`, attemptID, taskID, now); err != nil {
				return "", "", "", fmt.Errorf("taskengine: create task attempt: %w", err)
			}
		} else if err != nil {
			return "", "", "", fmt.Errorf("taskengine: lookup latest attempt: %w", err)
		}
	}

	if executionID != "" {
		var ownerTask, ownerAttempt string
		err := tx.QueryRowContext(ctx, `SELECT task_id, attempt_id FROM task_executions WHERE id = ?`, executionID).
			Scan(&ownerTask, &ownerAttempt)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (ownerTask != taskID || ownerAttempt != attemptID)) {
			return "", "", "", fmt.Errorf("taskengine: execution %s does not belong to task %s attempt %s", executionID, taskID, attemptID)
		}
		if err != nil {
			return "", "", "", fmt.Errorf("taskengine: lookup execution context: %w", err)
		}
		return taskID, attemptID, executionID, nil
	}

	err = tx.QueryRowContext(ctx,
		`SELECT id FROM task_executions WHERE task_id = ? AND attempt_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
		taskID, attemptID,
	).Scan(&executionID)
	if errors.Is(err, sql.ErrNoRows) {
		executionID = newTaskID("exec")
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO task_executions (
				id, task_id, attempt_id, execution_type, platform, collector_type,
				status, created_at, updated_at
			) VALUES (?, ?, ?, 'task', 'desktop', 'task', ?, ?, ?)`,
			executionID, taskID, attemptID, taskStatus, now, now); err != nil {
			return "", "", "", fmt.Errorf("taskengine: create task execution context: %w", err)
		}
	} else if err != nil {
		return "", "", "", fmt.Errorf("taskengine: lookup task execution context: %w", err)
	}
	return taskID, attemptID, executionID, nil
}

func insertTaskExecutionEventTx(
	ctx context.Context,
	tx *sql.Tx,
	id, taskID, attemptID, executionID, eventType, payloadJSON, createdAt string,
) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO task_execution_events (
			id, task_id, attempt_id, execution_id, event_type, payload_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		id, taskID, attemptID, executionID, eventType, payloadJSON, createdAt)
	if err != nil {
		return fmt.Errorf("taskengine: insert task execution event: %w", err)
	}
	return nil
}

func latestStepSnapshotTx(ctx context.Context, tx *sql.Tx, stepID string) (string, string, string, TaskStep, bool, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT task_id, attempt_id, execution_id, payload_json
		FROM task_execution_events
		WHERE event_type = ?
		ORDER BY created_at DESC, rowid DESC`, stepEventType)
	if err != nil {
		return "", "", "", TaskStep{}, false, fmt.Errorf("taskengine: query step snapshots: %w", err)
	}
	var (
		taskID, attemptID, executionID string
		step                           TaskStep
		found                          bool
	)
	for rows.Next() {
		var rowTask, rowAttempt, rowExecution, payloadJSON string
		if err := rows.Scan(&rowTask, &rowAttempt, &rowExecution, &payloadJSON); err != nil {
			_ = rows.Close()
			return "", "", "", TaskStep{}, false, fmt.Errorf("taskengine: scan step snapshot: %w", err)
		}
		if found {
			continue
		}
		ev := decodeStoredTaskEvent(payloadJSON)
		if ev.Step == nil || ev.Step.ID != stepID {
			continue
		}
		taskID, attemptID, executionID = rowTask, rowAttempt, rowExecution
		step = storedTaskStepToTask(*ev.Step)
		found = true
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return "", "", "", TaskStep{}, false, fmt.Errorf("taskengine: iterate step snapshots: %w", err)
	}
	if err := rows.Close(); err != nil {
		return "", "", "", TaskStep{}, false, fmt.Errorf("taskengine: close step snapshots: %w", err)
	}
	return taskID, attemptID, executionID, step, found, nil
}
