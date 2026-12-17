package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// StoredOpportunity is a fully decoded opportunities row.
type StoredOpportunity struct {
	ID            string
	NicheID       *string
	Name          string
	Description   *string
	TargetMarkets []string
	Platforms     []string
	Status        string
	Score         *float64
	Confidence    *float64
	CreatedAt     string
}

// OpportunityListFilter narrows opportunity listing.
type OpportunityListFilter struct {
	NicheID  string
	Status   string
	MinScore *float64
	Limit    int
	Offset   int
}

// OpportunityScoreRow mirrors one opportunity_scores snapshot row.
type OpportunityScoreRow struct {
	ID            string
	OpportunityID string
	Dimension     string
	Score         float64
	Weight        float64
	Confidence    *float64
	Explanation   *string
	EvidenceIDs   []string
	CreatedAt     string
}

// OpportunityEvidenceRow mirrors an opportunity_evidence row.
type OpportunityEvidenceRow struct {
	OpportunityID string
	EvidenceID    string
	Dimension     string
	Weight        float64
}

// OpportunityDimensionAssessmentRow mirrors an opportunity_dimension_assessments row.
type OpportunityDimensionAssessmentRow struct {
	OpportunityID string
	ProductID     string
	Dimension     string
	Score         float64
	Confidence    *float64
	EvidenceIDs   []string
	Method        string
	AssessedAt    string
	UpdatedAt     string
}

// OpportunityScoreDraftRow is one current score snapshot row to persist.
type OpportunityScoreDraftRow struct {
	ID          string
	Dimension   string
	Score       float64
	Weight      float64
	Confidence  *float64
	Explanation *string
	EvidenceIDs []string
}

// Opportunities provides SQL access to opportunities and their score/evidence tables.
type Opportunities struct {
	db *sql.DB
}

// NewOpportunities creates an Opportunities repository backed by db.
func NewOpportunities(db *sql.DB) *Opportunities {
	return &Opportunities{db: db}
}

func (r *Opportunities) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("opportunities repository: database is nil")
	}
	return nil
}

const opportunityColumns = `id, niche_id, name, description, target_markets_json,
	platforms_json, status, score, confidence, created_at`

func scanStoredOpportunity(scanner interface{ Scan(...any) error }) (StoredOpportunity, error) {
	var (
		record                           StoredOpportunity
		nicheID, description             sql.NullString
		targetMarketsJSON, platformsJSON sql.NullString
		score, confidence                sql.NullFloat64
	)
	if err := scanner.Scan(
		&record.ID, &nicheID, &record.Name, &description,
		&targetMarketsJSON, &platformsJSON, &record.Status, &score, &confidence,
		&record.CreatedAt,
	); err != nil {
		return StoredOpportunity{}, err
	}
	record.NicheID = nullStringPtr(nicheID)
	record.Description = nullStringPtr(description)
	record.TargetMarkets = decodeStringArray(targetMarketsJSON.String)
	record.Platforms = decodeStringArray(platformsJSON.String)
	record.Score = keywordNullFloat(score)
	record.Confidence = keywordNullFloat(confidence)
	return record, nil
}

func decodeStringArray(raw string) []string {
	out := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return make([]string, 0)
	}
	return out
}

// List returns filtered opportunities ordered by score desc (nulls last),
// created_at desc, id asc.
func (r *Opportunities) List(ctx context.Context, filter OpportunityListFilter) ([]StoredOpportunity, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	conditions := make([]string, 0, 3)
	args := make([]any, 0, 5)
	if strings.TrimSpace(filter.NicheID) != "" {
		conditions = append(conditions, `niche_id = ?`)
		args = append(args, filter.NicheID)
	}
	if strings.TrimSpace(filter.Status) != "" {
		conditions = append(conditions, `status = ?`)
		args = append(args, filter.Status)
	}
	if filter.MinScore != nil {
		conditions = append(conditions, `score >= ?`)
		args = append(args, *filter.MinScore)
	}
	query := `SELECT ` + opportunityColumns + ` FROM opportunities`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, ` AND `)
	}
	query += ` ORDER BY score DESC, created_at DESC, id ASC`
	if filter.Limit > 0 || filter.Offset > 0 {
		limit := filter.Limit
		if limit <= 0 {
			limit = -1
		}
		offset := filter.Offset
		if offset < 0 {
			offset = 0
		}
		query += ` LIMIT ? OFFSET ?`
		args = append(args, limit, offset)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list opportunities: %w", err)
	}
	defer rows.Close()
	out := make([]StoredOpportunity, 0)
	for rows.Next() {
		record, err := scanStoredOpportunity(rows)
		if err != nil {
			return nil, fmt.Errorf("scan opportunity: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list opportunities: %w", err)
	}
	return out, nil
}

