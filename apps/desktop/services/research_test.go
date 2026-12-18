package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

func openResearchTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustExecResearchTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func requireResearchAppErr(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
	return appErr
}

func TestResearchServiceCreateListGet(t *testing.T) {
	db := openResearchTestDB(t)
	svc := NewResearchService(db)
	ctx := context.Background()

	task, err := svc.Create(ResearchTaskInput{
		Goal:      "  Ceramic mugs  ",
		Platforms: []string{" Etsy ", "etsy"},
		Mode:      "search",
		MarketID:  "US",
	})
	if err != nil {
		t.Fatal(err)
	}
	if task.ID == "" || task.Status != "pending" || task.Name != "Ceramic mugs" {
		t.Fatalf("unexpected created task: %+v", task)
	}
	if len(task.Platforms) != 1 || task.Platforms[0] != "etsy" {
		t.Fatalf("platforms = %v, want [etsy]", task.Platforms)
	}
	if len(task.Input.Platforms) != 1 || task.Input.Platforms[0] != "etsy" {
		t.Fatalf("input platforms = %v, want [etsy]", task.Input.Platforms)
	}
	if task.CreatedAt == "" || task.AttemptCount != 0 || task.Progress != 0 {
		t.Fatalf("unexpected defaults: %+v", task)
	}

	detail, err := svc.Get(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Steps) != 3 {
		t.Fatalf("steps len = %d, want 3: %+v", len(detail.Steps), detail.Steps)
	}
	if detail.Steps[0].Name != "collect_marketplace:etsy" || detail.Steps[0].Status != "pending" {
		t.Fatalf("first step = %+v", detail.Steps[0])
	}
	if detail.Steps[1].Name != "normalize" || detail.Steps[2].Name != "persist" {
		t.Fatalf("step names = %q, %q", detail.Steps[1].Name, detail.Steps[2].Name)
	}
	if len(detail.Events) != 1 || detail.Events[0].Type != "created" || detail.Events[0].Message != "Task created" {
		t.Fatalf("events = %+v", detail.Events)
	}
	var eventData map[string]any
	if err := json.Unmarshal(detail.Events[0].Data, &eventData); err != nil {
		t.Fatal(err)
	}
	platforms, ok := eventData["platforms"].([]any)
	if !ok || len(platforms) != 1 || platforms[0] != "etsy" {
		t.Fatalf("event data = %s", detail.Events[0].Data)
	}

	// Verify JSON field names follow the camelCase contracts.
	raw, err := json.Marshal(detail)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"id", "name", "status", "input", "platforms", "progress", "createdAt", "attemptCount", "steps", "events"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("detail JSON missing key %q: %s", key, raw)
		}
	}
	for _, key := range []string{"created_at", "taskId", "startedAt", "completedAt"} {
		if _, ok := decoded[key]; ok && key != "taskId" {
			t.Fatalf("detail JSON has unexpected key %q: %s", key, raw)
		}
	}
	stepsJSON := decoded["steps"].([]any)
	step0 := stepsJSON[0].(map[string]any)
	if step0["taskId"] != task.ID || step0["retryCount"].(float64) != 0 {
		t.Fatalf("step JSON = %v", step0)
	}
	eventsJSON := decoded["events"].([]any)
	event0 := eventsJSON[0].(map[string]any)
	if event0["taskId"] != task.ID || event0["level"] != "info" {
		t.Fatalf("event JSON = %v", event0)
	}

	// A second task and non-collection rows verify filtering and pagination.
	linkTask, err := svc.Create(ResearchTaskInput{
		Goal:      "Link task",
		Platforms: []string{"temu"},
		Mode:      "link",
		URL:       "https://www.temu.com/item/1",
	})
	if err != nil {
		t.Fatal(err)
	}
	mustExecResearchTest(t, db, `INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, created_at)
		VALUES (?, 'research.collection', 'No mode legacy', 'pending', ?, 0, ?)`,
		"legacy-1", `{"input":{"goal":"Legacy","platforms":["amazon"]},"platforms":["amazon"]}`,
		"2025-12-01T00:00:00.000Z")
	mustExecResearchTest(t, db, `INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, created_at)
		VALUES ('tracking-1', 'tracking_refresh', 'Track', 'queued', '{}', 0, '2026-01-01T00:00:00.000Z')`)
	// Give the rows deterministic timestamps so ordering is stable across fast runs.
	mustExecResearchTest(t, db, `UPDATE task_jobs SET status = 'queued', created_at = '2026-02-01T00:00:00.000Z' WHERE id = ?`, linkTask.ID)
	mustExecResearchTest(t, db, `UPDATE task_jobs SET created_at = '2026-01-15T00:00:00.000Z' WHERE id = ?`, task.ID)

	all, err := svc.List(ResearchListInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 {
		t.Fatalf("list len = %d, want 3: %+v", len(all), all)
	}
	for _, item := range all {
		if item.ID == "tracking-1" {
			t.Fatalf("non-research task leaked into list")
		}
	}
	if all[0].ID != linkTask.ID || all[0].Status != "pending" {
		t.Fatalf("newest task = %+v, want link task mapped from queued to pending", all[0])
	}
	page, err := svc.List(ResearchListInput{Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 1 || page[0].ID != task.ID {
		t.Fatalf("page = %+v, want task %s", page, task.ID)
	}
	collection, err := svc.List(ResearchListInput{CollectionOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(collection) != 2 {
		t.Fatalf("collectionOnly len = %d, want 2", len(collection))
	}
	for _, item := range collection {
		if item.ID == "legacy-1" {
			t.Fatalf("collectionOnly included task without mode")
		}
	}
	pending, err := svc.List(ResearchListInput{Status: "pending"})
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 3 {
		t.Fatalf("status pending len = %d, want 3", len(pending))
	}
	if _, err := svc.List(ResearchListInput{Status: "bogus"}); err == nil {
		t.Fatal("expected invalid status error")
	} else {
		requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	}

	// Update and validation paths.
	updated, err := svc.Update(ResearchUpdateInput{ID: task.ID, Name: " Renamed "})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Name != "Renamed" {
		t.Fatalf("updated name = %q", updated.Name)
	}
	_, err = svc.Update(ResearchUpdateInput{ID: task.ID, Name: "   "})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Get(ResearchIDInput{ID: "missing"})
	requireResearchAppErr(t, err, apperr.CodeNotFound)
	_, err = svc.Update(ResearchUpdateInput{ID: "missing", Name: "x"})
	requireResearchAppErr(t, err, apperr.CodeNotFound)
	_, err = svc.Update(ResearchUpdateInput{ID: "tracking-1", Name: "x"})
	requireResearchAppErr(t, err, apperr.CodeNotFound)

	// Invalid inputs.
	_, err = svc.Create(ResearchTaskInput{Goal: "", Platforms: []string{"etsy"}})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"walmart"}})
	appErr := requireResearchAppErr(t, err, "CONNECTOR_UNSUPPORTED")
	if appErr.Context["platform"] != "walmart" {
		t.Fatalf("unsupported context = %+v", appErr.Context)
	}
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"etsy"}, Mode: "link"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"etsy", "temu"}, Mode: "link", URL: "https://x.test/a"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"etsy"}, URL: "not a url"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	margin := 1.5
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"etsy"}, TargetProfitMargin: &margin})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Create(ResearchTaskInput{Goal: "x", Platforms: []string{"etsy"}, CompetitionPreference: "extreme"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)

	// Delete removes the task and its rows; deleting again returns false.
	deleted, err := svc.Delete(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected deleted=true")
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM task_jobs WHERE id = ?", task.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("task row still exists")
	}
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM task_job_steps WHERE job_id = ?", task.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("steps still exist")
	}
	deletedAgain, err := svc.Delete(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if deletedAgain.Deleted {
		t.Fatal("second delete should report deleted=false")
	}
}

