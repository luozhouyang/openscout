package taskengine

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
)

type fakeCommandTransport struct {
	sent []channel.MessageEnvelope
	err  error
}

func (f *fakeCommandTransport) Send(v any) error {
	if f.err != nil {
		return f.err
	}
	env, ok := v.(channel.MessageEnvelope)
	if !ok {
		return errors.New("unexpected command envelope type")
	}
	f.sent = append(f.sent, env)
	return nil
}

func latestAttemptID(t *testing.T, db *sql.DB, taskID string) string {
	t.Helper()
	var attemptID string
	if err := db.QueryRow(`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).Scan(&attemptID); err != nil {
		t.Fatalf("latest attempt: %v", err)
	}
	return attemptID
}

func seedTaskExecution(t *testing.T, db *sql.DB, id, taskID, attemptID, platform, status, heartbeat string) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, collector_type,
			status, created_at, updated_at, started_at, last_heartbeat_at
		) VALUES (?, ?, ?, 'collection', ?, 'search', ?, ?, ?, ?, ?)`,
		id, taskID, attemptID, platform, status, heartbeat, heartbeat, heartbeat, heartbeat); err != nil {
		t.Fatalf("seed execution %s: %v", id, err)
	}
}

func countTaskCommands(t *testing.T, db *sql.DB, taskID string) int {
	t.Helper()
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_execution_commands WHERE task_id = ?`, taskID).Scan(&count); err != nil {
		t.Fatalf("count commands: %v", err)
	}
	return count
}

func TestTaskCommandStoreIdempotentAndTransitions(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	eng, err := New(ctx, db, &captureSink{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	task, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-cmd",
		Name:    "Command task",
		JobArgs: CollectionJobArgs{TaskID: "task-cmd"},
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if task.RiverJobID == nil {
		t.Fatal("expected river job")
	}

	base := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	first, err := eng.CreateTaskCommand(ctx, TaskCommandInput{
		ID:      "cmd-1",
		TaskID:  "task-cmd",
		Type:    CommandTypePause,
		Payload: map[string]any{"reason": "test"},
	})
	if err != nil {
		t.Fatalf("CreateTaskCommand: %v", err)
	}
	if first.ID != "cmd-1" || first.State != CommandStatePending || first.ExpiresAt == nil {
		t.Fatalf("unexpected command: %+v", first)
	}
	if _, err := eng.CreateTaskCommand(ctx, TaskCommandInput{
		ID:      "cmd-1",
		TaskID:  "task-cmd",
		Type:    CommandTypePause,
		Payload: map[string]any{"reason": "duplicate"},
	}); err != nil {
		t.Fatalf("idempotent CreateTaskCommand: %v", err)
	}
	if got := countTaskCommands(t, db, "task-cmd"); got != 1 {
		t.Fatalf("command rows = %d, want 1", got)
	}
	// Reusing the id for a different task is a conflict.
	other, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-cmd-2",
		Name:    "Other task",
		JobArgs: CollectionJobArgs{TaskID: "task-cmd-2"},
	})
	if err != nil {
		t.Fatalf("CreateTask other: %v", err)
	}
	_ = other
	if _, err := eng.CreateTaskCommand(ctx, TaskCommandInput{
		ID:     "cmd-1",
		TaskID: "task-cmd-2",
		Type:   CommandTypePause,
	}); !errors.Is(err, ErrTaskCommandConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}

	sent, err := eng.MarkTaskCommandSent(ctx, "cmd-1", base)
	if err != nil {
		t.Fatalf("MarkTaskCommandSent: %v", err)
	}
	if sent.State != CommandStateSent || sent.SentAt == nil || *sent.SentAt != base.Format(isoLayout) {
		t.Fatalf("sent command = %+v", sent)
	}
	acked, err := eng.MarkTaskCommandAcked(ctx, "cmd-1", base.Add(time.Second))
	if err != nil {
		t.Fatalf("MarkTaskCommandAcked: %v", err)
	}
	if acked.State != CommandStateAcked || acked.AckedAt == nil {
		t.Fatalf("acked command = %+v", acked)
	}
	// Terminal acknowledgements are not downgraded.
	again, err := eng.MarkTaskCommandExpired(ctx, "cmd-1", base.Add(2*time.Second))
	if err != nil {
		t.Fatalf("MarkTaskCommandExpired: %v", err)
	}
	if again.State != CommandStateAcked {
		t.Fatalf("acked command downgraded to %s", again.State)
	}

	second, err := eng.CreateTaskCommand(ctx, TaskCommandInput{
		ID:      "cmd-2",
		TaskID:  "task-cmd",
		Type:    CommandTypeResume,
		Payload: map[string]any{"checkpointVersion": 2},
	})
	if err != nil {
		t.Fatalf("CreateTaskCommand second: %v", err)
	}
	pending, err := eng.ListPendingTaskCommands(ctx)
	if err != nil {
		t.Fatalf("ListPendingTaskCommands: %v", err)
	}
	if len(pending) != 1 || pending[0].ID != second.ID {
		t.Fatalf("pending commands = %+v", pending)
	}
	due, err := eng.ListDueTaskCommands(ctx, base.Add(24*time.Hour))
	if err != nil {
		t.Fatalf("ListDueTaskCommands: %v", err)
	}
	if len(due) != 1 || due[0].ID != second.ID {
		t.Fatalf("due commands = %+v", due)
	}
	failed, err := eng.MarkTaskCommandFailed(ctx, second.ID, base)
	if err != nil {
		t.Fatalf("MarkTaskCommandFailed: %v", err)
	}
	if failed.State != CommandStateFailed {
		t.Fatalf("failed state = %q", failed.State)
	}
	var eventTypes []string
	rows, err := db.Query(`SELECT event_type FROM task_execution_events WHERE task_id = 'task-cmd' AND event_type LIKE 'task.command.%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var eventType string
		if err := rows.Scan(&eventType); err != nil {
			t.Fatal(err)
		}
		eventTypes = append(eventTypes, eventType)
	}
	if len(eventTypes) < 4 {
		t.Fatalf("command events = %v", eventTypes)
	}
	if _, err := eng.GetTaskCommand(ctx, "missing"); !errors.Is(err, ErrTaskCommandNotFound) {
		t.Fatalf("expected ErrTaskCommandNotFound, got %v", err)
	}
}

