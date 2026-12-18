package integration

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
)

func serverQuery(raw string) url.Values {
	values, _ := url.ParseQuery(raw)
	return values
}

func TestEtsyListOrdersStatusFilters(t *testing.T) {
	t.Parallel()
	cases := []struct {
		status string
		param  string
	}{
		{status: "", param: ""},
		{status: "paid", param: "was_paid"},
		{status: "shipped", param: "was_shipped"},
		{status: "delivered", param: "was_delivered"},
		{status: "cancelled", param: "was_canceled"},
		{status: "canceled", param: "was_canceled"},
	}
	for _, tc := range cases {
		tc := tc
		t.Run("status_"+tc.status, func(t *testing.T) {
			t.Parallel()
			var gotQuery string
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				gotQuery = r.URL.RawQuery
				if r.URL.Path != "/v3/application/shops/"+testEtsyShopID+"/receipts" {
					t.Errorf("unexpected path: %s", r.URL.Path)
				}
				if r.URL.Query().Get("status") != "" {
					t.Errorf("unexpected custom status query: %s", r.URL.RawQuery)
				}
				writeJSONBody(w, `{"count":0,"results":[]}`)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), server.URL)
			page, err := adapter.ListOrders(t.Context(), testCredential(), OrderQuery{Status: tc.status, Limit: 2})
			if err != nil {
				t.Fatalf("ListOrders: %v", err)
			}
			if len(page.Orders) != 0 || calls != 1 {
				t.Fatalf("orders=%d calls=%d", len(page.Orders), calls)
			}
			query := serverQuery(gotQuery)
			if tc.param == "" {
				if query.Get("was_paid") != "" || query.Get("was_shipped") != "" || query.Get("was_delivered") != "" || query.Get("was_canceled") != "" {
					t.Fatalf("unexpected filters: %s", gotQuery)
				}
			} else if query.Get(tc.param) != "true" {
				t.Fatalf("query %s missing %s=true: %s", tc.status, tc.param, gotQuery)
			}
		})
	}

	t.Run("unknown status rejected before network", func(t *testing.T) {
		t.Parallel()
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			writeJSONBody(w, `{"count":0,"results":[]}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListOrders(t.Context(), testCredential(), OrderQuery{Status: "processing"})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if calls != 0 {
			t.Fatalf("unknown status should not hit network, calls=%d", calls)
		}
	})
}

func TestEtsyListListingsStatusAndQuery(t *testing.T) {
	t.Parallel()
	cases := []struct {
		status       string
		query        string
		wantPath     string
		wantState    string
		wantKeywords string
	}{
		{status: "", wantPath: "/v3/application/shops/123456/listings", wantState: "active"},
		{status: "active", wantPath: "/v3/application/shops/123456/listings", wantState: "active"},
		{status: "inactive", wantPath: "/v3/application/shops/123456/listings", wantState: "inactive"},
		{status: "draft", wantPath: "/v3/application/shops/123456/listings", wantState: "draft"},
		{status: "sold_out", wantPath: "/v3/application/shops/123456/listings", wantState: "sold_out"},
		{status: "expired", wantPath: "/v3/application/shops/123456/listings", wantState: "expired"},
		{status: "active", query: "mug", wantPath: "/v3/application/shops/123456/listings/active", wantKeywords: "mug"},
		{status: "", query: "mug", wantPath: "/v3/application/shops/123456/listings/active", wantKeywords: "mug"},
	}
	for _, tc := range cases {
		tc := tc
		t.Run("status_"+tc.status+"_query_"+tc.query, func(t *testing.T) {
			t.Parallel()
			var gotPath string
			var gotQuery string
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				gotPath = r.URL.Path
				gotQuery = r.URL.RawQuery
				writeJSONBody(w, `{"count":1,"results":[{"listing_id":1001,"shop_id":123456,"title":"Mug","state":"active","quantity":1,"currency_code":"USD","price":{"amount":1000,"divisor":100,"currency_code":"USD"}}],"pagination":{"effective_limit":25,"effective_offset":0,"effective_page":1,"next_offset":null,"next_page":null}}`)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), server.URL)
			page, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{Status: tc.status, Query: tc.query, Limit: 25})
			if err != nil {
				t.Fatalf("ListListings: %v", err)
			}
			if calls != 1 || gotPath != tc.wantPath {
				t.Fatalf("path=%q want=%q calls=%d", gotPath, tc.wantPath, calls)
			}
			query := serverQuery(gotQuery)
			if tc.wantState != "" && query.Get("state") != tc.wantState {
				t.Fatalf("state=%q want=%q raw=%s", query.Get("state"), tc.wantState, gotQuery)
			}
			if tc.wantKeywords != "" && query.Get("keywords") != tc.wantKeywords {
				t.Fatalf("keywords=%q want=%q raw=%s", query.Get("keywords"), tc.wantKeywords, gotQuery)
			}
			if tc.wantKeywords == "" && query.Get("keywords") != "" {
				t.Fatalf("unexpected keywords: %s", gotQuery)
			}
			if len(page.Items) != 1 || page.Items[0].ExternalListingID != "1001" || page.NextCursor != "" {
				t.Fatalf("unexpected page: %+v", page)
			}
		})
	}

	t.Run("unsupported status rejected", func(t *testing.T) {
		t.Parallel()
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			writeJSONBody(w, `{"count":0,"results":[]}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		_, err := adapter.ListListings(t.Context(), testCredential(), ListingQuery{Status: "archived"})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if calls != 0 {
			t.Fatalf("unsupported status should not hit network, calls=%d", calls)
		}
		_, err = adapter.ListListings(t.Context(), testCredential(), ListingQuery{Status: "inactive", Query: "mug"})
		requireEtsyAppErr(t, err, apperr.CodeInvalidInput)
		if calls != 0 {
			t.Fatalf("unsupported status+query should not hit network, calls=%d", calls)
		}
	})
}

