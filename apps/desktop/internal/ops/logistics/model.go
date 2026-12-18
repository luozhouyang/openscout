package logistics

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

const (
	QuoteStatusAvailable = "available"
	QuoteStatusExpired   = "expired"
	QuoteStatusFailed    = "failed"
	QuoteStatusSelected  = "selected"
)

// RateProvider is a logistics channel adapter capable of returning shipping quotes.
type RateProvider interface {
	ProviderID() string
	Quote(ctx context.Context, req QuoteRequest) ([]Quote, error)
}

// QuoteRequest is the in-memory input passed to rate providers. It is never
// persisted locally.
type QuoteRequest struct {
	ID               string `json:"id"`
	OrderID          string `json:"orderId"`
	OriginJSON       string `json:"originJson"`
	DestinationJSON  string `json:"destinationJson"`
	WeightGrams      int64  `json:"weightGrams"`
	DimensionsJSON   string `json:"dimensionsJson"`
	RequirementsJSON string `json:"requirementsJson"`
}

// Quote is an in-memory shipping quote returned by the engine. Quotes live
// only in the response and the desktop UI memory cache.
type Quote struct {
	ID            string `json:"id"`
	RequestID     string `json:"requestId"`
	Provider      string `json:"provider"`
	ServiceCode   string `json:"serviceCode"`
	CarrierName   string `json:"carrierName"`
	Currency      string `json:"currency"`
	TotalMinor    int64  `json:"totalMinor"`
	BreakdownJSON string `json:"breakdownJson"`
	ETAMinDays    *int   `json:"etaMinDays"`
	ETAMaxDays    *int   `json:"etaMaxDays"`
	ValidUntil    string `json:"validUntil"`
	RawJSON       string `json:"rawJson"`
	Status        string `json:"status"`
	CreatedAt     string `json:"createdAt"`
	Warning       string `json:"warning,omitempty"`
}

// IsExpired reports whether a quote validity timestamp is expired at now.
// Empty or unparseable values are treated as expired so they are never
// selected by default.
func IsExpired(now time.Time, validUntil string) bool {
	validUntil = strings.TrimSpace(validUntil)
	if validUntil == "" {
		return true
	}
	parsed, err := time.Parse(time.RFC3339Nano, validUntil)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339, validUntil)
		if err != nil {
			return true
		}
	}
	return !now.Before(parsed)
}

func newID(prefix string) string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
	}
	return prefix + "_" + hex.EncodeToString(buf)
}
