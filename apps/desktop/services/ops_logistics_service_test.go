package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/logistics"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

type fakeOpsRateProvider struct {
	id     string
	quotes []logistics.Quote
	err    error
}

func (p fakeOpsRateProvider) ProviderID() string { return p.id }

func (p fakeOpsRateProvider) Quote(_ context.Context, _ logistics.QuoteRequest) ([]logistics.Quote, error) {
	if p.err != nil {
		return nil, p.err
	}
	return p.quotes, nil
}

func newOpsLogisticsTestService(db *sql.DB, providers []logistics.RateProvider, adapter integration.ChannelAdapter, tokens *fakeOpsTokenStore) *OpsLogisticsService {
	return NewOpsLogisticsServiceWithOptions(OpsLogisticsServiceOptions{
		DB:        db,
		Providers: providers,
		OpsChannelOptions: OpsChannelOptions{
			TokenStore: tokens,
			Registry:   integration.NewRegistry(adapter),
			EtsyAPIKey: "test-api-key",
			Now:        fixedOpsNow,
		},
	})
}

func TestOpsLogisticsServiceCreateQuoteRequestAndListQuotesJSONShape(t *testing.T) {
	db := openOpsServiceTestDB(t)
	orderRecord := seedOpsOrderTest(t, db, "conn-log", "ext-log", "paid")
	providers := []logistics.RateProvider{
		fakeOpsRateProvider{
			id: "fastship",
			quotes: []logistics.Quote{
				{
					Provider:      "fastship",
					ServiceCode:   "priority",
					CarrierName:   "USPS",
					Currency:      "USD",
					TotalMinor:    1500,
					BreakdownJSON: `{"base":1200,"fuel":300}`,
					ValidUntil:    "2099-01-01T00:00:00Z",
				},
			},
		},
		fakeOpsRateProvider{id: "broken", err: errors.New("provider timeout")},
	}
	svc := newOpsLogisticsTestService(db, providers, nil, newFakeOpsTokenStore())
	created, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{
		OrderID:         orderRecord.ID,
		OriginJSON:      `{"country":"US"}`,
		DestinationJSON: `{"country":"US"}`,
		WeightGrams:     500,
		DimensionsJSON:  `{"length":10}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Request == nil || created.Request.ID == "" || created.Request.OrderID != orderRecord.ID {
		t.Fatalf("unexpected request: %+v", created.Request)
	}
	if len(created.Quotes) != 2 {
		t.Fatalf("expected 2 quotes, got %+v", created.Quotes)
	}
	if created.Quotes[0].Status != logistics.QuoteStatusAvailable || created.Quotes[0].TotalMinor != 1500 || created.Quotes[0].CarrierName != "USPS" {
		t.Fatalf("unexpected first quote: %+v", created.Quotes[0])
	}
	if created.Quotes[1].Status != logistics.QuoteStatusFailed || created.Quotes[1].Warning == "" {
		t.Fatalf("unexpected failed quote: %+v", created.Quotes[1])
	}
	resultMap := opsJSONMap(t, created)
	assertOpsKeysPresent(t, resultMap, "request", "quotes")
	assertOpsNoSnakeCaseKeys(t, created)
	quoteMap := opsJSONMap(t, created.Quotes[0])
	assertOpsKeysPresent(t, quoteMap, "id", "requestId", "provider", "serviceCode", "carrierName", "currency", "totalMinor", "breakdownJson", "etaMinDays", "etaMaxDays", "validUntil", "rawJson", "status", "createdAt")
	requestMap := opsJSONMap(t, created.Request)
	assertOpsKeysPresent(t, requestMap, "id", "orderId", "originJson", "destinationJson", "weightGrams", "dimensionsJson", "requirementsJson", "status", "requestedAt")

	byOrder, err := svc.ListQuotes(OpsIDInput{ID: orderRecord.ID})
	if err != nil {
		t.Fatal(err)
	}
	if byOrder.Request == nil || byOrder.Request.ID != created.Request.ID || len(byOrder.Quotes) != 2 {
		t.Fatalf("unexpected list by order: %+v", byOrder)
	}
	byRequest, err := svc.ListQuotes(OpsIDInput{ID: created.Request.ID})
	if err != nil {
		t.Fatal(err)
	}
	if byRequest.Request == nil || len(byRequest.Quotes) != 2 {
		t.Fatalf("unexpected list by request: %+v", byRequest)
	}
	assertOpsNoSnakeCaseKeys(t, byOrder)
}

func TestOpsLogisticsServiceQuoteErrorsAndEmptyState(t *testing.T) {
	db := openOpsServiceTestDB(t)
	svc := newOpsLogisticsTestService(db, nil, nil, newFakeOpsTokenStore())
	orderRecord := seedOpsOrderTest(t, db, "conn-log-empty", "ext-log-empty", "paid")
	_, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: "", WeightGrams: 10})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: orderRecord.ID, WeightGrams: 0})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: "missing", WeightGrams: 10})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)

	empty, err := svc.ListQuotes(OpsIDInput{ID: orderRecord.ID})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Request != nil || len(empty.Quotes) != 0 {
		t.Fatalf("expected empty quote state, got %+v", empty)
	}
	raw := opsJSONMap(t, empty)
	if quotes, ok := raw["quotes"].([]any); !ok || len(quotes) != 0 {
		t.Fatalf("expected empty quotes array, got %v", raw["quotes"])
	}
	_, err = svc.ListQuotes(OpsIDInput{})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListQuotes(OpsIDInput{ID: "missing-id"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)

	// No configured provider must fail explicitly rather than success with empty quotes.
	_, err = svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: orderRecord.ID, WeightGrams: 100})
	wantOpsAppErrorCode(t, err, integration.CodeCapabilityUnavailable)
	var requestCount int
	if err := db.QueryRow("SELECT count(*) FROM shipping_quote_requests WHERE order_id = ?", orderRecord.ID).Scan(&requestCount); err != nil {
		t.Fatal(err)
	}
	if requestCount != 0 {
		t.Fatalf("empty quote request persisted without providers: %d", requestCount)
	}
}

func TestOpsLogisticsServiceSelectQuoteJSONShapeAndExpiry(t *testing.T) {
	db := openOpsServiceTestDB(t)
	orderRecord := seedOpsOrderTest(t, db, "conn-select", "ext-select", "paid")
	providers := []logistics.RateProvider{
		fakeOpsRateProvider{
			id: "fastship",
			quotes: []logistics.Quote{
				{
					Provider:    "fastship",
					ServiceCode: "priority",
					CarrierName: "USPS",
					Currency:    "USD",
					TotalMinor:  1500,
					ValidUntil:  "2099-01-01T00:00:00Z",
				},
			},
		},
	}
	svc := newOpsLogisticsTestService(db, providers, nil, newFakeOpsTokenStore())
	created, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: orderRecord.ID, WeightGrams: 500})
	if err != nil {
		t.Fatal(err)
	}
	quoteID := created.Quotes[0].ID
	shipment, err := svc.SelectQuote(OpsSelectQuoteInput{
		OrderID:        orderRecord.ID,
		QuoteID:        quoteID,
		TrackingNumber: "TRK-NEW",
	})
	if err != nil {
		t.Fatal(err)
	}
	if shipment.OrderID != orderRecord.ID || shipment.QuoteID != quoteID || shipment.Carrier != "USPS" || shipment.TrackingNumber != "TRK-NEW" {
		t.Fatalf("unexpected shipment: %+v", shipment)
	}
	if shipment.ID == "" || shipment.IdempotencyKey == "" || shipment.ExternalSyncStatus != logistics.ShipmentSyncNotSynced {
		t.Fatalf("unexpected shipment defaults: %+v", shipment)
	}
	assertOpsNoSnakeCaseKeys(t, shipment)
	m := opsJSONMap(t, shipment)
	assertOpsKeysPresent(t, m, "id", "orderId", "quoteId", "carrier", "trackingNumber", "status", "shippedAt", "externalSyncStatus", "idempotencyKey", "lastError", "createdAt", "updatedAt")
	var quoteStatus string
	if err := db.QueryRow("SELECT status FROM shipping_quotes WHERE id = ?", quoteID).Scan(&quoteStatus); err != nil {
		t.Fatal(err)
	}
	if quoteStatus != logistics.QuoteStatusSelected {
		t.Fatalf("quote status = %s, want selected", quoteStatus)
	}

	// Mismatched order id is rejected before selecting.
	otherOrder := seedOpsOrderTest(t, db, "conn-select", "ext-select-other", "paid")
	created2, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: otherOrder.ID, WeightGrams: 500})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.SelectQuote(OpsSelectQuoteInput{OrderID: orderRecord.ID, QuoteID: created2.Quotes[0].ID})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)

	// Expired quote selection is rejected and marks the quote expired.
	expiredSvc := newOpsLogisticsTestService(db, []logistics.RateProvider{
		fakeOpsRateProvider{
			id: "slowship",
			quotes: []logistics.Quote{
				{
					Provider:    "slowship",
					ServiceCode: "economy",
					CarrierName: "DHL",
					Currency:    "USD",
					TotalMinor:  900,
					ValidUntil:  "2000-01-01T00:00:00Z",
				},
			},
		},
	}, nil, newFakeOpsTokenStore())
	expiredReq, err := expiredSvc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: otherOrder.ID, WeightGrams: 500})
	if err != nil {
		t.Fatal(err)
	}
	expiredQuoteID := expiredReq.Quotes[0].ID
	_, err = expiredSvc.SelectQuote(OpsSelectQuoteInput{QuoteID: expiredQuoteID})
	wantOpsAppErrorCode(t, err, apperr.CodeConflict)
	if err := db.QueryRow("SELECT status FROM shipping_quotes WHERE id = ?", expiredQuoteID).Scan(&quoteStatus); err != nil {
		t.Fatal(err)
	}
	if quoteStatus != logistics.QuoteStatusExpired {
		t.Fatalf("expired quote status = %s, want expired", quoteStatus)
	}
	_, err = svc.SelectQuote(OpsSelectQuoteInput{QuoteID: ""})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SelectQuote(OpsSelectQuoteInput{QuoteID: "missing"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
}

func TestOpsLogisticsServiceSaveShipmentErrorsAndUpsert(t *testing.T) {
	db := openOpsServiceTestDB(t)
	orderRecord := seedOpsOrderTest(t, db, "conn-save", "ext-save", "paid")
	svc := newOpsLogisticsTestService(db, nil, nil, newFakeOpsTokenStore())
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{
		OrderID:        orderRecord.ID,
		Carrier:        "DHL",
		TrackingNumber: "TRK-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.ID == "" || saved.Carrier != "DHL" || saved.TrackingNumber != "TRK-1" {
		t.Fatalf("unexpected shipment: %+v", saved)
	}
	updated, err := svc.SaveShipment(OpsSaveShipmentInput{
		OrderID:        orderRecord.ID,
		Carrier:        "UPS",
		TrackingNumber: "TRK-2",
		Status:         "shipped",
		ShippedAt:      "2026-12-18T09:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != saved.ID || updated.Carrier != "UPS" || updated.TrackingNumber != "TRK-2" || updated.Status != "shipped" {
		t.Fatalf("single shipment per order not preserved: old=%+v new=%+v", saved, updated)
	}
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: ""})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: "missing"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
}

func TestOpsLogisticsServicePushShipmentSuccessIdempotentAndFailure(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform:       "etsy",
		ShopExternalID: "shop-push",
		AccessToken:    "push-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	orderRecord := seedOpsOrderTest(t, db, conn.ID, "receipt-777", "paid")
	svc := newOpsLogisticsTestService(db, nil, adapter, tokens)
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{
		OrderID:        orderRecord.ID,
		Carrier:        "USPS",
		TrackingNumber: "940011",
	})
	if err != nil {
		t.Fatal(err)
	}

	pushed, err := svc.PushShipment(OpsIDInput{ID: saved.ID})
	if err != nil {
		t.Fatal(err)
	}
	if pushed.ExternalSyncStatus != "synced" || pushed.Status != "shipped" || pushed.ShippedAt == "" || pushed.TrackingNumber != "940011" {
		t.Fatalf("unexpected pushed shipment: %+v", pushed)
	}
	if len(adapter.pushCalls) != 1 {
		t.Fatalf("expected 1 push call, got %d", len(adapter.pushCalls))
	}
	if adapter.lastCred.AccessToken != "push-token" || adapter.lastCred.ShopID != "shop-push" {
		t.Fatalf("unexpected push credential: %+v", adapter.lastCred)
	}
	if adapter.lastFulfillmentRef.ExternalOrderID != "receipt-777" {
		t.Fatalf("unexpected external order ref: %+v", adapter.lastFulfillmentRef)
	}
	if adapter.pushCalls[0].TrackingNumber != "940011" || adapter.pushCalls[0].Carrier != "USPS" || adapter.pushCalls[0].IdempotencyKey != saved.IdempotencyKey {
		t.Fatalf("unexpected push payload: %+v", adapter.pushCalls[0])
	}
	raw, _ := json.Marshal(pushed)
	if strings.Contains(string(raw), "push-token") {
		t.Fatalf("shipment JSON leaked token: %s", raw)
	}
	assertOpsNoSnakeCaseKeys(t, pushed)

	// Re-pushing by order id or shipment id does not call the adapter again.
	if _, err := svc.PushShipment(OpsIDInput{ID: orderRecord.ID}); err != nil {
		t.Fatal(err)
	}
	if len(adapter.pushCalls) != 1 {
		t.Fatalf("idempotent push should not call adapter again, calls=%d", len(adapter.pushCalls))
	}

	// Adapter failure preserves local shipment and records error status.
	failOrder := seedOpsOrderTest(t, db, conn.ID, "receipt-888", "paid")
	failing, err := svc.SaveShipment(OpsSaveShipmentInput{
		OrderID:        failOrder.ID,
		Carrier:        "DHL",
		TrackingNumber: "FAIL-TRK",
	})
	if err != nil {
		t.Fatal(err)
	}
	adapter.pushErr = apperr.New(apperr.CodeRateLimited, "upstream rate limited")
	_, err = svc.PushShipment(OpsIDInput{ID: failing.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeRateLimited)
	stored, err := logistics.New(db).GetShipmentByOrder(context.Background(), failOrder.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ExternalSyncStatus != "failed" || !strings.Contains(stored.LastError, "rate limited") || stored.TrackingNumber != "FAIL-TRK" {
		t.Fatalf("failure not recorded on shipment: %+v", stored)
	}
	failedAudits, err := store.New(db).ListAudit(context.Background(), failing.ID, 10)
	if err != nil {
		t.Fatal(err)
	}
	foundFailedAudit := false
	for _, event := range failedAudits {
		if event.Action == "shipment.push_failed" {
			foundFailedAudit = true
		}
	}
	if !foundFailedAudit {
		t.Fatalf("expected shipment.push_failed audit, got %+v", failedAudits)
	}

	// Retrying after clearing the error succeeds.
	adapter.pushErr = nil
	retried, err := svc.PushShipment(OpsIDInput{ID: failing.ID})
	if err != nil {
		t.Fatal(err)
	}
	if retried.ExternalSyncStatus != "synced" || retried.LastError != "" {
		t.Fatalf("unexpected retried shipment: %+v", retried)
	}

	// Validation, capability and missing errors.
	_, err = svc.PushShipment(OpsIDInput{})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.PushShipment(OpsIDInput{ID: "missing-shipment"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	noTrackingOrder := seedOpsOrderTest(t, db, conn.ID, "receipt-999", "paid")
	noTracking, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: noTrackingOrder.ID, Carrier: "DHL"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.PushShipment(OpsIDInput{ID: noTracking.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)

	capOrder := seedOpsOrderTest(t, db, conn.ID, "receipt-1000", "paid")
	capShipment, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: capOrder.ID, Carrier: "DHL", TrackingNumber: "TRK-CAP"})
	if err != nil {
		t.Fatal(err)
	}
	adapter.caps.FulfillmentWrite = false
	_, err = svc.PushShipment(OpsIDInput{ID: capShipment.ID})
	wantOpsAppErrorCode(t, err, integration.CodeCapabilityUnavailable)
}

func TestOpsLogisticsServiceSaveShipmentValidationAndAntiForgery(t *testing.T) {
	db := openOpsServiceTestDB(t)
	order1 := seedOpsOrderTest(t, db, "conn-save-val", "ext-save-val-1", "paid")
	order2 := seedOpsOrderTest(t, db, "conn-save-val", "ext-save-val-2", "paid")
	svc := newOpsLogisticsTestService(db, []logistics.RateProvider{
		fakeOpsRateProvider{
			id: "fastship",
			quotes: []logistics.Quote{
				{
					Provider: "fastship", ServiceCode: "std", CarrierName: "USPS",
					Currency: "USD", TotalMinor: 1000, ValidUntil: "2099-01-01T00:00:00Z",
				},
			},
		},
	}, nil, newFakeOpsTokenStore())
	created, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: order2.ID, WeightGrams: 100})
	if err != nil {
		t.Fatal(err)
	}
	quoteOrder2 := created.Quotes[0].ID

	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", ExternalSyncStatus: "synced"})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", ExternalSyncStatus: "anything"})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", Status: "teleported"})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", QuoteID: "missing-quote"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	_, err = svc.SaveShipment(OpsSaveShipmentInput{OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", QuoteID: quoteOrder2})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	if _, err := logistics.New(db).GetShipmentByOrder(context.Background(), order1.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("rejected saves must not create shipment, got %v", err)
	}

	// Safe local values are still accepted and server-owned status remains untouched.
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{
		OrderID: order1.ID, Carrier: "USPS", TrackingNumber: "T1", Status: "pending", ExternalSyncStatus: "failed",
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.ExternalSyncStatus != "failed" || saved.Status != "pending" {
		t.Fatalf("unexpected saved shipment: %+v", saved)
	}
}

func TestOpsLogisticsServiceGetLogisticsState(t *testing.T) {
	db := openOpsServiceTestDB(t)
	order := seedOpsOrderTest(t, db, "conn-state", "ext-state", "paid")
	providers := []logistics.RateProvider{
		fakeOpsRateProvider{
			id: "fastship",
			quotes: []logistics.Quote{
				{
					Provider: "fastship", ServiceCode: "first", CarrierName: "USPS",
					Currency: "USD", TotalMinor: 1000, ValidUntil: "2099-01-01T00:00:00Z",
				},
			},
		},
	}
	svc := newOpsLogisticsTestService(db, providers, nil, newFakeOpsTokenStore())
	empty, err := svc.GetLogisticsState(OpsIDInput{ID: order.ID})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Request != nil || empty.Shipment != nil || empty.Quotes == nil || len(empty.Quotes) != 0 {
		t.Fatalf("unexpected empty state: %+v", empty)
	}
	first, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: order.ID, WeightGrams: 100})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.CreateQuoteRequest(OpsCreateQuoteRequestInput{OrderID: order.ID, WeightGrams: 200})
	if err != nil {
		t.Fatal(err)
	}
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: order.ID, QuoteID: second.Quotes[0].ID, Carrier: "USPS", TrackingNumber: "T-STATE"})
	if err != nil {
		t.Fatal(err)
	}
	state, err := svc.GetLogisticsState(OpsIDInput{ID: order.ID})
	if err != nil {
		t.Fatal(err)
	}
	if state.Request == nil || state.Request.ID != second.Request.ID || state.Request.ID == first.Request.ID {
		t.Fatalf("expected latest request %s, got %+v", second.Request.ID, state.Request)
	}
	if len(state.Quotes) != 1 || state.Quotes[0].RequestID != second.Request.ID {
		t.Fatalf("unexpected state quotes: %+v", state.Quotes)
	}
	if state.Shipment == nil || state.Shipment.ID != saved.ID || state.Shipment.QuoteID != second.Quotes[0].ID {
		t.Fatalf("unexpected state shipment: %+v", state.Shipment)
	}
	m := opsJSONMap(t, state)
	assertOpsKeysPresent(t, m, "request", "quotes", "shipment")
	assertOpsNoSnakeCaseKeys(t, state)
	_, err = svc.GetLogisticsState(OpsIDInput{})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.GetLogisticsState(OpsIDInput{ID: "missing-order"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
}

type blockingOpsPushAdapter struct {
	platform string
	caps     integration.Capabilities
	mu       sync.Mutex
	calls    int
	entered  chan struct{}
	release  chan struct{}
}

func (a *blockingOpsPushAdapter) Platform() string { return a.platform }
func (a *blockingOpsPushAdapter) Capabilities() integration.Capabilities {
	return a.caps
}
func (a *blockingOpsPushAdapter) ListListings(context.Context, integration.ConnectionCredential, string) (integration.ListingPage, error) {
	return integration.ListingPage{Listings: []integration.Listing{}}, nil
}
func (a *blockingOpsPushAdapter) UpdateListing(context.Context, integration.ConnectionCredential, integration.ListingUpdate) error {
	return nil
}
func (a *blockingOpsPushAdapter) ListOrders(context.Context, integration.ConnectionCredential, time.Time, string) (integration.OrderPage, error) {
	return integration.OrderPage{Orders: []integration.Order{}}, nil
}
func (a *blockingOpsPushAdapter) PushFulfillment(_ context.Context, _ integration.ConnectionCredential, _ integration.ExternalOrderRef, _ integration.Shipment) error {
	a.mu.Lock()
	a.calls++
	call := a.calls
	a.mu.Unlock()
	if call == 1 {
		a.entered <- struct{}{}
		<-a.release
	}
	return nil
}

func TestOpsLogisticsServicePushShipmentConcurrentSerialized(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := &blockingOpsPushAdapter{
		platform: "etsy",
		caps: integration.Capabilities{
			ProductsRead: true, ProductsWrite: true, OrdersRead: true, FulfillmentWrite: true,
		},
		entered: make(chan struct{}, 1),
		release: make(chan struct{}),
	}
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-concurrent", AccessToken: "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	order := seedOpsOrderTest(t, db, conn.ID, "receipt-concurrent", "paid")
	svc := newOpsLogisticsTestService(db, nil, adapter, tokens)
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: order.ID, Carrier: "USPS", TrackingNumber: "TRK-C"})
	if err != nil {
		t.Fatal(err)
	}
	type outcome struct {
		shipment OpsShipment
		err      error
	}
	results := make(chan outcome, 2)
	go func() {
		sh, err := svc.PushShipment(OpsIDInput{ID: saved.ID})
		results <- outcome{sh, err}
	}()
	select {
	case <-adapter.entered:
	case <-time.After(time.Second):
		t.Fatal("first push did not reach adapter")
	}
	secondStarted := make(chan struct{})
	go func() {
		close(secondStarted)
		sh, err := svc.PushShipment(OpsIDInput{ID: order.ID})
		results <- outcome{sh, err}
	}()
	<-secondStarted
	time.Sleep(50 * time.Millisecond)
	adapter.mu.Lock()
	callsWhileBlocked := adapter.calls
	adapter.mu.Unlock()
	if callsWhileBlocked != 1 {
		t.Fatalf("concurrent push called adapter %d times while first is in flight", callsWhileBlocked)
	}
	close(adapter.release)
	for i := 0; i < 2; i++ {
		out := <-results
		if out.err != nil {
			t.Fatalf("push %d error: %v", i, out.err)
		}
		if out.shipment.ExternalSyncStatus != "synced" {
			t.Fatalf("push %d not synced: %+v", i, out.shipment)
		}
	}
	adapter.mu.Lock()
	finalCalls := adapter.calls
	adapter.mu.Unlock()
	if finalCalls != 1 {
		t.Fatalf("adapter calls = %d, want 1", finalCalls)
	}
}

func TestOpsLogisticsServicePushShipmentCrashRetryUsesReceiptCheck(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	var (
		mu         sync.Mutex
		posts      int
		getCalls   int
		shipments  []map[string]string
		shipmentID = "receipt-crash"
		shopID     = "shop-crash"
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v3/application/shops/"+shopID+"/receipts/"+shipmentID:
			mu.Lock()
			getCalls++
			copied := append([]map[string]string(nil), shipments...)
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"receipt_id": 777, "shipments": copied})
		case r.Method == http.MethodPost && r.URL.Path == "/v3/application/shops/"+shopID+"/receipts/"+shipmentID+"/tracking":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			posts++
			shipments = append(shipments, body)
			mu.Unlock()
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"temporary failure after recording shipment"}`))
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	adapter := integration.NewEtsyAdapter(server.Client(), server.URL)
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: shopID, AccessToken: "crash-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	order := seedOpsOrderTest(t, db, conn.ID, shipmentID, "paid")
	svc := newOpsLogisticsTestService(db, nil, adapter, tokens)
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: order.ID, Carrier: "USPS", TrackingNumber: "TRK-CRASH"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PushShipment(OpsIDInput{ID: saved.ID}); err == nil {
		t.Fatal("expected first push to fail after server error")
	}
	mu.Lock()
	postsAfterFailure := posts
	mu.Unlock()
	if postsAfterFailure != 1 {
		t.Fatalf("posts = %d, want 1", postsAfterFailure)
	}
	stored, err := logistics.New(db).GetShipmentByOrder(context.Background(), order.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ExternalSyncStatus != "failed" {
		t.Fatalf("failure status not recorded: %+v", stored)
	}
	retried, err := svc.PushShipment(OpsIDInput{ID: saved.ID})
	if err != nil {
		t.Fatalf("retry push: %v", err)
	}
	if retried.ExternalSyncStatus != "synced" || retried.Status != "shipped" {
		t.Fatalf("unexpected retried shipment: %+v", retried)
	}
	mu.Lock()
	defer mu.Unlock()
	if posts != 1 {
		t.Fatalf("retry posted duplicate tracking: posts=%d", posts)
	}
	if getCalls != 2 {
		t.Fatalf("get receipt calls = %d, want 2", getCalls)
	}
}