func TestEtsyEffectiveCapabilities(t *testing.T) {
	t.Parallel()
	adapter := NewEtsyAdapter(nil, "")
	readOnly := adapter.EffectiveCapabilities("listings_r")
	if !readOnly.ProductsRead || readOnly.ProductsWrite || readOnly.OrdersRead || readOnly.OrdersDetail || readOnly.FulfillmentWrite || readOnly.AdsRead {
		t.Fatalf("listings_r capabilities = %+v", readOnly)
	}
	all := adapter.EffectiveCapabilities("shops_r,listings_r listings_w,transactions_r,transactions_w")
	if !all.ProductsRead || !all.ProductsWrite || !all.OrdersRead || !all.OrdersDetail || !all.FulfillmentWrite || all.AdsRead {
		t.Fatalf("full scope capabilities = %+v", all)
	}
	// Empty token scope falls back to method scopes.
	fallback := ResolveEffectiveCapabilities(adapter, "", []string{"listings_r"})
	if !fallback.ProductsRead || fallback.ProductsWrite || fallback.OrdersRead {
		t.Fatalf("fallback capabilities = %+v", fallback)
	}
	// Empty scope and fallback uses static capabilities.
	static := ResolveEffectiveCapabilities(adapter, "", nil)
	if static != adapter.Capabilities() {
		t.Fatalf("static capabilities = %+v, want %+v", static, adapter.Capabilities())
	}
}

