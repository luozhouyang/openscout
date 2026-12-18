package services

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/logistics"
)

type opsRTTestProvider struct {
	id    string
	quote func(context.Context, logistics.QuoteRequest) ([]logistics.Quote, error)
}

func (p *opsRTTestProvider) ProviderID() string { return p.id }

func (p *opsRTTestProvider) Quote(ctx context.Context, req logistics.QuoteRequest) ([]logistics.Quote, error) {
	if p.quote == nil {
		return nil, errors.New("unexpected Quote call")
	}
	return p.quote(ctx, req)
}

func TestOpsLogisticsQuoteNoProviders(t *testing.T) {
	db := opsRTTestOpenDB(t)
	svc := NewOpsLogisticsServiceWithOptions(OpsLogisticsServiceOptions{OpsChannelOptions: OpsChannelOptions{DB: db}})
	_, err := svc.CreateQuoteRequest(OpsQuoteRequestInput{WeightGrams: 100, OriginJSON: `{"zip":"97201"}`})
	ae := opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
	if ae.Message != "no shipping rate providers configured" || ae.Retryable {
		t.Fatalf("error = %+v", ae)
	}
	_, err = svc.CreateQuoteRequest(OpsQuoteRequestInput{WeightGrams: 0})
	opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.CreateQuoteRequest(OpsQuoteRequestInput{WeightGrams: 100, OriginJSON: "not-json"})
	opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
}

