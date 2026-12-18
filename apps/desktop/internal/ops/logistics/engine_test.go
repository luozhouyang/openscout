package logistics

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

type stubRateProvider struct {
	id string
	fn func(context.Context, QuoteRequest) ([]Quote, error)
}

func (s *stubRateProvider) ProviderID() string { return s.id }

func (s *stubRateProvider) Quote(ctx context.Context, req QuoteRequest) ([]Quote, error) {
	if s.fn == nil {
		return nil, nil
	}
	return s.fn(ctx, req)
}

func testQuote(provider string, total int64, validUntil string) Quote {
	return Quote{
		Provider:      provider,
		ServiceCode:   provider + "-standard",
		CarrierName:   "Carrier " + provider,
		Currency:      "USD",
		TotalMinor:    total,
		BreakdownJSON: "{\"base\":100}",
		ValidUntil:    validUntil,
		RawJSON:       "{}",
	}
}

func requireAppErrorCode(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
}

func TestQuoteAllCallsProvidersConcurrentlyAndStablySortsByTotal(t *testing.T) {
	started := make(chan string, 3)
	release := make(chan struct{})
	makeProvider := func(id string, totals ...int64) RateProvider {
		return &stubRateProvider{
			id: id,
			fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
				started <- id
				select {
				case <-release:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
				out := make([]Quote, 0, len(totals))
				for _, total := range totals {
					out = append(out, testQuote(id, total, "2099-01-01T00:00:00Z"))
				}
				return out, nil
			},
		}
	}
	engine := NewEngine([]RateProvider{
		makeProvider("a", 200, 100),
		makeProvider("b", 100, 300),
		makeProvider("c", 100),
	})

	type outcome struct {
		quotes []Quote
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		quotes, err := engine.QuoteAll(t.Context(), QuoteRequest{ID: "req-1", OrderID: "ord-1", WeightGrams: 500})
		done <- outcome{quotes: quotes, err: err}
	}()

	seen := map[string]bool{}
	for i := 0; i < 3; i++ {
		select {
		case id := <-started:
			seen[id] = true
		case <-time.After(time.Second):
			t.Fatal("providers were not called concurrently")
		}
	}
	if len(seen) != 3 {
		t.Fatalf("started providers = %v", seen)
	}
	close(release)

	var result outcome
	select {
	case result = <-done:
	case <-time.After(time.Second):
		t.Fatal("QuoteAll did not return after providers were released")
	}
	if result.err != nil {
		t.Fatalf("QuoteAll error: %v", result.err)
	}
	wantProviders := []string{"a", "b", "c", "a", "b"}
	wantTotals := []int64{100, 100, 100, 200, 300}
	if len(result.quotes) != len(wantTotals) {
		t.Fatalf("quotes len = %d, want %d: %+v", len(result.quotes), len(wantTotals), result.quotes)
	}
	for i, q := range result.quotes {
		if q.Provider != wantProviders[i] || q.TotalMinor != wantTotals[i] {
			t.Fatalf("quote[%d] = provider %q total %d, want provider %q total %d", i, q.Provider, q.TotalMinor, wantProviders[i], wantTotals[i])
		}
		if q.RequestID != "req-1" {
			t.Fatalf("quote[%d] request id = %q", i, q.RequestID)
		}
		if q.Status != QuoteStatusAvailable {
			t.Fatalf("quote[%d] status = %q", i, q.Status)
		}
		if q.ID == "" || q.CreatedAt == "" {
			t.Fatalf("quote[%d] missing generated fields: %+v", i, q)
		}
	}
}

func TestQuoteAllSingleProviderFailureOrTimeoutDoesNotBlockOthers(t *testing.T) {
	okProvider := &stubRateProvider{
		id: "ok",
		fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
			return []Quote{testQuote("ok", 1500, "2099-01-01T00:00:00Z")}, nil
		},
	}
	badProvider := &stubRateProvider{
		id: "bad",
		fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
			return nil, errors.New("rate limited")
		},
	}
	slowProvider := &stubRateProvider{
		id: "slow",
		fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		},
	}
	engine := NewEngine([]RateProvider{okProvider, badProvider, slowProvider})
	engine.SetProviderTimeout(25 * time.Millisecond)

	start := time.Now()
	quotes, err := engine.QuoteAll(t.Context(), QuoteRequest{ID: "req-2", OrderID: "ord-2", WeightGrams: 250})
	if err != nil {
		t.Fatalf("QuoteAll error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > twoSeconds {
		t.Fatalf("QuoteAll took too long: %v", elapsed)
	}
	if len(quotes) != 3 {
		t.Fatalf("quotes = %+v", quotes)
	}
	if quotes[0].Provider != "ok" || quotes[0].Status != QuoteStatusAvailable || quotes[0].TotalMinor != 1500 {
		t.Fatalf("first quote = %+v", quotes[0])
	}
	failedByProvider := map[string]Quote{}
	for _, q := range quotes[1:] {
		if q.Status != QuoteStatusFailed {
			t.Fatalf("expected failed quote, got %+v", q)
		}
		if q.Warning == "" {
			t.Fatalf("failed quote missing warning: %+v", q)
		}
		failedByProvider[q.Provider] = q
	}
	if _, ok := failedByProvider["bad"]; !ok {
		t.Fatalf("missing failed quote for bad provider: %+v", quotes)
	}
	if _, ok := failedByProvider["slow"]; !ok {
		t.Fatalf("missing failed quote for slow provider: %+v", quotes)
	}
}

