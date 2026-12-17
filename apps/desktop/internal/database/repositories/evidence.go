package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// PersistedEvidence mirrors a persisted evidence row.
type PersistedEvidence struct {
	ID              string
	SourceType      string
	SourceID        *string
	SourceURL       *string
	ObservedAt      *string
	CollectedAt     string
	FieldPath       *string
	RawValue        *string
	NormalizedValue *string
	Methodology     *string
	Confidence      *float64
	Metadata        map[string]any
}

// Evidence provides read access to persisted evidence rows.
type Evidence struct {
	db *sql.DB
}

// NewEvidence creates an Evidence repository backed by db.
func NewEvidence(db *sql.DB) *Evidence { return &Evidence{db: db} }

// Get returns one evidence row, or sql.ErrNoRows when absent.
func (r *Evidence) Get(ctx context.Context, id string) (*PersistedEvidence, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("evidence repository: database is nil")
	}
	var (
		record                                           PersistedEvidence
		sourceID, sourceURL, observedAt, fieldPath       sql.NullString
		rawValue, normalizedValue, methodology, metadata sql.NullString
		confidence                                       sql.NullFloat64
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, source_type, source_id, source_url, observed_at, collected_at,
		       field_path, raw_value, normalized_value, methodology, confidence, metadata_json
		  FROM evidence
		 WHERE id = ?`, id).Scan(
		&record.ID, &record.SourceType, &sourceID, &sourceURL, &observedAt,
		&record.CollectedAt, &fieldPath, &rawValue, &normalizedValue, &methodology,
		&confidence, &metadata,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find evidence %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("find evidence %q: %w", id, err)
	}
	record.SourceID = nullStringPtr(sourceID)
	record.SourceURL = nullStringPtr(sourceURL)
	record.ObservedAt = nullStringPtr(observedAt)
	record.FieldPath = nullStringPtr(fieldPath)
	record.RawValue = nullStringPtr(rawValue)
	record.NormalizedValue = nullStringPtr(normalizedValue)
	record.Methodology = nullStringPtr(methodology)
	record.Confidence = nullFloat64Ptr(confidence)
	record.Metadata = decodeJSONMap(metadata.String)
	return &record, nil
}