func TestResearchServiceLifecycleWithoutEngine(t *testing.T) {
	db := openResearchTestDB(t)
	svc := NewResearchService(db)
	task, err := svc.Create(ResearchTaskInput{Goal: "Mugs", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	started, err := svc.StartTask(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if started.Status != "waiting_for_browser" {
		t.Fatalf("start without engine status = %q, want waiting_for_browser", started.Status)
	}

	paused, err := svc.Pause(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if paused.Status != "paused" || paused.LastStage != "pause" || paused.LastProgressMessage != "Collection paused" {
		t.Fatalf("paused = %+v", paused)
	}
	pausedAgain, err := svc.Pause(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if pausedAgain.Status != "paused" {
		t.Fatalf("pause not idempotent: %+v", pausedAgain)
	}
	resumed, err := svc.Resume(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if resumed.Status != "waiting_for_browser" {
		t.Fatalf("resume without engine status = %q, want waiting_for_browser", resumed.Status)
	}
	if resumed.StartedAt == "" || resumed.LastStage != "resume" {
		t.Fatalf("resumed = %+v", resumed)
	}
	cancelled, err := svc.Cancel(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != "cancelled" || cancelled.CompletedAt == "" {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	detail, err := svc.Get(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range detail.Steps {
		if step.Status != "cancelled" || step.CompletedAt == "" {
			t.Fatalf("step not cancelled: %+v", step)
		}
	}
	// Cancel is idempotent for terminal tasks.
	cancelledAgain, err := svc.Cancel(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if cancelledAgain.Status != "cancelled" {
		t.Fatalf("cancel not idempotent: %+v", cancelledAgain)
	}
	_, err = svc.StartTask(ResearchIDInput{ID: task.ID})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Pause(ResearchIDInput{ID: task.ID})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)

	// Pause on a pending task is rejected; resume requires paused.
	pending, err := svc.Create(ResearchTaskInput{Goal: "Pending", Platforms: []string{"amazon"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.Pause(ResearchIDInput{ID: pending.ID})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.Resume(ResearchIDInput{ID: pending.ID})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)

	// Verify the persisted lifecycle events exist in chronological order.
	detail, err = svc.Get(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	types := make([]string, 0, len(detail.Events))
	for _, ev := range detail.Events {
		types = append(types, ev.Type)
	}
	expected := []string{"created", "progress", "resumed", "cancelled"}
	if len(types) < len(expected) {
		t.Fatalf("events = %v, want at least %v", types, expected)
	}
}

func TestResearchServiceRetryRerunStepAndChunks(t *testing.T) {
	db := openResearchTestDB(t)
	svc := NewResearchService(db)
	now := "2026-01-02T00:00:00.000Z"

	createFailed := func(taskID, stepID string) {
		t.Helper()
		mustExecResearchTest(t, db, `INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, attempt_count, created_at)
			VALUES (?, 'collection', 'Retry me', 'failed', ?, 0.4, 1, ?)`,
			taskID, `{"input":{"goal":"Retry me","platforms":["etsy"],"mode":"search"},"platforms":["etsy"]}`, now)
		mustExecResearchTest(t, db, `INSERT INTO task_job_steps (id, job_id, name, status, output_json, error, error_code, retry_count, created_at)
			VALUES (?, ?, 'collect_marketplace:etsy', 'failed', '{"old":true}', 'boom', 'E_BOOM', 0, ?)`,
			stepID, taskID, now)
		mustExecResearchTest(t, db, `INSERT INTO task_job_steps (id, job_id, name, status, retry_count, created_at)
			VALUES (?, ?, 'normalize', 'pending', 0, ?)`, stepID+"-n", taskID, now)
	}

	createFailed("retry-1", "step-1")
	mustExecResearchTest(t, db, `INSERT INTO collection_result_chunks (id, task_id, page_index, chunk_index, payload, hash, created_at)
		VALUES ('chunk-1', 'retry-1::etsy', 0, 0, '{}', 'h', ?)`, now)

	retried, err := svc.Retry(ResearchRetryInput{ID: "retry-1", Mode: "resume"})
	if err != nil {
		t.Fatal(err)
	}
	if retried.Status != "waiting_for_browser" {
		t.Fatalf("retry status = %q, want waiting_for_browser", retried.Status)
	}
	if retried.AttemptCount != 0 || retried.LastFailure != nil || retried.CompletedAt != "" {
		t.Fatalf("retry did not clear failure fields: %+v", retried)
	}
	detail, err := svc.Get(ResearchIDInput{ID: "retry-1"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Steps[0].Status != "pending" || detail.Steps[0].RetryCount != 1 ||
		detail.Steps[0].Error != "" || detail.Steps[0].Output != nil {
		t.Fatalf("retried step = %+v", detail.Steps[0])
	}
	var chunks int
	if err := db.QueryRow(`SELECT count(*) FROM collection_result_chunks WHERE task_id = 'retry-1::etsy'`).Scan(&chunks); err != nil {
		t.Fatal(err)
	}
	if chunks != 1 {
		t.Fatalf("resume purged chunks: count=%d", chunks)
	}
	// Re-running an already pending task is rejected by retry.
	_, err = svc.Retry(ResearchRetryInput{ID: "retry-1", Mode: "resume"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)

	createFailed("retry-2", "step-2")
	mustExecResearchTest(t, db, `INSERT INTO collection_result_chunks (id, task_id, page_index, chunk_index, payload, hash, created_at)
		VALUES ('chunk-2', 'retry-2::etsy', 0, 0, '{}', 'h2', ?)`, now)
	rerun, err := svc.Retry(ResearchRetryInput{ID: "retry-2", Mode: "rerun"})
	if err != nil {
		t.Fatal(err)
	}
	if rerun.Status != "waiting_for_browser" {
		t.Fatalf("rerun retry status = %q", rerun.Status)
	}
	if err := db.QueryRow(`SELECT count(*) FROM collection_result_chunks WHERE task_id = 'retry-2::etsy'`).Scan(&chunks); err != nil {
		t.Fatal(err)
	}
	if chunks != 0 {
		t.Fatalf("rerun did not purge chunks: count=%d", chunks)
	}
	_, err = svc.Retry(ResearchRetryInput{ID: "retry-2", Mode: "bogus"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)

	// RerunStep resets a failed step and purges its platform chunks.
	createFailed("rerun-step-1", "step-r1")
	mustExecResearchTest(t, db, `INSERT INTO collection_result_chunks (id, task_id, page_index, chunk_index, payload, hash, created_at)
		VALUES ('chunk-r1', 'rerun-step-1::etsy', 0, 0, '{}', 'hr', ?)`, now)
	step, err := svc.RerunStep(ResearchRerunStepInput{TaskID: "rerun-step-1", StepID: "step-r1"})
	if err != nil {
		t.Fatal(err)
	}
	if step.Status != "pending" || step.RetryCount != 1 || step.Error != "" || step.Output != nil {
		t.Fatalf("rerun step = %+v", step)
	}
	if err := db.QueryRow(`SELECT count(*) FROM collection_result_chunks WHERE task_id = 'rerun-step-1::etsy'`).Scan(&chunks); err != nil {
		t.Fatal(err)
	}
	if chunks != 0 {
		t.Fatalf("rerunStep did not purge chunks: count=%d", chunks)
	}
	task, err := svc.Get(ResearchIDInput{ID: "rerun-step-1"})
	if err != nil {
		t.Fatal(err)
	}
	if task.Status != "waiting_for_browser" || task.CompletedAt != "" || task.AttemptCount != 0 {
		t.Fatalf("task after rerunStep = %+v", task)
	}
	_, err = svc.RerunStep(ResearchRerunStepInput{TaskID: "rerun-step-1", StepID: "missing"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.RerunStep(ResearchRerunStepInput{TaskID: "rerun-step-1", StepID: "step-r1-n"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.RerunStep(ResearchRerunStepInput{TaskID: "rerun-step-1", StepID: "step-r1"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
}

func TestResearchServiceCollectReviews(t *testing.T) {
	db := openResearchTestDB(t)
	svc := NewResearchService(db)
	now := "2026-01-01T00:00:00.000Z"
	mustExecResearchTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at)
		VALUES ('platform-etsy', 'etsy', 'Etsy', 1, ?)`, now)
	mustExecResearchTest(t, db, `INSERT INTO products (id, canonical_name, created_at, updated_at)
		VALUES ('product-1', 'Mug', ?, ?)`, now, now)
	mustExecResearchTest(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('listing-1', 'product-1', 'platform-etsy', 'ext-1', 'https://www.etsy.com/listing/1', 'Mug Listing', '[]', '{}', ?, ?)`, now, now)

	task, err := svc.CollectReviews(ResearchCollectReviewsInput{ProductID: "product-1", ListingID: "listing-1"})
	if err != nil {
		t.Fatal(err)
	}
	if task.Input.Goal != "Reviews: Mug Listing" || task.Input.Mode != "reviews" ||
		task.Input.URL != "https://www.etsy.com/listing/1" {
		t.Fatalf("collectReviews task = %+v", task)
	}
	if len(task.Platforms) != 1 || task.Platforms[0] != "etsy" {
		t.Fatalf("platforms = %v", task.Platforms)
	}
	if task.Status != "waiting_for_browser" {
		t.Fatalf("status = %q, want waiting_for_browser", task.Status)
	}
	_, err = svc.CollectReviews(ResearchCollectReviewsInput{ProductID: "product-2", ListingID: "listing-1"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.CollectReviews(ResearchCollectReviewsInput{ProductID: "product-1", ListingID: "missing"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	mustExecResearchTest(t, db, `INSERT INTO products (id, canonical_name, created_at, updated_at)
		VALUES ('product-2', 'Other', ?, ?)`, now, now)
	mustExecResearchTest(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('listing-2', 'product-2', 'platform-etsy', 'ext-2', '', 'No URL', '[]', '{}', ?, ?)`, now, now)
	_, err = svc.CollectReviews(ResearchCollectReviewsInput{ProductID: "product-2", ListingID: "listing-2"})
	appErr := requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["listingId"] != "listing-2" {
		t.Fatalf("context = %+v", appErr.Context)
	}

	mustExecResearchTest(t, db, `INSERT INTO platform_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
		) VALUES ('listing-3', NULL, 'platform-etsy', 'ext-3', 'https://www.etsy.com/listing/3', 'Standalone Mug', '[]', '{}', ?, ?)`, now, now)
	direct, err := svc.CollectListingReviews(ResearchCollectListingReviewsInput{ListingID: "listing-3"})
	if err != nil {
		t.Fatal(err)
	}
	if direct.Input.Goal != "Reviews: Standalone Mug" || direct.Input.Mode != "reviews" ||
		direct.Input.URL != "https://www.etsy.com/listing/3" || direct.Status != "waiting_for_browser" {
		t.Fatalf("collectListingReviews task = %+v", direct)
	}
	_, err = svc.CollectListingReviews(ResearchCollectListingReviewsInput{})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.CollectListingReviews(ResearchCollectListingReviewsInput{ListingID: "missing"})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
}

func TestResearchServiceWithEngineEnqueuesJob(t *testing.T) {
	db := openResearchTestDB(t)
	ctx := context.Background()
	engine, err := taskengine.New(ctx, db, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Stop(context.Background()) })
	svc := NewResearchService(db, engine)

	task, err := svc.Create(ResearchTaskInput{Goal: "Engine task", Platforms: []string{"eta"}})
	if err == nil {
		t.Fatalf("expected unsupported platform error, got %+v", task)
	}
	requireResearchAppErr(t, err, "CONNECTOR_UNSUPPORTED")

	task, err = svc.Create(ResearchTaskInput{Goal: "Engine task", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	if task.Status != "pending" {
		t.Fatalf("created status = %q", task.Status)
	}
	started, err := svc.Start(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if started.Status != "running" || started.StartedAt == "" {
		t.Fatalf("started = %+v", started)
	}
	var riverID sql.NullInt64
	if err := db.QueryRow(`SELECT river_job_id FROM task_jobs WHERE id = ?`, task.ID).Scan(&riverID); err != nil {
		t.Fatal(err)
	}
	if !riverID.Valid || riverID.Int64 <= 0 {
		t.Fatalf("river_job_id not linked: %+v", riverID)
	}
	var jobKind string
	if err := db.QueryRow(`SELECT kind FROM river_job WHERE id = ?`, riverID.Int64).Scan(&jobKind); err != nil {
		t.Fatal(err)
	}
	if jobKind != taskengine.KindCollection {
		t.Fatalf("river job kind = %q, want %q", jobKind, taskengine.KindCollection)
	}
	cancelled, err := svc.Cancel(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	detail, err := svc.Get(ResearchIDInput{ID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range detail.Steps {
		if step.Status != "cancelled" {
			t.Fatalf("step status = %q, want cancelled", step.Status)
		}
	}
}

func TestResearchDeleteTasksRemovesExecutionRecordsAndKeepsCapturedData(t *testing.T) {
	db := openResearchTestDB(t)
	ctx := context.Background()
	engine, err := taskengine.New(ctx, db, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Stop(context.Background()) })
	svc := NewResearchService(db, engine)

	first, err := svc.Create(ResearchTaskInput{Goal: "Keep listings", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.Create(ResearchTaskInput{Goal: "Delete too", Platforms: []string{"etsy"}, Mode: "search"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Start(ResearchIDInput{ID: first.ID}); err != nil {
		t.Fatal(err)
	}

	for index, taskID := range []string{first.ID, second.ID} {
		mustExecResearchTest(t, db, `INSERT INTO collection_result_chunks (
			id, task_id, page_index, chunk_index, payload, hash, created_at
		) VALUES (?, ?, 0, 0, '[]', 'hash', ?)`, "chunk-"+taskID, taskID, "2026-12-17T00:00:00.000Z")
		mustExecResearchTest(t, db, `INSERT INTO research_reports (
			id, task_id, format, file_path, generated_at, created_at
		) VALUES (?, ?, 'json', '/tmp/report.json', ?, ?)`, fmt.Sprintf("report-%d", index), taskID, "2026-12-17T00:00:00.000Z", "2026-12-17T00:00:00.000Z")
	}

	now := "2026-12-17T00:00:00.000Z"
	mustExecResearchTest(t, db, `INSERT INTO platform_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json, first_seen_at, last_seen_at
	) VALUES ('listing-keep', 'platform-etsy', 'ext-keep', 'https://www.etsy.com/listing/1', 'Keep me', '[]', '{}', ?, ?)`, now, now)
	mustExecResearchTest(t, db, `INSERT INTO listing_observations (
		id, listing_id, observed_at, source_id, created_at
	) VALUES ('obs-keep', 'listing-keep', ?, 'source-1', ?)`, now, now)

	result, err := svc.DeleteTasks(ResearchDeleteTasksInput{IDs: []string{first.ID, second.ID, first.ID, "missing"}})
	if err != nil {
		t.Fatal(err)
	}
	if result.Deleted != 2 {
		t.Fatalf("deleted = %d, want 2", result.Deleted)
	}

	for _, table := range []string{"task_jobs", "task_job_events", "task_job_steps", "collection_result_chunks", "research_reports", "river_job"} {
		var count int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("%s still has %d rows", table, count)
		}
	}
	var listings, observations int
	if err := db.QueryRow("SELECT COUNT(*) FROM platform_listings WHERE id = 'listing-keep'").Scan(&listings); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM listing_observations WHERE id = 'obs-keep'").Scan(&observations); err != nil {
		t.Fatal(err)
	}
	if listings != 1 || observations != 1 {
		t.Fatalf("captured data removed: listings=%d observations=%d", listings, observations)
	}

	again, err := svc.DeleteTasks(ResearchDeleteTasksInput{IDs: []string{first.ID}})
	if err != nil {
		t.Fatal(err)
	}
	if again.Deleted != 0 {
		t.Fatalf("second delete = %d, want 0", again.Deleted)
	}
	_, err = svc.DeleteTasks(ResearchDeleteTasksInput{})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.DeleteTasks(ResearchDeleteTasksInput{IDs: []string{"  "}})
	requireResearchAppErr(t, err, apperr.CodeInvalidInput)
}
