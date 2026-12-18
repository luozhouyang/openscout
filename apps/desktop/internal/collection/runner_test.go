package collection

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

type fakeTransport struct {
	mu        sync.Mutex
	connected bool
	sent      []channel.MessageEnvelope
	onSend    func(channel.MessageEnvelope)
}

func (f *fakeTransport) Send(v any) error {
	env, ok := v.(channel.MessageEnvelope)
	if !ok {
		return errors.New("fakeTransport: expected channel.MessageEnvelope")
	}
	f.mu.Lock()
	f.sent = append(f.sent, env)
	handler := f.onSend
	f.mu.Unlock()
	if handler != nil {
		handler(env)
	}
	return nil
}

func (f *fakeTransport) Status() channel.ExtensionStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	auth := "unpaired"
	if f.connected {
		auth = "paired"
	}
	return channel.ExtensionStatus{
		Connected: f.connected,
		Auth:      auth,
		Port:      47831,
	}
}

func (f *fakeTransport) envelopesOfType(eventType string) []channel.MessageEnvelope {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []channel.MessageEnvelope
	for _, env := range f.sent {
		if env.Type == eventType {
			out = append(out, env)
		}
	}
	return out
}

func setupCollectionTask(t *testing.T) (*Runner, *repositories.Research, *sql.DB, *fakeTransport, string) {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(filepath.Join(t.TempDir(), "collection.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	eng, err := taskengine.New(ctx, db, nil)
	if err != nil {
		t.Fatal(err)
	}
	repo := repositories.NewResearch(db)
	now := "2026-12-18T00:00:00.000Z"
	taskID := "task-collect-1"
	payload := "{\"input\":{\"goal\":\"ceramic mug\",\"platforms\":[\"etsy\"],\"mode\":\"search\",\"marketId\":\"US\"},\"platforms\":[\"etsy\"]}"
	stepInput := "{\"goal\":\"ceramic mug\",\"mode\":\"search\",\"platform\":\"etsy\"}"
	task := repositories.ResearchTaskRecord{
		ID:          taskID,
		Kind:        repositories.ResearchCollectionKind,
		Name:        "ceramic mug",
		Status:      "running",
		PayloadJSON: payload,
		Progress:    0,
		CreatedAt:   now,
	}
	steps := []repositories.ResearchTaskStepRecord{
		{
			ID:        "step-collect",
			TaskID:    taskID,
			Name:      "collect_marketplace:etsy",
			Status:    "pending",
			InputJSON: &stepInput,
			CreatedAt: now,
		},
		{ID: "step-normalize", TaskID: taskID, Name: "normalize", Status: "pending", CreatedAt: now},
		{ID: "step-persist", TaskID: taskID, Name: "persist", Status: "pending", CreatedAt: now},
	}
	if err := repo.CreateTaskWithSteps(ctx, task, steps, nil); err != nil {
		t.Fatal(err)
	}
	transport := &fakeTransport{connected: true}
	runner := NewRunner(Options{
		DB:        db,
		Engine:    eng,
		Transport: transport,
		Now:       func() time.Time { return time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC) },
		Timeout:   3 * time.Second,
	})
	return runner, repo, db, transport, taskID
}

func envelope(eventType string, payload any) channel.MessageEnvelope {
	data, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}
	return channel.MessageEnvelope{
		ID:            "env-" + eventType,
		Version:       "1",
		Type:          eventType,
		Timestamp:     "2026-12-18T00:00:00Z",
		Source:        "extension",
		Target:        "desktop",
		CorrelationID: "corr",
		Data:          data,
	}
}

