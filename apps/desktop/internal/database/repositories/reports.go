package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// ResearchReportRecord mirrors a row in the research_reports table.
type ResearchReportRecord struct {
	ID                 string
	TaskID             string
	OpportunityIDsJSON string
	ProductIDsJSON     string
	Format             string
	FilePath           string
	GeneratedAt        string
	EvidenceIDsJSON    string
	DocumentJSON       *string
	RunID              *string
	CreatedAt          string
}

// ReportListFilter narrows report listing. Empty strings mean no filter.
// Limit/Offset are optional; nil Limit returns every matching row.
type ReportListFilter struct {
	TaskID    string
	ProductID string
	Format    string
	Limit     *int
	Offset    *int
}

// Reports provides SQL access to persisted research reports and the small
// lookup queries needed to rebuild report documents.
type Reports struct {
	db *sql.DB
}

func NewReports(db *sql.DB) *Reports {
	return &Reports{db: db}
}

const researchReportColumns = `id, task_id, opportunity_ids_json, product_ids_json,
	format, file_path, generated_at, evidence_ids_json, document_json, created_at`

func (r *Reports) Save(ctx context.Context, record ResearchReportRecord) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("reports repository: database is nil")
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO research_reports (
			id, task_id, opportunity_ids_json, product_ids_json, format, file_path,
			generated_at, evidence_ids_json, document_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		record.ID, record.TaskID, record.OpportunityIDsJSON, record.ProductIDsJSON,
		record.Format, record.FilePath, record.GeneratedAt, record.EvidenceIDsJSON,
		nullStringValue(record.DocumentJSON), record.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("save report %q: %w", record.ID, err)
	}
	return nil
}

func (r *Reports) Get(ctx context.Context, id string) (*ResearchReportRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	var (
		record       ResearchReportRecord
		documentJSON sql.NullString
	)
	err := r.db.QueryRowContext(ctx,
		`SELECT `+researchReportColumns+` FROM research_reports WHERE id = ?`, id,
	).Scan(
		&record.ID, &record.TaskID, &record.OpportunityIDsJSON, &record.ProductIDsJSON,
		&record.Format, &record.FilePath, &record.GeneratedAt, &record.EvidenceIDsJSON,
		&documentJSON, &record.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get report %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get report %q: %w", id, err)
	}
	record.DocumentJSON = nullStringPtr(documentJSON)
	return &record, nil
}

// List returns reports ordered by generated_at DESC and id DESC so pagination
// is stable when rows share a timestamp.
func (r *Reports) List(ctx context.Context, filter ReportListFilter) ([]ResearchReportRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	query := `SELECT ` + researchReportColumns + ` FROM research_reports`
	conditions := make([]string, 0, 3)
	args := make([]any, 0, 5)
	if filter.TaskID != "" {
		conditions = append(conditions, `task_id = ?`)
		args = append(args, filter.TaskID)
	}
	if filter.Format != "" {
		conditions = append(conditions, `format = ?`)
		args = append(args, filter.Format)
	}
	if filter.ProductID != "" {
		conditions = append(conditions, `EXISTS (SELECT 1 FROM json_each(product_ids_json) WHERE json_each.value = ?)`)
		args = append(args, filter.ProductID)
	}
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, ` AND `)
	}
	query += ` ORDER BY generated_at DESC, id DESC`
	if filter.Limit != nil {
		query += ` LIMIT ? OFFSET ?`
		offset := 0
		if filter.Offset != nil {
			offset = *filter.Offset
		}
		args = append(args, *filter.Limit, offset)
	}

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list reports: %w", err)
	}
	defer rows.Close()

	records := make([]ResearchReportRecord, 0)
	for rows.Next() {
		var (
			record       ResearchReportRecord
			documentJSON sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.TaskID, &record.OpportunityIDsJSON, &record.ProductIDsJSON,
			&record.Format, &record.FilePath, &record.GeneratedAt, &record.EvidenceIDsJSON,
			&documentJSON, &record.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan report: %w", err)
		}
		record.DocumentJSON = nullStringPtr(documentJSON)
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list reports: %w", err)
	}
	return records, nil
}

