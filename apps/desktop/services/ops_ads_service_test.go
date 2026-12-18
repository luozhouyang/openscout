package services

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
)

func TestOpsAdsGetAdMetricsLive(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-a", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{AdsRead: true},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsAdsServiceWithOptions(OpsAdsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	var gotQuery integration.AdMetricsQuery
	adapter.getAdMetrics = func(_ context.Context, _ integration.ConnectionCredential, q integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
		gotQuery = q
		return integration.AdMetricsResult{
			Metrics: []integration.AdMetric{{
				CampaignID:   "camp-1",
				CampaignName: "Holiday",
				Date:         "2026-12-17",
				Impressions:  1000,
				Clicks:       50,
				SpendMinor:   2500,
				RevenueMinor: 9000,
				Currency:     "USD",
			}},
		}, nil
	}
	result, err := svc.GetAdMetrics(OpsAdMetricsInput{
		ConnectionID: "conn-a",
		From:         "2026-12-01",
		To:           "2026-12-17",
		Level:        "campaign",
		Limit:        50,
	})
	if err != nil {
		t.Fatalf("GetAdMetrics: %v", err)
	}
	if gotQuery.From != "2026-12-01" || gotQuery.To != "2026-12-17" || gotQuery.Level != "campaign" || gotQuery.Limit != 50 {
		t.Fatalf("query = %+v", gotQuery)
	}
	if result.ConnectionID != "conn-a" || result.Platform != "etsy" || len(result.Metrics) != 1 {
		t.Fatalf("result = %+v", result)
	}
	metric := result.Metrics[0]
	if metric.CampaignID != "camp-1" || metric.CampaignName != "Holiday" || metric.Impressions != 1000 || metric.Clicks != 50 || metric.SpendMinor != 2500 || metric.RevenueMinor != 9000 || metric.Currency != "USD" {
		t.Fatalf("metric = %+v", metric)
	}
	jsonText := opsRTTestMarshal(t, result)
	for _, want := range []string{"\"connectionId\":\"conn-a\"", "\"platform\":\"etsy\"", "\"campaignId\":\"camp-1\"", "\"campaignName\":\"Holiday\"", "\"spendMinor\":2500", "\"revenueMinor\":9000"} {
		if !strings.Contains(jsonText, want) {
			t.Fatalf("result JSON missing %s: %s", want, jsonText)
		}
	}
	if strings.Contains(jsonText, "campaign_id") || strings.Contains(jsonText, "spend_minor") {
		t.Fatalf("result JSON should be camelCase: %s", jsonText)
	}

	adapter.getAdMetrics = func(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
		return integration.AdMetricsResult{}, nil
	}
	empty, err := svc.GetAdMetrics(OpsAdMetricsInput{ConnectionID: "conn-a"})
	if err != nil {
		t.Fatalf("GetAdMetrics empty: %v", err)
	}
	if empty.Metrics == nil || len(empty.Metrics) != 0 {
		t.Fatalf("empty metrics = %#v, want non-nil empty", empty.Metrics)
	}
	emptyJSON := opsRTTestMarshal(t, empty)
	if !strings.Contains(emptyJSON, "\"metrics\":[]") {
		t.Fatalf("empty JSON = %s", emptyJSON)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}

func TestOpsAdsCapabilityUnavailable(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-a2", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{AdsRead: false},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsAdsServiceWithOptions(OpsAdsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})
	opsRTTestSetConnectionCapabilities(t, db, "conn-a2", map[string]bool{"adsRead": false})
	_, err := svc.GetAdMetrics(OpsAdMetricsInput{ConnectionID: "conn-a2", From: "2026-12-01", To: "2026-12-17"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)

	adapter.caps = integration.Capabilities{AdsRead: true}
	opsRTTestSetConnectionCapabilities(t, db, "conn-a2", map[string]bool{"adsRead": true})
	adapter.getAdMetrics = func(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
		return integration.AdMetricsResult{}, integration.CapabilityUnavailableError("adsRead")
	}
	_, err = svc.GetAdMetrics(OpsAdMetricsInput{ConnectionID: "conn-a2"})
	ae := opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
	if ae.Message != "capability unavailable: adsRead" {
		t.Fatalf("message = %q", ae.Message)
	}

	adapter.getAdMetrics = func(context.Context, integration.ConnectionCredential, integration.AdMetricsQuery) (integration.AdMetricsResult, error) {
		return integration.AdMetricsResult{}, errors.New("ads upstream exploded")
	}
	_, err = svc.GetAdMetrics(OpsAdMetricsInput{ConnectionID: "conn-a2"})
	ae = opsRTTestErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(ae.Message, "ads upstream exploded") {
		t.Fatalf("message = %q", ae.Message)
	}
}
