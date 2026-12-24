package taskengine

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/luozhouyang/openscout/apps/desktop/internal/ingestion"
)

func registerWorkers(e *Engine, workers *river.Workers) {
	river.AddWorker(workers, &collectionWorker{engine: e})
	river.AddWorker(workers, &collectionIngestWorker{engine: e})
	river.AddWorker(workers, &socialCaptureWorker{engine: e})
	river.AddWorker(workers, &trackingRefreshWorker{engine: e})
	river.AddWorker(workers, &reviewAnalysisWorker{engine: e})
	river.AddWorker(workers, &demoWorker{engine: e})
}

func (e *Engine) resolveJobAttempt(ctx context.Context, taskID, attemptID string, jobID int64, now string) (string, error) {
	if attemptID != "" {
		var owner string
		err := e.db.QueryRowContext(ctx, `SELECT task_id FROM task_attempts WHERE id = ?`, attemptID).Scan(&owner)
		if err != nil {
			return "", fmt.Errorf("taskengine: lookup attempt %s: %w", attemptID, err)
		}
		if owner != taskID {
			return "", fmt.Errorf("taskengine: attempt %s does not belong to task %s", attemptID, taskID)
		}
		if _, err := e.db.ExecContext(ctx,
			`UPDATE task_attempts SET river_job_id = COALESCE(river_job_id, ?) WHERE id = ?`,
			jobID, attemptID); err != nil {
			return "", fmt.Errorf("taskengine: link river job: %w", err)
		}
		return attemptID, nil
	}
	err := e.db.QueryRowContext(ctx,
		`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).
		Scan(&attemptID)
	if errors.Is(err, sql.ErrNoRows) {
		attemptID = newTaskID("att")
		if _, err := e.db.ExecContext(ctx, `
			INSERT INTO task_attempts (id, task_id, attempt_number, status, river_job_id, created_at)
			VALUES (?, ?, 1, 'pending', ?, ?)`, attemptID, taskID, jobID, now); err != nil {
			return "", fmt.Errorf("taskengine: create task attempt: %w", err)
		}
		return attemptID, nil
	}
	if err != nil {
		return "", fmt.Errorf("taskengine: lookup latest attempt: %w", err)
	}
	if _, err := e.db.ExecContext(ctx,
		`UPDATE task_attempts SET river_job_id = COALESCE(river_job_id, ?) WHERE id = ?`,
		jobID, attemptID); err != nil {
		return "", fmt.Errorf("taskengine: link river job: %w", err)
	}
	return attemptID, nil
}

// isCollectionTaskKind reports whether the task is a collection run whose
// terminal state is derived from persisted result batches instead of being
// completed just because the handler returned without error.
func isCollectionTaskKind(kind string) bool {
	switch kind {
	case KindCollection, "research.collection":
		return true
	default:
		return false
	}
}

// runTaskJob applies task lifecycle bookkeeping around a domain handler and
// lets River own retries/backoff/cancellation. River retries reuse the same
// business attempt row; a new attempt is only created for explicit retries.
func (e *Engine) runTaskJob(
	ctx context.Context,
	job *rivertype.JobRow,
	taskID, attemptID string,
	run func(context.Context) error,
) error {
	task, err := e.GetTask(ctx, taskID)
	hasTask := err == nil
	if err != nil && !errors.Is(err, ErrTaskNotFound) {
		return fmt.Errorf("taskengine: load task %s: %w", taskID, err)
	}
	resolvedAttempt := attemptID
	if hasTask {
		if task.Status == StatusCancelled || task.Status == StatusCancelRequested {
			return river.JobCancel(ErrTaskCancelled)
		}
		now := nowISO()
		resolvedAttempt, err = e.resolveJobAttempt(ctx, taskID, attemptID, job.ID, now)
		if err != nil {
			return err
		}
		if _, err := e.db.ExecContext(ctx, `
			UPDATE tasks
			SET status = ?,
				started_at = COALESCE(started_at, ?),
				attempt_count = CASE WHEN attempt_count < ? THEN ? ELSE attempt_count END,
				last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`,
			StatusRunning, now, job.Attempt, job.Attempt, now, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task running: %w", err)
		}
		if _, err := e.db.ExecContext(ctx, `
			UPDATE task_attempts
			SET status = ?, started_at = COALESCE(started_at, ?),
				error_code = NULL, error_message = NULL
			WHERE id = ?`, StatusRunning, now, resolvedAttempt); err != nil {
			return fmt.Errorf("taskengine: mark attempt running: %w", err)
		}
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
	}

	runErr := run(ctx)
	if runErr == nil {
		if hasTask {
			current, getErr := e.GetTask(ctx, taskID)
			if getErr == nil && (current.Status == StatusCancelled || current.Status == StatusCancelRequested) {
				if resolvedAttempt != "" {
					if _, err := e.db.ExecContext(ctx, `
						UPDATE task_attempts
						SET status = 'cancelled', completed_at = COALESCE(completed_at, ?)
						WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'partial')`,
						nowISO(), resolvedAttempt); err != nil {
						return fmt.Errorf("taskengine: mark attempt cancelled: %w", err)
					}
				}
				_ = e.EmitResearchTaskUpdated(ctx, taskID)
				if current.Status == StatusCancelRequested {
					return river.JobCancel(ErrTaskCancelled)
				}
				return nil
			}
			if isCollectionTaskKind(task.Kind) {
				if _, err := ingestion.ConvergeTask(ctx, e.db, taskID, nowISO()); err != nil {
					return fmt.Errorf("taskengine: converge collection task: %w", err)
				}
				_ = e.EmitResearchTaskUpdated(ctx, taskID)
				return nil
			}
			now := nowISO()
			if _, err := e.db.ExecContext(ctx, `
				UPDATE tasks
				SET status = ?, progress = 1, completed_at = COALESCE(completed_at, ?),
					error_code = NULL, error_message = NULL,
					last_activity_at = ?, heartbeat_at = ?, updated_at = ?
				WHERE id = ?`,
				StatusCompleted, now, now, now, now, taskID); err != nil {
				return fmt.Errorf("taskengine: mark task completed: %w", err)
			}
			if resolvedAttempt != "" {
				if _, err := e.db.ExecContext(ctx, `
					UPDATE task_attempts
					SET status = ?, completed_at = COALESCE(completed_at, ?),
						error_code = NULL, error_message = NULL
					WHERE id = ?`, StatusCompleted, now, resolvedAttempt); err != nil {
					return fmt.Errorf("taskengine: mark attempt completed: %w", err)
				}
			}
			_ = e.EmitResearchTaskUpdated(ctx, taskID)
		}
		return nil
	}

	if !hasTask {
		return runErr
	}

	// If the user cancelled the task (or cancellation is in flight), preserve
	// cancel_requested/cancelled; only cancel convergence may move it.
	current, getErr := e.GetTask(ctx, taskID)
	if getErr == nil && (current.Status == StatusCancelled || current.Status == StatusCancelRequested) {
		if resolvedAttempt != "" {
			if _, err := e.db.ExecContext(ctx, `
				UPDATE task_attempts
				SET status = 'cancelled', completed_at = COALESCE(completed_at, ?),
					error_message = ?
				WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'partial')`,
				nowISO(), runErr.Error(), resolvedAttempt); err != nil {
				return fmt.Errorf("taskengine: mark attempt cancelled: %w", err)
			}
		}
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
		return river.JobCancel(runErr)
	}
	if getErr == nil && isTerminalTaskStatus(current.Status) {
		// Task convergence already decided a terminal state from persisted
		// evidence; a late handler error must not rewind it into retrying.
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
		return river.JobCancel(runErr)
	}
	if needsUser, ok := asNeedsUser(runErr); ok {
		code := strings.TrimSpace(needsUser.Code)
		if code == "" {
			code = "NEEDS_USER"
		}
		now := nowISO()
		failureJSON := needsUser.Failure
		if len(failureJSON) == 0 || !json.Valid(failureJSON) {
			raw, _ := json.Marshal(map[string]any{
				"code":      code,
				"kind":      "needs_user",
				"message":   runErr.Error(),
				"retryable": false,
				"attempt":   job.Attempt,
				"at":        now,
			})
			failureJSON = raw
		}
		if _, err := e.db.ExecContext(ctx, `
			UPDATE tasks
			SET status = ?, completed_at = NULL, next_attempt_at = NULL,
				last_failure_json = ?, error_code = ?, error_message = ?,
				last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`,
			StatusBlocked, string(failureJSON), code, runErr.Error(),
			now, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task blocked: %w", err)
		}
		if resolvedAttempt != "" {
			if _, err := e.db.ExecContext(ctx, `
				UPDATE task_attempts
				SET status = ?, error_code = ?, error_message = ?
				WHERE id = ?`, StatusBlocked, code, runErr.Error(), resolvedAttempt); err != nil {
				return fmt.Errorf("taskengine: mark attempt blocked: %w", err)
			}
		}
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
		return river.JobCancel(runErr)
	}

	now := nowISO()
	failure := taskFailure{
		Error:   runErr.Error(),
		Attempt: job.Attempt,
		At:      now,
	}
	failureJSON, _ := json.Marshal(failure)
	permanent := isPermanent(runErr)
	finalAttempt := permanent || (job.MaxAttempts > 0 && job.Attempt >= job.MaxAttempts)
	if finalAttempt {
		if _, err := e.db.ExecContext(ctx, `
			UPDATE tasks
			SET status = ?, completed_at = COALESCE(completed_at, ?), attempt_count = ?,
				last_failure_json = ?, error_message = ?,
				last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`,
			StatusFailed, now, job.Attempt, string(failureJSON), runErr.Error(),
			now, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task failed: %w", err)
		}
		if resolvedAttempt != "" {
			if _, err := e.db.ExecContext(ctx, `
				UPDATE task_attempts
				SET status = ?, completed_at = COALESCE(completed_at, ?),
					error_message = ?
				WHERE id = ?`, StatusFailed, now, runErr.Error(), resolvedAttempt); err != nil {
				return fmt.Errorf("taskengine: mark attempt failed: %w", err)
			}
		}
	} else {
		next := e.retryPolicy.NextRetry(job).UTC().Format(isoLayout)
		if _, err := e.db.ExecContext(ctx, `
			UPDATE tasks
			SET status = ?, attempt_count = ?, last_failure_json = ?, error_message = ?,
				next_attempt_at = ?, last_activity_at = ?, heartbeat_at = ?, updated_at = ?
			WHERE id = ?`,
			StatusRetrying, job.Attempt, string(failureJSON), runErr.Error(),
			next, now, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task retrying: %w", err)
		}
		if resolvedAttempt != "" {
			if _, err := e.db.ExecContext(ctx, `
				UPDATE task_attempts
				SET status = ?, completed_at = NULL, error_message = ?
				WHERE id = ?`, StatusRetrying, runErr.Error(), resolvedAttempt); err != nil {
				return fmt.Errorf("taskengine: mark attempt retrying: %w", err)
			}
		}
	}
	_ = e.EmitResearchTaskUpdated(ctx, taskID)

	if permanent {
		return river.JobCancel(runErr)
	}
	return runErr
}

type collectionWorker struct {
	river.WorkerDefaults[CollectionJobArgs]
	engine *Engine
}

func (w *collectionWorker) Work(ctx context.Context, job *river.Job[CollectionJobArgs]) error {
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, job.Args.AttemptID, func(ctx context.Context) error {
		h := w.engine.snapshotHandlers().Collection
		if h == nil {
			return ErrHandlerNotConfigured
		}
		return h(ctx, job.Args)
	})
}

type collectionIngestWorker struct {
	river.WorkerDefaults[CollectionIngestJobArgs]
	engine *Engine
}

// Work runs the ingestion handler directly; collection.ingest is a durable
// internal batch job and must not mutate the owning task/attempt lifecycle as
// if it were a fresh task execution.
func (w *collectionIngestWorker) Work(ctx context.Context, job *river.Job[CollectionIngestJobArgs]) error {
	h := w.engine.snapshotHandlers().CollectionIngest
	if h == nil {
		return ErrHandlerNotConfigured
	}
	return h(ctx, job.Args)
}

type socialCaptureWorker struct {
	river.WorkerDefaults[SocialCaptureJobArgs]
	engine *Engine
}

func (w *socialCaptureWorker) Work(ctx context.Context, job *river.Job[SocialCaptureJobArgs]) error {
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, job.Args.AttemptID, func(ctx context.Context) error {
		h := w.engine.snapshotHandlers().SocialCapture
		if h == nil {
			return ErrHandlerNotConfigured
		}
		return h(ctx, job.Args)
	})
}

type trackingRefreshWorker struct {
	river.WorkerDefaults[TrackingRefreshJobArgs]
	engine *Engine
}

func (w *trackingRefreshWorker) Work(ctx context.Context, job *river.Job[TrackingRefreshJobArgs]) error {
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, job.Args.AttemptID, func(ctx context.Context) error {
		h := w.engine.snapshotHandlers().TrackingRefresh
		if h == nil {
			return ErrHandlerNotConfigured
		}
		return h(ctx, job.Args)
	})
}

type reviewAnalysisWorker struct {
	river.WorkerDefaults[ReviewAnalysisJobArgs]
	engine *Engine
}

func (w *reviewAnalysisWorker) Work(ctx context.Context, job *river.Job[ReviewAnalysisJobArgs]) error {
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, job.Args.AttemptID, func(ctx context.Context) error {
		h := w.engine.snapshotHandlers().ReviewAnalysis
		if h == nil {
			return ErrHandlerNotConfigured
		}
		return h(ctx, job.Args)
	})
}

type demoWorker struct {
	river.WorkerDefaults[DemoJobArgs]
	engine *Engine
}

func (w *demoWorker) Work(ctx context.Context, job *river.Job[DemoJobArgs]) error {
	h := w.engine.snapshotHandlers().Demo
	if h != nil {
		return h(ctx, job.Args)
	}
	return nil
}
