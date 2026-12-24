package ingestion

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

type testIDS struct {
	seq int
}

func (g *testIDS) newID(prefix string) string {
	g.seq++
	return fmt.Sprintf("%s-%d", prefix, g.seq)
}

func setupIngestionDB(t *testing.T, executionStatus string) (*sql.DB, string, string, string) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "ingestion.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	const now = "2026-12-18T00:00:00.000Z"
	taskID := "task-1"
	attemptID := "attempt-1"
	executionID := "exec-1"
	mustExec(t, db, `INSERT INTO tasks (
		id, type, name, status, payload_json, progress, created_at, updated_at
	) VALUES (?, 'collection', 'collect', 'running', ?, 0, ?, ?)`,
		taskID, `{"input":{"marketId":"US"}}`, now, now)
	mustExec(t, db, `INSERT INTO task_attempts (
		id, task_id, attempt_number, status, created_at, started_at
	) VALUES (?, ?, 1, 'running', ?, ?)`, attemptID, taskID, now, now)
	mustExec(t, db, `INSERT INTO task_executions (
		id, task_id, attempt_id, execution_type, platform, collector_type,
		status, created_at, updated_at, started_at, last_heartbeat_at
	) VALUES (?, ?, ?, 'collection', 'etsy', 'extension', ?, ?, ?, ?, ?)`,
		executionID, taskID, attemptID, executionStatus, now, now, now, now)
	return db, taskID, attemptID, executionID
}

func mustExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %q: %v", query, err)
	}
}

func mustCount(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var count int
	if err := db.QueryRow(query, args...).Scan(&count); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return count
}

func testBatch(taskID, attemptID, executionID, action, pageURL string, records ...string) ResultBatch {
	rawRecords := make([]json.RawMessage, 0, len(records))
	for _, record := range records {
		rawRecords = append(rawRecords, json.RawMessage(record))
	}
	return ResultBatch{
		TaskID:        taskID,
		AttemptID:     attemptID,
		ExecutionID:   executionID,
		Platform:      "etsy",
		CollectorType: action,
		Action:        action,
		PageIndex:     0,
		ChunkIndex:    0,
		SchemaVersion: 1,
		Records:       rawRecords,
		PageURL:       pageURL,
		ExtractedAt:   "2026-12-18T00:00:02.000Z",
		CollectedAt:   "2026-12-18T00:00:02.000Z",
		Warnings:      []string{},
		IsFinal:       true,
	}
}

func newTestReceiverProcessor(
	t *testing.T,
	db *sql.DB,
	now *time.Time,
	enqueue *[]EnqueuedBatch,
) (*Receiver, *Processor) {
	t.Helper()
	ids := &testIDS{}
	nowFn := func() time.Time { return *now }
	newID := ids.newID
	receiver := NewReceiver(ReceiverOptions{
		DB:    db,
		Now:   nowFn,
		NewID: newID,
		EnqueueTx: func(ctx context.Context, tx *sql.Tx, batch EnqueuedBatch) error {
			if enqueue != nil {
				*enqueue = append(*enqueue, batch)
			}
			return nil
		},
	})
	processor := NewProcessor(ProcessorOptions{
		DB:            db,
		Now:           nowFn,
		NewID:         newID,
		MaxRetries:    3,
		RetryBase:     time.Second,
		LeaseDuration: 30 * time.Second,
	})
	return receiver, processor
}

