package services

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/logistics"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsQuoteRequestInput carries in-memory shipping quote inputs. ConnectionID
// and ExternalOrderID are optional context only and are never persisted.
type OpsQuoteRequestInput struct {
	ConnectionID     string `json:"connectionId,omitempty"`
	ExternalOrderID  string `json:"externalOrderId,omitempty"`
	WeightGrams      int64  `json:"weightGrams"`
	OriginJSON       string `json:"originJson,omitempty"`
	DestinationJSON  string `json:"destinationJson,omitempty"`
	DimensionsJSON   string `json:"dimensionsJson,omitempty"`
	RequirementsJSON string `json:"requirementsJson,omitempty"`
}

// OpsQuoteRequest mirrors the in-memory quote request echoed in the response.
type OpsQuoteRequest struct {
	ID               string `json:"id"`
	RequestedAt      string `json:"requestedAt"`
	WeightGrams      int64  `json:"weightGrams"`
	OriginJSON       string `json:"originJson"`
	DestinationJSON  string `json:"destinationJson"`
	DimensionsJSON   string `json:"dimensionsJson"`
	RequirementsJSON string `json:"requirementsJson"`
}

// OpsQuote is one in-memory shipping quote returned by a provider.
type OpsQuote struct {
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
	Warning       string `json:"warning"`
}

// OpsQuoteResult pairs the echoed request with live provider quotes.
type OpsQuoteResult struct {
	Request OpsQuoteRequest `json:"request"`
	Quotes  []OpsQuote      `json:"quotes"`
}

// OpsPushFulfillmentInput pushes shipment tracking directly to the platform.
type OpsPushFulfillmentInput struct {
	ConnectionID    string `json:"connectionId"`
	ExternalOrderID string `json:"externalOrderId"`
	Carrier         string `json:"carrier"`
	TrackingNumber  string `json:"trackingNumber"`
	IdempotencyKey  string `json:"idempotencyKey,omitempty"`
}

// OpsFulfillmentResult reports the result of a live fulfillment push.
type OpsFulfillmentResult struct {
	ConnectionID    string `json:"connectionId"`
	ExternalOrderID string `json:"externalOrderId"`
	Platform        string `json:"platform"`
	Carrier         string `json:"carrier"`
	TrackingNumber  string `json:"trackingNumber"`
	Synced          bool   `json:"synced"`
}

// OpsLogisticsServiceOptions configures the live logistics service.
type OpsLogisticsServiceOptions struct {
	OpsChannelOptions
	Providers       []logistics.RateProvider
	Engine          *logistics.Engine
	ProviderTimeout time.Duration
}

// OpsLogisticsService quotes shipments in memory and pushes fulfillment live.
type OpsLogisticsService struct {
	rt     *opsRuntime
	engine *logistics.Engine
}

// NewOpsLogisticsServiceWithOptions creates a live logistics service.
func NewOpsLogisticsServiceWithOptions(opts OpsLogisticsServiceOptions) *OpsLogisticsService {
	engine := opts.Engine
	if engine == nil {
		engine = logistics.NewEngine(opts.Providers)
	}
	if opts.ProviderTimeout > 0 {
		engine.SetProviderTimeout(opts.ProviderTimeout)
	}
	return &OpsLogisticsService{
		rt:     newOpsRuntime(opts.OpsChannelOptions),
		engine: engine,
	}
}

// CreateQuoteRequest requests shipping quotes concurrently from all configured
// providers. No request or quote rows are persisted.
func (s *OpsLogisticsService) CreateQuoteRequest(input OpsQuoteRequestInput) (OpsQuoteResult, error) {
	if input.WeightGrams <= 0 {
		return OpsQuoteResult{}, apperr.New(
			apperr.CodeInvalidInput,
			"weightGrams must be greater than 0",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"weightGrams": input.WeightGrams}),
		)
	}
	if err := opsRTValidateOptionalJSON("originJson", input.OriginJSON); err != nil {
		return OpsQuoteResult{}, err
	}
	if err := opsRTValidateOptionalJSON("destinationJson", input.DestinationJSON); err != nil {
		return OpsQuoteResult{}, err
	}
	if err := opsRTValidateOptionalJSON("dimensionsJson", input.DimensionsJSON); err != nil {
		return OpsQuoteResult{}, err
	}
	if err := opsRTValidateOptionalJSON("requirementsJson", input.RequirementsJSON); err != nil {
		return OpsQuoteResult{}, err
	}
	if s == nil || s.engine == nil || !s.engine.HasProviders() {
		return OpsQuoteResult{}, apperr.New(
			integration.CodeCapabilityUnavailable,
			"no shipping rate providers configured",
			apperr.WithRetryable(false),
		)
	}
	requestID := opsRTNewID("quote_req")
	requestedAt := time.Now().UTC().Format(time.RFC3339)
	if s.rt != nil {
		requestedAt = s.rt.nowUTC()
	}
	engineReq := logistics.QuoteRequest{
		ID:               requestID,
		OrderID:          strings.TrimSpace(input.ExternalOrderID),
		OriginJSON:       input.OriginJSON,
		DestinationJSON:  input.DestinationJSON,
		WeightGrams:      input.WeightGrams,
		DimensionsJSON:   input.DimensionsJSON,
		RequirementsJSON: input.RequirementsJSON,
	}
	quotes, err := s.engine.QuoteAll(context.Background(), engineReq)
	if err != nil {
		return OpsQuoteResult{}, opsRTWrapError(err)
	}
	mapped := make([]OpsQuote, 0, len(quotes))
	for _, quote := range quotes {
		mapped = append(mapped, opsRTToQuote(quote))
	}
	return OpsQuoteResult{
		Request: OpsQuoteRequest{
			ID:               requestID,
			RequestedAt:      requestedAt,
			WeightGrams:      input.WeightGrams,
			OriginJSON:       input.OriginJSON,
			DestinationJSON:  input.DestinationJSON,
			DimensionsJSON:   input.DimensionsJSON,
			RequirementsJSON: input.RequirementsJSON,
		},
		Quotes: mapped,
	}, nil
}

