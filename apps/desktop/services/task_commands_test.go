package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

type captureCommandTransport struct {
	sent []channel.MessageEnvelope
}

func (c *captureCommandTransport) Send(v any) error {
	env, ok := v.(channel.MessageEnvelope)
	if !ok {
		return errors.New("unexpected command envelope type")
	}
	c.sent = append(c.sent, env)
	return nil
}

func latestResearchAttemptID(t *testing.T, db *sql.DB, taskID string) string {
	t.Helper()
	var attemptID string
	if err := db.QueryRow(`SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).Scan(&attemptID); err != nil {
		t.Fatalf("latest attempt: %v", err)
	}
	return attemptID
}

func seedActiveCollectionExecution(t *testing.T, db *sql.DB, executionID, taskID, attemptID, platform, now string) {
	t.Helper()
	mustExecResearchTest(t, db, `INSERT INTO task_executions (
		id, task_id, attempt_id, execution_type, platform, collector_type,
		status, created_at, updated_at, started_at, last_heartbeat_at
	) VALUES (?, ?, ?, 'collection', ?, 'search', 'running', ?, ?, ?, ?)`,
		executionID, taskID, attemptID, platform, now, now, now, now)
}

func TestTaskServiceDelegatesToResearchService(t *testing.T) {
	db := openResearchTestDB(t)
	svc := NewTaskService(db)

	task, err := svc.Create(ResearchTaskInput{Goal: "Task service", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if task.ID == "" || task.Status != "pending" {
		t.Fatalf("unexpected task: %+v", task)
	}
	list, err := svc.List(ResearchListInput{Limit: 10})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 1 || list[0].ID != task.ID {
		t.Fatalf("list = %+v", list)
	}
	detail, err := svc.GetTask(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("GetTask: %v", err)
	}
	if detail.ID != task.ID || len(detail.Steps) != 3 {
		t.Fatalf("detail = %+v", detail)
	}
	started, err := svc.StartTask(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("StartTask: %v", err)
	}
	if started.Status != "waiting_for_browser" {
		t.Fatalf("started = %+v", started)
	}
	paused, err := svc.Pause(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("Pause: %v", err)
	}
	if paused.Status != "paused" {
		t.Fatalf("paused = %+v", paused)
	}
	resumed, err := svc.Resume(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if resumed.Status != "waiting_for_browser" {
		t.Fatalf("resumed = %+v", resumed)
	}
	cancelled, err := svc.Cancel(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	if cancelled.Status != "cancelled" || cancelled.CompletedAt == "" {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	retried, err := svc.Create(ResearchTaskInput{Goal: "Retry task", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Start(ResearchIDInput{ID: retried.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Pause(ResearchIDInput{ID: retried.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Resume(ResearchIDInput{ID: retried.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Cancel(ResearchIDInput{ID: retried.ID}); err != nil {
		t.Fatal(err)
	}
	// Retry delegates validation unchanged (cancelled task has no retryable steps).
	if _, err := svc.Retry(ResearchRetryInput{ID: retried.ID, Mode: "resume"}); err == nil {
		t.Fatal("expected retry validation error")
	}
	deleted, err := svc.DeleteTasks(ResearchDeleteTasksInput{IDs: []string{task.ID}})
	if err != nil {
		t.Fatalf("DeleteTasks: %v", err)
	}
	if deleted.Deleted != 1 {
		t.Fatalf("deleted = %+v", deleted)
	}
}

func TestResearchServiceDispatchesPauseResumeCancelCommands(t *testing.T) {
	db := openResearchTestDB(t)
	ctx := context.Background()
	transport := &captureCommandTransport{}
	base := time.Date(2026, 12, 24, 17, 0, 0, 0, time.UTC)
	clock := base
	engine, err := taskengine.NewWithOptions(ctx, db, nil, taskengine.Options{
		CommandTransport: transport,
		CommandTimeout:   10 * time.Second,
		Now:              func() time.Time { return clock },
	})
	if err != nil {
		t.Fatalf("NewWithOptions: %v", err)
	}
	t.Cleanup(func() { _ = engine.Stop(context.Background()) })
	svc := NewResearchService(db, engine)

	task, err := svc.Create(ResearchTaskInput{Goal: "Commands", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := svc.Start(ResearchIDInput{ID: task.ID}); err != nil {
		t.Fatalf("Start: %v", err)
	}
	attemptID := latestResearchAttemptID(t, db, task.ID)
	seedActiveCollectionExecution(t, db, "exec-service-1", task.ID, attemptID, "etsy", base.Format("2006-01-02T15:04:05.000Z"))

	if _, err := svc.Pause(ResearchIDInput{ID: task.ID}); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	resumed, err := svc.Resume(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if resumed.Status != "running" {
		t.Fatalf("resumed status = %q", resumed.Status)
	}
	cancelling, err := svc.Cancel(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	if cancelling.Status != "cancel_requested" {
		t.Fatalf("cancel status = %q, want cancel_requested", cancelling.Status)
	}
	if cancelling.CompletedAt != "" {
		t.Fatalf("cancel_requested must not set completedAt: %+v", cancelling)
	}
	commands, err := engine.ListTaskCommands(ctx, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 3 {
		t.Fatalf("commands = %+v, want pause/resume/cancel", commands)
	}
	wantTypes := []string{taskengine.CommandTypePause, taskengine.CommandTypeResume, taskengine.CommandTypeCancel}
	for i, cmd := range commands {
		if cmd.Type != wantTypes[i] || cmd.State != taskengine.CommandStateSent || cmd.ExecutionID != "exec-service-1" {
			t.Fatalf("command %d = %+v", i, cmd)
		}
	}
	if len(transport.sent) != 3 {
		t.Fatalf("sent envelopes = %d, want 3", len(transport.sent))
	}
	for i, wantType := range []string{"collect.pause", "collect.resume", "collect.cancel"} {
		env := transport.sent[i]
		if env.Type != wantType || env.Source != "desktop" || env.Target != "extension" {
			t.Fatalf("envelope %d = %+v", i, env)
		}
		var payload map[string]any
		if err := json.Unmarshal(env.Data, &payload); err != nil {
			t.Fatal(err)
		}
		if payload["taskId"] != task.ID+"::etsy" || payload["commandId"] != commands[i].ID {
			t.Fatalf("payload %d = %s", i, env.Data)
		}
	}

	// Reconcile after the command timeout converges the task to cancelled.
	clock = base.Add(11 * time.Second)
	if err := engine.ReconcileCommands(ctx, clock); err != nil {
		t.Fatalf("ReconcileCommands: %v", err)
	}
	detail, err := svc.Get(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Status != "cancelled" || detail.CompletedAt == "" {
		t.Fatalf("task after timeout = %+v", detail)
	}
	cancelCmd, err := engine.GetTaskCommand(ctx, commands[2].ID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelCmd.State != taskengine.CommandStateExpired {
		t.Fatalf("cancel command state = %q, want expired", cancelCmd.State)
	}
}

func TestTaskCommandServiceAcknowledgeAndReconcile(t *testing.T) {
	db := openResearchTestDB(t)
	ctx := context.Background()
	transport := &captureCommandTransport{}
	base := time.Date(2026, 12, 24, 18, 0, 0, 0, time.UTC)
	engine, err := taskengine.NewWithOptions(ctx, db, nil, taskengine.Options{
		CommandTransport: transport,
		CommandTimeout:   5 * time.Second,
		Now:              func() time.Time { return base },
	})
	if err != nil {
		t.Fatal(err)
	}
	svc := NewTaskCommandServiceWithClock(engine, func() time.Time { return base })
	task, err := engine.CreateTask(ctx, taskengine.CreateTaskInput{
		ID:      "task-command-service",
		Kind:    taskengine.KindCollection,
		Name:    "Command service",
		Payload: map[string]any{"input": map[string]any{"goal": "x", "platforms": []string{"etsy"}}, "platforms": []string{"etsy"}},
		JobArgs: taskengine.CollectionJobArgs{TaskID: "task-command-service"},
	})
	if err != nil {
		t.Fatal(err)
	}
	attemptID := latestResearchAttemptID(t, db, task.ID)
	seedActiveCollectionExecution(t, db, "exec-service-2", task.ID, attemptID, "etsy", base.Format("2006-01-02T15:04:05.000Z"))
	if _, err := engine.CancelTask(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	commands, err := svc.List(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(commands) != 1 {
		t.Fatalf("commands = %+v", commands)
	}
	acked, err := svc.Acknowledge(commands[0].ID)
	if err != nil {
		t.Fatalf("Acknowledge: %v", err)
	}
	if acked.State != taskengine.CommandStateAcked {
		t.Fatalf("acked = %+v", acked)
	}
	if err := svc.Reconcile(base.Add(time.Minute)); err != nil {
		t.Fatalf("Reconcile: %v", err)
	}
	if _, err := svc.Acknowledge("missing"); err == nil {
		t.Fatal("expected not found error")
	}
}
