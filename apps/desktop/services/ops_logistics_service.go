package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/logistics"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/order"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsQuoteRequest mirrors a shipping quote request.
type OpsQuoteRequest struct {
	ID               string `json:"id"`
	OrderID          string `json:"orderId"`
	OriginJSON       string `json:"originJson"`
	DestinationJSON  string `json:"destinationJson"`
	WeightGrams      int64  `json:"weightGrams"`
	DimensionsJSON   string `json:"dimensionsJson"`
	RequirementsJSON string `json:"requirementsJson"`
	Status           string `json:"status"`
	RequestedAt      string `json:"requestedAt"`
}

// OpsQuote mirrors a normalized shipping quote snapshot.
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
	CreatedAt     string `json:"createdAt"`
	Warning       string `json:"warning,omitempty"`
}

// OpsQuoteResult bundles a quote request with its sorted quotes.
type OpsQuoteResult struct {
	Request *OpsQuoteRequest `json:"request"`
	Quotes  []OpsQuote       `json:"quotes"`
}

// OpsLogisticsState is the complete logistics snapshot for an order.
type OpsLogisticsState struct {
	Request  *OpsQuoteRequest `json:"request"`
	Quotes   []OpsQuote       `json:"quotes"`
	Shipment *OpsShipment     `json:"shipment"`
}

// OpsShipment mirrors the single shipment record for an order.
type OpsShipment struct {
	ID                 string `json:"id"`
	OrderID            string `json:"orderId"`
	QuoteID            string `json:"quoteId"`
	Carrier            string `json:"carrier"`
	TrackingNumber     string `json:"trackingNumber"`
	Status             string `json:"status"`
	ShippedAt          string `json:"shippedAt"`
	ExternalSyncStatus string `json:"externalSyncStatus"`
	IdempotencyKey     string `json:"idempotencyKey"`
	LastError          string `json:"lastError"`
	CreatedAt          string `json:"createdAt"`
	UpdatedAt          string `json:"updatedAt"`
}

// OpsCreateQuoteRequestInput creates a quote request for an order and fans out
// to all configured rate providers.
type OpsCreateQuoteRequestInput struct {
	OrderID          string `json:"orderId"`
	OriginJSON       string `json:"originJson,omitempty"`
	DestinationJSON  string `json:"destinationJson,omitempty"`
	WeightGrams      int64  `json:"weightGrams"`
	DimensionsJSON   string `json:"dimensionsJson,omitempty"`
	RequirementsJSON string `json:"requirementsJson,omitempty"`
}

// OpsSelectQuoteInput selects a quote for an order and creates its shipment.
type OpsSelectQuoteInput struct {
	OrderID        string `json:"orderId,omitempty"`
	QuoteID        string `json:"quoteId"`
	Carrier        string `json:"carrier,omitempty"`
	TrackingNumber string `json:"trackingNumber,omitempty"`
	ShippedAt      string `json:"shippedAt,omitempty"`
}

// OpsSaveShipmentInput saves local shipment details without pushing to the
// platform.
type OpsSaveShipmentInput struct {
	OrderID            string `json:"orderId"`
	QuoteID            string `json:"quoteId,omitempty"`
	Carrier            string `json:"carrier,omitempty"`
	TrackingNumber     string `json:"trackingNumber,omitempty"`
	Status             string `json:"status,omitempty"`
	ShippedAt          string `json:"shippedAt,omitempty"`
	ExternalSyncStatus string `json:"externalSyncStatus,omitempty"`
}

// OpsLogisticsService exposes quote requests, quotes, shipments and fulfillment
// push to Wails.
type OpsLogisticsService struct {
	repo      *logistics.Repository
	orderRepo *order.Repository
	storeRepo *store.Repository
	engine    *logistics.Engine
	db        *sql.DB
	deps      opsChannelDeps
	pushMu    sync.Mutex
	pushLocks map[string]*sync.Mutex
}

