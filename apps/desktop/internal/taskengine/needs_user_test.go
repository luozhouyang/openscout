package taskengine

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestNeedsUserTaskBecomesBlockedWithoutRetry(t *testing.T) {
	db := setupDB(t)
	sink := &captureSink{}
	ctx := context.Background()
	eng, err := New(ctx, db, sink)
	if err != nil {
		t.Fatal(err)
	}
	failure := json.RawMessage(`{"code":"LOGIN_REQUIRED","kind":"needs_user","message":"sign in","retryable":false,"attempt":1}`)
	eng.SetHandlers(HandlerFuncs{
		Collection: func(context.Context, CollectionJobArgs) error {
			return NeedsUser(errors.New("sign in required"), "LOGIN_REQUIRED", failure)
		},
	})
	if err := eng.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer stopEngine(t, eng)
	task, err := eng.CreateTask(ctx, CreateTaskInput{
		ID:      "task-blocked",
		Kind:    KindCollection,
		Name:    "blocked collection",
		Payload: map[string]any{"goal": "x"},
		JobArgs: CollectionJobArgs{TaskID: "task-blocked"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if task.Status != StatusQueued {
		t.Fatalf("initial status = %s", task.Status)
	}
	waitFor(t, 5*time.Second, "blocked task", func() bool {
		current, getErr := eng.GetTask(ctx, "task-blocked")
		return getErr == nil && current.Status == StatusBlocked
	})
	current, err := eng.GetTask(ctx, "task-blocked")
	if err != nil {
		t.Fatal(err)
	}
	if current.Status != StatusBlocked || current.AttemptCount != 1 {
		t.Fatalf("blocked task = %+v", current)
	}
	var lastFailure string
	if err := db.QueryRow(`SELECT last_failure_json FROM tasks WHERE id = 'task-blocked'`).Scan(&lastFailure); err != nil {
		t.Fatal(err)
	}
	if !containsAll(lastFailure, `"code":"LOGIN_REQUIRED"`, `"kind":"needs_user"`) {
		t.Fatalf("last_failure_json = %s", lastFailure)
	}
	var attemptStatus string
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE task_id = 'task-blocked'`).Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if attemptStatus != StatusBlocked {
		t.Fatalf("attempt status = %s, want %s", attemptStatus, StatusBlocked)
	}
}

func containsAll(value string, needles ...string) bool {
	for _, needle := range needles {
		found := false
		for i := 0; i+len(needle) <= len(value); i++ {
			if value[i:i+len(needle)] == needle {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}
