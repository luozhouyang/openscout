package services

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsProduct mirrors a locally synchronized platform listing.
type OpsProduct struct {
	ID                 string  `json:"id"`
	ConnectionID       string  `json:"connectionId"`
	ExternalListingID  string  `json:"externalListingId"`
	Title              string  `json:"title"`
	Status             string  `json:"status"`
	PriceMinor         int64   `json:"priceMinor"`
	Currency           string  `json:"currency"`
	SelectionProductID *string `json:"selectionProductId"`
	RawSnapshotJSON    string  `json:"rawSnapshotJson"`
	SyncedAt           string  `json:"syncedAt"`
	CreatedAt          string  `json:"createdAt"`
	UpdatedAt          string  `json:"updatedAt"`
}

// OpsProductListInput filters and paginates product listings.
type OpsProductListInput struct {
	ConnectionID string `json:"connectionId,omitempty"`
	Status       string `json:"status,omitempty"`
	Query        string `json:"query,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Offset       int    `json:"offset,omitempty"`
}

// OpsProductListResult is the list response for products.
type OpsProductListResult struct {
	Products []OpsProduct `json:"products"`
}

// OpsUpdateProductInput updates locally editable listing fields.
type OpsUpdateProductInput struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	PriceMinor int64  `json:"priceMinor"`
}

// OpsProductsService exposes synchronized products to Wails.
type OpsProductsService struct {
	repo      *catalog.Repository
	storeRepo *store.Repository
	db        *sql.DB
	deps      opsChannelDeps
}

// OpsProductsServiceOptions configures OpsProductsService.
type OpsProductsServiceOptions struct {
	DB *sql.DB
	OpsChannelOptions
}

// NewOpsProductsService creates a products service with default options.
func NewOpsProductsService(db *sql.DB) *OpsProductsService {
	return NewOpsProductsServiceWithOptions(OpsProductsServiceOptions{DB: db})
}

// NewOpsProductsServiceWithOptions creates a products service with injectable
// channel adapters, token storage and clock.
func NewOpsProductsServiceWithOptions(opts OpsProductsServiceOptions) *OpsProductsService {
	return &OpsProductsService{
		repo:      catalog.New(opts.DB),
		storeRepo: store.New(opts.DB),
		db:        opts.DB,
		deps:      newOpsChannelDeps(opts.OpsChannelOptions),
	}
}

func opsToProduct(p catalog.Product) OpsProduct {
	return OpsProduct{
		ID:                 p.ID,
		ConnectionID:       p.ConnectionID,
		ExternalListingID:  p.ExternalListingID,
		Title:              p.Title,
		Status:             p.Status,
		PriceMinor:         p.PriceMinor,
		Currency:           p.Currency,
		SelectionProductID: p.SelectionProductID,
		RawSnapshotJSON:    p.RawSnapshotJSON,
		SyncedAt:           p.SyncedAt,
		CreatedAt:          p.CreatedAt,
		UpdatedAt:          p.UpdatedAt,
	}
}

// ListProducts lists locally stored ops products.
func (s *OpsProductsService) ListProducts(input OpsProductListInput) (OpsProductListResult, error) {
	if s == nil || s.repo == nil {
		return OpsProductListResult{}, apperr.New(apperr.CodeInternal, "ops products service is not configured")
	}
	if input.Limit < 0 {
		return OpsProductListResult{}, invalidInput("limit must be >= 0")
	}
	if input.Offset < 0 {
		return OpsProductListResult{}, invalidInput("offset must be >= 0")
	}
	products, err := s.repo.ListProducts(context.Background(), catalog.ProductFilter{
		ConnectionID: input.ConnectionID,
		Status:       input.Status,
		Query:        input.Query,
		Limit:        input.Limit,
		Offset:       input.Offset,
	})
	if err != nil {
		return OpsProductListResult{}, opsWrapError(err)
	}
	result := OpsProductListResult{Products: make([]OpsProduct, 0, len(products))}
	for _, product := range products {
		result.Products = append(result.Products, opsToProduct(product))
	}
	return result, nil
}

// UpdateProduct pushes supported listing edits to the platform adapter, then
// updates the local record and records an audit event. If the upstream call
// fails, the local record is left untouched.
func (s *OpsProductsService) UpdateProduct(input OpsUpdateProductInput) (OpsProduct, error) {
	if s == nil || s.repo == nil {
		return OpsProduct{}, apperr.New(apperr.CodeInternal, "ops products service is not configured")
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return OpsProduct{}, invalidInput("id is required")
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return OpsProduct{}, invalidInput("title is required")
	}
	if input.PriceMinor < 0 {
		return OpsProduct{}, invalidInput("priceMinor must be >= 0")
	}
	product, err := s.repo.GetProduct(ctx, id)
	if err != nil {
		return OpsProduct{}, opsWrapError(err)
	}
	conn, err := s.storeRepo.GetConnection(ctx, product.ConnectionID)
	if err != nil {
		if isOpsNotFound(err) {
			return OpsProduct{}, apperr.New(apperr.CodeNotFound, "connection not found")
		}
		return OpsProduct{}, opsWrapError(err)
	}
	adapter, err := s.deps.adapterFor(conn.Platform)
	if err != nil {
		return OpsProduct{}, err
	}
	if !adapter.Capabilities().ProductsWrite {
		return OpsProduct{}, integration.CapabilityUnavailableError("productsWrite")
	}
	cred, err := s.deps.credentialFor(ctx, conn)
	if err != nil {
		return OpsProduct{}, err
	}
	// Non-positive price means "not provided": preserve the existing local
	// price and omit the price field from the upstream update.
	effectivePrice := input.PriceMinor
	if effectivePrice == 0 {
		effectivePrice = product.PriceMinor
	}
	update := integration.ListingUpdate{
		ExternalID: product.ExternalListingID,
		Title:      title,
		PriceMinor: effectivePrice,
		Currency:   product.Currency,
	}
	if err := adapter.UpdateListing(ctx, cred, update); err != nil {
		auditErr := s.recordUpdateAudit(ctx, product, "product.update_failed", map[string]any{
			"connectionId": product.ConnectionID,
			"title":        title,
			"priceMinor":   effectivePrice,
			"error":        err.Error(),
		})
		wrapped := opsWrapError(err)
		if auditErr != nil {
			return OpsProduct{}, errors.Join(wrapped, auditErr)
		}
		return OpsProduct{}, wrapped
	}
	saved, err := s.repo.UpdateProductLocal(ctx, id, title, effectivePrice)
	if err != nil {
		return OpsProduct{}, opsWrapError(err)
	}
	if err := s.recordUpdateAudit(ctx, saved, "product.updated", map[string]any{
		"connectionId": saved.ConnectionID,
		"title":        saved.Title,
		"priceMinor":   saved.PriceMinor,
	}); err != nil {
		return OpsProduct{}, err
	}
	return opsToProduct(*saved), nil
}

func (s *OpsProductsService) recordUpdateAudit(ctx context.Context, product *catalog.Product, action string, payload map[string]any) error {
	if s.storeRepo == nil || product == nil {
		return nil
	}
	if err := s.storeRepo.RecordAudit(ctx, store.AuditEvent{
		ID:            opsNewID("audit"),
		Workspace:     "ops",
		AggregateType: "ops_product",
		AggregateID:   product.ID,
		Action:        action,
		PayloadJSON:   opsAuditPayload(payload),
		CreatedAt:     s.deps.nowUTC().Format(time.RFC3339),
	}); err != nil {
		return opsWrapError(err)
	}
	return nil
}
