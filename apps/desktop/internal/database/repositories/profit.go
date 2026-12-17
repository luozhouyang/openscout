package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// ProfitScenario mirrors a row in the profit_scenarios table. InputJSON and
// ResultJSON hold the decimal-safe JSON snapshots persisted by the service.
type ProfitScenario struct {
	ID         string
	Name       string
	ProductID  *string
	InputJSON  string
	ResultJSON string
	CreatedAt  string
}

// ProfitScenarios provides SQL access to saved profit scenarios.
type ProfitScenarios struct {
	db *sql.DB
}

func NewProfitScenarios(db *sql.DB) *ProfitScenarios {
	return &ProfitScenarios{db: db}
}

const profitScenarioColumns = `id, name, product_id, input_json, result_json, created_at`

func (r *ProfitScenarios) Save(ctx context.Context, scenario ProfitScenario) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("profit scenarios repository: database is nil")
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO profit_scenarios (id, name, product_id, input_json, result_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			product_id = excluded.product_id,
			name = excluded.name,
			input_json = excluded.input_json,
			result_json = excluded.result_json`,
		scenario.ID, scenario.Name, nullStringValue(scenario.ProductID),
		scenario.InputJSON, scenario.ResultJSON, scenario.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("save profit scenario %q: %w", scenario.ID, err)
	}
	return nil
}

func (r *ProfitScenarios) Get(ctx context.Context, id string) (*ProfitScenario, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("profit scenarios repository: database is nil")
	}
	var (
		scenario  ProfitScenario
		productID sql.NullString
	)
	err := r.db.QueryRowContext(ctx,
		`SELECT `+profitScenarioColumns+` FROM profit_scenarios WHERE id = ?`, id,
	).Scan(&scenario.ID, &scenario.Name, &productID, &scenario.InputJSON, &scenario.ResultJSON, &scenario.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get profit scenario %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get profit scenario %q: %w", id, err)
	}
	scenario.ProductID = nullStringPtr(productID)
	return &scenario, nil
}

// List returns saved scenarios newest first, using id as a stable tie-breaker.
func (r *ProfitScenarios) List(ctx context.Context, limit, offset int, productID *string) ([]ProfitScenario, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("profit scenarios repository: database is nil")
	}
	query := `SELECT ` + profitScenarioColumns + ` FROM profit_scenarios`
	args := make([]any, 0, 3)
	if productID != nil && strings.TrimSpace(*productID) != "" {
		query += ` WHERE product_id = ?`
		args = append(args, *productID)
	}
	query += ` ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`
	args = append(args, limit, offset)

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list profit scenarios: %w", err)
	}
	defer rows.Close()

	scenarios := make([]ProfitScenario, 0)
	for rows.Next() {
		var (
			scenario  ProfitScenario
			productID sql.NullString
		)
		if err := rows.Scan(
			&scenario.ID, &scenario.Name, &productID,
			&scenario.InputJSON, &scenario.ResultJSON, &scenario.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan profit scenario: %w", err)
		}
		scenario.ProductID = nullStringPtr(productID)
		scenarios = append(scenarios, scenario)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list profit scenarios: %w", err)
	}
	return scenarios, nil
}

func (r *ProfitScenarios) Delete(ctx context.Context, id string) (bool, error) {
	if r == nil || r.db == nil {
		return false, fmt.Errorf("profit scenarios repository: database is nil")
	}
	result, err := r.db.ExecContext(ctx, `DELETE FROM profit_scenarios WHERE id = ?`, id)
	if err != nil {
		return false, fmt.Errorf("delete profit scenario %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete profit scenario %q: %w", id, err)
	}
	return affected > 0, nil
}