// PushFulfillment pushes tracking information directly to the platform. It is
// never persisted locally and failures are surfaced to the caller.
func (s *OpsLogisticsService) PushFulfillment(input OpsPushFulfillmentInput) (OpsFulfillmentResult, error) {
	connectionID := strings.TrimSpace(input.ConnectionID)
	if connectionID == "" {
		return OpsFulfillmentResult{}, opsRTInvalidInput("connectionId is required")
	}
	externalOrderID := strings.TrimSpace(input.ExternalOrderID)
	if externalOrderID == "" {
		return OpsFulfillmentResult{}, opsRTInvalidInput("externalOrderId is required")
	}
	carrier := strings.TrimSpace(input.Carrier)
	if carrier == "" {
		return OpsFulfillmentResult{}, opsRTInvalidInput("carrier is required")
	}
	trackingNumber := strings.TrimSpace(input.TrackingNumber)
	if trackingNumber == "" {
		return OpsFulfillmentResult{}, opsRTInvalidInput("trackingNumber is required")
	}
	idempotencyKey := strings.TrimSpace(input.IdempotencyKey)
	if idempotencyKey == "" {
		idempotencyKey = connectionID + ":" + externalOrderID
	}
	ctx := context.Background()
	return opsRTWrite(ctx, s.runtime(), connectionID, "fulfillment", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsFulfillmentResult, error) {
		if !opsRTConnectionCapability(conn, "fulfillmentWrite") {
			return OpsFulfillmentResult{}, integration.CapabilityUnavailableError("fulfillmentWrite")
		}
		if err := adapter.PushFulfillment(callCtx, cred, externalOrderID, integration.FulfillmentInput{
			Carrier:        carrier,
			TrackingNumber: trackingNumber,
			IdempotencyKey: idempotencyKey,
		}); err != nil {
			return OpsFulfillmentResult{}, err
		}
		platform := conn.Platform
		if strings.TrimSpace(platform) == "" {
			platform = adapter.Platform()
		}
		return OpsFulfillmentResult{
			ConnectionID:    conn.ID,
			ExternalOrderID: externalOrderID,
			Platform:        platform,
			Carrier:         carrier,
			TrackingNumber:  trackingNumber,
			Synced:          true,
		}, nil
	})
}

func (s *OpsLogisticsService) runtime() *opsRuntime {
	if s == nil {
		return nil
	}
	return s.rt
}

func opsRTValidateOptionalJSON(field, value string) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	if !json.Valid([]byte(trimmed)) {
		return apperr.New(
			apperr.CodeInvalidInput,
			field+" must be valid JSON",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"field": field}),
		)
	}
	return nil
}

func opsRTToQuote(quote logistics.Quote) OpsQuote {
	return OpsQuote{
		ID:            quote.ID,
		RequestID:     quote.RequestID,
		Provider:      quote.Provider,
		ServiceCode:   quote.ServiceCode,
		CarrierName:   quote.CarrierName,
		Currency:      quote.Currency,
		TotalMinor:    quote.TotalMinor,
		BreakdownJSON: quote.BreakdownJSON,
		ETAMinDays:    quote.ETAMinDays,
		ETAMaxDays:    quote.ETAMaxDays,
		ValidUntil:    quote.ValidUntil,
		RawJSON:       quote.RawJSON,
		Status:        quote.Status,
		Warning:       quote.Warning,
	}
}