func TestReceiverValidatesPersistsAndDeduplicates(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	var enqueued []EnqueuedBatch
	receiver, _ := newTestReceiverProcessor(t, db, &now, &enqueued)

	batch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{"externalId":"123","title":"Handmade Mug","price":{"amount":24.5,"currency":"USD"}}`)
	batch.ID = "batch-explicit"
	receipt, err := receiver.Receive(context.Background(), batch)
	if err != nil {
		t.Fatalf("Receive: %v", err)
	}
	if receipt.Status != StatusPending || receipt.Duplicate || receipt.AlreadyProcessed {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}
	if receipt.RecordCount != 1 || receipt.BatchID != "batch-explicit" {
		t.Fatalf("unexpected receipt ids: %+v", receipt)
	}
	if len(enqueued) != 1 || enqueued[0].BatchID != "batch-explicit" ||
		enqueued[0].TaskID != taskID || enqueued[0].AttemptID != attemptID {
		t.Fatalf("unexpected enqueue calls: %+v", enqueued)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM collection_result_batches WHERE status='pending'`); count != 1 {
		t.Fatalf("pending batches = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM collection_raw_records`); count != 1 {
		t.Fatalf("raw records = %d, want 1", count)
	}

	duplicate := batch
	duplicate.ID = "different-batch-id"
	duplicateReceipt, err := receiver.Receive(context.Background(), duplicate)
	if err != nil {
		t.Fatalf("duplicate Receive: %v", err)
	}
	if !duplicateReceipt.Duplicate || duplicateReceipt.BatchID != "batch-explicit" {
		t.Fatalf("expected duplicate receipt for existing key, got %+v", duplicateReceipt)
	}
	if len(duplicateReceipt.Warnings) == 0 {
		t.Fatal("expected duplicate different batchId diagnostic warning")
	}
	if len(enqueued) != 1 {
		t.Fatalf("duplicate receive enqueued %d jobs, want 1 total", len(enqueued))
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM collection_raw_records`); count != 1 {
		t.Fatalf("raw records after duplicate = %d, want 1", count)
	}

	invalid := testBatch(taskID, attemptID, executionID, "search", "", `{}`)
	invalid.ExecutionID = ""
	if _, err := receiver.Receive(context.Background(), invalid); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for missing execution, got %v", err)
	}

	tooMany := testBatch(taskID, attemptID, executionID, "search", "")
	tooMany.ChunkIndex = 5
	for range defaultMaxBatchRecords + 1 {
		tooMany.Records = append(tooMany.Records, json.RawMessage(`{"externalId":"x"}`))
	}
	if _, err := receiver.Receive(context.Background(), tooMany); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for oversized batch, got %v", err)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM collection_result_batches`); count != 1 {
		t.Fatalf("batches after rejected receives = %d, want 1", count)
	}
}

func TestPipelinePersistsListingEvidenceObservationAndIsIdempotent(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)
	batch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{
			"externalId":"123456789",
			"title":"Handmade Ceramic Mug",
			"url":"https://www.etsy.com/listing/123456789/handmade-ceramic-mug",
			"description":"Stoneware mug",
			"price":{"amount":24.5,"currency":"USD"},
			"rating":4.8,
			"reviewCount":12,
			"searchPosition":3,
			"ratingDistribution":[{"rating":5,"ratio":0.8,"count":10},{"rating":4,"ratio":0.2}],
			"images":["https://i.etsystatic.com/mug.jpg"],
			"attributes":{"color":"blue"},
			"category":"Mugs",
			"seller":{"externalId":"seller-9","name":"Clay Studio"}
		}`)
	receipt, err := receiver.Receive(context.Background(), batch)
	if err != nil {
		t.Fatal(err)
	}
	result, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if err != nil {
		t.Fatalf("ProcessBatch: %v", err)
	}
	if result.Status != StatusProcessed || result.SuccessCount != 1 || result.ErrorCount != 0 {
		t.Fatalf("unexpected process result: %+v", result)
	}

	var (
		title, currency string
		price           float64
		marketID        sql.NullString
	)
	if err := db.QueryRow(`
		SELECT title, price, currency, market_id FROM product_listings
		 WHERE platform_id='etsy' AND external_id='123456789'`).
		Scan(&title, &price, &currency, &marketID); err != nil {
		t.Fatalf("query listing: %v", err)
	}
	if title != "Handmade Ceramic Mug" || price != 24.5 || currency != "USD" || marketID.String != "US" {
		t.Fatalf("unexpected listing: title=%q price=%v currency=%q market=%q", title, price, currency, marketID.String)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM sellers WHERE platform_id='etsy' AND external_id='seller-9'`); count != 1 {
		t.Fatalf("sellers = %d, want 1", count)
	}
	var distribution sql.NullString
	if err := db.QueryRow(`SELECT rating_distribution_json FROM product_listing_observations`).Scan(&distribution); err != nil {
		t.Fatal(err)
	}
	if !distribution.Valid || !strings.Contains(distribution.String, `"rating":5`) {
		t.Fatalf("unexpected rating distribution: %+v", distribution)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listing_observations`); count != 1 {
		t.Fatalf("observations = %d, want 1", count)
	}
	evidenceCount := mustCount(t, db, `SELECT COUNT(*) FROM evidence`)
	if evidenceCount < 6 {
		t.Fatalf("evidence count = %d, want at least 6", evidenceCount)
	}
	for _, field := range []string{"title", "url", "price", "rating", "reviewCount", "seller", "images", "category"} {
		if count := mustCount(t, db, `
			SELECT COUNT(*) FROM product_listing_evidence
			 WHERE field_path = ?`, field); count != 1 {
			t.Fatalf("listing evidence link for %s = %d, want 1", field, count)
		}
	}
	for _, field := range []string{"price", "rating", "reviewCount", "rank"} {
		if count := mustCount(t, db, `
			SELECT COUNT(*) FROM product_listing_observation_evidence
			 WHERE field_path = ?`, field); count != 1 {
			t.Fatalf("observation evidence link for %s = %d, want 1", field, count)
		}
	}
	if count := mustCount(t, db, `
		SELECT COUNT(*) FROM evidence
		 WHERE evidence_key IS NULL OR length(evidence_key) != 64`); count != 0 {
		t.Fatalf("evidence rows with invalid evidence_key = %d", count)
	}
	var taskStatus, attemptStatus string
	if err := db.QueryRow(`SELECT status FROM tasks WHERE id = ?`, taskID).Scan(&taskStatus); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE id = ?`, attemptID).Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if taskStatus != "completed" || attemptStatus != "completed" {
		t.Fatalf("task convergence status: task=%s attempt=%s", taskStatus, attemptStatus)
	}

	replayed, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if err != nil {
		t.Fatalf("replay ProcessBatch: %v", err)
	}
	if !replayed.AlreadyHandled || replayed.Status != StatusProcessed {
		t.Fatalf("replay result = %+v", replayed)
	}
	// Reset to pending to exercise idempotent record replay (as after crash).
	mustExec(t, db, `UPDATE collection_result_batches
		SET status='pending', processed_at=NULL, lease_owner=NULL, lease_expires_at=NULL
		WHERE id=?`, receipt.BatchID)
	if _, err := processor.ProcessBatch(context.Background(), receipt.BatchID); err != nil {
		t.Fatalf("idempotent replay: %v", err)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listings`); count != 1 {
		t.Fatalf("listings after replay = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listing_observations`); count != 1 {
		t.Fatalf("observations after replay = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM evidence`); count != evidenceCount {
		t.Fatalf("evidence after replay = %d, want %d", count, evidenceCount)
	}
}

