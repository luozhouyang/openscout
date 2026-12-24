package ingestion

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ReceiverOptions configures a Receiver.
type ReceiverOptions struct {
	DB         *sql.DB
	Now        func() time.Time
	NewID      func(prefix string) string
	EnqueueTx  EnqueueFunc
	Validation ValidationOptions
}

var _ BatchReceiver = (*Receiver)(nil)

// Receiver implements BatchReceiver against the clean-slate collection tables.
type Receiver struct {
	db         *sql.DB
	now        func() time.Time
	newID      func(prefix string) string
	enqueueTx  EnqueueFunc
	validation ValidationOptions
}

// NewReceiver creates a ResultBatch receiver.
func NewReceiver(opts ReceiverOptions) *Receiver {
	r := &Receiver{
		db:         opts.DB,
		now:        opts.Now,
		newID:      opts.NewID,
		enqueueTx:  opts.EnqueueTx,
		validation: opts.Validation.withDefaults(),
	}
	if r.now == nil {
		r.now = time.Now
	}
	if r.newID == nil {
		r.newID = ingestionNewID
	}
	return r
}

func ingestionNewID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

func (r *Receiver) timestamp() string {
	return r.now().UTC().Format(defaultISO)
}

func nullableString(value string) any {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return trimmed
}

type batchPayloadEnvelope struct {
	TaskID        string            `json:"taskId"`
	AttemptID     string            `json:"attemptId"`
	ExecutionID   string            `json:"executionId"`
	Platform      string            `json:"platform"`
	CollectorType string            `json:"collectorType"`
	Action        string            `json:"action,omitempty"`
	PageIndex     int               `json:"pageIndex"`
	ChunkIndex    int               `json:"chunkIndex"`
	SchemaVersion int               `json:"schemaVersion"`
	PageURL       string            `json:"pageUrl,omitempty"`
	ExtractedAt   string            `json:"extractedAt,omitempty"`
	CollectedAt   string            `json:"collectedAt,omitempty"`
	AuthState     string            `json:"authState,omitempty"`
	Warnings      []string          `json:"warnings"`
	IsFinal       bool              `json:"isFinal"`
	Records       []json.RawMessage `json:"records"`
}

func (r *Receiver) normalizeBatch(batch ResultBatch, now string) (ResultBatch, []byte, error) {
	if strings.TrimSpace(batch.ID) == "" {
		batch.ID = strings.TrimSpace(batch.BatchID)
	}
	batch.TaskID = strings.TrimSpace(batch.TaskID)
	batch.AttemptID = strings.TrimSpace(batch.AttemptID)
	batch.ExecutionID = strings.TrimSpace(batch.ExecutionID)
	batch.Platform = strings.ToLower(strings.TrimSpace(batch.Platform))
	batch.Action = strings.TrimSpace(batch.Action)
	batch.CollectorType = strings.TrimSpace(batch.CollectorType)
	if batch.CollectorType == "" {
		if batch.Action != "" {
			batch.CollectorType = batch.Action
		} else {
			batch.CollectorType = "extension"
		}
	}
	if batch.SchemaVersion <= 0 {
		batch.SchemaVersion = 1
	}
	batch.PageURL = strings.TrimSpace(batch.PageURL)
	batch.ExtractedAt = strings.TrimSpace(batch.ExtractedAt)
	batch.CollectedAt = strings.TrimSpace(batch.CollectedAt)
	if batch.ExtractedAt == "" && batch.CollectedAt == "" {
		batch.ExtractedAt = now
	}
	if batch.CollectedAt == "" {
		batch.CollectedAt = batch.ExtractedAt
	}
	if batch.ExtractedAt == "" {
		batch.ExtractedAt = batch.CollectedAt
	}
	batch.AuthState = strings.TrimSpace(batch.AuthState)
	if batch.Warnings == nil {
		batch.Warnings = []string{}
	}
	if batch.Records == nil {
		batch.Records = []json.RawMessage{}
	}
	if len(batch.Records) == 0 && len(batch.Payload) > 0 {
		var encoded struct {
			Records []json.RawMessage `json:"records"`
		}
		if json.Unmarshal(batch.Payload, &encoded) == nil && len(encoded.Records) > 0 {
			batch.Records = encoded.Records
		}
	}
	if batch.TotalChunks != nil && *batch.TotalChunks > 0 && batch.ChunkIndex >= *batch.TotalChunks-1 {
		batch.IsFinal = true
	}
	if len(batch.Payload) == 0 {
		encoded, err := json.Marshal(batchPayloadEnvelope{
			TaskID:        batch.TaskID,
			AttemptID:     batch.AttemptID,
			ExecutionID:   batch.ExecutionID,
			Platform:      batch.Platform,
			CollectorType: batch.CollectorType,
			Action:        batch.Action,
			PageIndex:     batch.PageIndex,
			ChunkIndex:    batch.ChunkIndex,
			SchemaVersion: batch.SchemaVersion,
			PageURL:       batch.PageURL,
			ExtractedAt:   batch.ExtractedAt,
			CollectedAt:   batch.CollectedAt,
			AuthState:     batch.AuthState,
			Warnings:      batch.Warnings,
			IsFinal:       batch.IsFinal,
			Records:       batch.Records,
		})
		if err != nil {
			return ResultBatch{}, nil, fmt.Errorf("ingestion: encode batch payload: %w", err)
		}
		batch.Payload = encoded
	}
	if strings.TrimSpace(batch.PayloadHash) == "" {
		sum := sha256.Sum256(batch.Payload)
		batch.PayloadHash = hex.EncodeToString(sum[:])
	}
	return batch, batch.Payload, nil
}

