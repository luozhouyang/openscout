package logistics

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatalf("migrate db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func countRows(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var count int
	if err := db.QueryRowContext(t.Context(), query, args...).Scan(&count); err != nil {
		t.Fatalf("count query %q: %v", query, err)
	}
	return count
}

func intPtr(v int) *int { return &v }

func TestCreateRequestAndGetLatestForOrder(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	req, err := repo.CreateRequest(ctx, QuoteRequest{
		OrderID:          "ord-1",
		OriginJSON:       `{"country":"CN","city":"Shenzhen"}`,
		DestinationJSON:  `{"country":"US","city":"Austin"}`,
		WeightGrams:      750,
		DimensionsJSON:   `{"length":10,"width":8,"height":4}`,
		RequirementsJSON: `{"signature":false}`,
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	if req.ID == "" || req.Status != RequestStatusPending || req.RequestedAt == "" {
		t.Fatalf("created request defaults = %+v", req)
	}
	if req.OrderID != "ord-1" || req.WeightGrams != 750 || req.OriginJSON == "" || req.DestinationJSON == "" || req.DimensionsJSON == "" || req.RequirementsJSON == "" {
		t.Fatalf("created request fields = %+v", req)
	}

	second, err := repo.CreateRequest(ctx, QuoteRequest{
		ID:          "req-2",
		OrderID:     "ord-1",
		WeightGrams: 100,
		RequestedAt: "2030-01-01T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("create second request: %v", err)
	}
	if second.ID != "req-2" || second.RequestedAt != "2030-01-01T00:00:00Z" || second.OriginJSON != "{}" || second.DestinationJSON != "{}" || second.DimensionsJSON != "{}" || second.RequirementsJSON != "{}" {
		t.Fatalf("second request = %+v", second)
	}

	latest, err := repo.GetLatestRequestForOrder(ctx, "ord-1")
	if err != nil {
		t.Fatalf("get latest: %v", err)
	}
	if latest.ID != "req-2" || latest.WeightGrams != 100 {
		t.Fatalf("latest = %+v", latest)
	}
	if _, err := repo.GetLatestRequestForOrder(ctx, "missing-order"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected sql.ErrNoRows, got %v", err)
	}

	_, err = repo.CreateRequest(ctx, QuoteRequest{OrderID: "", WeightGrams: 10})
	requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-1", WeightGrams: 0})
	requireAppErrorCode(t, err, apperr.CodeInvalidInput)

	if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE workspace = 'ops' AND aggregate_type = 'shipping_quote_request' AND aggregate_id = ?", req.ID); got != 1 {
		t.Fatalf("audit events for created request = %d, want 1", got)
	}
}

func TestSaveQuotesListOrderingValidationAndSnapshotImmutability(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()
	req, err := repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-1", WeightGrams: 500})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}

	q1 := Quote{
		ID:            "q1",
		RequestID:     req.ID,
		Provider:      "provider-a",
		ServiceCode:   "std",
		CarrierName:   "Carrier A",
		Currency:      "USD",
		TotalMinor:    800,
		BreakdownJSON: `{"base":700,"fuel":100}`,
		ETAMinDays:    intPtr(2),
		ETAMaxDays:    intPtr(4),
		ValidUntil:    "2099-01-01T00:00:00Z",
		RawJSON:       `{"provider":"raw-1"}`,
	}
	q2 := testQuote("provider-b", 400, "2099-01-01T00:00:00Z")
	q2.ID = "q2"
	q2.RequestID = req.ID
	q3 := testQuote("provider-c", 600, "2099-01-01T00:00:00Z")
	q3.ID = "q3"
	q3.RequestID = req.ID
	qFailed := Quote{
		ID:        "qf",
		RequestID: req.ID,
		Provider:  "provider-bad",
		Status:    QuoteStatusFailed,
		Warning:   "rate limited",
		RawJSON:   `{"error":"rate limited"}`,
	}

	if err := repo.SaveQuotes(ctx, []Quote{q1, q2, qFailed, q3}); err != nil {
		t.Fatalf("save quotes: %v", err)
	}
	quotes, err := repo.ListQuotes(ctx, req.ID)
	if err != nil {
		t.Fatalf("list quotes: %v", err)
	}
	if len(quotes) != 4 {
		t.Fatalf("quotes = %+v", quotes)
	}
	wantIDs := []string{"q2", "q3", "q1", "qf"}
	for i, want := range wantIDs {
		if quotes[i].ID != want {
			t.Fatalf("quotes order[%d] = %s, want %s (all=%+v)", i, quotes[i].ID, want, quotes)
		}
	}
	gotQ1 := quotes[2]
	if gotQ1.TotalMinor != 800 || gotQ1.ServiceCode != "std" || gotQ1.BreakdownJSON != q1.BreakdownJSON || gotQ1.RawJSON != q1.RawJSON {
		t.Fatalf("q1 roundtrip = %+v", gotQ1)
	}
	if gotQ1.ETAMinDays == nil || *gotQ1.ETAMinDays != 2 || gotQ1.ETAMaxDays == nil || *gotQ1.ETAMaxDays != 4 {
		t.Fatalf("q1 eta = %+v", gotQ1)
	}
	if gotQ1.Status != QuoteStatusAvailable || gotQ1.CreatedAt == "" {
		t.Fatalf("q1 defaults = %+v", gotQ1)
	}
	if quotes[3].Status != QuoteStatusFailed || quotes[3].Provider != "provider-bad" {
		t.Fatalf("failed quote = %+v", quotes[3])
	}

	// Re-saving an existing quote id must not mutate the frozen snapshot.
	mutated := q1
	mutated.TotalMinor = 1
	mutated.ServiceCode = "mutated"
	mutated.BreakdownJSON = `{"base":1}`
	mutated.Status = QuoteStatusExpired
	if err := repo.SaveQuotes(ctx, []Quote{mutated}); err != nil {
		t.Fatalf("re-save quote: %v", err)
	}
	quotes, err = repo.ListQuotes(ctx, req.ID)
	if err != nil {
		t.Fatalf("list quotes after re-save: %v", err)
	}
	if len(quotes) != 4 {
		t.Fatalf("quote count changed: %+v", quotes)
	}
	gotQ1 = quotes[2]
	if gotQ1.TotalMinor != 800 || gotQ1.ServiceCode != "std" || gotQ1.BreakdownJSON != q1.BreakdownJSON || gotQ1.Status != QuoteStatusAvailable {
		t.Fatalf("quote snapshot mutated: %+v", gotQ1)
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipping_quotes WHERE request_id = ?", req.ID); got != 4 {
		t.Fatalf("stored quote rows = %d, want 4", got)
	}

	// Validation rejects negative totals and empty validity for non-failed quotes.
	badNegative := testQuote("p", -1, "2099-01-01T00:00:00Z")
	badNegative.RequestID = req.ID
	if err := repo.SaveQuotes(ctx, []Quote{badNegative}); err == nil {
		t.Fatal("expected error for negative total")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	badValid := testQuote("p", 10, "")
	badValid.RequestID = req.ID
	if err := repo.SaveQuotes(ctx, []Quote{badValid}); err == nil {
		t.Fatal("expected error for empty valid_until")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if err := repo.SaveQuotes(ctx, []Quote{{ID: "no-req", Provider: "p", TotalMinor: 1, ValidUntil: "2099-01-01T00:00:00Z"}}); err == nil {
		t.Fatal("expected error for missing request_id")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	// A batch with one invalid quote must not partially insert earlier valid quotes.
	validNew := testQuote("p", 50, "2099-01-01T00:00:00Z")
	validNew.ID = "q-new"
	validNew.RequestID = req.ID
	if err := repo.SaveQuotes(ctx, []Quote{validNew, badValid}); err == nil {
		t.Fatal("expected batch validation error")
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipping_quotes WHERE request_id = ?", req.ID); got != 4 {
		t.Fatalf("invalid batch inserted rows, count = %d", got)
	}

	empty, err := repo.ListQuotes(ctx, "no-such-request")
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty list = %+v err=%v", empty, err)
	}
	if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE workspace = 'ops' AND aggregate_type = 'shipping_quote' AND aggregate_id IN ('q1','q2','q3','qf')"); got < 4 {
		t.Fatalf("audit events for saved quotes = %d, want at least 4", got)
	}
}

func TestUpsertShipmentEnforcesOnePerOrderAndAudits(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	first, err := repo.UpsertShipment(ctx, Shipment{
		OrderID:        "ord-1",
		QuoteID:        "q1",
		Carrier:        "UPS",
		TrackingNumber: "TRACK-1",
		Status:         "pending",
	})
	if err != nil {
		t.Fatalf("upsert first shipment: %v", err)
	}
	if first.ID == "" || first.IdempotencyKey == "" || first.CreatedAt == "" || first.UpdatedAt == "" {
		t.Fatalf("shipment defaults = %+v", first)
	}
	if first.ExternalSyncStatus != ShipmentSyncNotSynced || first.QuoteID != "q1" {
		t.Fatalf("shipment defaults = %+v", first)
	}

	updated, err := repo.UpsertShipment(ctx, Shipment{
		ID:                 "incoming-other-id",
		OrderID:            "ord-1",
		TrackingNumber:     "TRACK-2",
		Carrier:            "UPS",
		Status:             "shipped",
		ShippedAt:          "2030-01-01T01:00:00Z",
		UpdatedAt:          "2030-01-01T02:00:00Z",
		LastError:          "",
		ExternalSyncStatus: "",
	})
	if err != nil {
		t.Fatalf("upsert update shipment: %v", err)
	}
	if updated.ID != first.ID {
		t.Fatalf("shipment id changed on upsert: got %q want %q", updated.ID, first.ID)
	}
	if updated.CreatedAt != first.CreatedAt {
		t.Fatalf("created_at changed: got %q want %q", updated.CreatedAt, first.CreatedAt)
	}
	if updated.TrackingNumber != "TRACK-2" || updated.Status != "shipped" || updated.ShippedAt != "2030-01-01T01:00:00Z" {
		t.Fatalf("updated shipment = %+v", updated)
	}
	if updated.QuoteID != "q1" || updated.IdempotencyKey != first.IdempotencyKey || updated.ExternalSyncStatus != ShipmentSyncNotSynced {
		t.Fatalf("shipment defaults/link not preserved: %+v", updated)
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipments WHERE order_id = ?", "ord-1"); got != 1 {
		t.Fatalf("shipments for ord-1 = %d, want 1", got)
	}
	byOrder, err := repo.GetShipmentByOrder(ctx, "ord-1")
	if err != nil {
		t.Fatalf("get shipment: %v", err)
	}
	if byOrder.ID != first.ID || byOrder.TrackingNumber != "TRACK-2" {
		t.Fatalf("get shipment = %+v", byOrder)
	}
	if _, err := repo.GetShipmentByOrder(ctx, "missing-order"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected sql.ErrNoRows, got %v", err)
	}

	other, err := repo.UpsertShipment(ctx, Shipment{OrderID: "ord-2", Carrier: "DHL", TrackingNumber: "TRACK-3"})
	if err != nil {
		t.Fatalf("upsert other shipment: %v", err)
	}
	if other.ID == first.ID || other.Status != "pending" || other.ExternalSyncStatus != ShipmentSyncNotSynced {
		t.Fatalf("other shipment = %+v", other)
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipments"); got != 2 {
		t.Fatalf("total shipments = %d, want 2", got)
	}
	_, err = repo.UpsertShipment(ctx, Shipment{OrderID: "", Carrier: "UPS"})
	requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE workspace = 'ops' AND aggregate_type = 'shipment' AND aggregate_id = ?", first.ID); got < 2 {
		t.Fatalf("audit events for shipment = %d, want at least 2", got)
	}
}

func TestMarkQuoteExpiredSelectedAndExpiredSelectionRejected(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()
	req, err := repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-1", WeightGrams: 500})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	base := testQuote("p", 100, "2999-01-01T00:00:00Z")
	base.RequestID = req.ID

	selectable := base
	selectable.ID = "q-selectable"
	expired := base
	expired.ID = "q-expired"
	expired.ValidUntil = "2000-01-01T00:00:00Z"
	expirable := base
	expirable.ID = "q-expirable"
	failed := Quote{ID: "q-failed", RequestID: req.ID, Provider: "p", Status: QuoteStatusFailed, Warning: "timeout"}
	if err := repo.SaveQuotes(ctx, []Quote{selectable, expired, expirable, failed}); err != nil {
		t.Fatalf("save quotes: %v", err)
	}

	if err := repo.MarkQuoteSelected(ctx, "q-selectable"); err != nil {
		t.Fatalf("mark selected: %v", err)
	}
	if err := repo.MarkQuoteSelected(ctx, "q-expired"); err == nil {
		t.Fatal("expected expired quote selection to fail")
	} else {
		requireAppErrorCode(t, err, apperr.CodeConflict)
	}
	if err := repo.MarkQuoteSelected(ctx, "q-failed"); err == nil {
		t.Fatal("expected failed quote selection to fail")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if err := repo.RejectExpiredSelection(ctx, "q-failed"); err == nil {
		t.Fatal("expected failed quote rejection to fail")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if err := repo.RejectExpiredSelection(ctx, "q-selectable"); err != nil {
		t.Fatalf("future quote should not be rejected: %v", err)
	}
	if err := repo.MarkQuoteExpired(ctx, "q-expirable"); err != nil {
		t.Fatalf("mark expired: %v", err)
	}
	if err := repo.MarkQuoteExpired(ctx, "q-expirable"); err != nil {
		t.Fatalf("mark expired idempotent: %v", err)
	}
	if err := repo.MarkQuoteExpired(ctx, "missing"); err == nil {
		t.Fatal("expected missing quote error")
	} else {
		requireAppErrorCode(t, err, apperr.CodeNotFound)
	}

	quotes, err := repo.ListQuotes(ctx, req.ID)
	if err != nil {
		t.Fatalf("list quotes: %v", err)
	}
	statuses := map[string]string{}
	for _, q := range quotes {
		statuses[q.ID] = q.Status
	}
	if statuses["q-selectable"] != QuoteStatusSelected {
		t.Fatalf("selectable status = %q", statuses["q-selectable"])
	}
	if statuses["q-expired"] != QuoteStatusExpired {
		t.Fatalf("expired status = %q", statuses["q-expired"])
	}
	if statuses["q-expirable"] != QuoteStatusExpired {
		t.Fatalf("expirable status = %q", statuses["q-expirable"])
	}
	if statuses["q-failed"] != QuoteStatusFailed {
		t.Fatalf("failed status = %q", statuses["q-failed"])
	}
	for _, action := range []string{"quote.selected", "quote.expired"} {
		if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE workspace = 'ops' AND aggregate_type = 'shipping_quote' AND action = ?", action); got == 0 {
			t.Fatalf("missing audit event action %q", action)
		}
	}
}

func TestSelectQuoteTransactionalOwnershipDeselectAndRollback(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()
	req1, err := repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-1", WeightGrams: 500})
	if err != nil {
		t.Fatal(err)
	}
	req2, err := repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-2", WeightGrams: 500})
	if err != nil {
		t.Fatal(err)
	}
	q1a := testQuote("p", 100, "2999-01-01T00:00:00Z")
	q1a.ID = "q1a"
	q1a.RequestID = req1.ID
	q1b := testQuote("p", 200, "2999-01-01T00:00:00Z")
	q1b.ID = "q1b"
	q1b.RequestID = req1.ID
	q2 := testQuote("p", 300, "2999-01-01T00:00:00Z")
	q2.ID = "q2"
	q2.RequestID = req2.ID
	if err := repo.SaveQuotes(ctx, []Quote{q1a, q1b, q2}); err != nil {
		t.Fatal(err)
	}

	// Wrong order ownership is rejected without touching state.
	if _, err := repo.SelectQuote(ctx, SelectQuoteInput{QuoteID: "q2", OrderID: "ord-1"}); err == nil {
		t.Fatal("expected order mismatch error")
	} else {
		requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipments"); got != 0 {
		t.Fatalf("shipment created on rejected selection: %d", got)
	}

	first, err := repo.SelectQuote(ctx, SelectQuoteInput{QuoteID: "q1a", OrderID: "ord-1", TrackingNumber: "T1"})
	if err != nil {
		t.Fatalf("select first: %v", err)
	}
	if first.OrderID != "ord-1" || first.QuoteID != "q1a" || first.Carrier == "" || first.TrackingNumber != "T1" {
		t.Fatalf("first shipment = %+v", first)
	}
	second, err := repo.SelectQuote(ctx, SelectQuoteInput{QuoteID: "q1b", OrderID: "ord-1"})
	if err != nil {
		t.Fatalf("select second: %v", err)
	}
	if second.ID != first.ID || second.QuoteID != "q1b" {
		t.Fatalf("second shipment did not update single order shipment: first=%+v second=%+v", first, second)
	}
	var status string
	if err := db.QueryRow("SELECT status FROM shipping_quotes WHERE id = 'q1a'").Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != QuoteStatusAvailable {
		t.Fatalf("previous selected quote status = %q, want available", status)
	}
	if err := db.QueryRow("SELECT status FROM shipping_quotes WHERE id = 'q1b'").Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != QuoteStatusSelected {
		t.Fatalf("new selected quote status = %q", status)
	}
	if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE action = 'quote.deselected' AND aggregate_id = 'q1a'"); got != 1 {
		t.Fatalf("deselect audit count = %d", got)
	}

	// Rollback: a failure while writing the shipment audit must not mark q1a selected
	// or leave the shipment partially changed.
	q1c := testQuote("p", 150, "2999-01-01T00:00:00Z")
	q1c.ID = "q1c"
	q1c.RequestID = req1.ID
	if err := repo.SaveQuotes(ctx, []Quote{q1c}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_shipment_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'shipment.saved' BEGIN SELECT RAISE(ABORT, 'boom'); END;`); err != nil {
		t.Fatal(err)
	}
	// Force the next shipment insert to have id ship-new by using a fresh order.
	req3, err := repo.CreateRequest(ctx, QuoteRequest{OrderID: "ord-3", WeightGrams: 100})
	if err != nil {
		t.Fatal(err)
	}
	q3 := testQuote("p", 400, "2999-01-01T00:00:00Z")
	q3.ID = "q3"
	q3.RequestID = req3.ID
	if err := repo.SaveQuotes(ctx, []Quote{q3}); err != nil {
		t.Fatal(err)
	}
	// Sanity: selecting q3 should roll back when its shipment audit fails.
	if _, err := repo.SelectQuote(ctx, SelectQuoteInput{QuoteID: "q3", OrderID: "ord-3"}); err == nil {
		t.Fatal("expected rollback error")
	}
	if err := db.QueryRow("SELECT status FROM shipping_quotes WHERE id = 'q3'").Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != QuoteStatusAvailable {
		t.Fatalf("quote status after rollback = %q, want available", status)
	}
	if got := countRows(t, db, "SELECT count(*) FROM shipments WHERE order_id = 'ord-3'"); got != 0 {
		t.Fatalf("shipment persisted after rollback: %d", got)
	}
	if got := countRows(t, db, "SELECT count(*) FROM audit_events WHERE aggregate_id = 'q3' AND action = 'quote.selected'"); got != 0 {
		t.Fatalf("quote.selected audit persisted after rollback: %d", got)
	}
}