func TestPipelineReviewsSellersAndDeduplication(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)

	listingBatch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{"externalId":"123","title":"Mug","url":"https://www.etsy.com/listing/123/mug"}`,
		`{"externalId":"123","title":"Mug","url":"https://www.etsy.com/listing/123/mug"}`)
	listingReceipt, err := receiver.Receive(context.Background(), listingBatch)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), listingReceipt.BatchID); err != nil {
		t.Fatalf("process listings: %v", err)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listings`); count != 1 {
		t.Fatalf("deduplicated listings = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listing_observations`); count != 1 {
		t.Fatalf("deduplicated observations = %d, want 1", count)
	}

	reviewBatch := testBatch(taskID, attemptID, executionID, "reviews",
		"https://www.etsy.com/listing/123/mug",
		`{"listingId":"123","externalId":"rev-1","rating":5,"content":"Great mug","language":"en","country":"US","createdAt":"2026-12-17T10:00:00.000Z"}`)
	reviewBatch.ChunkIndex = 1
	reviewReceipt, err := receiver.Receive(context.Background(), reviewBatch)
	if err != nil {
		t.Fatal(err)
	}
	reviewResult, err := processor.ProcessBatch(context.Background(), reviewReceipt.BatchID)
	if err != nil {
		t.Fatalf("process reviews: %v", err)
	}
	if reviewResult.Status != StatusProcessed || reviewResult.SuccessCount != 1 {
		t.Fatalf("review result = %+v", reviewResult)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM reviews WHERE external_id='rev-1'`); count != 1 {
		t.Fatalf("reviews = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM review_evidence`); count < 3 {
		t.Fatalf("review_evidence links = %d, want >= 3", count)
	}

	sellerBatch := testBatch(taskID, attemptID, executionID, "seller_detail",
		"https://www.etsy.com/shop/clay-studio",
		`{"externalId":"seller-9","name":"Clay Studio","country":"US","salesCount":120,"rating":4.7}`)
	sellerBatch.ChunkIndex = 2
	sellerReceipt, err := receiver.Receive(context.Background(), sellerBatch)
	if err != nil {
		t.Fatal(err)
	}
	sellerResult, err := processor.ProcessBatch(context.Background(), sellerReceipt.BatchID)
	if err != nil {
		t.Fatalf("process sellers: %v", err)
	}
	if sellerResult.Status != StatusProcessed || sellerResult.SuccessCount != 1 {
		t.Fatalf("seller result = %+v", sellerResult)
	}
	var country string
	var salesCount int
	var rating float64
	if err := db.QueryRow(`
		SELECT country, sales_count, rating FROM sellers
		 WHERE platform_id='etsy' AND external_id='seller-9'`).
		Scan(&country, &salesCount, &rating); err != nil {
		t.Fatalf("query seller: %v", err)
	}
	if country != "US" || salesCount != 120 || rating != 4.7 {
		t.Fatalf("unexpected seller fields: country=%q sales=%d rating=%v", country, salesCount, rating)
	}
	if count := mustCount(t, db, `
		SELECT COUNT(*) FROM evidence WHERE field_path='seller' AND batch_id=?`,
		sellerReceipt.BatchID); count != 1 {
		t.Fatalf("seller evidence = %d, want 1", count)
	}
}

