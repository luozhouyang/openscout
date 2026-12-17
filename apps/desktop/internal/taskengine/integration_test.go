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

	// The app migrator must have added river_job_id to the real task_jobs table.
	var cols int
	if err := db.QueryRow(`SELECT count(*) FROM pragma_table_info('task_jobs') WHERE name = 'river_job_id'`).Scan(&cols); err != nil {
		t.Fatal(err)
	}
	if cols != 1 {
		t.Fatalf("river_job_id column missing after database.Migrate")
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
}
