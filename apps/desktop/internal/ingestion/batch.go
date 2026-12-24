package ingestion

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

type batchRow struct {
	ID                 string
	TaskID             string
	AttemptID          string
	ExecutionID        string
	Platform           string
	CollectorType      string
	Action             sql.NullString
	PageIndex          int
	ChunkIndex         int
	SchemaVersion      int
	RecordCount        int
	PayloadBytes       int
	PageURL            sql.NullString
	ExtractedAt        sql.NullString
	CollectedAt        sql.NullString
	AuthState          sql.NullString
	WarningsJSON       string
	IsFinal            int
	PayloadJSON        sql.NullString
	PayloadHash        sql.NullString
	Status             string
	RetryCount         int
	NextRetryAt        sql.NullString
	LeaseOwner         sql.NullString
	LeaseExpiresAt     sql.NullString
	ErrorCode          sql.NullString
	ErrorMessage       sql.NullString
	ReceivedAt         string
	ProcessedAt        sql.NullString
	AckedAt            sql.NullString
	RawPayloadPurgedAt sql.NullString
}

func loadBatchRow(ctx context.Context, db *sql.DB, batchID string) (*batchRow, error) {
	var row batchRow
	err := db.QueryRowContext(ctx, `
		SELECT id, task_id, attempt_id, execution_id, platform, collector_type, action,
		       page_index, chunk_index, schema_version, record_count, payload_bytes,
		       page_url, extracted_at, collected_at, auth_state, warnings_json, is_final,
		       payload_json, payload_hash, status, retry_count, next_retry_at,
		       lease_owner, lease_expires_at, error_code, error_message,
		       received_at, processed_at, acked_at, raw_payload_purged_at
		  FROM collection_result_batches
		 WHERE id = ?`, batchID).Scan(
		&row.ID, &row.TaskID, &row.AttemptID, &row.ExecutionID, &row.Platform,
		&row.CollectorType, &row.Action, &row.PageIndex, &row.ChunkIndex,
		&row.SchemaVersion, &row.RecordCount, &row.PayloadBytes,
		&row.PageURL, &row.ExtractedAt, &row.CollectedAt, &row.AuthState,
		&row.WarningsJSON, &row.IsFinal, &row.PayloadJSON, &row.PayloadHash,
		&row.Status, &row.RetryCount, &row.NextRetryAt, &row.LeaseOwner,
		&row.LeaseExpiresAt, &row.ErrorCode, &row.ErrorMessage,
		&row.ReceivedAt, &row.ProcessedAt, &row.AckedAt, &row.RawPayloadPurgedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrBatchNotFound
		}
		return nil, fmt.Errorf("ingestion: load batch %s: %w", batchID, err)
	}
	return &row, nil
}

func parseISO(value string) (time.Time, bool) {
	trimmed := value
	if trimmed == "" {
		return time.Time{}, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return time.Time{}, false
	}
	return parsed.UTC(), true
}

func isAfterISO(value, reference string) bool {
	parsedValue, okValue := parseISO(value)
	parsedRef, okRef := parseISO(reference)
	if okValue && okRef {
		return parsedValue.After(parsedRef)
	}
	return value > reference
}