func TestRunCollectionDispatchesAndPersistsResults(t *testing.T) {
	runner, repo, db, transport, taskID := setupCollectionTask(t)
	var sentPayload collectTaskPayload
	transport.onSend = func(env channel.MessageEnvelope) {
		if env.Type != "collect.task" {
			return
		}
		if err := json.Unmarshal(env.Data, &sentPayload); err != nil {
			t.Errorf("decode collect.task payload: %v", err)
			return
		}
		go func() {
			ctx := context.Background()
			_ = runner.HandleTaskEvent(ctx, envelope("task.accepted", map[string]any{
				"taskId":     env.CorrelationID,
				"acceptedAt": "2026-12-18T00:00:01.000Z",
			}))
			_ = runner.HandleCollectResult(ctx, envelope("collect.result", map[string]any{
				"taskId":   env.CorrelationID,
				"platform": "etsy",
				"action":   "search",
				"pageUrl":  "https://www.etsy.com/search?q=ceramic+mug",
				"records": []any{
					map[string]any{
						"externalId":  "123456789",
						"title":       "Handmade Ceramic Mug",
						"url":         "https://www.etsy.com/listing/123456789/handmade-ceramic-mug",
						"description": "Stoneware mug",
						"price":       map[string]any{"amount": 24.5, "currency": "USD"},
						"rating":      4.8,
						"reviewCount": 12,
						"ratingDistribution": []any{
							map[string]any{"rating": 5, "ratio": 0.8, "count": 10},
							map[string]any{"rating": 4, "ratio": 0.2},
							map[string]any{"rating": 9, "ratio": 0.5},
						},
						"images":     []any{"https://i.etsystatic.com/mug.jpg"},
						"attributes": map[string]any{"color": "blue"},
					},
				},
				"extractedAt": "2026-12-18T00:00:02.000Z",
				"warnings":    []any{},
				"pageIndex":   0,
				"chunkIndex":  0,
				"totalChunks": 1,
			}))
			_ = runner.HandleTaskEvent(ctx, envelope("task.completed", map[string]any{
				"taskId": env.CorrelationID,
			}))
		}()
	}

	if err := runner.RunCollection(context.Background(), taskengine.CollectionJobArgs{TaskID: taskID}); err != nil {
		t.Fatalf("RunCollection: %v", err)
	}

	taskEnv := transport.envelopesOfType("collect.task")
	if len(taskEnv) != 1 {
		t.Fatalf("collect.task envelopes = %d, want 1", len(taskEnv))
	}
	if sentPayload.TaskID != taskID+"::etsy" || sentPayload.Platform != "etsy" ||
		sentPayload.Action != "search" || sentPayload.Query != "ceramic mug" ||
		sentPayload.MarketID != "US" || sentPayload.ExpectedCurrency != "USD" ||
		sentPayload.URL != "https://www.etsy.com/us-en/search?q=ceramic+mug" {
		t.Fatalf("unexpected collect.task payload: %#v", sentPayload)
	}
	if acks := transport.envelopesOfType("collect.result.ack"); len(acks) != 1 {
		t.Fatalf("collect.result.ack envelopes = %d, want 1", len(acks))
	}

	steps, err := repo.ListSteps(context.Background(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range steps {
		if step.Status != "completed" {
			t.Fatalf("step %s status = %s, want completed", step.Name, step.Status)
		}
	}
	if steps[0].OutputJSON == nil || !strings.Contains(*steps[0].OutputJSON, "\"records\":1") {
		t.Fatalf("collect step output missing record count: %v", steps[0].OutputJSON)
	}

	var title, currency string
	var price float64
	if err := db.QueryRow("SELECT title, price, currency FROM platform_listings WHERE platform_id='etsy' AND external_id='123456789'").
		Scan(&title, &price, &currency); err != nil {
		t.Fatalf("query persisted listing: %v", err)
	}
	if title != "Handmade Ceramic Mug" || price != 24.5 || currency != "USD" {
		t.Fatalf("unexpected listing row: title=%q price=%v currency=%q", title, price, currency)
	}
	var observations int
	if err := db.QueryRow("SELECT COUNT(*) FROM listing_observations").Scan(&observations); err != nil || observations != 1 {
		t.Fatalf("listing observations = %d, err = %v", observations, err)
	}
	var distributionJSON sql.NullString
	if err := db.QueryRow("SELECT rating_distribution_json FROM listing_observations").Scan(&distributionJSON); err != nil {
		t.Fatalf("query rating distribution: %v", err)
	}
	if !distributionJSON.Valid {
		t.Fatal("rating_distribution_json = NULL, want persisted histogram")
	}
	var buckets []map[string]any
	if err := json.Unmarshal([]byte(distributionJSON.String), &buckets); err != nil {
		t.Fatalf("decode rating distribution: %v", err)
	}
	if len(buckets) != 2 || buckets[0]["rating"] != float64(5) || buckets[0]["ratio"] != 0.8 ||
		buckets[0]["count"] != float64(10) || buckets[1]["rating"] != float64(4) ||
		buckets[1]["ratio"] != 0.2 {
		t.Fatalf("persisted rating distribution = %#v", buckets)
	}
	var processed int
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_result_chunks WHERE processed_at IS NOT NULL").Scan(&processed); err != nil || processed != 1 {
		t.Fatalf("processed chunks = %d, err = %v", processed, err)
	}
	var eventCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM task_job_events WHERE job_id=? AND type='page_committed'", taskID).Scan(&eventCount); err != nil || eventCount != 1 {
		t.Fatalf("page_committed events = %d, err = %v", eventCount, err)
	}
}