func (r *Reports) Delete(ctx context.Context, id string) (bool, error) {
	if r == nil || r.db == nil {
		return false, fmt.Errorf("reports repository: database is nil")
	}
	result, err := r.db.ExecContext(ctx, `DELETE FROM research_reports WHERE id = ?`, id)
	if err != nil {
		return false, fmt.Errorf("delete report %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete report %q: %w", id, err)
	}
	return affected > 0, nil
}

// MarketRecord is the subset of the markets table needed for report headers.
type MarketRecord struct {
	ID          string
	CountryCode string
	Name        string
	Currency    string
	Language    *string
}

func (r *Reports) FindMarket(ctx context.Context, marketID string) (*MarketRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	var (
		market   MarketRecord
		language sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, country_code, name, currency, language
		FROM markets
		WHERE id = ? OR country_code = ?
		LIMIT 1`, marketID, strings.ToUpper(strings.TrimSpace(marketID)),
	).Scan(&market.ID, &market.CountryCode, &market.Name, &market.Currency, &language)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find market %q: %w", marketID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("find market %q: %w", marketID, err)
	}
	market.Language = nullStringPtr(language)
	return &market, nil
}

// ProductQuoteRecord joins supplier quotes with supplier names for reports.
type ProductQuoteRecord struct {
	ID                   string
	SupplierID           string
	SupplierName         string
	UnitPrice            float64
	Currency             string
	MinimumOrderQuantity int
	LeadTimeDays         *int
	SourceURL            *string
	VerifiedAt           *string
	EvidenceID           *string
}

func (r *Reports) ListProductQuotes(ctx context.Context, productID string) ([]ProductQuoteRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT q.id, q.supplier_id, COALESCE(s.name, ''), q.unit_price, q.currency,
			q.minimum_order_quantity, q.lead_time_days, q.source_url, q.verified_at, q.evidence_id
		FROM supplier_quotes q
		LEFT JOIN suppliers s ON s.id = q.supplier_id
		WHERE q.product_id = ?
		ORDER BY q.created_at DESC, q.id ASC`, productID,
	)
	if err != nil {
		return nil, fmt.Errorf("list product quotes: %w", err)
	}
	defer rows.Close()

	quotes := make([]ProductQuoteRecord, 0)
	for rows.Next() {
		var (
			quote      ProductQuoteRecord
			leadTime   sql.NullInt64
			sourceURL  sql.NullString
			verifiedAt sql.NullString
			evidenceID sql.NullString
		)
		if err := rows.Scan(
			&quote.ID, &quote.SupplierID, &quote.SupplierName, &quote.UnitPrice,
			&quote.Currency, &quote.MinimumOrderQuantity, &leadTime, &sourceURL,
			&verifiedAt, &evidenceID,
		); err != nil {
			return nil, fmt.Errorf("scan product quote: %w", err)
		}
		if leadTime.Valid {
			v := int(leadTime.Int64)
			quote.LeadTimeDays = &v
		}
		quote.SourceURL = nullStringPtr(sourceURL)
		quote.VerifiedAt = nullStringPtr(verifiedAt)
		quote.EvidenceID = nullStringPtr(evidenceID)
		quotes = append(quotes, quote)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list product quotes: %w", err)
	}
	return quotes, nil
}