// Get returns one opportunity by id.
func (r *Opportunities) Get(ctx context.Context, id string) (*StoredOpportunity, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	record, err := scanStoredOpportunity(r.db.QueryRowContext(ctx,
		`SELECT `+opportunityColumns+` FROM opportunities WHERE id = ?`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get opportunity %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get opportunity %q: %w", id, err)
	}
	return &record, nil
}

// Count returns the number of persisted opportunities.
func (r *Opportunities) Count(ctx context.Context) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	var n int
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM opportunities`).Scan(&n); err != nil {
		return 0, fmt.Errorf("count opportunities: %w", err)
	}
	return n, nil
}

const opportunityScoreColumns = `id, opportunity_id, dimension, score, weight,
	confidence, explanation, evidence_ids_json, created_at`

func scanOpportunityScore(scanner interface{ Scan(...any) error }) (OpportunityScoreRow, error) {
	var (
		row          OpportunityScoreRow
		explanation  sql.NullString
		confidenceF  sql.NullFloat64
		evidenceJSON sql.NullString
	)
	if err := scanner.Scan(
		&row.ID, &row.OpportunityID, &row.Dimension, &row.Score, &row.Weight,
		&confidenceF, &explanation, &evidenceJSON, &row.CreatedAt,
	); err != nil {
		return OpportunityScoreRow{}, err
	}
	row.Confidence = keywordNullFloat(confidenceF)
	row.Explanation = nullStringPtr(explanation)
	row.EvidenceIDs = decodeStringArray(evidenceJSON.String)
	return row, nil
}

// ListLatestScores returns the newest score snapshot per dimension.
func (r *Opportunities) ListLatestScores(ctx context.Context, opportunityID string) ([]OpportunityScoreRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, opportunity_id, dimension, score, weight, confidence,
		       explanation, evidence_ids_json, created_at
		  FROM (
		    SELECT *,
		           ROW_NUMBER() OVER (
		             PARTITION BY dimension
		             ORDER BY created_at DESC, rowid DESC
		           ) AS rn
		      FROM opportunity_scores
		     WHERE opportunity_id = ?
		  )
		 WHERE rn = 1
		 ORDER BY dimension`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list latest opportunity scores: %w", err)
	}
	defer rows.Close()
	out := make([]OpportunityScoreRow, 0)
	for rows.Next() {
		row, err := scanOpportunityScore(rows)
		if err != nil {
			return nil, fmt.Errorf("scan opportunity score: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list latest opportunity scores: %w", err)
	}
	return out, nil
}

// ListAllScores returns all score history rows, oldest first.
func (r *Opportunities) ListAllScores(ctx context.Context, opportunityID string) ([]OpportunityScoreRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+opportunityScoreColumns+`
		  FROM opportunity_scores
		 WHERE opportunity_id = ?
		 ORDER BY created_at ASC, rowid ASC`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list opportunity scores: %w", err)
	}
	defer rows.Close()
	out := make([]OpportunityScoreRow, 0)
	for rows.Next() {
		row, err := scanOpportunityScore(rows)
		if err != nil {
			return nil, fmt.Errorf("scan opportunity score: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list opportunity scores: %w", err)
	}
	return out, nil
}

// ListEvidence returns evidence links for an opportunity sorted by dimension
// then evidence id.
func (r *Opportunities) ListEvidence(ctx context.Context, opportunityID string) ([]OpportunityEvidenceRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT opportunity_id, evidence_id, dimension, weight
		  FROM opportunity_evidence
		 WHERE opportunity_id = ?
		 ORDER BY dimension ASC, evidence_id ASC`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list opportunity evidence: %w", err)
	}
	defer rows.Close()
	out := make([]OpportunityEvidenceRow, 0)
	for rows.Next() {
		var row OpportunityEvidenceRow
		if err := rows.Scan(&row.OpportunityID, &row.EvidenceID, &row.Dimension, &row.Weight); err != nil {
			return nil, fmt.Errorf("scan opportunity evidence: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list opportunity evidence: %w", err)
	}
	return out, nil
}

// ListLinkedProductIDs returns products linked to an opportunity.
func (r *Opportunities) ListLinkedProductIDs(ctx context.Context, opportunityID string) ([]string, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT product_id FROM product_opportunities
		 WHERE opportunity_id = ?
		 ORDER BY product_id ASC`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list linked product ids: %w", err)
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan linked product id: %w", err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list linked product ids: %w", err)
	}
	return out, nil
}

