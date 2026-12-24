package services

import (
	"context"
	"database/sql"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// EvidenceGetInput mirrors EvidenceParamsSchema.
type EvidenceGetInput struct {
	EvidenceID string `json:"evidenceId"`
}

// EvidenceDetail mirrors EvidenceSchema.
type EvidenceDetail struct {
	ID               string         `json:"id"`
	SourceType       string         `json:"sourceType"`
	SourceID         *string        `json:"sourceId,omitempty"`
	SourceURL        *string        `json:"sourceUrl,omitempty"`
	ObservedAt       *string        `json:"observedAt,omitempty"`
	CollectedAt      string         `json:"collectedAt"`
	FieldPath        *string        `json:"fieldPath,omitempty"`
	RawValue         *string        `json:"rawValue,omitempty"`
	NormalizedValue  *string        `json:"normalizedValue,omitempty"`
	Methodology      *string        `json:"methodology,omitempty"`
	Confidence       *float64       `json:"confidence,omitempty"`
	Metadata         map[string]any `json:"metadata"`
	Platform         *string        `json:"platform,omitempty"`
	ExecutionID      *string        `json:"executionId,omitempty"`
	BatchID          *string        `json:"batchId,omitempty"`
	RawRecordID      *string        `json:"rawRecordId,omitempty"`
	CollectorVersion *string        `json:"collectorVersion,omitempty"`
	SchemaVersion    *string        `json:"schemaVersion,omitempty"`
	EvidenceKey      string         `json:"evidenceKey,omitempty"`
	CreatedAt        string         `json:"createdAt,omitempty"`
}

// EvidenceService exposes persisted evidence detail bindings.
type EvidenceService struct {
	db       *sql.DB
	evidence *repositories.Evidence
}

// NewEvidenceService creates an EvidenceService backed by db.
func NewEvidenceService(db *sql.DB) *EvidenceService {
	return &EvidenceService{db: db, evidence: repositories.NewEvidence(db)}
}

// Get returns one persisted evidence row.
func (s *EvidenceService) Get(input EvidenceGetInput) (EvidenceDetail, error) {
	if s == nil || s.db == nil || s.evidence == nil {
		return EvidenceDetail{}, internalError(sql.ErrConnDone)
	}
	evidenceID := strings.TrimSpace(input.EvidenceID)
	if evidenceID == "" {
		return EvidenceDetail{}, invalidInput("evidenceId is required")
	}
	record, err := s.evidence.Get(context.Background(), evidenceID)
	if err != nil {
		return EvidenceDetail{}, wrapRepoError(err, "evidence not found: "+evidenceID, map[string]any{
			"reason":     "not_found",
			"evidenceId": evidenceID,
		})
	}
	metadata := record.Metadata
	if metadata == nil {
		metadata = map[string]any{}
	}
	return EvidenceDetail{
		ID:               record.ID,
		SourceType:       record.SourceType,
		SourceID:         record.SourceID,
		SourceURL:        record.SourceURL,
		ObservedAt:       record.ObservedAt,
		CollectedAt:      record.CollectedAt,
		FieldPath:        record.FieldPath,
		RawValue:         record.RawValue,
		NormalizedValue:  record.NormalizedValue,
		Methodology:      record.Methodology,
		Confidence:       record.Confidence,
		Metadata:         metadata,
		Platform:         record.Platform,
		ExecutionID:      record.ExecutionID,
		BatchID:          record.BatchID,
		RawRecordID:      record.RawRecordID,
		CollectorVersion: record.CollectorVersion,
		SchemaVersion:    record.SchemaVersion,
		EvidenceKey:      record.EvidenceKey,
		CreatedAt:        record.CreatedAt,
	}, nil
}