func (r *Reports) ListProductOpportunityIDs(ctx context.Context, productID string) ([]string, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT opportunity_id FROM product_opportunities
		WHERE product_id = ?
		ORDER BY created_at ASC, opportunity_id ASC`, productID,
	)
	if err != nil {
		return nil, fmt.Errorf("list product opportunities: %w", err)
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan product opportunity: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list product opportunities: %w", err)
	}
	return ids, nil
}

func (r *Reports) ListOpportunityEvidenceIDs(ctx context.Context, opportunityIDs []string) ([]string, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	if len(opportunityIDs) == 0 {
		return []string{}, nil
	}
	placeholders, args := stringPlaceholders(opportunityIDs)
	rows, err := r.db.QueryContext(ctx, `
		SELECT DISTINCT evidence_id FROM opportunity_evidence
		WHERE opportunity_id IN (`+placeholders+`)
		ORDER BY evidence_id ASC`, args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list opportunity evidence: %w", err)
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan opportunity evidence: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list opportunity evidence: %w", err)
	}
	return ids, nil
}

// OpportunityRecord is the subset of opportunities needed to rebuild reports.
type OpportunityRecord struct {
	ID                string
	Name              string
	Description       *string
	TargetMarketsJSON string
	PlatformsJSON     string
	Status            string
	Score             *float64
	Confidence        *float64
}

func (r *Reports) FindOpportunities(ctx context.Context, ids []string) ([]OpportunityRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	if len(ids) == 0 {
		return []OpportunityRecord{}, nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, name, description, target_markets_json, platforms_json, status, score, confidence
		FROM opportunities
		WHERE id IN (`+placeholders+`)`, args...,
	)
	if err != nil {
		return nil, fmt.Errorf("find opportunities: %w", err)
	}
	defer rows.Close()

	byID := make(map[string]OpportunityRecord, len(ids))
	for rows.Next() {
		var (
			record      OpportunityRecord
			description sql.NullString
			score       sql.NullFloat64
			confidence  sql.NullFloat64
		)
		if err := rows.Scan(
			&record.ID, &record.Name, &description, &record.TargetMarketsJSON,
			&record.PlatformsJSON, &record.Status, &score, &confidence,
		); err != nil {
			return nil, fmt.Errorf("scan opportunity: %w", err)
		}
		record.Description = nullStringPtr(description)
		if score.Valid {
			v := score.Float64
			record.Score = &v
		}
		if confidence.Valid {
			v := confidence.Float64
			record.Confidence = &v
		}
		byID[record.ID] = record
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("find opportunities: %w", err)
	}

	ordered := make([]OpportunityRecord, 0, len(byID))
	seen := make(map[string]struct{}, len(byID))
	for _, id := range ids {
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		if record, ok := byID[id]; ok {
			ordered = append(ordered, record)
		}
	}
	return ordered, nil
}

// EvidenceRecord is the subset of evidence needed to rebuild reports.
type EvidenceRecord struct {
	ID              string
	SourceType      string
	SourceID        *string
	SourceURL       *string
	ObservedAt      *string
	FieldPath       *string
	RawValue        *string
	NormalizedValue *string
	Methodology     *string
	Confidence      *float64
}

func (r *Reports) FindEvidence(ctx context.Context, ids []string) ([]EvidenceRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("reports repository: database is nil")
	}
	if len(ids) == 0 {
		return []EvidenceRecord{}, nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, source_type, source_id, source_url, observed_at, field_path,
			raw_value, normalized_value, methodology, confidence
		FROM evidence
		WHERE id IN (`+placeholders+`)`, args...,
	)
	if err != nil {
		return nil, fmt.Errorf("find evidence: %w", err)
	}
	defer rows.Close()

	byID := make(map[string]EvidenceRecord, len(ids))
	for rows.Next() {
		var (
			record                   EvidenceRecord
			sourceID, sourceURL, obs sql.NullString
			fieldPath, rawValue      sql.NullString
			normalizedValue, method  sql.NullString
			confidence               sql.NullFloat64
		)
		if err := rows.Scan(
			&record.ID, &record.SourceType, &sourceID, &sourceURL, &obs,
			&fieldPath, &rawValue, &normalizedValue, &method, &confidence,
		); err != nil {
			return nil, fmt.Errorf("scan evidence: %w", err)
		}
		record.SourceID = nullStringPtr(sourceID)
		record.SourceURL = nullStringPtr(sourceURL)
		record.ObservedAt = nullStringPtr(obs)
		record.FieldPath = nullStringPtr(fieldPath)
		record.RawValue = nullStringPtr(rawValue)
		record.NormalizedValue = nullStringPtr(normalizedValue)
		record.Methodology = nullStringPtr(method)
		if confidence.Valid {
			v := confidence.Float64
			record.Confidence = &v
		}
		byID[record.ID] = record
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("find evidence: %w", err)
	}

	ordered := make([]EvidenceRecord, 0, len(byID))
	seen := make(map[string]struct{}, len(byID))
	for _, id := range ids {
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		if record, ok := byID[id]; ok {
			ordered = append(ordered, record)
		}
	}
	return ordered, nil
}

func stringPlaceholders(values []string) (string, []any) {
	placeholders := make([]string, len(values))
	args := make([]any, len(values))
	for i, value := range values {
		placeholders[i] = "?"
		args[i] = value
	}
	return strings.Join(placeholders, ", "), args
}
