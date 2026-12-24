package repositories

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// PersistedEvidence mirrors a persisted evidence row.
type PersistedEvidence struct {
	ID               string
	SourceType       string
	SourceID         *string
	SourceURL        *string
	ObservedAt       *string
	CollectedAt      string
	FieldPath        *string
	RawValue         *string
	NormalizedValue  *string
	Methodology      *string
	Confidence       *float64
	Metadata         map[string]any
	Platform         *string
	ExecutionID      *string
	BatchID          *string
	RawRecordID      *string
	CollectorVersion *string
	SchemaVersion    *string
	EvidenceKey      string
	CreatedAt        string
}

// EvidenceEntityLink identifies one explicit entity-to-evidence association.
type EvidenceEntityLink struct {
	EntityID   string
	EvidenceID string
	FieldPath  string
	ObservedAt *string
	Role       string
	CreatedAt  string
}

// EvidenceKey derives the deterministic evidence key for an evidence row.
// Direct/legacy writes without batch provenance fall back to the evidence id.
func EvidenceKey(evidenceID, batchID, rawRecordID, fieldPath, schemaVersion string) string {
	batchID = strings.TrimSpace(batchID)
	rawRecordID = strings.TrimSpace(rawRecordID)
	if batchID == "" || rawRecordID == "" {
		return strings.TrimSpace(evidenceID)
	}
	sum := sha256.Sum256([]byte(batchID + "\x00" + rawRecordID + "\x00" + strings.TrimSpace(fieldPath) + "\x00" + strings.TrimSpace(schemaVersion)))
	return hex.EncodeToString(sum[:])
}

func evidenceNowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func normalizeEvidenceLink(link EvidenceEntityLink) (EvidenceEntityLink, error) {
	link.EntityID = strings.TrimSpace(link.EntityID)
	link.EvidenceID = strings.TrimSpace(link.EvidenceID)
	link.FieldPath = strings.TrimSpace(link.FieldPath)
	if link.EntityID == "" || link.EvidenceID == "" || link.FieldPath == "" {
		return EvidenceEntityLink{}, fmt.Errorf("evidence link requires entity id, evidence id and field path")
	}
	if strings.TrimSpace(link.CreatedAt) == "" {
		link.CreatedAt = evidenceNowISO()
	}
	return link, nil
}

// LinkProductListingEvidence inserts one product_listing_evidence link.
func (r *Evidence) LinkProductListingEvidence(ctx context.Context, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, r.db, "product_listing_evidence", "product_listing_id", link, true)
}

// LinkProductListingObservationEvidence inserts one product_listing_observation_evidence link.
func (r *Evidence) LinkProductListingObservationEvidence(ctx context.Context, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, r.db, "product_listing_observation_evidence", "observation_id", link, false)
}

// LinkSellerObservationEvidence inserts one seller_observation_evidence link.
func (r *Evidence) LinkSellerObservationEvidence(ctx context.Context, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, r.db, "seller_observation_evidence", "seller_observation_id", link, false)
}

// LinkReviewEvidence inserts one review_evidence link.
func (r *Evidence) LinkReviewEvidence(ctx context.Context, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, r.db, "review_evidence", "review_id", link, false)
}

// LinkProductListingEvidenceTx inserts one product_listing_evidence link in tx.
func LinkProductListingEvidenceTx(ctx context.Context, tx *sql.Tx, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, tx, "product_listing_evidence", "product_listing_id", link, true)
}

// LinkProductListingObservationEvidenceTx inserts one product_listing_observation_evidence link in tx.
func LinkProductListingObservationEvidenceTx(ctx context.Context, tx *sql.Tx, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, tx, "product_listing_observation_evidence", "observation_id", link, false)
}

// LinkSellerObservationEvidenceTx inserts one seller_observation_evidence link in tx.
func LinkSellerObservationEvidenceTx(ctx context.Context, tx *sql.Tx, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, tx, "seller_observation_evidence", "seller_observation_id", link, false)
}

// LinkReviewEvidenceTx inserts one review_evidence link in tx.
func LinkReviewEvidenceTx(ctx context.Context, tx *sql.Tx, link EvidenceEntityLink) error {
	return linkEvidenceRow(ctx, tx, "review_evidence", "review_id", link, false)
}

type evidenceLinkExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func linkEvidenceRow(ctx context.Context, execer evidenceLinkExecer, table, entityColumn string, link EvidenceEntityLink, withObservedAtRole bool) error {
	link, err := normalizeEvidenceLink(link)
	if err != nil {
		return err
	}
	if withObservedAtRole {
		role := strings.TrimSpace(link.Role)
		if role == "" {
			role = "supporting"
		}
		_, err = execer.ExecContext(ctx, `
			INSERT INTO `+table+` (`+entityColumn+`, evidence_id, field_path, observed_at, role, created_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT DO NOTHING`,
			link.EntityID, link.EvidenceID, link.FieldPath,
			nullStringValue(link.ObservedAt), role, link.CreatedAt)
		return err
	}
	_, err = execer.ExecContext(ctx, `
		INSERT INTO `+table+` (`+entityColumn+`, evidence_id, field_path, created_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT DO NOTHING`,
		link.EntityID, link.EvidenceID, link.FieldPath, link.CreatedAt)
	return err
}

// Evidence provides read access to persisted evidence rows.
type Evidence struct {
	db *sql.DB
}

// NewEvidence creates an Evidence repository backed by db.
func NewEvidence(db *sql.DB) *Evidence { return &Evidence{db: db} }

func evidenceNullFloat(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}