func TestOpsLogisticsServicePushShipmentAuditFailureNotSwallowed(t *testing.T) {
	db := openOpsServiceTestDB(t)
	tokens := newFakeOpsTokenStore()
	adapter := newFakeOpsEtsyAdapter()
	storesSvc := newOpsStoresTestService(db, adapter, tokens)
	conn, err := storesSvc.SaveConnection(OpsSaveConnectionInput{
		Platform: "etsy", ShopExternalID: "shop-audit", AccessToken: "token",
	})
	if err != nil {
		t.Fatal(err)
	}
	order := seedOpsOrderTest(t, db, conn.ID, "receipt-audit", "paid")
	svc := newOpsLogisticsTestService(db, nil, adapter, tokens)
	saved, err := svc.SaveShipment(OpsSaveShipmentInput{OrderID: order.ID, Carrier: "USPS", TrackingNumber: "TRK-AUDIT"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TRIGGER fail_shipment_pushed_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'shipment.pushed' BEGIN SELECT RAISE(ABORT, 'audit boom'); END;`); err != nil {
		t.Fatal(err)
	}
	_, err = svc.PushShipment(OpsIDInput{ID: saved.ID})
	if err == nil {
		t.Fatal("expected audit failure to propagate")
	}
	if !strings.Contains(err.Error(), "audit boom") {
		t.Fatalf("unexpected error: %v", err)
	}
}
