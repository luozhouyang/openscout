package taskengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

func registerWorkers(e *Engine, workers *river.Workers) {
	river.AddWorker(workers, &collectionWorker{engine: e})
	river.AddWorker(workers, &socialCaptureWorker{engine: e})
	river.AddWorker(workers, &trackingRefreshWorker{engine: e})
	river.AddWorker(workers, &reviewAnalysisWorker{engine: e})
	river.AddWorker(workers, &demoWorker{engine: e})
}

// runTaskJob applies task lifecycle bookkeeping around a domain handler and
// lets River own retries/backoff/cancellation.
func (e *Engine) runTaskJob(ctx context.Context, job *rivertype.JobRow, taskID string, run func(context.Context) error) error {
	task, err := e.GetTask(ctx, taskID)
	hasTask := err == nil
	if err != nil && !errors.Is(err, ErrTaskNotFound) {
		return fmt.Errorf("taskengine: load task %s: %w", taskID, err)
	}
	if hasTask {
		if task.Status == StatusCancelled {
			return river.JobCancel(ErrTaskCancelled)
		}
		now := nowISO()
		if _, err := e.db.ExecContext(ctx, `
			UPDATE task_jobs
			SET status = ?,
				started_at = COALESCE(started_at, ?),
				attempt_count = CASE WHEN attempt_count < ? THEN ? ELSE attempt_count END,
				last_activity_at = ?,
				heartbeat_at = ?
			WHERE id = ?`,
			StatusRunning, now, job.Attempt, job.Attempt, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task running: %w", err)
		}
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
	}

	runErr := run(ctx)
	if runErr == nil {
		if hasTask {
			now := nowISO()
			if _, err := e.db.ExecContext(ctx, `
				UPDATE task_jobs
				SET status = ?, progress = 1, completed_at = ?, last_activity_at = ?, heartbeat_at = ?
				WHERE id = ?`,
				StatusCompleted, now, now, now, taskID); err != nil {
				return fmt.Errorf("taskengine: mark task completed: %w", err)
			}
			_ = e.EmitResearchTaskUpdated(ctx, taskID)
		}
		return nil
	}

	if !hasTask {
		return runErr
	}

	// If the user cancelled the task, preserve the cancelled state.
	current, getErr := e.GetTask(ctx, taskID)
	if getErr == nil && current.Status == StatusCancelled {
		_ = e.EmitResearchTaskUpdated(ctx, taskID)
		return runErr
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
			UPDATE task_jobs
			SET status = ?, completed_at = ?, attempt_count = ?,
				last_failure_json = ?, last_activity_at = ?, heartbeat_at = ?
			WHERE id = ?`,
			StatusFailed, now, job.Attempt, string(failureJSON), now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task failed: %w", err)
		}
	} else {
		next := e.retryPolicy.NextRetry(job).UTC().Format(isoLayout)
		if _, err := e.db.ExecContext(ctx, `
			UPDATE task_jobs
			SET status = ?, attempt_count = ?, last_failure_json = ?,
				next_attempt_at = ?, last_activity_at = ?, heartbeat_at = ?
			WHERE id = ?`,
			StatusRetrying, job.Attempt, string(failureJSON), next, now, now, taskID); err != nil {
			return fmt.Errorf("taskengine: mark task retrying: %w", err)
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
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, func(ctx context.Context) error {
		h := w.engine.snapshotHandlers().Collection
		if h == nil {
			return ErrHandlerNotConfigured
		}
		return h(ctx, job.Args)
	})
}

type socialCaptureWorker struct {
	river.WorkerDefaults[SocialCaptureJobArgs]
	engine *Engine
}

func (w *socialCaptureWorker) Work(ctx context.Context, job *river.Job[SocialCaptureJobArgs]) error {
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, func(ctx context.Context) error {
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
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, func(ctx context.Context) error {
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
	return w.engine.runTaskJob(ctx, job.JobRow, job.Args.TaskID, func(ctx context.Context) error {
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
