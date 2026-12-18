package services

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
)

func opsRTTestOrderFixture(id string) integration.Order {
	return integration.Order{
		ID:              "local-" + id,
		ExternalOrderID: id,
		Status:          "paid",
		Currency:        "USD",
		SubtotalMinor:   2000,
		ShippingMinor:   500,
		TaxMinor:        100,
		TotalMinor:      2600,
		BuyerName:       "Jane Buyer",
		ShippingAddress: integration.ShippingAddress{
			Name:       "Jane Buyer",
			Line1:      "1 Main St",
			City:       "Portland",
			State:      "OR",
			PostalCode: "97201",
			Country:    "US",
		},
		PlacedAt: "2026-12-01T00:00:00Z",
		Items: []integration.OrderItem{
			{
				ExternalLineID:    "line-1",
				ExternalListingID: "L1",
				ExternalItemID:    "I1",
				Title:             "Mug",
				SellerSKU:         "SKU-1",
				Identifiers: []integration.Identifier{
					{Type: "listing_id", Value: "L1"},
				},
				Quantity:       1,
				UnitPriceMinor: 2000,
				Currency:       "USD",
			},
		},
	}
}

func TestOpsOrdersLiveListGet(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-o", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{OrdersRead: true, OrdersDetail: true},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsOrdersServiceWithOptions(OpsOrdersServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	var gotQuery integration.OrderQuery
	adapter.listOrders = func(_ context.Context, _ integration.ConnectionCredential, q integration.OrderQuery) (integration.OrderPage, error) {
		gotQuery = q
		return integration.OrderPage{
			Orders:     []integration.Order{opsRTTestOrderFixture("O-1")},
			NextCursor: "next-o",
		}, nil
	}
	page, err := svc.ListOrders(OpsOrderQueryInput{
		ConnectionID: "conn-o",
		Status:       "paid",
		Cursor:       "cur-1",
		Limit:        10,
		Since:        "2026-12-01T12:30:00Z",
	})
	if err != nil {
		t.Fatalf("ListOrders: %v", err)
	}
	wantSince, _ := time.Parse(time.RFC3339, "2026-12-01T12:30:00Z")
	if gotQuery.Status != "paid" || gotQuery.Cursor != "cur-1" || gotQuery.Limit != 10 || !gotQuery.Since.Equal(wantSince) {
		t.Fatalf("query = %+v", gotQuery)
	}
	if page.ConnectionID != "conn-o" || page.Platform != "etsy" || len(page.Orders) != 1 || page.NextCursor != "next-o" {
		t.Fatalf("page = %+v", page)
	}
	order := page.Orders[0]
	if order.ExternalOrderID != "O-1" || len(order.Items) != 1 || order.ShippingAddress.Line1 != "1 Main St" || order.ShippingAddress.PostalCode != "97201" {
		t.Fatalf("order = %+v", order)
	}
	if order.Items[0].Identifiers == nil || order.Items[0].Attributes == nil {
		t.Fatalf("item slices/maps must be non-nil: %+v", order.Items[0])
	}
	pageJSON := opsRTTestMarshal(t, page)
	for _, want := range []string{"\"connectionId\":\"conn-o\"", "\"externalOrderId\":\"O-1\"", "\"shippingAddress\":{", "\"line1\":\"1 Main St\"", "\"identifiers\":[", "\"attributes\":{}"} {
		if !strings.Contains(pageJSON, want) {
			t.Fatalf("page JSON missing %s: %s", want, pageJSON)
		}
	}
	if strings.Contains(pageJSON, "shipping_address") || strings.Contains(pageJSON, "external_order_id") {
		t.Fatalf("page JSON should be camelCase: %s", pageJSON)
	}

	var gotOrderID string
	adapter.getOrder = func(_ context.Context, _ integration.ConnectionCredential, id string) (integration.OrderDetail, error) {
		gotOrderID = id
		order := opsRTTestOrderFixture(id)
		order.Items[0].Identifiers = nil
		order.Items[0].Attributes = nil
		return order, nil
	}
	detail, err := svc.GetOrder(OpsGetOrderInput{ConnectionID: "conn-o", ExternalOrderID: "O-2"})
	if err != nil {
		t.Fatalf("GetOrder: %v", err)
	}
	if gotOrderID != "O-2" || detail.ExternalOrderID != "O-2" {
		t.Fatalf("get order id = %q, detail = %+v", gotOrderID, detail)
	}
	if detail.Items[0].Identifiers == nil || detail.Items[0].Attributes == nil {
		t.Fatalf("detail nil slices/maps: %+v", detail.Items[0])
	}
	detailJSON := opsRTTestMarshal(t, detail)
	if !strings.Contains(detailJSON, "\"identifiers\":[]") || !strings.Contains(detailJSON, "\"attributes\":{}") {
		t.Fatalf("detail JSON missing empty arrays/objects: %s", detailJSON)
	}

	if _, err := svc.ListOrders(OpsOrderQueryInput{ConnectionID: "conn-o", Query: "ignored"}); err == nil {
		t.Fatal("expected unsupported order query error")
	} else {
		ae := opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
		if !strings.Contains(strings.ToLower(ae.Message), "query") {
			t.Fatalf("query error message = %q", ae.Message)
		}
	}
	if _, err := svc.ListOrders(OpsOrderQueryInput{ConnectionID: "conn-o", Since: "not-a-time"}); err == nil {
		t.Fatal("expected invalid since error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := svc.GetOrder(OpsGetOrderInput{ConnectionID: "conn-o"}); err == nil {
		t.Fatal("expected invalid externalOrderId error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}

func TestOpsOrdersCapabilityUnavailable(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-o2", "etsy")
	manager := newOpsRTTestManager()
	adapter := &opsRTTestAdapter{
		caps: integration.Capabilities{OrdersRead: false, OrdersDetail: false},
	}
	manager.adapters["etsy"] = adapter
	svc := NewOpsOrdersServiceWithOptions(OpsOrdersServiceOptions{OpsChannelOptions: OpsChannelOptions{
		DB:       db,
		Manager:  manager,
		Executor: gateway.NewExecutor(gateway.ExecutorOptions{MaxAttempts: 1}),
	}})

	opsRTTestSetConnectionCapabilities(t, db, "conn-o2", map[string]bool{"ordersRead": false, "ordersDetail": false})
	_, err := svc.ListOrders(OpsOrderQueryInput{ConnectionID: "conn-o2"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
	_, err = svc.GetOrder(OpsGetOrderInput{ConnectionID: "conn-o2", ExternalOrderID: "O-1"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)

	adapter.caps = integration.Capabilities{OrdersRead: true, OrdersDetail: false}
	opsRTTestSetConnectionCapabilities(t, db, "conn-o2", map[string]bool{"ordersRead": true, "ordersDetail": false})
	adapter.listOrders = func(context.Context, integration.ConnectionCredential, integration.OrderQuery) (integration.OrderPage, error) {
		return integration.OrderPage{}, nil
	}
	page, err := svc.ListOrders(OpsOrderQueryInput{ConnectionID: "conn-o2"})
	if err != nil {
		t.Fatalf("ListOrders with read capability: %v", err)
	}
	if page.Orders == nil || len(page.Orders) != 0 {
		t.Fatalf("orders = %#v, want empty non-nil", page.Orders)
	}
	_, err = svc.GetOrder(OpsGetOrderInput{ConnectionID: "conn-o2", ExternalOrderID: "O-1"})
	opsRTTestErrorCode(t, err, integration.CodeCapabilityUnavailable)
}