// OpsLogisticsServiceOptions configures OpsLogisticsService.
type OpsLogisticsServiceOptions struct {
	DB        *sql.DB
	Engine    *logistics.Engine
	Providers []logistics.RateProvider
	OpsChannelOptions
}

// NewOpsLogisticsService creates a logistics service with default options.
func NewOpsLogisticsService(db *sql.DB) *OpsLogisticsService {
	return NewOpsLogisticsServiceWithOptions(OpsLogisticsServiceOptions{DB: db})
}

// NewOpsLogisticsServiceWithOptions creates a logistics service with injectable
// rate providers, channel adapters, token storage and clock.
func NewOpsLogisticsServiceWithOptions(opts OpsLogisticsServiceOptions) *OpsLogisticsService {
	engine := opts.Engine
	if engine == nil {
		engine = logistics.NewEngine(opts.Providers)
	}
	return &OpsLogisticsService{
		repo:      logistics.New(opts.DB),
		orderRepo: order.New(opts.DB),
		storeRepo: store.New(opts.DB),
		engine:    engine,
		db:        opts.DB,
		deps:      newOpsChannelDeps(opts.OpsChannelOptions),
	}
}

func opsToQuoteRequest(req logistics.QuoteRequest) *OpsQuoteRequest {
	return &OpsQuoteRequest{
		ID:               req.ID,
		OrderID:          req.OrderID,
		OriginJSON:       req.OriginJSON,
		DestinationJSON:  req.DestinationJSON,
		WeightGrams:      req.WeightGrams,
		DimensionsJSON:   req.DimensionsJSON,
		RequirementsJSON: req.RequirementsJSON,
		Status:           req.Status,
		RequestedAt:      req.RequestedAt,
	}
}

func opsToQuote(quote logistics.Quote) OpsQuote {
	warning := quote.Warning
	if warning == "" && quote.Status == logistics.QuoteStatusFailed && strings.TrimSpace(quote.RawJSON) != "" {
		var raw struct {
			Warning string `json:"warning"`
		}
		if err := json.Unmarshal([]byte(quote.RawJSON), &raw); err == nil {
			warning = raw.Warning
		}
	}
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
		CreatedAt:     quote.CreatedAt,
		Warning:       warning,
	}
}

func opsToShipment(shipment logistics.Shipment) OpsShipment {
	return OpsShipment{
		ID:                 shipment.ID,
		OrderID:            shipment.OrderID,
		QuoteID:            shipment.QuoteID,
		Carrier:            shipment.Carrier,
		TrackingNumber:     shipment.TrackingNumber,
		Status:             shipment.Status,
		ShippedAt:          shipment.ShippedAt,
		ExternalSyncStatus: shipment.ExternalSyncStatus,
		IdempotencyKey:     shipment.IdempotencyKey,
		LastError:          shipment.LastError,
		CreatedAt:          shipment.CreatedAt,
		UpdatedAt:          shipment.UpdatedAt,
	}
}

func (s *OpsLogisticsService) ensureOrderExists(ctx context.Context, orderID string) error {
	if s.orderRepo == nil {
		return apperr.New(apperr.CodeInternal, "ops orders repository is not configured")
	}
	if _, err := s.orderRepo.GetOrder(ctx, orderID); err != nil {
		if isOpsNotFound(err) {
			return apperr.New(apperr.CodeNotFound, "order not found", apperr.WithContext(map[string]any{"orderId": orderID}))
		}
		return opsWrapError(err)
	}
	return nil
}

