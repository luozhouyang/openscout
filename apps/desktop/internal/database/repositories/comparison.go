package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Comparison provides the read queries needed by deterministic product
// comparison. It only reads persisted facts owned by existing tables.
type Comparison struct {
	db *sql.DB
}

func NewComparison(db *sql.DB) *Comparison {
	return &Comparison{db: db}
}

func (r *Comparison) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("comparison repository: database is nil")
	}
	return nil
}

// ProductDimensionAssessments returns the product-scoped opportunity dimension
// assessments for one opportunity, ordered by dimension.
func (r *Comparison) ProductDimensionAssessments(ctx context.Context, opportunityID, productID string) ([]OpportunityDimensionAssessmentRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT opportunity_id, product_id, dimension, score, confidence,
		       evidence_ids_json, method, assessed_at, updated_at
		  FROM opportunity_dimension_assessments
		 WHERE opportunity_id = ? AND product_id = ?
		 ORDER BY dimension ASC`, opportunityID, productID)
	if err != nil {
		return nil, fmt.Errorf("list product dimension assessments: %w", err)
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
			return nil, fmt.Errorf("scan product dimension assessment: %w", err)
		}
		if confidence.Valid {
			value := confidence.Float64
			row.Confidence = &value
		}
		row.EvidenceIDs = decodeStringArray(evidenceJSON.String)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list product dimension assessments: %w", err)
	}
	return out, nil
}

// LatestProfitScenario returns the newest saved profit scenario for a product,
// or nil when the product has no saved scenario.
func (r *Comparison) LatestProfitScenario(ctx context.Context, productID string) (*ProfitScenario, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	var (
		scenario       ProfitScenario
		productIDValue sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT `+profitScenarioColumns+`
		  FROM profit_scenarios
		 WHERE product_id = ?
		 ORDER BY created_at DESC, id DESC
		 LIMIT 1`, productID,
	).Scan(
		&scenario.ID, &scenario.Name, &productIDValue,
		&scenario.InputJSON, &scenario.ResultJSON, &scenario.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("latest profit scenario for product %q: %w", productID, err)
	}
	scenario.ProductID = nullStringPtr(productIDValue)
	return &scenario, nil
}