func TestPipelineIsolatesRecordErrors(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)
	batch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{"externalId":"good-1","title":"Good Mug","url":"https://www.etsy.com/listing/good-1"}`,
		`{"title":"Missing external id"}`)
	receipt, err := receiver.Receive(context.Background(), batch)
	if err != nil {
		t.Fatal(err)
	}
	result, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if err != nil {
		t.Fatalf("ProcessBatch: %v", err)
	}
	if result.Status != StatusPartiallyProcessed || result.SuccessCount != 1 || result.ErrorCount != 1 {
		t.Fatalf("unexpected partial result: %+v", result)
	}
	if len(result.RecordErrors) != 1 || result.RecordErrors[0].RecordIndex != 1 ||
		result.RecordErrors[0].Code != CodeInvalidRecord {
		t.Fatalf("unexpected record errors: %+v", result.RecordErrors)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM product_listings`); count != 1 {
		t.Fatalf("listings = %d, want 1", count)
	}
	if count := mustCount(t, db, `SELECT COUNT(*) FROM collection_raw_records`); count != 2 {
		t.Fatalf("raw records = %d, want 2 (including failed record)", count)
	}
	var status, errorCode, errorMessage sql.NullString
	if err := db.QueryRow(`
		SELECT status, error_code, error_message FROM collection_result_batches WHERE id = ?`,
		receipt.BatchID).Scan(&status, &errorCode, &errorMessage); err != nil {
		t.Fatal(err)
	}
	if status.String != StatusPartiallyProcessed || errorCode.String != CodeInvalidRecord ||
		!strings.Contains(errorMessage.String, "externalId is required") {
		t.Fatalf("batch diagnostics: status=%q code=%q message=%q", status.String, errorCode.String, errorMessage.String)
	}

	badBatch := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"bad-only"}`)
	badBatch.ChunkIndex = 1
	badReceipt, err := receiver.Receive(context.Background(), badBatch)
	if err != nil {
		t.Fatal(err)
	}
	badResult, err := processor.ProcessBatch(context.Background(), badReceipt.BatchID)
	if err != nil {
		t.Fatalf("ProcessBatch bad batch: %v", err)
	}
	if badResult.Status != StatusFailed || badResult.SuccessCount != 0 || badResult.ErrorCount != 1 {
		t.Fatalf("bad batch result = %+v", badResult)
	}
}

type failingRecordStore struct {
	inner recordStore
	err   error
}

func (s *failingRecordStore) processRecordTx(
	ctx context.Context,
	tx *sql.Tx,
	batch *batchRow,
	raw RawRecord,
	prepared *preparedRecord,
	env recordEnv,
) error {
	if s.err != nil {
		return s.err
	}
	return s.inner.processRecordTx(ctx, tx, batch, raw, prepared, env)
}

func TestPipelineRetriesThenDeadLetters(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)
	inner := processor.store
	processor.store = &failingRecordStore{inner: inner, err: TransientError(errors.New("database is locked"))}

	batch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{"externalId":"retry-1","title":"Retry Mug","url":"https://www.etsy.com/listing/retry-1"}`)
	receipt, err := receiver.Receive(context.Background(), batch)
	if err != nil {
		t.Fatal(err)
	}

	result, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if !errors.Is(err, ErrRetryPending) || result.Status != StatusPending || result.RetryCount != 1 {
		t.Fatalf("first transient failure: result=%+v err=%v", result, err)
	}
	var status string
	var retryCount int
	var nextRetry sql.NullString
	if err := db.QueryRow(`SELECT status, retry_count, next_retry_at FROM collection_result_batches WHERE id=?`, receipt.BatchID).
		Scan(&status, &retryCount, &nextRetry); err != nil {
		t.Fatal(err)
	}
	if status != StatusPending || retryCount != 1 || !nextRetry.Valid || nextRetry.String == "" {
		t.Fatalf("batch after first failure: status=%s retry=%d next=%v", status, retryCount, nextRetry)
	}

	// Calling before next_retry_at does not consume retry budget.
	tooEarly, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if !errors.Is(err, ErrRetryPending) {
		t.Fatalf("expected ErrRetryPending before next_retry_at, got %v", err)
	}
	if tooEarly == nil || tooEarly.RetryCount != 1 || tooEarly.NextRetryAt == "" {
		t.Fatalf("unexpected early retry result: %+v", tooEarly)
	}
	if count := mustCount(t, db, `SELECT retry_count FROM collection_result_batches WHERE id=?`, receipt.BatchID); count != 1 {
		t.Fatalf("retry count after early call = %d, want 1", count)
	}

	now = now.Add(5 * time.Second)
	result, err = processor.ProcessBatch(context.Background(), receipt.BatchID)
	if !errors.Is(err, ErrRetryPending) || result.RetryCount != 2 {
		t.Fatalf("second transient failure: result=%+v err=%v", result, err)
	}
	now = now.Add(10 * time.Second)
	result, err = processor.ProcessBatch(context.Background(), receipt.BatchID)
	if !errors.Is(err, ErrDeadLetter) || result.Status != StatusDeadLetter || result.RetryCount != 3 {
		t.Fatalf("dead letter result: result=%+v err=%v", result, err)
	}
	if err := db.QueryRow(`SELECT status, retry_count, lease_owner FROM collection_result_batches WHERE id=?`, receipt.BatchID).
		Scan(&status, &retryCount, &nextRetry); err != nil {
		t.Fatal(err)
	}
	if status != StatusDeadLetter || retryCount != 3 || nextRetry.Valid {
		t.Fatalf("batch after dead letter: status=%s retry=%d lease=%v", status, retryCount, nextRetry)
	}
	var taskStatus, attemptStatus string
	if err := db.QueryRow(`SELECT status FROM tasks WHERE id=?`, taskID).Scan(&taskStatus); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE id=?`, attemptID).Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if taskStatus != "failed" || attemptStatus != "failed" {
		t.Fatalf("dead letter convergence: task=%s attempt=%s", taskStatus, attemptStatus)
	}
}

func TestPipelineLeaseHeldAndTakeover(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)
	batch := testBatch(taskID, attemptID, executionID, "search",
		"https://www.etsy.com/search?q=mug",
		`{"externalId":"lease-1","title":"Lease Mug","url":"https://www.etsy.com/listing/lease-1"}`)
	receipt, err := receiver.Receive(context.Background(), batch)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `UPDATE collection_result_batches
		SET status='processing', lease_owner='other-worker', lease_expires_at=?
		WHERE id=?`, now.Add(30*time.Second).Format(defaultISO), receipt.BatchID)
	if _, err := processor.ProcessBatch(context.Background(), receipt.BatchID); !errors.Is(err, ErrBatchLeaseHeld) {
		t.Fatalf("expected ErrBatchLeaseHeld, got %v", err)
	}
	mustExec(t, db, `UPDATE collection_result_batches
		SET lease_expires_at=? WHERE id=?`, now.Add(-time.Second).Format(defaultISO), receipt.BatchID)
	result, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if err != nil {
		t.Fatalf("takeover ProcessBatch: %v", err)
	}
	if result.Status != StatusProcessed || result.SuccessCount != 1 {
		t.Fatalf("takeover result = %+v", result)
	}
	var status string
	var retryCount int
	if err := db.QueryRow(`SELECT status, retry_count FROM collection_result_batches WHERE id=?`, receipt.BatchID).
		Scan(&status, &retryCount); err != nil {
		t.Fatal(err)
	}
	if status != StatusProcessed || retryCount != 1 {
		t.Fatalf("takeover state: status=%s retry=%d", status, retryCount)
	}
}

func TestTaskConvergenceWaitsForAllBatchesAndExecution(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "running")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)

	first := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"conv-1","title":"First","url":"https://www.etsy.com/listing/conv-1"}`)
	second := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"conv-2","title":"Second","url":"https://www.etsy.com/listing/conv-2"}`)
	second.ChunkIndex = 1
	firstReceipt, err := receiver.Receive(context.Background(), first)
	if err != nil {
		t.Fatal(err)
	}
	secondReceipt, err := receiver.Receive(context.Background(), second)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), firstReceipt.BatchID); err != nil {
		t.Fatal(err)
	}
	var taskStatus string
	if err := db.QueryRow(`SELECT status FROM tasks WHERE id=?`, taskID).Scan(&taskStatus); err != nil {
		t.Fatal(err)
	}
	if taskStatus != "running" {
		t.Fatalf("task converged before all batches/execution: status=%s", taskStatus)
	}

	mustExec(t, db, `UPDATE task_executions SET status='completed' WHERE id=?`, executionID)
	if _, err := processor.ProcessBatch(context.Background(), secondReceipt.BatchID); err != nil {
		t.Fatal(err)
	}
	var attemptStatus string
	var completedAt sql.NullString
	if err := db.QueryRow(`SELECT status, completed_at FROM tasks WHERE id=?`, taskID).
		Scan(&taskStatus, &completedAt); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE id=?`, attemptID).Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if taskStatus != "completed" || attemptStatus != "completed" || !completedAt.Valid {
		t.Fatalf("convergence result: task=%s attempt=%s completedAt=%v", taskStatus, attemptStatus, completedAt)
	}
}