func evidenceMetadataJSON(metadata map[string]any) string {
	if metadata == nil {
		return "{}"
	}
	encoded, err := json.Marshal(metadata)
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

// UpsertEvidenceTx inserts one evidence row idempotently. The deterministic
// evidence_key is the primary idempotency key; when a row with the same key
// already exists its persisted id is returned and no duplicate is inserted.
func UpsertEvidenceTx(ctx context.Context, tx *sql.Tx, record PersistedEvidence) (string, error) {
	if tx == nil {
		return "", fmt.Errorf("evidence writer: transaction is nil")
	}
	record.SourceType = strings.TrimSpace(record.SourceType)
	if record.SourceType == "" {
		record.SourceType = "marketplace"
	}
	key := strings.TrimSpace(record.EvidenceKey)
	if key == "" {
		key = EvidenceKey(record.ID,
			derefString(record.BatchID), derefString(record.RawRecordID),
			derefString(record.FieldPath), derefString(record.SchemaVersion))
	}
	if key == "" {
		return "", fmt.Errorf("evidence writer: evidence_key is required")
	}
	if strings.TrimSpace(record.ID) == "" {
		sum := sha256.Sum256([]byte(key))
		record.ID = "evidence-" + hex.EncodeToString(sum[:])[:32]
	}
	if strings.TrimSpace(record.CreatedAt) == "" {
		record.CreatedAt = evidenceNowISO()
	}
	result, err := tx.ExecContext(ctx, `
		INSERT INTO evidence (
			id, source_type, source_id, source_url, observed_at, collected_at,
			field_path, raw_value, normalized_value, methodology, confidence,
			metadata_json, platform, execution_id, batch_id, raw_record_id,
			collector_version, schema_version, evidence_key, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT DO NOTHING`,
		record.ID, record.SourceType, nullStringValue(record.SourceID),
		nullStringValue(record.SourceURL), nullStringValue(record.ObservedAt),
		record.CollectedAt, nullStringValue(record.FieldPath),
		nullStringValue(record.RawValue), nullStringValue(record.NormalizedValue),
		nullStringValue(record.Methodology), evidenceNullFloat(record.Confidence),
		evidenceMetadataJSON(record.Metadata), nullStringValue(record.Platform),
		nullStringValue(record.ExecutionID), nullStringValue(record.BatchID),
		nullStringValue(record.RawRecordID), nullStringValue(record.CollectorVersion),
		nullStringValue(record.SchemaVersion), key, record.CreatedAt)
	if err != nil {
		return "", fmt.Errorf("evidence writer: insert evidence: %w", err)
	}
	if affected, _ := result.RowsAffected(); affected > 0 {
		return record.ID, nil
	}
	var existing string
	err = tx.QueryRowContext(ctx, `SELECT id FROM evidence WHERE evidence_key = ?`, key).Scan(&existing)
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("evidence writer: lookup existing evidence key: %w", err)
	}
	err = tx.QueryRowContext(ctx, `SELECT id FROM evidence WHERE id = ?`, record.ID).Scan(&existing)
	if err == nil {
		return existing, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("evidence writer: insert evidence %q was ignored without existing row", record.ID)
	}
	return "", fmt.Errorf("evidence writer: lookup existing evidence id: %w", err)
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// UpsertTx writes evidence through the repository in the supplied transaction.
func (r *Evidence) UpsertTx(ctx context.Context, tx *sql.Tx, record PersistedEvidence) (string, error) {
	return UpsertEvidenceTx(ctx, tx, record)
}

// Get returns one evidence row, or sql.ErrNoRows when absent.
func (r *Evidence) Get(ctx context.Context, id string) (*PersistedEvidence, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("evidence repository: database is nil")
	}
	var (
		record                                           PersistedEvidence
		sourceID, sourceURL, observedAt, fieldPath       sql.NullString
		rawValue, normalizedValue, methodology, metadata sql.NullString
		platform, executionID, batchID, rawRecordID      sql.NullString
		collectorVersion, schemaVersion                  sql.NullString
		confidence                                       sql.NullFloat64
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, source_type, source_id, source_url, observed_at, collected_at,
		       field_path, raw_value, normalized_value, methodology, confidence, metadata_json,
		       platform, execution_id, batch_id, raw_record_id, collector_version, schema_version,
		       evidence_key, created_at
		  FROM evidence
		 WHERE id = ?`, id).Scan(
		&record.ID, &record.SourceType, &sourceID, &sourceURL, &observedAt,
		&record.CollectedAt, &fieldPath, &rawValue, &normalizedValue, &methodology,
		&confidence, &metadata, &platform, &executionID, &batchID, &rawRecordID,
		&collectorVersion, &schemaVersion, &record.EvidenceKey, &record.CreatedAt,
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
	record.Platform = nullStringPtr(platform)
	record.ExecutionID = nullStringPtr(executionID)
	record.BatchID = nullStringPtr(batchID)
	record.RawRecordID = nullStringPtr(rawRecordID)
	record.CollectorVersion = nullStringPtr(collectorVersion)
	record.SchemaVersion = nullStringPtr(schemaVersion)
	return &record, nil
}

// Upsert persists one evidence row outside an explicit transaction using its
// own short transaction.
func (r *Evidence) Upsert(ctx context.Context, record PersistedEvidence) (string, error) {
	if r == nil || r.db == nil {
		return "", fmt.Errorf("evidence repository: database is nil")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("evidence repository: begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	id, err := UpsertEvidenceTx(ctx, tx, record)
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("evidence repository: commit: %w", err)
	}
	return id, nil
}