// CreateQuoteRequest persists a quote request, runs the quote engine and saves
// the resulting snapshots.
func (s *OpsLogisticsService) CreateQuoteRequest(input OpsCreateQuoteRequestInput) (OpsQuoteResult, error) {
	if s == nil || s.repo == nil {
		return OpsQuoteResult{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	orderID := strings.TrimSpace(input.OrderID)
	if orderID == "" {
		return OpsQuoteResult{}, invalidInput("orderId is required")
	}
	if input.WeightGrams <= 0 {
		return OpsQuoteResult{}, invalidInput("weightGrams must be greater than 0")
	}
	if err := s.ensureOrderExists(ctx, orderID); err != nil {
		return OpsQuoteResult{}, err
	}
	if s.engine == nil || !s.engine.HasProviders() {
		return OpsQuoteResult{}, apperr.New(
			integration.CodeCapabilityUnavailable,
			"no shipping rate providers configured",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"capability": "shipping_rate_quote"}),
		)
	}
	req, err := s.repo.CreateRequest(ctx, logistics.QuoteRequest{
		OrderID:          orderID,
		OriginJSON:       input.OriginJSON,
		DestinationJSON:  input.DestinationJSON,
		WeightGrams:      input.WeightGrams,
		DimensionsJSON:   input.DimensionsJSON,
		RequirementsJSON: input.RequirementsJSON,
	})
	if err != nil {
		return OpsQuoteResult{}, opsWrapError(err)
	}
	quotes, err := s.engine.QuoteAll(ctx, *req)
	if err != nil {
		return OpsQuoteResult{}, opsWrapError(err)
	}
	if err := s.repo.SaveQuotes(ctx, quotes); err != nil {
		return OpsQuoteResult{}, opsWrapError(err)
	}
	stored, err := s.repo.ListQuotes(ctx, req.ID)
	if err != nil {
		return OpsQuoteResult{}, opsWrapError(err)
	}
	result := OpsQuoteResult{Request: opsToQuoteRequest(*req), Quotes: make([]OpsQuote, 0, len(stored))}
	for _, quote := range stored {
		result.Quotes = append(result.Quotes, opsToQuote(quote))
	}
	return result, nil
}