func TestCancelTaskDispatchesCommandAndTimeoutConverges(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	sink := &captureSink{}
	transport := &fakeCommandTransport{}
	base := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	clock := base
	eng, err := NewWithOptions(ctx, db, sink, Options{
		CommandTransport: transport,
		CommandTimeout:   10 * time.Second,
		Now:              func() time.Time { return clock },
	})
	if err != nil {
		t.Fatalf("NewWithOptions: %v", err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-cancel-cmd",
		Name:    "Cancel with command",
		JobArgs: CollectionJobArgs{TaskID: "task-cancel-cmd"},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	attemptID := latestAttemptID(t, db, "task-cancel-cmd")
	seedTaskExecution(t, db, "exec-cancel-1", "task-cancel-cmd", attemptID, "etsy", "dispatched",
		base.Format(isoLayout))

	cancelled, err := eng.CancelTask(ctx, "task-cancel-cmd")
	if err != nil {
		t.Fatalf("CancelTask: %v", err)
	}
	if cancelled.Status != StatusCancelRequested || cancelled.CompletedAt != nil {
		t.Fatalf("task status = %+v, want cancel_requested", cancelled)
	}
	commands, err := eng.ListTaskCommands(ctx, "task-cancel-cmd")
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 1 {
		t.Fatalf("commands = %+v", commands)
	}
	cmd := commands[0]
	if cmd.Type != CommandTypeCancel || cmd.State != CommandStateSent || cmd.SentAt == nil ||
		cmd.ExecutionID != "exec-cancel-1" {
		t.Fatalf("unexpected cancel command: %+v", cmd)
	}
	if cmd.ExpiresAt == nil || *cmd.ExpiresAt != base.Add(10*time.Second).Format(isoLayout) {
		t.Fatalf("expiresAt = %v", cmd.ExpiresAt)
	}
	if len(transport.sent) != 1 {
		t.Fatalf("sent envelopes = %+v", transport.sent)
	}
	env := transport.sent[0]
	if env.Type != "collect.cancel" || env.Version != "1" || env.Source != "desktop" ||
		env.Target != "extension" || env.CorrelationID != "task-cancel-cmd::etsy" {
		t.Fatalf("unexpected envelope: %+v", env)
	}
	var payload map[string]any
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		t.Fatal(err)
	}
	if payload["taskId"] != "task-cancel-cmd::etsy" || payload["commandId"] != cmd.ID ||
		payload["platform"] != "etsy" {
		t.Fatalf("unexpected cancel payload: %s", env.Data)
	}

	// Repeat cancel reuses the outstanding command instead of duplicating it.
	if _, err := eng.CancelTask(ctx, "task-cancel-cmd"); err != nil {
		t.Fatalf("second CancelTask: %v", err)
	}
	if got := countTaskCommands(t, db, "task-cancel-cmd"); got != 1 {
		t.Fatalf("commands after repeat cancel = %d, want 1", got)
	}

	// Before the deadline nothing converges.
	if err := eng.ReconcileCommands(ctx, base.Add(5*time.Second)); err != nil {
		t.Fatalf("ReconcileCommands before expiry: %v", err)
	}
	stillRequested, err := eng.GetTask(ctx, "task-cancel-cmd")
	if err != nil {
		t.Fatal(err)
	}
	if stillRequested.Status != StatusCancelRequested {
		t.Fatalf("status before timeout = %q", stillRequested.Status)
	}

	if err := eng.ReconcileCommands(ctx, base.Add(11*time.Second)); err != nil {
		t.Fatalf("ReconcileCommands after expiry: %v", err)
	}
	converged, err := eng.GetTask(ctx, "task-cancel-cmd")
	if err != nil {
		t.Fatal(err)
	}
	if converged.Status != StatusCancelled || converged.CompletedAt == nil {
		t.Fatalf("task after timeout = %+v", converged)
	}
	expired, err := eng.GetTaskCommand(ctx, cmd.ID)
	if err != nil {
		t.Fatal(err)
	}
	if expired.State != CommandStateExpired {
		t.Fatalf("command after timeout = %+v", expired)
	}
	var attemptStatus, executionStatus string
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE id = ?`, attemptID).Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status FROM task_executions WHERE id = 'exec-cancel-1'`).Scan(&executionStatus); err != nil {
		t.Fatal(err)
	}
	if attemptStatus != "cancelled" || executionStatus != "cancelled" {
		t.Fatalf("attempt=%q execution=%q, want cancelled", attemptStatus, executionStatus)
	}
	// Legacy and unified updated events are both emitted.
	foundUpdated := false
	for _, ev := range sink.find("task.updated") {
		if rec, ok := ev.(*TaskRecord); ok && rec.ID == "task-cancel-cmd" && rec.Status == StatusCancelled {
			foundUpdated = true
		}
	}
	if !foundUpdated {
		t.Fatal("expected task.updated alias for converged cancellation")
	}
	for _, eventType := range []string{"task.command.expired", "task.cancelled"} {
		var count int
		if err := db.QueryRow(`SELECT COUNT(*) FROM task_execution_events WHERE task_id = 'task-cancel-cmd' AND event_type = ?`, eventType).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count == 0 {
			t.Fatalf("missing %s event", eventType)
		}
	}
}