// ListDimensionAssessments returns all per-product dimension assessments for
// an opportunity sorted by dimension then product id.
func (r *Opportunities) ListDimensionAssessments(ctx context.Context, opportunityID string) ([]OpportunityDimensionAssessmentRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT opportunity_id, product_id, dimension, score, confidence,
		       evidence_ids_json, method, assessed_at, updated_at
		  FROM opportunity_dimension_assessments
		 WHERE opportunity_id = ?
		 ORDER BY dimension ASC, product_id ASC`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list opportunity dimension assessments: %w", err)
	}
	defer rows.Close()
	out := make([]OpportunityDimensionAssessmentRow, 0)
	for rows.Next() {
		var (
			row          OpportunityDimensionAssessmentRow
			confidence   sql.NullFloat64
			evidenceJSON sql.NullString
		)
		if err := rows.Scan(
			&row.OpportunityID, &row.ProductID, &row.Dimension, &row.Score,
			&confidence, &evidenceJSON, &row.Method, &row.AssessedAt, &row.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan opportunity dimension assessment: %w", err)
		}
		row.Confidence = keywordNullFloat(confidence)
		row.EvidenceIDs = decodeStringArray(evidenceJSON.String)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list opportunity dimension assessments: %w", err)
	}
	return out, nil
}

func normalizedEvidenceKey(ids []string) string {
	seen := map[string]struct{}{}
	unique := make([]string, 0, len(ids))
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		unique = append(unique, trimmed)
	}
	sort.Strings(unique)
	return strings.Join(unique, "\x00")
}

func sameScorePointer(a sql.NullFloat64, b *float64) bool {
	if !a.Valid {
		return b == nil
	}
	if b == nil {
		return false
	}
	return a.Float64 == *b
}

// ReplaceScoreSnapshot replaces the current score snapshot for an opportunity
// and syncs opportunities.score inside a single transaction. Identical
// snapshots are a no-op and preserve existing row ids.
func (r *Opportunities) ReplaceScoreSnapshot(ctx context.Context, opportunityID string, score *float64, drafts []OpportunityScoreDraftRow, now string) (bool, error) {
	if err := r.requireDB(); err != nil {
		return false, err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("replace opportunity score: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	existingRows, err := listOpportunityScoresTx(ctx, tx, opportunityID)
	if err != nil {
		return false, err
	}
	latestByDimension := map[string]OpportunityScoreRow{}
	for _, row := range existingRows {
		current, ok := latestByDimension[row.Dimension]
		if !ok || row.CreatedAt > current.CreatedAt || (row.CreatedAt == current.CreatedAt && row.ID >= current.ID) {
			latestByDimension[row.Dimension] = row
		}
	}
	draftByDimension := map[string]OpportunityScoreDraftRow{}
	for _, draft := range drafts {
		draftByDimension[draft.Dimension] = draft
	}

	var existingScore sql.NullFloat64
	if err := tx.QueryRowContext(ctx, `SELECT score FROM opportunities WHERE id = ?`, opportunityID).Scan(&existingScore); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, fmt.Errorf("replace opportunity score %q: %w", opportunityID, sql.ErrNoRows)
		}
		return false, fmt.Errorf("read opportunity score %q: %w", opportunityID, err)
	}

	sameDimensions := len(existingRows) == len(latestByDimension) && len(existingRows) == len(draftByDimension)
	same := sameDimensions && sameScorePointer(existingScore, score)
	if same {
		for dimension, draft := range draftByDimension {
			current, ok := latestByDimension[dimension]
			if !ok || current.Score != draft.Score {
				same = false
				break
			}
			if normalizedEvidenceKey(current.EvidenceIDs) != normalizedEvidenceKey(draft.EvidenceIDs) {
				same = false
				break
			}
		}
	}
	if same {
		if err := tx.Commit(); err != nil {
			return false, fmt.Errorf("replace opportunity score: commit: %w", err)
		}
		return false, nil
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM opportunity_scores WHERE opportunity_id = ?`, opportunityID); err != nil {
		return false, fmt.Errorf("clear opportunity score snapshot: %w", err)
	}
	for _, draft := range drafts {
		evidenceJSON, err := json.Marshal(draft.EvidenceIDs)
		if err != nil {
			evidenceJSON = []byte("[]")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO opportunity_scores (
				id, opportunity_id, dimension, score, weight, confidence,
				explanation, evidence_ids_json, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			draft.ID, opportunityID, draft.Dimension, draft.Score, draft.Weight,
			kwFloatArg(draft.Confidence), kwStringArg(draft.Explanation), string(evidenceJSON), now,
		); err != nil {
			return false, fmt.Errorf("insert opportunity score snapshot: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE opportunities SET score = ? WHERE id = ?`, kwFloatArg(score), opportunityID); err != nil {
		return false, fmt.Errorf("update opportunity score: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("replace opportunity score: commit: %w", err)
	}
	return true, nil
}

func listOpportunityScoresTx(ctx context.Context, tx *sql.Tx, opportunityID string) ([]OpportunityScoreRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT `+opportunityScoreColumns+`
		  FROM opportunity_scores
		 WHERE opportunity_id = ?
		 ORDER BY created_at ASC, rowid ASC`, opportunityID)
	if err != nil {
		return nil, fmt.Errorf("list existing opportunity scores: %w", err)
	}
	defer rows.Close()
	out := make([]OpportunityScoreRow, 0)
	for rows.Next() {
		row, err := scanOpportunityScore(rows)
		if err != nil {
			return nil, fmt.Errorf("scan existing opportunity score: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list existing opportunity scores: %w", err)
	}
	return out, nil
}