func TestTaskConvergenceDistinguishesPartialAndFailedBatches(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)

	good := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"conv-a","title":"Good","url":"https://www.etsy.com/listing/conv-a"}`)
	goodReceipt, err := receiver.Receive(context.Background(), good)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), goodReceipt.BatchID); err != nil {
		t.Fatalf("process good batch: %v", err)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "completed", "")

	mixed := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"conv-b","title":"Mixed","url":"https://www.etsy.com/listing/conv-b"}`,
		`{"title":"Missing id"}`)
	mixed.ChunkIndex = 1
	mixedReceipt, err := receiver.Receive(context.Background(), mixed)
	if err != nil {
		t.Fatal(err)
	}
	result, err := processor.ProcessBatch(context.Background(), mixedReceipt.BatchID)
	if err != nil {
		t.Fatalf("process mixed batch: %v", err)
	}
	if result.Status != StatusPartiallyProcessed {
		t.Fatalf("mixed batch status = %q, want partially_processed", result.Status)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "partial", CodeInvalidRecord)

	bad := testBatch(taskID, attemptID, executionID, "search", "", `{"title":"No id"}`)
	bad.ChunkIndex = 2
	badReceipt, err := receiver.Receive(context.Background(), bad)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), badReceipt.BatchID); err != nil {
		t.Fatalf("process bad batch: %v", err)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "failed", CodeInvalidRecord)

	// Re-processing an already terminal batch must still recompute convergence
	// from all evidence, never downgrading failed to completed.
	again, err := processor.ProcessBatch(context.Background(), goodReceipt.BatchID)
	if err != nil {
		t.Fatalf("already handled batch: %v", err)
	}
	if !again.AlreadyHandled || again.Status != StatusProcessed {
		t.Fatalf("already handled result = %+v", again)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "failed", CodeInvalidRecord)
}