func TestCancelCommandSendFailureStaysPendingAndResends(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	transport := &fakeCommandTransport{err: errors.New("channel offline")}
	base := time.Date(2026, 12, 24, 13, 0, 0, 0, time.UTC)
	clock := base
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		CommandTransport: transport,
		CommandTimeout:   15 * time.Second,
		Now:              func() time.Time { return clock },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-retry-send",
		Name:    "Retry send",
		JobArgs: CollectionJobArgs{TaskID: "task-retry-send"},
	}); err != nil {
		t.Fatal(err)
	}
	attemptID := latestAttemptID(t, db, "task-retry-send")
	seedTaskExecution(t, db, "exec-retry-send", "task-retry-send", attemptID, "etsy", "running",
		base.Format(isoLayout))

	task, err := eng.CancelTask(ctx, "task-retry-send")
	if err != nil {
		t.Fatalf("CancelTask: %v", err)
	}
	if task.Status != StatusCancelRequested {
		t.Fatalf("status = %q", task.Status)
	}
	if len(transport.sent) != 0 {
		t.Fatalf("sent should be empty while offline: %+v", transport.sent)
	}
	commands, err := eng.ListTaskCommands(ctx, "task-retry-send")
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 1 || commands[0].State != CommandStatePending || commands[0].SentAt != nil {
		t.Fatalf("pending command = %+v", commands)
	}

	transport.err = nil
	clock = base.Add(time.Second)
	if err := eng.ResendPendingTaskCommands(ctx, clock); err != nil {
		t.Fatalf("ResendPendingTaskCommands: %v", err)
	}
	if len(transport.sent) != 1 || transport.sent[0].Type != "collect.cancel" {
		t.Fatalf("resent envelopes = %+v", transport.sent)
	}
	sent, err := eng.GetTaskCommand(ctx, commands[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if sent.State != CommandStateSent || sent.SentAt == nil {
		t.Fatalf("resent command = %+v", sent)
	}
	// ACK converges the cancel_requested task without waiting for timeout.
	acked, err := eng.AcknowledgeTaskCommand(ctx, commands[0].ID, base.Add(2*time.Second))
	if err != nil {
		t.Fatalf("AcknowledgeTaskCommand: %v", err)
	}
	if acked.State != CommandStateAcked {
		t.Fatalf("acked command = %+v", acked)
	}
	converged, err := eng.GetTask(ctx, "task-retry-send")
	if err != nil {
		t.Fatal(err)
	}
	if converged.Status != StatusCancelled || converged.CompletedAt == nil {
		t.Fatalf("task after ack = %+v", converged)
	}
}

func TestCancelTaskWaitsForEveryExecutionCommand(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	transport := &fakeCommandTransport{}
	base := time.Date(2026, 12, 24, 14, 0, 0, 0, time.UTC)
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		CommandTransport: transport,
		CommandTimeout:   time.Minute,
		Now:              func() time.Time { return base },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-multi",
		Name:    "Multi execution",
		JobArgs: CollectionJobArgs{TaskID: "task-multi"},
	}); err != nil {
		t.Fatal(err)
	}
	attemptID := latestAttemptID(t, db, "task-multi")
	seedTaskExecution(t, db, "exec-multi-1", "task-multi", attemptID, "etsy", "dispatched", base.Format(isoLayout))
	seedTaskExecution(t, db, "exec-multi-2", "task-multi", attemptID, "temu", "running", base.Format(isoLayout))

	if _, err := eng.CancelTask(ctx, "task-multi"); err != nil {
		t.Fatalf("CancelTask: %v", err)
	}
	commands, err := eng.ListTaskCommands(ctx, "task-multi")
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 2 || len(transport.sent) != 2 {
		t.Fatalf("commands=%d envelopes=%d, want 2 each", len(commands), len(transport.sent))
	}
	if _, err := eng.MarkTaskCommandAcked(ctx, commands[0].ID, base.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	still, err := eng.GetTask(ctx, "task-multi")
	if err != nil {
		t.Fatal(err)
	}
	if still.Status != StatusCancelRequested {
		t.Fatalf("task converged before all executions acked: %s", still.Status)
	}
	if _, err := eng.MarkTaskCommandAcked(ctx, commands[1].ID, base.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	done, err := eng.GetTask(ctx, "task-multi")
	if err != nil {
		t.Fatal(err)
	}
	if done.Status != StatusCancelled {
		t.Fatalf("task status = %s, want cancelled", done.Status)
	}
}

func TestDispatchTaskCommandPauseAndResume(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	transport := &fakeCommandTransport{}
	base := time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC)
	eng, err := NewWithOptions(ctx, db, &captureSink{}, Options{
		CommandTransport: transport,
		CommandTimeout:   time.Minute,
		Now:              func() time.Time { return base },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-pause-resume",
		Name:    "Pause resume",
		JobArgs: CollectionJobArgs{TaskID: "task-pause-resume"},
	}); err != nil {
		t.Fatal(err)
	}
	attemptID := latestAttemptID(t, db, "task-pause-resume")
	seedTaskExecution(t, db, "exec-pause", "task-pause-resume", attemptID, "etsy", "running", base.Format(isoLayout))

	paused, err := eng.DispatchTaskCommand(ctx, TaskCommandRequest{
		TaskID:      "task-pause-resume",
		CommandType: CommandTypePause,
		Payload:     map[string]any{"reason": "user_pause"},
	})
	if err != nil {
		t.Fatalf("Dispatch pause: %v", err)
	}
	if len(paused) != 1 || paused[0].Type != CommandTypePause || paused[0].State != CommandStateSent {
		t.Fatalf("pause commands = %+v", paused)
	}
	resumed, err := eng.DispatchTaskCommand(ctx, TaskCommandRequest{
		TaskID:      "task-pause-resume",
		CommandType: CommandTypeResume,
	})
	if err != nil {
		t.Fatalf("Dispatch resume: %v", err)
	}
	if len(resumed) != 1 || resumed[0].Type != CommandTypeResume || resumed[0].State != CommandStateSent {
		t.Fatalf("resume commands = %+v", resumed)
	}
	if len(transport.sent) != 2 || transport.sent[0].Type != "collect.pause" ||
		transport.sent[1].Type != "collect.resume" {
		t.Fatalf("sent envelopes = %+v", transport.sent)
	}
	var payload map[string]any
	if err := json.Unmarshal(transport.sent[0].Data, &payload); err != nil {
		t.Fatal(err)
	}
	if payload["taskId"] != "task-pause-resume::etsy" || payload["commandId"] != paused[0].ID {
		t.Fatalf("pause payload = %s", transport.sent[0].Data)
	}
	if got := countTaskCommands(t, db, "task-pause-resume"); got != 2 {
		t.Fatalf("command rows = %d, want 2", got)
	}
}