// Receive validates and persists a ResultBatch and its RawRecords in one
// transaction. The enqueue hook runs in the same transaction; if it fails the
// receive transaction rolls back and no ACK result is returned.
func (r *Receiver) Receive(ctx context.Context, batch ResultBatch) (*BatchReceiveResult, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("ingestion: receiver database is not configured")
	}
	now := r.timestamp()
	batch, payload, err := r.normalizeBatch(batch, now)
	if err != nil {
		return nil, err
	}
	validation := ValidateBatch(batch, r.validation)
	if validation.HasFatal() {
		first := validation.FatalErrors()[0]
		return nil, fmt.Errorf("%w: %s: %s", ErrValidation, first.Code, first.Message)
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("ingestion: begin receive tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		existingID     string
		existingStatus string
		existingProcAt sql.NullString
		existingCount  int
	)
	err = tx.QueryRowContext(ctx, `
		SELECT id, status, processed_at, record_count
		  FROM collection_result_batches
		 WHERE execution_id = ? AND page_index = ? AND chunk_index = ?`,
		batch.ExecutionID, batch.PageIndex, batch.ChunkIndex).
		Scan(&existingID, &existingStatus, &existingProcAt, &existingCount)
	if err == nil {
		result := &BatchReceiveResult{
			BatchID:          existingID,
			Status:           existingStatus,
			Duplicate:        true,
			AlreadyProcessed: isTerminalBatchStatus(existingStatus),
			RecordCount:      existingCount,
			Warnings:         []string{},
		}
		if existingProcAt.Valid {
			processedAt := existingProcAt.String
			result.ProcessedAt = &processedAt
		}
		if strings.TrimSpace(batch.ID) != "" && batch.ID != existingID {
			result.Warnings = append(result.Warnings,
				"duplicate_idempotency_key_different_batch_id")
		}
		return result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("ingestion: lookup existing batch: %w", err)
	}

	batchID := strings.TrimSpace(batch.ID)
	if batchID == "" {
		batchID = r.newID("batch")
	}
	warningsJSON, err := json.Marshal(batch.Warnings)
	if err != nil {
		warningsJSON = []byte("[]")
	}
	actionArg := nullableString(batch.Action)
	var warningsJSONString = string(warningsJSON)
	isFinal := 0
	if batch.IsFinal {
		isFinal = 1
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO collection_result_batches (
			id, task_id, attempt_id, execution_id, platform, collector_type, action,
			page_index, chunk_index, schema_version, record_count, payload_bytes,
			page_url, extracted_at, collected_at, auth_state, warnings_json, is_final,
			payload_json, payload_hash, status, retry_count, received_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
		batchID, batch.TaskID, batch.AttemptID, batch.ExecutionID, batch.Platform,
		batch.CollectorType, actionArg, batch.PageIndex, batch.ChunkIndex,
		batch.SchemaVersion, len(batch.Records), len(payload),
		nullableString(batch.PageURL), nullableString(batch.ExtractedAt),
		nullableString(batch.CollectedAt), nullableString(batch.AuthState),
		warningsJSONString, isFinal, string(payload), batch.PayloadHash,
		StatusPending, now); err != nil {
		return nil, fmt.Errorf("ingestion: insert batch: %w", err)
	}

	for index, record := range batch.Records {
		sum := sha256.Sum256(record)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO collection_raw_records (
				id, batch_id, task_id, attempt_id, execution_id,
				platform, collector_type, action, record_index, schema_version,
				raw_data_json, content_hash, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.newID("raw"), batchID, batch.TaskID, batch.AttemptID, batch.ExecutionID,
			batch.Platform, batch.CollectorType, actionArg, index, batch.SchemaVersion,
			string(record), hex.EncodeToString(sum[:]), now); err != nil {
			return nil, fmt.Errorf("ingestion: insert raw record %d: %w", index, err)
		}
	}

	if r.enqueueTx != nil {
		if err := r.enqueueTx(ctx, tx, EnqueuedBatch{
			BatchID:       batchID,
			TaskID:        batch.TaskID,
			AttemptID:     batch.AttemptID,
			ExecutionID:   batch.ExecutionID,
			RecordCount:   len(batch.Records),
			SchemaVersion: batch.SchemaVersion,
		}); err != nil {
			return nil, fmt.Errorf("ingestion: enqueue collection.ingest: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("ingestion: commit receive tx: %w", err)
	}
	return &BatchReceiveResult{
		BatchID:          batchID,
		Status:           StatusPending,
		Duplicate:        false,
		AlreadyProcessed: false,
		RecordCount:      len(batch.Records),
		ReceivedAt:       now,
		Warnings:         []string{},
	}, nil
}

func isTerminalBatchStatus(status string) bool {
	switch status {
	case StatusProcessed, StatusPartiallyProcessed, StatusFailed, StatusDeadLetter:
		return true
	default:
		return false
	}
}