func TestDeadLetterRecomputesCompletedTaskToFailed(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)

	first := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"dead-a","title":"First","url":"https://www.etsy.com/listing/dead-a"}`)
	firstReceipt, err := receiver.Receive(context.Background(), first)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), firstReceipt.BatchID); err != nil {
		t.Fatal(err)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "completed", "")

	inner := processor.store
	processor.store = &failingRecordStore{inner: inner, err: TransientError(errors.New("database is locked"))}
	second := testBatch(taskID, attemptID, executionID, "search", "",
		`{"externalId":"dead-b","title":"Second","url":"https://www.etsy.com/listing/dead-b"}`)
	second.ChunkIndex = 1
	secondReceipt, err := receiver.Receive(context.Background(), second)
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 1; attempt <= 3; attempt++ {
		result, err := processor.ProcessBatch(context.Background(), secondReceipt.BatchID)
		if attempt < 3 {
			if !errors.Is(err, ErrRetryPending) {
				t.Fatalf("attempt %d: expected ErrRetryPending, got result=%+v err=%v", attempt, result, err)
			}
		} else {
			if !errors.Is(err, ErrDeadLetter) || result == nil || result.Status != StatusDeadLetter {
				t.Fatalf("attempt %d: expected dead letter, got result=%+v err=%v", attempt, result, err)
			}
		}
		now = now.Add(time.Minute)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "failed", CodeDatabaseTransient)
}

func TestAlreadyHandledBatchTriggersTaskConvergence(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)

	bad := testBatch(taskID, attemptID, executionID, "search", "", `{"title":"No id"}`)
	receipt, err := receiver.Receive(context.Background(), bad)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), receipt.BatchID); err != nil {
		t.Fatal(err)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "failed", CodeInvalidRecord)

	// Simulate a task that missed convergence while the terminal batch exists.
	mustExec(t, db, `UPDATE tasks SET status='running', completed_at=NULL, error_code=NULL, error_message=NULL WHERE id=?`, taskID)
	mustExec(t, db, `UPDATE task_attempts SET status='running', completed_at=NULL WHERE id=?`, attemptID)
	result, err := processor.ProcessBatch(context.Background(), receipt.BatchID)
	if err != nil {
		t.Fatalf("already handled ProcessBatch: %v", err)
	}
	if !result.AlreadyHandled {
		t.Fatalf("expected AlreadyHandled result: %+v", result)
	}
	assertIngestionTaskStatus(t, db, taskID, attemptID, "failed", CodeInvalidRecord)
}

func TestConvergenceNeverOverwritesCancelledTask(t *testing.T) {
	db, taskID, attemptID, executionID := setupIngestionDB(t, "completed")
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	receiver, processor := newTestReceiverProcessor(t, db, &now, nil)
	mustExec(t, db, `UPDATE tasks SET status='cancelled', completed_at=? WHERE id=?`, now.Format(defaultISO), taskID)

	bad := testBatch(taskID, attemptID, executionID, "search", "", `{"title":"No id"}`)
	receipt, err := receiver.Receive(context.Background(), bad)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := processor.ProcessBatch(context.Background(), receipt.BatchID); err != nil {
		t.Fatalf("process cancelled task batch: %v", err)
	}
	var status string
	if err := db.QueryRow(`SELECT status FROM tasks WHERE id=?`, taskID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" {
		t.Fatalf("cancelled task overwritten to %q", status)
	}
}

func assertIngestionTaskStatus(t *testing.T, db *sql.DB, taskID, attemptID, wantStatus, wantErrorCode string) {
	t.Helper()
	var status, attemptStatus string
	var errorCode, attemptErrorCode sql.NullString
	if err := db.QueryRow(`SELECT status, error_code FROM tasks WHERE id=?`, taskID).
		Scan(&status, &errorCode); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT status, error_code FROM task_attempts WHERE id=?`, attemptID).
		Scan(&attemptStatus, &attemptErrorCode); err != nil {
		t.Fatal(err)
	}
	if status != wantStatus || attemptStatus != wantStatus {
		t.Fatalf("task=%q attempt=%q error=%q, want status %q", status, attemptStatus, errorCode.String, wantStatus)
	}
	if wantErrorCode != "" && errorCode.String != wantErrorCode {
		t.Fatalf("task error_code=%q want %q", errorCode.String, wantErrorCode)
	}
	if wantErrorCode == "" && errorCode.Valid && errorCode.String != "" {
		t.Fatalf("unexpected task error_code=%q", errorCode.String)
	}
	if wantErrorCode != "" && attemptErrorCode.String != wantErrorCode {
		t.Fatalf("attempt error_code=%q want %q", attemptErrorCode.String, wantErrorCode)
	}
}