// ListQuotes returns the latest request and its quotes for an order id, or the
// request identified directly by a quote request id.
func (s *OpsLogisticsService) ListQuotes(input OpsIDInput) (OpsQuoteResult, error) {
	if s == nil || s.repo == nil {
		return OpsQuoteResult{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsQuoteResult{}, invalidInput("id is required")
	}
	request, err := s.findQuoteRequestByID(ctx, id)
	if err != nil {
		return OpsQuoteResult{}, err
	}
	if request == nil {
		latest, err := s.repo.GetLatestRequestForOrder(ctx, id)
		if err == nil {
			request = latest
		} else if errors.Is(err, sql.ErrNoRows) {
			if err := s.ensureOrderExists(ctx, id); err != nil {
				return OpsQuoteResult{}, err
			}
			return OpsQuoteResult{Quotes: make([]OpsQuote, 0)}, nil
		} else {
			return OpsQuoteResult{}, opsWrapError(err)
		}
	}
	quotes, err := s.repo.ListQuotes(ctx, request.ID)
	if err != nil {
		return OpsQuoteResult{}, opsWrapError(err)
	}
	result := OpsQuoteResult{Request: opsToQuoteRequest(*request), Quotes: make([]OpsQuote, 0, len(quotes))}
	for _, quote := range quotes {
		result.Quotes = append(result.Quotes, opsToQuote(quote))
	}
	return result, nil
}

// GetLogisticsState returns the latest quote request, its quotes and the
// existing shipment for an order id.
func (s *OpsLogisticsService) GetLogisticsState(input OpsIDInput) (OpsLogisticsState, error) {
	if s == nil || s.repo == nil {
		return OpsLogisticsState{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	orderID := strings.TrimSpace(input.ID)
	if orderID == "" {
		return OpsLogisticsState{}, invalidInput("id is required")
	}
	if err := s.ensureOrderExists(ctx, orderID); err != nil {
		return OpsLogisticsState{}, err
	}
	state := OpsLogisticsState{Quotes: make([]OpsQuote, 0)}
	request, err := s.repo.GetLatestRequestForOrder(ctx, orderID)
	if err == nil {
		state.Request = opsToQuoteRequest(*request)
		quotes, err := s.repo.ListQuotes(ctx, request.ID)
		if err != nil {
			return OpsLogisticsState{}, opsWrapError(err)
		}
		state.Quotes = make([]OpsQuote, 0, len(quotes))
		for _, quote := range quotes {
			state.Quotes = append(state.Quotes, opsToQuote(quote))
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return OpsLogisticsState{}, opsWrapError(err)
	}
	shipment, err := s.repo.GetShipmentByOrder(ctx, orderID)
	if err == nil {
		converted := opsToShipment(*shipment)
		state.Shipment = &converted
	} else if !errors.Is(err, sql.ErrNoRows) {
		return OpsLogisticsState{}, opsWrapError(err)
	}
	return state, nil
}

func (s *OpsLogisticsService) findQuoteRequestByID(ctx context.Context, id string) (*logistics.QuoteRequest, error) {
	if s.db == nil {
		return nil, nil
	}
	var req logistics.QuoteRequest
	err := s.db.QueryRowContext(ctx, `
		SELECT id, order_id, origin_json, destination_json, weight_grams,
			dimensions_json, requirements_json, status, requested_at
		FROM shipping_quote_requests WHERE id = ?`, id,
	).Scan(
		&req.ID, &req.OrderID, &req.OriginJSON, &req.DestinationJSON, &req.WeightGrams,
		&req.DimensionsJSON, &req.RequirementsJSON, &req.Status, &req.RequestedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, internalError(err)
	}
	return &req, nil
}

// SelectQuote marks a non-expired quote selected and creates/updates the single
// shipment for its order. The repository performs selection, deselection,
// shipment upsert and audit writes in one transaction.
func (s *OpsLogisticsService) SelectQuote(input OpsSelectQuoteInput) (OpsShipment, error) {
	if s == nil || s.repo == nil {
		return OpsShipment{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	quoteID := strings.TrimSpace(input.QuoteID)
	if quoteID == "" {
		return OpsShipment{}, invalidInput("quoteId is required")
	}
	saved, err := s.repo.SelectQuote(ctx, logistics.SelectQuoteInput{
		QuoteID:        quoteID,
		OrderID:        strings.TrimSpace(input.OrderID),
		Carrier:        strings.TrimSpace(input.Carrier),
		TrackingNumber: strings.TrimSpace(input.TrackingNumber),
		ShippedAt:      strings.TrimSpace(input.ShippedAt),
	})
	if err != nil {
		return OpsShipment{}, opsWrapError(err)
	}
	return opsToShipment(*saved), nil
}

func opsValidShipmentStatus(status string) bool {
	switch status {
	case "pending", "shipped", "delivered", "cancelled":
		return true
	default:
		return false
	}
}

// SaveShipment stores local carrier and tracking details without pushing to the
// platform. Server-controlled sync state and quote ownership are validated so
// callers cannot forge a synced shipment or attach another order's quote.
func (s *OpsLogisticsService) SaveShipment(input OpsSaveShipmentInput) (OpsShipment, error) {
	if s == nil || s.repo == nil {
		return OpsShipment{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	orderID := strings.TrimSpace(input.OrderID)
	if orderID == "" {
		return OpsShipment{}, invalidInput("orderId is required")
	}
	if err := s.ensureOrderExists(ctx, orderID); err != nil {
		return OpsShipment{}, err
	}
	status := strings.ToLower(strings.TrimSpace(input.Status))
	if status != "" && !opsValidShipmentStatus(status) {
		return OpsShipment{}, invalidInput("invalid shipment status")
	}
	syncStatus := strings.ToLower(strings.TrimSpace(input.ExternalSyncStatus))
	switch syncStatus {
	case "", logistics.ShipmentSyncNotSynced, "failed":
	default:
		return OpsShipment{}, invalidInput("externalSyncStatus is controlled by the server")
	}
	quoteID := strings.TrimSpace(input.QuoteID)
	if quoteID != "" {
		if s.db == nil {
			return OpsShipment{}, apperr.New(apperr.CodeInternal, "ops logistics database is not configured")
		}
		var quoteOrderID string
		err := s.db.QueryRowContext(ctx, `
			SELECT r.order_id FROM shipping_quotes q
			JOIN shipping_quote_requests r ON r.id = q.request_id
			WHERE q.id = ?`, quoteID,
		).Scan(&quoteOrderID)
		if errors.Is(err, sql.ErrNoRows) {
			return OpsShipment{}, apperr.New(apperr.CodeNotFound, "quote not found", apperr.WithContext(map[string]any{"quoteId": quoteID}))
		}
		if err != nil {
			return OpsShipment{}, internalError(err)
		}
		if quoteOrderID != orderID {
			return OpsShipment{}, invalidInput("quoteId does not belong to order")
		}
	}
	saved, err := s.repo.UpsertShipment(ctx, logistics.Shipment{
		OrderID:            orderID,
		QuoteID:            quoteID,
		Carrier:            strings.TrimSpace(input.Carrier),
		TrackingNumber:     strings.TrimSpace(input.TrackingNumber),
		Status:             status,
		ShippedAt:          strings.TrimSpace(input.ShippedAt),
		ExternalSyncStatus: syncStatus,
	})
	if err != nil {
		return OpsShipment{}, opsWrapError(err)
	}
	return opsToShipment(*saved), nil
}

func (s *OpsLogisticsService) pushLockFor(orderID string) *sync.Mutex {
	s.pushMu.Lock()
	defer s.pushMu.Unlock()
	if s.pushLocks == nil {
		s.pushLocks = make(map[string]*sync.Mutex)
	}
	lock, ok := s.pushLocks[orderID]
	if !ok {
		lock = &sync.Mutex{}
		s.pushLocks[orderID] = lock
	}
	return lock
}

// PushShipment pushes local fulfillment details to the official platform API.
// A shipment already marked synced is returned without calling the adapter
// again, preventing duplicate fulfillment pushes. Concurrent pushes for the
// same order are serialized and the remote state is rechecked under the lock.
func (s *OpsLogisticsService) PushShipment(input OpsIDInput) (OpsShipment, error) {
	if s == nil || s.repo == nil {
		return OpsShipment{}, apperr.New(apperr.CodeInternal, "ops logistics service is not configured")
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsShipment{}, invalidInput("id is required")
	}
	shipment, err := s.findShipment(ctx, id)
	if err != nil {
		return OpsShipment{}, err
	}
	lock := s.pushLockFor(shipment.OrderID)
	lock.Lock()
	defer lock.Unlock()
	latest, err := s.repo.GetShipmentByOrder(ctx, shipment.OrderID)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsShipment{}, apperr.New(apperr.CodeNotFound, "shipment not found", apperr.WithContext(map[string]any{"id": id}))
		}
		return OpsShipment{}, opsWrapError(err)
	}
	shipment = latest
	if shipment.ExternalSyncStatus == "synced" {
		return opsToShipment(*shipment), nil
	}
	if strings.TrimSpace(shipment.TrackingNumber) == "" {
		return OpsShipment{}, invalidInput("trackingNumber is required")
	}
	if strings.TrimSpace(shipment.Carrier) == "" {
		return OpsShipment{}, invalidInput("carrier is required")
	}
	orderRecord, err := s.orderRepo.GetOrder(ctx, shipment.OrderID)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsShipment{}, apperr.New(apperr.CodeNotFound, "order not found", apperr.WithContext(map[string]any{"orderId": shipment.OrderID}))
		}
		return OpsShipment{}, opsWrapError(err)
	}
	conn, err := s.storeRepo.GetConnection(ctx, orderRecord.ConnectionID)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsShipment{}, apperr.New(apperr.CodeNotFound, "connection not found", apperr.WithContext(map[string]any{"connectionId": orderRecord.ConnectionID}))
		}
		return OpsShipment{}, opsWrapError(err)
	}
	adapter, err := s.deps.adapterFor(conn.Platform)
	if err != nil {
		return OpsShipment{}, err
	}
	if !adapter.Capabilities().FulfillmentWrite {
		return OpsShipment{}, integration.CapabilityUnavailableError("fulfillmentWrite")
	}
	cred, err := s.deps.credentialFor(ctx, conn)
	if err != nil {
		return OpsShipment{}, err
	}
	pushErr := adapter.PushFulfillment(ctx, cred, integration.ExternalOrderRef{
		ExternalOrderID: orderRecord.ExternalOrderID,
	}, integration.Shipment{
		ID:                 shipment.ID,
		OrderID:            shipment.OrderID,
		QuoteID:            shipment.QuoteID,
		Carrier:            shipment.Carrier,
		TrackingNumber:     shipment.TrackingNumber,
		Status:             shipment.Status,
		ShippedAt:          shipment.ShippedAt,
		ExternalSyncStatus: shipment.ExternalSyncStatus,
		IdempotencyKey:     shipment.IdempotencyKey,
		LastError:          shipment.LastError,
	})
	if pushErr != nil {
		var updateErr error
		if _, err := s.repo.UpsertShipment(ctx, logistics.Shipment{
			OrderID:            shipment.OrderID,
			ExternalSyncStatus: "failed",
			LastError:          pushErr.Error(),
		}); err != nil {
			updateErr = opsWrapError(err)
		}
		auditErr := s.recordShipmentAudit(ctx, shipment, "shipment.push_failed", map[string]any{
			"orderId":            shipment.OrderID,
			"carrier":            shipment.Carrier,
			"externalSyncStatus": "failed",
			"error":              pushErr.Error(),
		})
		resultErr := opsWrapError(pushErr)
		if updateErr != nil {
			resultErr = errors.Join(resultErr, updateErr)
		}
		if auditErr != nil {
			resultErr = errors.Join(resultErr, auditErr)
		}
		return OpsShipment{}, resultErr
	}
	now := s.deps.nowUTC().Format(time.RFC3339)
	shippedAt := shipment.ShippedAt
	if strings.TrimSpace(shippedAt) == "" {
		shippedAt = now
	}
	saved, err := s.repo.UpsertShipment(ctx, logistics.Shipment{
		OrderID:            shipment.OrderID,
		Status:             "shipped",
		ShippedAt:          shippedAt,
		ExternalSyncStatus: "synced",
	})
	if err != nil {
		return OpsShipment{}, opsWrapError(err)
	}
	if err := s.recordShipmentAudit(ctx, saved, "shipment.pushed", map[string]any{
		"orderId":            saved.OrderID,
		"carrier":            saved.Carrier,
		"externalSyncStatus": saved.ExternalSyncStatus,
	}); err != nil {
		return OpsShipment{}, err
	}
	return opsToShipment(*saved), nil
}

func (s *OpsLogisticsService) findShipment(ctx context.Context, id string) (*logistics.Shipment, error) {
	shipment, err := s.repo.GetShipmentByOrder(ctx, id)
	if err == nil {
		return shipment, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, opsWrapError(err)
	}
	if s.db == nil {
		return nil, apperr.New(apperr.CodeInternal, "ops logistics database is not configured")
	}
	var orderID string
	err = s.db.QueryRowContext(ctx, "SELECT order_id FROM shipments WHERE id = ?", id).Scan(&orderID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, apperr.New(apperr.CodeNotFound, "shipment not found", apperr.WithContext(map[string]any{"id": id}))
	}
	if err != nil {
		return nil, internalError(err)
	}
	found, err := s.repo.GetShipmentByOrder(ctx, orderID)
	if err != nil {
		if isOpsNotFound(err) {
			return nil, apperr.New(apperr.CodeNotFound, "shipment not found", apperr.WithContext(map[string]any{"id": id}))
		}
		return nil, opsWrapError(err)
	}
	return found, nil
}

func (s *OpsLogisticsService) recordShipmentAudit(ctx context.Context, shipment *logistics.Shipment, action string, payload map[string]any) error {
	if s.storeRepo == nil || shipment == nil {
		return nil
	}
	if err := s.storeRepo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "shipment",
		AggregateID:   shipment.ID,
		Action:        action,
		PayloadJSON:   opsAuditPayload(payload),
		CreatedAt:     s.deps.nowUTC().Format(time.RFC3339),
	}); err != nil {
		return opsWrapError(err)
	}
	return nil
}