func TestQuoteAllValidatesRequestAndQuotes(t *testing.T) {
	engine := NewEngine([]RateProvider{
		&stubRateProvider{
			id: "p",
			fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
				negative := testQuote("p", -1, "2099-01-01T00:00:00Z")
				emptyValidity := testQuote("p", 100, "")
				valid := testQuote("", 200, "2099-01-01T00:00:00Z")
				valid.Provider = ""
				valid.Currency = ""
				return []Quote{negative, emptyValidity, valid}, nil
			},
		},
	})

	_, err := engine.QuoteAll(t.Context(), QuoteRequest{OrderID: "ord-3", WeightGrams: 0})
	requireAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = engine.QuoteAll(t.Context(), QuoteRequest{OrderID: "ord-3", WeightGrams: -5})
	requireAppErrorCode(t, err, apperr.CodeInvalidInput)

	quotes, err := engine.QuoteAll(t.Context(), QuoteRequest{ID: "req-3", OrderID: "ord-3", WeightGrams: 100})
	if err != nil {
		t.Fatalf("QuoteAll error: %v", err)
	}
	if len(quotes) != 3 {
		t.Fatalf("quotes = %+v", quotes)
	}
	available := quotes[0]
	if available.Status != QuoteStatusAvailable || available.TotalMinor != 200 || available.ValidUntil == "" {
		t.Fatalf("available quote = %+v", available)
	}
	if available.Provider != "p" || available.Currency != "USD" {
		t.Fatalf("expected normalized provider/currency, got %+v", available)
	}
	for _, q := range quotes[1:] {
		if q.Status != QuoteStatusFailed || q.Warning == "" {
			t.Fatalf("expected failed invalid quote, got %+v", q)
		}
	}
}

func TestQuoteAllWithNoProvidersReturnsEmpty(t *testing.T) {
	quotes, err := NewEngine(nil).QuoteAll(t.Context(), QuoteRequest{OrderID: "ord-4", WeightGrams: 10})
	if err != nil {
		t.Fatalf("QuoteAll error: %v", err)
	}
	if len(quotes) != 0 {
		t.Fatalf("quotes = %+v", quotes)
	}
}

func TestIsExpired(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name       string
		validUntil string
		want       bool
	}{
		{name: "future", validUntil: "2026-12-18T12:00:01Z", want: false},
		{name: "equal", validUntil: "2026-12-18T12:00:00Z", want: true},
		{name: "past", validUntil: "2026-12-18T11:59:59Z", want: true},
		{name: "offset future", validUntil: "2026-12-18T20:00:01+08:00", want: false},
		{name: "offset equal", validUntil: "2026-12-18T20:00:00+08:00", want: true},
		{name: "empty", validUntil: "", want: true},
		{name: "invalid", validUntil: "not-a-time", want: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsExpired(now, tc.validUntil); got != tc.want {
				t.Fatalf("IsExpired(%v, %q) = %v, want %v", now, tc.validUntil, got, tc.want)
			}
		})
	}
}

const twoSeconds = 2 * time.Second

func TestQuoteAllTimesOutProviderThatIgnoresContext(t *testing.T) {
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	ignoring := &stubRateProvider{
		id: "stubborn",
		fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
			<-release
			return []Quote{testQuote("stubborn", 10, "2099-01-01T00:00:00Z")}, nil
		},
	}
	okProvider := &stubRateProvider{
		id: "ok",
		fn: func(ctx context.Context, req QuoteRequest) ([]Quote, error) {
			return []Quote{testQuote("ok", 100, "2099-01-01T00:00:00Z")}, nil
		},
	}
	engine := NewEngine([]RateProvider{ignoring, okProvider})
	engine.SetProviderTimeout(20 * time.Millisecond)
	start := time.Now()
	quotes, err := engine.QuoteAll(t.Context(), QuoteRequest{ID: "req-ignore", OrderID: "ord-ignore", WeightGrams: 100})
	if err != nil {
		t.Fatalf("QuoteAll error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > twoSeconds {
		t.Fatalf("QuoteAll waited too long for context-ignoring provider: %v", elapsed)
	}
	if len(quotes) != 2 {
		t.Fatalf("quotes = %+v", quotes)
	}
	if quotes[0].Provider != "ok" || quotes[0].Status != QuoteStatusAvailable {
		t.Fatalf("successful quote = %+v", quotes[0])
	}
	if quotes[1].Provider != "stubborn" || quotes[1].Status != QuoteStatusFailed || quotes[1].Warning == "" {
		t.Fatalf("expected timed out failed quote, got %+v", quotes[1])
	}
}

func TestEngineHasProviders(t *testing.T) {
	if NewEngine(nil).HasProviders() {
		t.Fatal("nil engine should not report providers")
	}
	if NewEngine([]RateProvider{nil}).HasProviders() {
		t.Fatal("nil-only providers should not report providers")
	}
	if !NewEngine([]RateProvider{&stubRateProvider{id: "p"}}).HasProviders() {
		t.Fatal("expected providers")
	}
}
