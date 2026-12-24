// Package ingestion implements the ResultBatch receiver and the durable
// ingestion pipeline that turns raw collection records into domain entities,
// evidence and observations.
package ingestion

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// Batch processing statuses persisted in collection_result_batches.status.
const (
	StatusReceived           = "received"
	StatusPending            = "pending"
	StatusProcessing         = "processing"
	StatusProcessed          = "processed"
	StatusPartiallyProcessed = "partially_processed"
	StatusFailed             = "failed"
	StatusDeadLetter         = "dead_letter"
)

// Ingestion error codes persisted on batches and record diagnostics.
const (
	CodeInvalidSchema           = "invalid_schema"
	CodeInvalidRecord           = "invalid_record"
	CodeNormalizationFailed     = "normalization_failed"
	CodeEntityResolutionFailed  = "entity_resolution_failed"
	CodeDatabaseTransient       = "database_transient"
	CodeDatabaseConstraint      = "database_constraint"
	CodeUnsupportedPlatform     = "unsupported_platform"
	CodeUnsupportedCollector    = "unsupported_collector"
	CodeBatchTooLarge           = "RESULT_BATCH_TOO_LARGE"
	CodeIngestionDeadLetter     = "dead_letter"
	CodeIngestionRetryScheduled = "retry_scheduled"
	defaultISO                  = "2006-01-02T15:04:05.000Z"
	defaultMaxBatchBytes        = 4 * 1024 * 1024
	defaultMaxBatchRecords      = 50
	defaultMaxRetries           = 3
	defaultLeaseDuration        = 30 * time.Second
	defaultRetryBaseDelay       = time.Second
)

var (
	// ErrBatchNotFound is returned when a batch id does not exist.
	ErrBatchNotFound = errors.New("ingestion: batch not found")
	// ErrBatchLeaseHeld is returned when another worker owns an unexpired lease.
	ErrBatchLeaseHeld = errors.New("ingestion: batch lease held")
	// ErrRetryPending is returned when a transient failure scheduled a retry
	// and the batch is not ready to be claimed yet.
	ErrRetryPending = errors.New("ingestion: retry pending")
	// ErrDeadLetter is returned when the batch exhausted its retry budget.
	ErrDeadLetter = errors.New("ingestion: dead letter")
	// ErrValidation is returned when a batch fails fatal validation.
	ErrValidation = errors.New("ingestion: validation failed")
)

// ResultBatch is one durable collection result unit. Records are kept as raw
// JSON so the receiver and pipeline share a single lossless representation.
type ResultBatch struct {
	ID            string
	BatchID       string
	TaskID        string
	AttemptID     string
	ExecutionID   string
	Platform      string
	CollectorType string
	Action        string
	PageIndex     int
	ChunkIndex    int
	SchemaVersion int
	Records       []json.RawMessage
	PageURL       string
	ExtractedAt   string
	CollectedAt   string
	AuthState     string
	Warnings      []string
	IsFinal       bool
	TotalChunks   *int
	Payload       []byte
	PayloadHash   string
}

// BatchReceiveResult describes the persisted (or already existing) batch and
// contains everything the transport layer needs to acknowledge the chunk.
type BatchReceiveResult struct {
	BatchID          string
	Status           string
	Duplicate        bool
	AlreadyProcessed bool
	RecordCount      int
	ReceivedAt       string
	ProcessedAt      *string
	Warnings         []string
}

// BatchReceiver validates and durably persists a ResultBatch together with
// extracted RawRecords and the transactional outbox/River enqueue hook.
type BatchReceiver interface {
	Receive(ctx context.Context, batch ResultBatch) (*BatchReceiveResult, error)
}

// RecordError is a record-level ingestion diagnostic. It never aborts the
// other records in the same batch.
type RecordError struct {
	RecordIndex int    `json:"recordIndex"`
	Code        string `json:"code"`
	Message     string `json:"message"`
}

// BatchProcessResult summarizes one pipeline processing run.
type BatchProcessResult struct {
	BatchID        string        `json:"batchId"`
	Status         string        `json:"status"`
	ProcessedCount int           `json:"processedCount"`
	SuccessCount   int           `json:"successCount"`
	ErrorCount     int           `json:"errorCount"`
	SkippedCount   int           `json:"skippedCount"`
	RetryCount     int           `json:"retryCount"`
	NextRetryAt    string        `json:"nextRetryAt,omitempty"`
	RecordErrors   []RecordError `json:"recordErrors,omitempty"`
	AlreadyHandled bool          `json:"alreadyHandled"`
}

// IngestionPipeline is the durable batch processing entry point.
type IngestionPipeline interface {
	ProcessBatch(ctx context.Context, batchID string) (*BatchProcessResult, error)
}

// EnqueuedBatch is the minimal batch identity handed to the transaction-scoped
// enqueue hook after the batch and raw records are persisted.
type EnqueuedBatch struct {
	BatchID       string
	TaskID        string
	AttemptID     string
	ExecutionID   string
	RecordCount   int
	SchemaVersion int
}

// EnqueueFunc enqueues a collection.ingest job inside the receive transaction.
type EnqueueFunc func(ctx context.Context, tx *sql.Tx, batch EnqueuedBatch) error