func TestEngineEmitsTaskEventAliases(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	sink := &captureSink{}
	eng, err := New(ctx, db, sink)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-alias",
		Name:    "Alias",
		JobArgs: CollectionJobArgs{TaskID: "task-alias"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := eng.UpdateTaskProgress(ctx, "task-alias", 0.4, "collecting", "halfway"); err != nil {
		t.Fatal(err)
	}
	if err := eng.UpdateTaskStatus(ctx, "task-alias", StatusRunning); err != nil {
		t.Fatal(err)
	}
	legacyUpdated := sink.find("research.task.updated")
	aliasUpdated := sink.find("task.updated")
	if len(legacyUpdated) == 0 || len(aliasUpdated) != len(legacyUpdated) {
		t.Fatalf("updated counts legacy=%d alias=%d", len(legacyUpdated), len(aliasUpdated))
	}
	legacyRecord, ok := legacyUpdated[len(legacyUpdated)-1].(*TaskRecord)
	if !ok {
		t.Fatalf("legacy payload type %T", legacyUpdated[len(legacyUpdated)-1])
	}
	aliasRecord, ok := aliasUpdated[len(aliasUpdated)-1].(*TaskRecord)
	if !ok || aliasRecord.ID != legacyRecord.ID || aliasRecord.Status != legacyRecord.Status ||
		aliasRecord.Progress != legacyRecord.Progress {
		t.Fatalf("alias payload mismatch: legacy=%+v alias=%+v", legacyRecord, aliasRecord)
	}
	legacyProgress := sink.find("research.task.progress")
	aliasProgress := sink.find("task.progress")
	if len(legacyProgress) != 1 || len(aliasProgress) != 1 {
		t.Fatalf("progress counts legacy=%d alias=%d", len(legacyProgress), len(aliasProgress))
	}
	lp, ok := legacyProgress[0].(ResearchTaskProgressEvent)
	if !ok {
		t.Fatalf("legacy progress type %T", legacyProgress[0])
	}
	ap, ok := aliasProgress[0].(ResearchTaskProgressEvent)
	if !ok || ap != lp {
		t.Fatalf("alias progress mismatch: legacy=%+v alias=%+v", lp, ap)
	}
}

func TestExpireStaleExecutionsMarksLostAndKeepsTaskRecoverable(t *testing.T) {
	db := setupDB(t)
	ctx := context.Background()
	sink := &captureSink{}
	base := time.Date(2026, 12, 24, 16, 0, 0, 0, time.UTC)
	clock := base
	eng, err := NewWithOptions(ctx, db, sink, Options{
		ExecutionHeartbeatTimeout: 30 * time.Second,
		Now:                       func() time.Time { return clock },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-stale",
		Name:    "Stale execution",
		JobArgs: CollectionJobArgs{TaskID: "task-stale"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := eng.UpdateTaskStatus(ctx, "task-stale", StatusRunning); err != nil {
		t.Fatal(err)
	}
	attemptID := latestAttemptID(t, db, "task-stale")
	seedTaskExecution(t, db, "exec-stale", "task-stale", attemptID, "etsy", "running",
		base.Add(-2*time.Minute).Format(isoLayout))
	seedTaskExecution(t, db, "exec-fresh", "task-stale", attemptID, "temu", "running",
		base.Add(-5*time.Second).Format(isoLayout))

	if err := eng.ExpireStaleExecutions(ctx, base); err != nil {
		t.Fatalf("ExpireStaleExecutions: %v", err)
	}
	var staleStatus, staleCode, freshStatus string
	if err := db.QueryRow(`SELECT status, error_code FROM task_executions WHERE id = 'exec-stale'`).
		Scan(&staleStatus, &staleCode); err != nil {
		t.Fatal(err)
	}
	if staleStatus != "lost" || staleCode != "EXECUTION_HEARTBEAT_TIMEOUT" {
		t.Fatalf("stale execution status=%q code=%q", staleStatus, staleCode)
	}
	if err := db.QueryRow(`SELECT status FROM task_executions WHERE id = 'exec-fresh'`).Scan(&freshStatus); err != nil {
		t.Fatal(err)
	}
	if freshStatus != "running" {
		t.Fatalf("fresh execution status = %q", freshStatus)
	}
	var lostEvents int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_execution_events WHERE task_id = 'task-stale' AND event_type = 'execution.lost' AND execution_id = 'exec-stale'`).Scan(&lostEvents); err != nil {
		t.Fatal(err)
	}
	if lostEvents != 1 {
		t.Fatalf("execution.lost events = %d", lostEvents)
	}
	task, err := eng.GetTask(ctx, "task-stale")
	if err != nil {
		t.Fatal(err)
	}
	if task.Status == StatusFailed || task.Status == StatusCancelled {
		t.Fatalf("task must stay recoverable, got %s", task.Status)
	}

	// Lease expiry also marks active executions lost.
	expiredLease := base.Add(-time.Second).Format(isoLayout)
	if _, err := db.Exec(`UPDATE tasks SET lease_expires_at = ? WHERE id = 'task-stale'`, expiredLease); err != nil {
		t.Fatal(err)
	}
	if err := eng.ExpireStaleExecutions(ctx, base); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status, error_code FROM task_executions WHERE id = 'exec-fresh'`).
		Scan(&freshStatus, &staleCode); err != nil {
		t.Fatal(err)
	}
	if freshStatus != "lost" || staleCode != "EXECUTION_RUNTIME_LOST" {
		t.Fatalf("lease-expired execution status=%q code=%q", freshStatus, staleCode)
	}
}
