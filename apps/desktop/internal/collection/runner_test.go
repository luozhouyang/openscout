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
	mu             sync.Mutex
	connected      bool
	features       map[string]bool
	sent           []channel.MessageEnvelope
	sentBusiness   []channel.BusinessEnvelope
	onSend         func(channel.MessageEnvelope)
	onSendBusiness func(channel.BusinessEnvelope)
}

func (f *fakeTransport) SupportsFeature(feature string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.features[feature]
}

func (f *fakeTransport) enableV2() {
	f.mu.Lock()
	f.features = map[string]bool{
		channel.FeatureTaskExecutionV2: true,
		channel.FeatureResultBatchV2:   true,
	}
	f.mu.Unlock()
}

func (f *fakeTransport) Send(v any) error {
	switch env := v.(type) {
	case channel.MessageEnvelope:
		f.mu.Lock()
		f.sent = append(f.sent, env)
		handler := f.onSend
		f.mu.Unlock()
		if handler != nil {
			handler(env)
		}
		return nil
	case channel.BusinessEnvelope:
		f.mu.Lock()
		f.sentBusiness = append(f.sentBusiness, env)
		handler := f.onSendBusiness
		f.mu.Unlock()
		if handler != nil {
			handler(env)
		}
		return nil
	default:
		return errors.New("fakeTransport: expected channel.MessageEnvelope or channel.BusinessEnvelope")
	}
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

func (f *fakeTransport) businessEnvelopesOfType(messageType string) []channel.BusinessEnvelope {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []channel.BusinessEnvelope
	for _, env := range f.sentBusiness {
		if env.MessageType == messageType {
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
	if err := db.QueryRow("SELECT title, price, currency FROM product_listings WHERE platform_id='etsy' AND external_id='123456789'").
		Scan(&title, &price, &currency); err != nil {
		t.Fatalf("query persisted listing: %v", err)
	}
	if title != "Handmade Ceramic Mug" || price != 24.5 || currency != "USD" {
		t.Fatalf("unexpected listing row: title=%q price=%v currency=%q", title, price, currency)
	}
	var observations int
	if err := db.QueryRow("SELECT COUNT(*) FROM product_listing_observations").Scan(&observations); err != nil || observations != 1 {
		t.Fatalf("listing observations = %d, err = %v", observations, err)
	}
	var distributionJSON sql.NullString
	if err := db.QueryRow("SELECT rating_distribution_json FROM product_listing_observations").Scan(&distributionJSON); err != nil {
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
	var processed, rawRecords, acked int
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_result_batches WHERE status='processed' AND processed_at IS NOT NULL").Scan(&processed); err != nil || processed != 1 {
		t.Fatalf("processed batches = %d, err = %v", processed, err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_raw_records").Scan(&rawRecords); err != nil || rawRecords != 1 {
		t.Fatalf("raw records = %d, err = %v", rawRecords, err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_result_batches WHERE acked_at IS NOT NULL").Scan(&acked); err != nil || acked != 1 {
		t.Fatalf("acked batches = %d, err = %v", acked, err)
	}
	var eventCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM task_execution_events WHERE task_id=? AND event_type='page_committed'", taskID).Scan(&eventCount); err != nil || eventCount != 1 {
		t.Fatalf("page_committed events = %d, err = %v", eventCount, err)
	}
	var completedExecutions int
	if err := db.QueryRow("SELECT COUNT(*) FROM task_executions WHERE task_id=? AND platform='etsy' AND status='completed'", taskID).Scan(&completedExecutions); err != nil || completedExecutions != 1 {
		t.Fatalf("completed executions = %d, err = %v", completedExecutions, err)
	}
}

func TestBuildCollectTaskUsesMarketStorefront(t *testing.T) {
	payload := researchTaskPayload{
		Input: researchTaskInput{
			Goal: "ceramic mug", Platforms: []string{"amazon"}, Mode: "search", MarketID: "UK",
		},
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
	if err := db.QueryRow("SELECT COUNT(*) FROM product_listings").Scan(&listings); err != nil || listings != 0 {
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
	var listings, observations, batches, rawRecords int
	if err := db.QueryRow("SELECT COUNT(*) FROM product_listings").Scan(&listings); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM product_listing_observations").Scan(&observations); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_result_batches").Scan(&batches); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM collection_raw_records").Scan(&rawRecords); err != nil {
		t.Fatal(err)
	}
	if listings != 1 || observations != 1 || batches != 1 || rawRecords != 1 {
		t.Fatalf("listings=%d observations=%d batches=%d rawRecords=%d", listings, observations, batches, rawRecords)
	}
	if len(transport.envelopesOfType("collect.result.ack")) != 2 {
		t.Fatalf("expected ack for both duplicate deliveries")
	}
}

func businessEnvelope(
	messageType, taskID, attemptID, executionID string,
	payload any,
) channel.BusinessEnvelope {
	data, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}
	return channel.BusinessEnvelope{
		ProtocolVersion: channel.BusinessProtocolVersion,
		MessageID:       "msg-" + messageType,
		MessageType:     messageType,
		TaskID:          taskID,
		AttemptID:       attemptID,
		ExecutionID:     executionID,
		Timestamp:       "2026-12-18T00:00:00Z",
		Payload:         data,
	}
}

func TestRunCollectionDispatchesV2ExecutionAndAcknowledgesBatch(t *testing.T) {
	runner, repo, db, transport, taskID := setupCollectionTask(t)
	transport.enableV2()

	var dispatched channel.BusinessEnvelope
	var dispatchPayload executionDispatchPayload
	var dispatchErr error
	transport.onSendBusiness = func(env channel.BusinessEnvelope) {
		if env.MessageType != "execution.dispatch" {
			return
		}
		dispatched = env
		if err := json.Unmarshal(env.Payload, &dispatchPayload); err != nil {
			dispatchErr = err
			return
		}
		go func() {
			ctx := context.Background()
			_ = runner.HandleTaskEvent(ctx, envelope("task.accepted", map[string]any{
				"taskId":     env.TaskID,
				"acceptedAt": "2026-12-18T00:00:01.000Z",
			}))
			batch := map[string]any{
				"batchId":       "batch-v2-1",
				"taskId":        env.TaskID,
				"attemptId":     env.AttemptID,
				"executionId":   env.ExecutionID,
				"platform":      "etsy",
				"collectorType": "search",
				"action":        "search",
				"pageIndex":     0,
				"chunkIndex":    0,
				"totalChunks":   1,
				"isFinal":       true,
				"pageUrl":       "https://www.etsy.com/us-en/search?q=ceramic+mug",
				"extractedAt":   "2026-12-18T00:00:02.000Z",
				"warnings":      []any{},
				"schemaVersion": 1,
				"nextCheckpoint": map[string]any{
					"cursor": "page:1",
				},
				"createdAt": "2026-12-18T00:00:02.000Z",
				"records": []any{
					map[string]any{
						"externalId": "v2-mug-1",
						"title":      "Handmade Ceramic Mug",
						"url":        "https://www.etsy.com/listing/v2-mug-1/handmade-ceramic-mug",
						"price":      map[string]any{"amount": 24.5, "currency": "USD"},
						"images":     []any{"https://i.etsystatic.com/mug.jpg"},
					},
				},
			}
			msg := businessEnvelope("result.batch", env.TaskID, env.AttemptID, env.ExecutionID, batch)
			for i := 0; i < 2; i++ {
				if err := runner.HandleBusinessMessage(ctx, msg); err != nil {
					t.Errorf("HandleBusinessMessage result.batch: %v", err)
				}
			}
			_ = runner.HandleTaskEvent(ctx, envelope("task.completed", map[string]any{
				"taskId": env.TaskID,
			}))
		}()
	}

	if err := runner.RunCollection(context.Background(), taskengine.CollectionJobArgs{TaskID: taskID}); err != nil {
		t.Fatalf("RunCollection: %v", err)
	}
	if dispatchErr != nil {
		t.Fatalf("decode execution.dispatch: %v", dispatchErr)
	}
	if len(transport.envelopesOfType("collect.task")) != 0 {
		t.Fatalf("v1 collect.task must not be sent when task-execution-v2 is negotiated")
	}
	if len(transport.businessEnvelopesOfType("execution.dispatch")) != 1 {
		t.Fatalf("execution.dispatch envelopes = %d, want 1", len(transport.businessEnvelopesOfType("execution.dispatch")))
	}
	if dispatched.ProtocolVersion != channel.BusinessProtocolVersion || dispatched.MessageType != "execution.dispatch" ||
		dispatched.MessageID == "" || dispatched.TaskID != taskID+"::etsy" ||
		dispatched.AttemptID == "" || dispatched.ExecutionID == "" {
		t.Fatalf("unexpected execution.dispatch envelope: %+v", dispatched)
	}
	if _, err := time.Parse(time.RFC3339, dispatched.Timestamp); err != nil {
		t.Fatalf("execution.dispatch timestamp = %q: %v", dispatched.Timestamp, err)
	}
	if dispatchPayload.ExecutionType != "extension" || dispatchPayload.Platform != "etsy" ||
		dispatchPayload.CollectorType != "search" || dispatchPayload.Action != "search" {
		t.Fatalf("unexpected execution.dispatch payload: %+v", dispatchPayload)
	}
	if dispatchPayload.Input["action"] != "search" || dispatchPayload.Input["platform"] != "etsy" ||
		dispatchPayload.Input["query"] != "ceramic mug" || dispatchPayload.Input["goal"] != "ceramic mug" ||
		dispatchPayload.Input["marketId"] != "US" || dispatchPayload.Input["expectedCurrency"] != "USD" ||
		dispatchPayload.Input["url"] != "https://www.etsy.com/us-en/search?q=ceramic+mug" {
		t.Fatalf("unexpected execution.dispatch input: %#v", dispatchPayload.Input)
	}
	if dispatchPayload.Config["mode"] != "start" || dispatchPayload.Config["attemptId"] != dispatched.AttemptID {
		t.Fatalf("unexpected execution.dispatch config: %#v", dispatchPayload.Config)
	}

	acks := transport.businessEnvelopesOfType("result.batch.ack")
	if len(acks) != 2 {
		t.Fatalf("result.batch.ack envelopes = %d, want 2", len(acks))
	}
	wantStatuses := []string{"accepted", "already_received"}
	wantKey := dispatched.ExecutionID + ":0:0"
	for index, ackEnv := range acks {
		if ackEnv.ProtocolVersion != channel.BusinessProtocolVersion ||
			ackEnv.TaskID != dispatched.TaskID || ackEnv.AttemptID != dispatched.AttemptID ||
			ackEnv.ExecutionID != dispatched.ExecutionID {
			t.Fatalf("unexpected ack envelope: %+v", ackEnv)
		}
		var ack resultBatchAckPayload
		if err := json.Unmarshal(ackEnv.Payload, &ack); err != nil {
			t.Fatalf("decode ack payload: %v", err)
		}
		if ack.BatchID != "batch-v2-1" || ack.IdempotencyKey != wantKey ||
			ack.Status != wantStatuses[index] || ack.ReceivedAt == "" {
			t.Fatalf("unexpected ack payload[%d]: %+v", index, ack)
		}
	}

	var batches, rawRecords, acked, listings, pageEvents int
	if err := db.QueryRow(`SELECT COUNT(*) FROM collection_result_batches WHERE id = 'batch-v2-1' AND execution_id = ? AND status = 'processed'`,
		dispatched.ExecutionID).Scan(&batches); err != nil || batches != 1 {
		t.Fatalf("processed v2 batches = %d, err = %v", batches, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM collection_result_batches WHERE id = 'batch-v2-1' AND acked_at IS NOT NULL`).Scan(&acked); err != nil || acked != 1 {
		t.Fatalf("acked v2 batches = %d, err = %v", acked, err)
	}
	var rawPayload string
	if err := db.QueryRow(`SELECT payload_json FROM collection_result_batches WHERE id = 'batch-v2-1'`).Scan(&rawPayload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rawPayload, `"nextCheckpoint"`) || !strings.Contains(rawPayload, `"cursor":"page:1"`) {
		t.Fatalf("raw v2 payload lost nextCheckpoint: %s", rawPayload)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM collection_raw_records`).Scan(&rawRecords); err != nil || rawRecords != 1 {
		t.Fatalf("raw records = %d, err = %v", rawRecords, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM product_listings WHERE platform_id='etsy' AND external_id='v2-mug-1'`).Scan(&listings); err != nil || listings != 1 {
		t.Fatalf("listings = %d, err = %v", listings, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_execution_events WHERE task_id=? AND event_type='page_committed'`, taskID).Scan(&pageEvents); err != nil || pageEvents != 1 {
		t.Fatalf("page_committed events = %d, err = %v", pageEvents, err)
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
}

func TestHandleBusinessMessageResultBatchRejectsInvalidAndPersistenceFailures(t *testing.T) {
	runner, repo, db, transport, taskID := setupCollectionTask(t)
	transport.enableV2()
	ctx := context.Background()
	attemptID, err := repo.EnsureAttempt(ctx, taskID)
	if err != nil {
		t.Fatal(err)
	}
	extTaskID := taskID + "::etsy"

	invalid := businessEnvelope("result.batch", extTaskID, attemptID, "exec-missing", map[string]any{
		"batchId":       "batch-invalid",
		"taskId":        extTaskID,
		"attemptId":     attemptID,
		"executionId":   "exec-missing",
		"platform":      "",
		"collectorType": "search",
		"pageIndex":     0,
		"chunkIndex":    0,
		"schemaVersion": 1,
		"records":       []any{},
	})
	if err := runner.HandleBusinessMessage(ctx, invalid); err != nil {
		t.Fatalf("HandleBusinessMessage invalid result.batch: %v", err)
	}
	persistence := businessEnvelope("result.batch", extTaskID, attemptID, "exec-missing", map[string]any{
		"batchId":       "batch-missing-exec",
		"taskId":        extTaskID,
		"attemptId":     attemptID,
		"executionId":   "exec-missing",
		"platform":      "etsy",
		"collectorType": "search",
		"action":        "search",
		"pageIndex":     0,
		"chunkIndex":    0,
		"schemaVersion": 1,
		"records": []any{
			map[string]any{
				"externalId": "missing-exec-1",
				"title":      "Never persisted",
				"url":        "https://www.etsy.com/listing/missing-exec-1",
			},
		},
	})
	if err := runner.HandleBusinessMessage(ctx, persistence); err != nil {
		t.Fatalf("HandleBusinessMessage persistence result.batch: %v", err)
	}

	rejects := transport.businessEnvelopesOfType("result.batch.reject")
	if len(rejects) != 2 {
		t.Fatalf("result.batch.reject envelopes = %d, want 2", len(rejects))
	}
	var first, second resultBatchRejectPayload
	if err := json.Unmarshal(rejects[0].Payload, &first); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(rejects[1].Payload, &second); err != nil {
		t.Fatal(err)
	}
	if first.BatchID != "batch-invalid" || first.Code != compatErrorInvalidBatch || first.Retryable || first.Message == "" {
		t.Fatalf("unexpected invalid reject payload: %+v", first)
	}
	if second.BatchID != "batch-missing-exec" || second.Code != compatErrorPersistenceFail || second.Retryable || second.Message == "" {
		t.Fatalf("unexpected persistence reject payload: %+v", second)
	}
	var batches int
	if err := db.QueryRow(`SELECT COUNT(*) FROM collection_result_batches`).Scan(&batches); err != nil || batches != 0 {
		t.Fatalf("rejected batches persisted = %d, err = %v", batches, err)
	}
}

func TestRefreshListingDispatchesV2AndCompletes(t *testing.T) {
	runner, _, db, transport, taskID := setupCollectionTask(t)
	transport.enableV2()
	var dispatched channel.BusinessEnvelope
	transport.onSendBusiness = func(env channel.BusinessEnvelope) {
		if env.MessageType != "execution.dispatch" {
			return
		}
		dispatched = env
		go func() {
			_ = runner.HandleTaskEvent(context.Background(), envelope("task.completed", map[string]any{
				"taskId": env.TaskID,
			}))
		}()
	}
	listingURL := "https://www.etsy.com/listing/123456789/handmade-ceramic-mug"
	if err := runner.RefreshListing(context.Background(), taskID, "etsy", listingURL); err != nil {
		t.Fatalf("RefreshListing: %v", err)
	}
	if len(transport.envelopesOfType("collect.task")) != 0 {
		t.Fatal("v1 collect.task must not be sent for v2 refresh")
	}
	if len(transport.businessEnvelopesOfType("execution.dispatch")) != 1 {
		t.Fatalf("execution.dispatch envelopes = %d, want 1", len(transport.businessEnvelopesOfType("execution.dispatch")))
	}
	if dispatched.TaskID != taskID+"::etsy" || dispatched.AttemptID == "" || dispatched.ExecutionID == "" {
		t.Fatalf("unexpected refresh dispatch envelope: %+v", dispatched)
	}
	var payload executionDispatchPayload
	if err := json.Unmarshal(dispatched.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Action != "listing_detail" || payload.Input["action"] != "listing_detail" ||
		payload.Input["url"] != listingURL || payload.Config["mode"] != "start" {
		t.Fatalf("unexpected refresh dispatch payload: %+v", payload)
	}
	var status string
	if err := db.QueryRow(`SELECT status FROM task_executions WHERE id = ?`, dispatched.ExecutionID).Scan(&status); err != nil {
		t.Fatalf("load refresh execution: %v", err)
	}
	if status != "completed" {
		t.Fatalf("refresh execution status = %q, want completed", status)
	}
}

func TestRunCollectionReturnsNeedsUserOnCaptcha(t *testing.T) {
	runner, repo, db, transport, taskID := setupCollectionTask(t)
	transport.onSend = func(env channel.MessageEnvelope) {
		if env.Type != "collect.task" {
			return
		}
		go func() {
			_ = runner.HandleTaskEvent(context.Background(), envelope("task.failed", map[string]any{
				"taskId":    env.CorrelationID,
				"error":     "Complete captcha",
				"errorCode": "CAPTCHA",
				"failure": map[string]any{
					"code":    "CAPTCHA",
					"kind":    "needs_user",
					"message": "Complete captcha",
				},
			}))
		}()
	}
	err := runner.RunCollection(context.Background(), taskengine.CollectionJobArgs{TaskID: taskID})
	if err == nil {
		t.Fatal("expected captcha error")
	}
	var needsUser *taskengine.NeedsUserError
	if !errors.As(err, &needsUser) || needsUser.Code != "CAPTCHA" {
		t.Fatalf("expected NeedsUserError CAPTCHA, got %T %v", err, err)
	}
	steps, listErr := repo.ListSteps(context.Background(), taskID)
	if listErr != nil {
		t.Fatal(listErr)
	}
	if steps[0].Status != "failed" || steps[0].ErrorCode == nil || *steps[0].ErrorCode != "CAPTCHA" {
		t.Fatalf("failed step = %+v", steps[0])
	}
	var blockedEvents int
	if err := db.QueryRow(`SELECT COUNT(*) FROM task_execution_events WHERE task_id = ? AND event_type = 'blocked'`, taskID).Scan(&blockedEvents); err != nil {
		t.Fatal(err)
	}
	if blockedEvents != 1 {
		t.Fatalf("blocked events = %d, want 1", blockedEvents)
	}
}
