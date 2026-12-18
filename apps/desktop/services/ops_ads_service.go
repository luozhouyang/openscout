package services

import (
	"context"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsAdMetricsInput describes a live advertising metrics query window.
type OpsAdMetricsInput struct {
	ConnectionID string `json:"connectionId"`
	From         string `json:"from"`
	To           string `json:"to"`
	Level        string `json:"level,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

// OpsAdMetric is one platform-reported advertising metric row.
type OpsAdMetric struct {
	CampaignID   string `json:"campaignId"`
	CampaignName string `json:"campaignName"`
	Date         string `json:"date"`
	Impressions  int64  `json:"impressions"`
	Clicks       int64  `json:"clicks"`
	SpendMinor   int64  `json:"spendMinor"`
	RevenueMinor int64  `json:"revenueMinor"`
	Currency     string `json:"currency"`
}

// OpsAdMetricsResult is the in-memory advertising metrics response.
type OpsAdMetricsResult struct {
	ConnectionID string        `json:"connectionId"`
	Platform     string        `json:"platform"`
	Metrics      []OpsAdMetric `json:"metrics"`
}

// OpsAdsServiceOptions configures the live ads service.
type OpsAdsServiceOptions struct {
	OpsChannelOptions
}

// OpsAdsService reads advertising metrics live from platform APIs.
type OpsAdsService struct {
	rt *opsRuntime
}

// NewOpsAdsServiceWithOptions creates a live ads service.
func NewOpsAdsServiceWithOptions(opts OpsAdsServiceOptions) *OpsAdsService {
	return &OpsAdsService{rt: newOpsRuntime(opts.OpsChannelOptions)}
}

// GetAdMetrics queries live advertising metrics for a connection. Platforms
// without ads support return capability_unavailable unchanged.
func (s *OpsAdsService) GetAdMetrics(input OpsAdMetricsInput) (OpsAdMetricsResult, error) {
	ctx := context.Background()
	return opsRTRead(ctx, s.runtime(), input.ConnectionID, "ads", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsAdMetricsResult, error) {
		if !opsRTConnectionCapability(conn, "adsRead") {
			return OpsAdMetricsResult{}, integration.CapabilityUnavailableError("adsRead")
		}
		result, err := adapter.GetAdMetrics(callCtx, cred, integration.AdMetricsQuery{
			From:  input.From,
			To:    input.To,
			Level: input.Level,
			Limit: input.Limit,
		})
		if err != nil {
			return OpsAdMetricsResult{}, err
		}
		metrics := make([]OpsAdMetric, 0, len(result.Metrics))
		for _, metric := range result.Metrics {
			metrics = append(metrics, OpsAdMetric{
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
		platform := conn.Platform
		if strings.TrimSpace(platform) == "" {
			platform = adapter.Platform()
		}
		return OpsAdMetricsResult{
			ConnectionID: conn.ID,
			Platform:     platform,
			Metrics:      metrics,
		}, nil
	})
}

func (s *OpsAdsService) runtime() *opsRuntime {
	if s == nil {
		return nil
	}
	return s.rt
}