func TestOpsLogisticsQuoteInMemoryMapping(t *testing.T) {
	db := opsRTTestOpenDB(t)

	var gotReq logistics.QuoteRequest
	etaMin := 2
	etaMax := 4
	provider := &opsRTTestProvider{
		id: "carrier-a",
		quote: func(_ context.Context, req logistics.QuoteRequest) ([]logistics.Quote, error) {
			gotReq = req
			return []logistics.Quote{{
				Provider:      "carrier-a",
				ServiceCode:   "PRIORITY",
				CarrierName:   "Carrier A",
				Currency:      "USD",
				TotalMinor:    850,
				BreakdownJSON: `{"base":850}`,
				ETAMinDays:    &etaMin,
				ETAMaxDays:    &etaMax,
				ValidUntil:    "2030-01-01T00:00:00Z",
				RawJSON:       `{"rate":"ok"}`,
			}}, nil
		},
	}
	failing := &opsRTTestProvider{
		id: "carrier-b",
		quote: func(context.Context, logistics.QuoteRequest) ([]logistics.Quote, error) {
			return nil, errors.New("provider down")
		},
	}
	svc := NewOpsLogisticsServiceWithOptions(OpsLogisticsServiceOptions{
		OpsChannelOptions: OpsChannelOptions{DB: db},
		Providers:         []logistics.RateProvider{provider, failing},
	})
	input := OpsQuoteRequestInput{
		ConnectionID:    "conn-l",
		ExternalOrderID: "ext-o-9",
		WeightGrams:     250,
		OriginJSON:      `{"country":"US"}`,
		DestinationJSON: `{"country":"CA"}`,
		DimensionsJSON:  `{"l":10,"w":5,"h":2}`,
	}
	result, err := svc.CreateQuoteRequest(input)
	if err != nil {
		t.Fatalf("CreateQuoteRequest: %v", err)
	}
	if result.Request.ID == "" || result.Request.RequestedAt == "" || result.Request.WeightGrams != 250 || result.Request.OriginJSON != input.OriginJSON || result.Request.DestinationJSON != input.DestinationJSON || result.Request.DimensionsJSON != input.DimensionsJSON {
		t.Fatalf("request = %+v", result.Request)
	}
	if gotReq.ID != result.Request.ID || gotReq.OrderID != "ext-o-9" || gotReq.WeightGrams != 250 || gotReq.OriginJSON != input.OriginJSON || gotReq.DestinationJSON != input.DestinationJSON || gotReq.DimensionsJSON != input.DimensionsJSON || gotReq.RequirementsJSON != "" {
		t.Fatalf("provider request = %+v", gotReq)
	}
	if len(result.Quotes) != 2 {
		t.Fatalf("quotes len = %d, want 2: %+v", len(result.Quotes), result.Quotes)
	}
	available := result.Quotes[0]
	if available.Status != logistics.QuoteStatusAvailable || available.RequestID != result.Request.ID || available.Provider != "carrier-a" || available.TotalMinor != 850 || available.ServiceCode != "PRIORITY" || available.CarrierName != "Carrier A" || available.BreakdownJSON != `{"base":850}` || available.ETAMinDays == nil || *available.ETAMinDays != 2 || available.ETAMaxDays == nil || *available.ETAMaxDays != 4 {
		t.Fatalf("available quote = %+v", available)
	}
	failed := result.Quotes[1]
	if failed.Status != logistics.QuoteStatusFailed || failed.Provider != "carrier-b" || !strings.Contains(failed.Warning, "provider down") {
		t.Fatalf("failed quote = %+v", failed)
	}
	jsonText := opsRTTestMarshal(t, result)
	for _, want := range []string{"\"request\":{", "\"requestedAt\":", "\"weightGrams\":250", "\"originJson\":", "\"serviceCode\":\"PRIORITY\"", "\"totalMinor\":850", "\"breakdownJson\":", "\"etaMinDays\":2", "\"validUntil\":", "\"rawJson\":", "\"status\":\"failed\"", "\"warning\":"} {
		if !strings.Contains(jsonText, want) {
			t.Fatalf("result JSON missing %s: %s", want, jsonText)
		}
	}
	if strings.Contains(jsonText, "request_id") || strings.Contains(jsonText, "total_minor") {
		t.Fatalf("result JSON should be camelCase: %s", jsonText)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}

func TestOpsLogisticsPushFulfillment(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-l2", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{FulfillmentWrite: true},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsLogisticsServiceWithOptions(OpsLogisticsServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	var gotOrderID string
	var gotInput integration.FulfillmentInput
	adapter.pushFulfillment = func(_ context.Context, _ integration.ConnectionCredential, orderID string, input integration.FulfillmentInput) error {
		gotOrderID = orderID
		gotInput = input
		return nil
	}
	result, err := svc.PushFulfillment(OpsPushFulfillmentInput{
		ConnectionID:    "conn-l2",
		ExternalOrderID: "ext-1",
		Carrier:         "USPS",
		TrackingNumber:  "TRACK-1",
	})
	if err != nil {
		t.Fatalf("PushFulfillment: %v", err)
	}
	if gotOrderID != "ext-1" || gotInput.Carrier != "USPS" || gotInput.TrackingNumber != "TRACK-1" || gotInput.IdempotencyKey != "conn-l2:ext-1" {
		t.Fatalf("push call = order %q input %+v", gotOrderID, gotInput)
	}
	if !result.Synced || result.ConnectionID != "conn-l2" || result.ExternalOrderID != "ext-1" || result.Platform != "etsy" || result.Carrier != "USPS" || result.TrackingNumber != "TRACK-1" {
		t.Fatalf("result = %+v", result)
	}
	resultJSON := opsRTTestMarshal(t, result)
	for _, want := range []string{"\"connectionId\":\"conn-l2\"", "\"externalOrderId\":\"ext-1\"", "\"trackingNumber\":\"TRACK-1\"", "\"synced\":true"} {
		if !strings.Contains(resultJSON, want) {
			t.Fatalf("result JSON missing %s: %s", want, resultJSON)
		}
	}

	if _, err := svc.PushFulfillment(OpsPushFulfillmentInput{
		ConnectionID:    "conn-l2",
		ExternalOrderID: "ext-1",
		Carrier:         "UPS",
		TrackingNumber:  "TRACK-2",
		IdempotencyKey:  "custom-key",
	}); err != nil {
		t.Fatalf("PushFulfillment explicit key: %v", err)
	}
	if gotInput.IdempotencyKey != "custom-key" || gotInput.Carrier != "UPS" {
		t.Fatalf("explicit key input = %+v", gotInput)
	}

	adapter.pushFulfillment = func(context.Context, integration.ConnectionCredential, string, integration.FulfillmentInput) error {
		return errors.New("platform rejected shipment")
	}
	_, err = svc.PushFulfillment(OpsPushFulfillmentInput{
		ConnectionID:    "conn-l2",
		ExternalOrderID: "ext-1",
		Carrier:         "USPS",
		TrackingNumber:  "TRACK-1",
	})
	ae := opsRTTestErrorCode(t, err, apperr.CodeInternal)
	if !strings.Contains(ae.Message, "platform rejected shipment") {
		t.Fatalf("error message = %q", ae.Message)
	}

	adapter.caps = integration.Capabilities{FulfillmentWrite: false}
	opsRTTestSetConnectionCapabilities(t, db, "conn-l2", map[string]bool{"fulfillmentWrite": false})
	_, err = svc.PushFulfillment(OpsPushFulfillmentInput{
		ConnectionID:    "conn-l2",
		ExternalOrderID: "ext-1",
		Carrier:         "USPS",
		TrackingNumber:  "TRACK-1",
	})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)

	adapter.caps = integration.Capabilities{FulfillmentWrite: true}
	opsRTTestSetConnectionCapabilities(t, db, "conn-l2", map[string]bool{"fulfillmentWrite": true})
	for _, bad := range []OpsPushFulfillmentInput{
		{ConnectionID: "", ExternalOrderID: "ext-1", Carrier: "USPS", TrackingNumber: "T"},
		{ConnectionID: "conn-l2", ExternalOrderID: "", Carrier: "USPS", TrackingNumber: "T"},
		{ConnectionID: "conn-l2", ExternalOrderID: "ext-1", Carrier: "", TrackingNumber: "T"},
		{ConnectionID: "conn-l2", ExternalOrderID: "ext-1", Carrier: "USPS", TrackingNumber: ""},
	} {
		_, err := svc.PushFulfillment(bad)
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}