func TestEtsyPushFulfillmentConflicts(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name           string
		receipt        string
		carrier        string
		tracking       string
		wantSubstrings []string
	}{
		{
			name:           "different tracking",
			receipt:        `{"receipt_id": 9001, "is_shipped": true, "status": "shipped", "shipments": [{"tracking_code": "OTHER-TRACK", "carrier_name": "USPS"}]}`,
			carrier:        "USPS",
			tracking:       "NEW-TRACK",
			wantSubstrings: []string{"OTHER-TRACK", "USPS"},
		},
		{
			name:           "shipped with no matching info",
			receipt:        `{"receipt_id": 9001, "is_shipped": true, "status": "shipped", "shipments": []}`,
			carrier:        "USPS",
			tracking:       "NEW-TRACK",
			wantSubstrings: []string{"already shipped"},
		},
		{
			name:           "carrier mismatch",
			receipt:        `{"receipt_id": 9001, "is_shipped": true, "status": "shipped", "shipments": [{"tracking_code": "SAME-TRACK", "carrier_name": "UPS"}]}`,
			carrier:        "USPS",
			tracking:       "SAME-TRACK",
			wantSubstrings: []string{"SAME-TRACK", "UPS"},
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			postCalls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPost {
					postCalls++
					t.Errorf("unexpected POST for already shipped conflict")
				}
				writeJSONBody(w, tc.receipt)
			}))
			defer server.Close()
			adapter := NewEtsyAdapter(server.Client(), server.URL)
			err := adapter.PushFulfillment(t.Context(), testCredential(), "9001", FulfillmentInput{
				Carrier:        tc.carrier,
				TrackingNumber: tc.tracking,
			})
			appErr := requireEtsyAppErr(t, err, apperr.CodeConflict)
			if postCalls != 0 {
				t.Fatalf("postCalls = %d", postCalls)
			}
			for _, want := range tc.wantSubstrings {
				if !strings.Contains(appErr.Message, want) {
					t.Fatalf("conflict message %q missing %q", appErr.Message, want)
				}
			}
			if strings.Contains(appErr.Message, "Buyer") || strings.Contains(appErr.Message, "address") {
				t.Fatalf("conflict message leaked unrelated data: %q", appErr.Message)
			}
		})
	}
}

func TestEtsyRetryAfterThroughGateway(t *testing.T) {
	t.Parallel()
	t.Run("beyond deadline returns immediately", func(t *testing.T) {
		t.Parallel()
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", "0.2")
			w.WriteHeader(http.StatusTooManyRequests)
			writeJSONBody(w, `{"error":"rate_limited"}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		exec := gateway.NewExecutor(gateway.ExecutorOptions{
			Timeout:       time.Second,
			MaxConcurrent: 2,
			MaxAttempts:   2,
			BaseBackoff:   time.Second,
		})
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()
		start := time.Now()
		err := exec.DoRead(ctx, "etsy-retry-after-deadline", func(ctx context.Context) error {
			_, err := adapter.ListListings(ctx, testCredential(), ListingQuery{})
			return err
		})
		if err == nil {
			t.Fatal("expected rate limit error")
		}
		if errorsIsDeadline(err) {
			t.Fatalf("expected original rate limit error, got %v", err)
		}
		if elapsed := time.Since(start); elapsed > 60*time.Millisecond {
			t.Fatalf("retry-after beyond deadline should return immediately, elapsed=%v", elapsed)
		}
	})

	t.Run("retries after retry-after duration", func(t *testing.T) {
		t.Parallel()
		var calls atomic.Int64
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) == 1 {
				w.Header().Set("Retry-After", "0.01")
				w.WriteHeader(http.StatusTooManyRequests)
				writeJSONBody(w, `{"error":"rate_limited"}`)
				return
			}
			writeJSONBody(w, `{"count":0,"results":[]}`)
		}))
		defer server.Close()
		adapter := NewEtsyAdapter(server.Client(), server.URL)
		exec := gateway.NewExecutor(gateway.ExecutorOptions{
			Timeout:       time.Second,
			MaxConcurrent: 2,
			MaxAttempts:   2,
			BaseBackoff:   time.Second,
		})
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		start := time.Now()
		err := exec.DoRead(ctx, "etsy-retry-after-success", func(ctx context.Context) error {
			_, err := adapter.ListListings(ctx, testCredential(), ListingQuery{})
			return err
		})
		if err != nil {
			t.Fatalf("DoRead retryAfter: %v", err)
		}
		if calls.Load() != 2 {
			t.Fatalf("calls = %d, want 2", calls.Load())
		}
		if elapsed := time.Since(start); elapsed < 5*time.Millisecond {
			t.Fatalf("expected to wait for Retry-After, elapsed=%v", elapsed)
		}
	})
}

func errorsIsDeadline(err error) bool {
	return err == context.DeadlineExceeded || strings.Contains(err.Error(), context.DeadlineExceeded.Error())
}