func TestBuildCollectTaskUsesMarketStorefront(t *testing.T) {
	payload := researchTaskPayload{
		Input: struct {
			Goal      string   `json:"goal"`
			Platforms []string `json:"platforms"`
			Mode      string   `json:"mode"`
			URL       string   `json:"url"`
			MarketID  string   `json:"marketId"`
		}{Goal: "ceramic mug", Platforms: []string{"amazon"}, Mode: "search", MarketID: "UK"},
	}
	task, err := buildCollectTask("task-1", "amazon", payload, "attempt-1")
	if err != nil {
		t.Fatal(err)
	}
	if task.URL != "https://www.amazon.co.uk/s?k=ceramic+mug" ||
		task.MarketID != "UK" || task.ExpectedCurrency != "GBP" {
		t.Fatalf("unexpected UK amazon task: %#v", task)
	}

	payload.Input.Mode = "link"
	payload.Input.URL = "https://www.amazon.com/Some-Product/dp/B08N5WRWNW"
	payload.Input.MarketID = "DE"
	linkTask, err := buildCollectTask("task-2", "amazon", payload, "attempt-2")
	if err != nil {
		t.Fatal(err)
	}
	if linkTask.URL != "https://www.amazon.de/Some-Product/dp/B08N5WRWNW" ||
		linkTask.MarketID != "DE" || linkTask.ExpectedCurrency != "EUR" {
		t.Fatalf("unexpected DE amazon link task: %#v", linkTask)
	}
}

func TestRunCollectionMarksStepFailedOnExtensionFailure(t *testing.T) {
	runner, repo, db, transport, taskID := setupCollectionTask(t)
	transport.onSend = func(env channel.MessageEnvelope) {
		if env.Type != "collect.task" {
			return
		}
		go func() {
			_ = runner.HandleTaskEvent(context.Background(), envelope("task.failed", map[string]any{
				"taskId":    env.CorrelationID,
				"error":     "Rate limited by Etsy",
				"errorCode": "RATE_LIMITED",
			}))
		}()
	}
	err := runner.RunCollection(context.Background(), taskengine.CollectionJobArgs{TaskID: taskID})
	if err == nil || !strings.Contains(err.Error(), "Rate limited by Etsy") {
		t.Fatalf("expected failure error, got %v", err)
	}
	steps, listErr := repo.ListSteps(context.Background(), taskID)
	if listErr != nil {
		t.Fatal(listErr)
	}
	if steps[0].Status != "failed" || steps[0].ErrorCode == nil || *steps[0].ErrorCode != "RATE_LIMITED" {
		t.Fatalf("unexpected failed step: %#v", steps[0])
	}
	var listings int
	if err := db.QueryRow("SELECT COUNT(*) FROM platform_listings").Scan(&listings); err != nil || listings != 0 {
		t.Fatalf("listings = %d, err = %v", listings, err)
	}
}

func TestRunCollectionReportsDisconnectedExtension(t *testing.T) {
	runner, repo, _, transport, taskID := setupCollectionTask(t)
	transport.connected = false
	err := runner.RunCollection(context.Background(), taskengine.CollectionJobArgs{TaskID: taskID})
	if !errors.Is(err, ErrExtensionDisconnected) {
		t.Fatalf("expected ErrExtensionDisconnected, got %v", err)
	}
	steps, listErr := repo.ListSteps(context.Background(), taskID)
	if listErr != nil {
		t.Fatal(listErr)
	}
	if steps[0].Status != "failed" {
		t.Fatalf("collect step status = %s, want failed", steps[0].Status)
	}
	if len(transport.envelopesOfType("collect.task")) != 0 {
		t.Fatal("collect.task must not be sent while the extension is disconnected")
	}
}

func TestHandleCollectResultIsIdempotentForSameChunk(t *testing.T) {
	runner, _, db, transport, _ := setupCollectionTask(t)
	result := envelope("collect.result", map[string]any{
		"taskId":   "task-collect-1::etsy",
		"platform": "etsy",
		"action":   "search",
		"pageUrl":  "https://www.etsy.com/search?q=ceramic+mug",
		"records": []any{
			map[string]any{
				"externalId": "duplicate-1",
				"title":      "Duplicate-safe mug",
				"url":        "https://www.etsy.com/listing/duplicate-1",
			},
		},
		"extractedAt": "2026-12-18T00:00:02.000Z",
		"warnings":    []any{},
		"pageIndex":   0,
		"chunkIndex":  0,
	})
	if err := runner.HandleCollectResult(context.Background(), result); err != nil {
		t.Fatal(err)
	}
	if err := runner.HandleCollectResult(context.Background(), result); err != nil {
		t.Fatal(err)
	}
	var listings, observations, chunks int
	if err := db.QueryRow("SELECT COUNT(*) FROM platform_listings").Scan(&listings); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM listing_observations").Scan(&observations); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_result_chunks").Scan(&chunks); err != nil {
		t.Fatal(err)
	}
	if listings != 1 || observations != 1 || chunks != 1 {
		t.Fatalf("listings=%d observations=%d chunks=%d", listings, observations, chunks)
	}
	if len(transport.envelopesOfType("collect.result.ack")) != 2 {
		t.Fatalf("expected ack for both duplicate deliveries")
	}
}
