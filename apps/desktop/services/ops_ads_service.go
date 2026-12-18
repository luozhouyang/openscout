package services

import (
	"context"
	"database/sql"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/ads"
)

// OpsAdMetric mirrors a daily read-only advertising metric row.
type OpsAdMetric struct {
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

// OpsAdsMetricsInput selects metrics for a connection.
type OpsAdsMetricsInput struct {
	ConnectionID string `json:"connectionId"`
	Limit        int    `json:"limit,omitempty"`
}

// OpsAdsMetricsResult is the read-only metrics list response.
type OpsAdsMetricsResult struct {
	Metrics []OpsAdMetric `json:"metrics"`
}

// OpsAdsService exposes read-only advertising metrics to Wails.
type OpsAdsService struct {
	repo *ads.Repository
	db   *sql.DB
}

// OpsAdsServiceOptions configures OpsAdsService.
type OpsAdsServiceOptions struct {
	DB *sql.DB
}

// NewOpsAdsService creates an ads service with default options.
func NewOpsAdsService(db *sql.DB) *OpsAdsService {
	return NewOpsAdsServiceWithOptions(OpsAdsServiceOptions{DB: db})
}

// NewOpsAdsServiceWithOptions creates an ads service.
func NewOpsAdsServiceWithOptions(opts OpsAdsServiceOptions) *OpsAdsService {
	return &OpsAdsService{repo: ads.New(opts.DB), db: opts.DB}
}

// ListMetrics lists read-only daily ad metrics for a connection.
func (s *OpsAdsService) ListMetrics(input OpsAdsMetricsInput) (OpsAdsMetricsResult, error) {
	if s == nil || s.repo == nil {
		return OpsAdsMetricsResult{}, apperr.New(apperr.CodeInternal, "ops ads service is not configured")
	}
	connectionID := strings.TrimSpace(input.ConnectionID)
	if connectionID == "" {
		return OpsAdsMetricsResult{}, invalidInput("connectionId is required")
	}
	if input.Limit < 0 {
		return OpsAdsMetricsResult{}, invalidInput("limit must be >= 0")
	}
	metrics, err := s.repo.ListMetrics(context.Background(), connectionID, input.Limit)
	if err != nil {
		return OpsAdsMetricsResult{}, opsWrapError(err)
	}
	result := OpsAdsMetricsResult{Metrics: make([]OpsAdMetric, 0, len(metrics))}
	for _, metric := range metrics {
		result.Metrics = append(result.Metrics, OpsAdMetric{
			ID:           metric.ID,
			ConnectionID: metric.ConnectionID,
			CampaignID:   metric.CampaignID,
			CampaignName: metric.CampaignName,
			Date:         metric.Date,
			Impressions:  metric.Impressions,
			Clicks:       metric.Clicks,
			SpendMinor:   metric.SpendMinor,
			RevenueMinor: metric.RevenueMinor,
			Currency:     metric.Currency,
		})
	}
	return result, nil
}
