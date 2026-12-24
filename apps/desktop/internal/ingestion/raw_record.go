package ingestion

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
)

// RawRecord mirrors a persisted collection_raw_records row.
type RawRecord struct {
	ID            string
	BatchID       string
	TaskID        string
	AttemptID     string
	ExecutionID   string
	Platform      string
	CollectorType string
	Action        string
	RecordIndex   int
	SchemaVersion int
	RawDataJSON   string
	ContentHash   string
	CreatedAt     string
}

// Decode returns the raw JSON object for the record.
func (r RawRecord) Decode() (map[string]any, error) {
	var decoded map[string]any
	if err := json.Unmarshal([]byte(r.RawDataJSON), &decoded); err != nil {
		return nil, fmt.Errorf("raw record %d: decode JSON: %w", r.RecordIndex, err)
	}
	return decoded, nil
}

func loadRawRecords(ctx context.Context, db *sql.DB, batchID string) ([]RawRecord, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT id, batch_id, task_id, attempt_id, execution_id, platform,
		       collector_type, action, record_index, schema_version,
		       raw_data_json, content_hash, created_at
		  FROM collection_raw_records
		 WHERE batch_id = ?
		 ORDER BY record_index ASC`, batchID)
	if err != nil {
		return nil, fmt.Errorf("ingestion: list raw records: %w", err)
	}
	defer rows.Close()
	out := make([]RawRecord, 0)
	for rows.Next() {
		var (
			record              RawRecord
			action, contentHash sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.BatchID, &record.TaskID, &record.AttemptID,
			&record.ExecutionID, &record.Platform, &record.CollectorType,
			&action, &record.RecordIndex, &record.SchemaVersion,
			&record.RawDataJSON, &contentHash, &record.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("ingestion: scan raw record: %w", err)
		}
		record.Action = action.String
		record.ContentHash = contentHash.String
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("ingestion: iterate raw records: %w", err)
	}
	return out, nil
}
