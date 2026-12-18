package ads

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

// AdMetricDaily mirrors a row in ops_ad_metrics_daily.
type AdMetricDaily struct {
	ID           string `json:"id"`
	ConnectionID string `json:"connectionId"`
	CampaignID   string `json:"campaignId"`
	CampaignName string `json:"campaignName"`
	Date         string `json:"date"`
	Impressions  int64  `json:"impressions"`
	Clicks       int64  `json:"clicks"`
	SpendMinor   int64  `json:"spendMinor"`
	RevenueMinor int64  `json:"revenueMinor"`
	Currency     string `json:"currency"`
}

// Repository provides SQL access to ops_ad_metrics_daily.
type Repository struct {
	db *sql.DB
}

// New creates an operations ads repository.
func New(db *sql.DB) *Repository {
	return &Repository{db: db}
}

func requireField(field, value string) error {
	if strings.TrimSpace(value) == "" {
		return apperr.New(apperr.CodeInvalidInput, field+" is required")
	}
	return nil
}

func (r *Repository) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("ads repository: database is nil")
	}
	return nil
}

const metricColumns = `id, connection_id, campaign_id, campaign_name, date,
	impressions, clicks, spend_minor, revenue_minor, currency`

// UpsertMetrics upserts a batch atomically keyed by (connection_id, campaign_id, date).
func (r *Repository) UpsertMetrics(ctx context.Context, metrics []AdMetricDaily) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	for i := range metrics {
		m := &metrics[i]
		if err := requireField("id", m.ID); err != nil {
			return err
		}
		if err := requireField("connectionId", m.ConnectionID); err != nil {
			return err
		}
		if err := requireField("campaignId", m.CampaignID); err != nil {
			return err
		}
		if err := requireField("date", m.Date); err != nil {
			return err
		}
		if m.Impressions < 0 || m.Clicks < 0 || m.SpendMinor < 0 || m.RevenueMinor < 0 {
			return apperr.New(apperr.CodeInvalidInput, "ad metric values must be >= 0")
		}
		if strings.TrimSpace(m.Currency) == "" {
			m.Currency = "USD"
		}
	}
	if len(metrics) == 0 {
		return nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin ads metrics upsert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, m := range metrics {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO ops_ad_metrics_daily (
				id, connection_id, campaign_id, campaign_name, date,
				impressions, clicks, spend_minor, revenue_minor, currency
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(connection_id, campaign_id, date) DO UPDATE SET
				campaign_name = excluded.campaign_name,
				impressions = excluded.impressions,
				clicks = excluded.clicks,
				spend_minor = excluded.spend_minor,
				revenue_minor = excluded.revenue_minor,
				currency = excluded.currency
		`,
			m.ID, m.ConnectionID, m.CampaignID, m.CampaignName, m.Date,
			m.Impressions, m.Clicks, m.SpendMinor, m.RevenueMinor, m.Currency,
		)
		if err != nil {
			return fmt.Errorf("upsert ad metric %q: %w", m.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit ads metrics upsert: %w", err)
	}
	return nil
}

func (r *Repository) ListMetrics(ctx context.Context, connectionID string, limit int) ([]AdMetricDaily, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if err := requireField("connectionId", connectionID); err != nil {
		return nil, err
	}
	if limit < 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "limit must be >= 0")
	}
	if limit == 0 {
		limit = 100
	}
	if limit > 1000 {
		limit = 1000
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+metricColumns+`
		FROM ops_ad_metrics_daily
		WHERE connection_id = ?
		ORDER BY date DESC, campaign_id ASC, id ASC
		LIMIT ?
	`, connectionID, limit)
	if err != nil {
		return nil, fmt.Errorf("list ad metrics %q: %w", connectionID, err)
	}
	defer rows.Close()
	metrics := make([]AdMetricDaily, 0)
	for rows.Next() {
		var m AdMetricDaily
		if err := rows.Scan(
			&m.ID, &m.ConnectionID, &m.CampaignID, &m.CampaignName, &m.Date,
			&m.Impressions, &m.Clicks, &m.SpendMinor, &m.RevenueMinor, &m.Currency,
		); err != nil {
			return nil, fmt.Errorf("scan ad metric: %w", err)
		}
		metrics = append(metrics, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate ad metrics: %w", err)
	}
	return metrics, nil
}

func (r *Repository) DeleteMetrics(ctx context.Context, connectionID string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if err := requireField("connectionId", connectionID); err != nil {
		return err
	}
	if _, err := r.db.ExecContext(ctx, "DELETE FROM ops_ad_metrics_daily WHERE connection_id = ?", connectionID); err != nil {
		return fmt.Errorf("delete ad metrics %q: %w", connectionID, err)
	}
	return nil
}
