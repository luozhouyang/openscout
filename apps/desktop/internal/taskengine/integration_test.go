package taskengine

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func TestEngineWithAppDatabaseMigrations(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	eng, err := NewWithOptions(ctx, db, nil, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer eng.Stop(context.Background())

	// The clean-slate schema keeps river_job_id on task_attempts.
	var cols int
	if err := db.QueryRow(`SELECT count(*) FROM pragma_table_info('task_attempts') WHERE name = 'river_job_id'`).Scan(&cols); err != nil {
		t.Fatal(err)
	}
	if cols != 1 {
		t.Fatalf("task_attempts.river_job_id column missing after database.Migrate")
	}

	task, err := eng.CreateTask(ctx, CreateTaskInput{
		Kind:    KindReviewAnalysis,
		Name:    "review",
		Payload: map[string]any{"ok": true},
		JobArgs: ReviewAnalysisJobArgs{TaskID: "placeholder"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if task.ID == "" || task.RiverJobID == nil {
		t.Fatalf("task not persisted with river job: %+v", task)
	}
	var attempts int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_attempts WHERE task_id = ?`, task.ID).Scan(&attempts); err != nil {
		t.Fatal(err)
	}
	if attempts != 1 {
		t.Fatalf("task attempts = %d, want 1", attempts)
	}
}
