package services

import (
	"context"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/ads"
)

func TestOpsAdsServiceListMetricsJSONShapeAndErrors(t *testing.T) {
	db := openOpsServiceTestDB(t)
	if err := ads.New(db).UpsertMetrics(context.Background(), []ads.AdMetricDaily{
		{
			ID:           "metric-1",
			ConnectionID: "conn-ads",
			CampaignID:   "camp-1",
			CampaignName: "Spring",
			Date:         "2026-12-17",
			Impressions:  1000,
			Clicks:       25,
			SpendMinor:   1200,
			RevenueMinor: 4800,
			Currency:     "USD",
		},
		{
			ID:           "metric-2",
			ConnectionID: "other-conn",
			CampaignID:   "camp-2",
			CampaignName: "Other",
			Date:         "2026-12-17",
			Impressions:  50,
			Clicks:       1,
			SpendMinor:   10,
			RevenueMinor: 20,
			Currency:     "USD",
		},
	}); err != nil {
		t.Fatal(err)
	}
	svc := NewOpsAdsService(db)
	result, err := svc.ListMetrics(OpsAdsMetricsInput{ConnectionID: "conn-ads", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Metrics) != 1 || result.Metrics[0].ID != "metric-1" {
		t.Fatalf("unexpected metrics: %+v", result)
	}
	assertOpsNoSnakeCaseKeys(t, result)
	metricMap := opsJSONMap(t, result.Metrics[0])
	assertOpsKeysPresent(t, metricMap, "id", "connectionId", "campaignId", "campaignName", "date", "impressions", "clicks", "spendMinor", "revenueMinor", "currency")
	outer := opsJSONMap(t, result)
	assertOpsKeysPresent(t, outer, "metrics")

	empty, err := svc.ListMetrics(OpsAdsMetricsInput{ConnectionID: "no-metrics"})
	if err != nil {
		t.Fatal(err)
	}
	raw := opsJSONMap(t, empty)
	if metrics, ok := raw["metrics"].([]any); !ok || len(metrics) != 0 {
		t.Fatalf("expected empty metrics array, got %v", raw["metrics"])
	}
	_, err = svc.ListMetrics(OpsAdsMetricsInput{ConnectionID: ""})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListMetrics(OpsAdsMetricsInput{ConnectionID: "conn-ads", Limit: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
}
