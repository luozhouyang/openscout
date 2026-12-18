package services

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/order"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/supplier"
)

// OpsSupplier mirrors a lightweight local supplier record.
type OpsSupplier struct {
	ID                   string  `json:"id"`
	Name                 string  `json:"name"`
	Platform             *string `json:"platform"`
	URL                  *string `json:"url"`
	Country              *string `json:"country"`
	Contact              *string `json:"contact"`
	MinimumOrderQuantity *int    `json:"minimumOrderQuantity"`
	LeadTimeDays         *int    `json:"leadTimeDays"`
	VerificationStatus   string  `json:"verificationStatus"`
	VerifiedAt           *string `json:"verifiedAt"`
	MetadataJSON         string  `json:"metadataJson"`
	CreatedAt            string  `json:"createdAt"`
}

// OpsSupplierListResult is the list response for suppliers.
type OpsSupplierListResult struct {
	Suppliers []OpsSupplier `json:"suppliers"`
}

// OpsSaveSupplierInput creates or updates a supplier.
type OpsSaveSupplierInput struct {
	ID                   string `json:"id,omitempty"`
	Name                 string `json:"name"`
	Platform             string `json:"platform,omitempty"`
	URL                  string `json:"url,omitempty"`
	Country              string `json:"country,omitempty"`
	Contact              string `json:"contact,omitempty"`
	MinimumOrderQuantity *int   `json:"minimumOrderQuantity,omitempty"`
	LeadTimeDays         *int   `json:"leadTimeDays,omitempty"`
	VerificationStatus   string `json:"verificationStatus,omitempty"`
	VerifiedAt           string `json:"verifiedAt,omitempty"`
	MetadataJSON         string `json:"metadataJson,omitempty"`
}

// OpsOrderSupplierLink mirrors the single supplier link for an order.
type OpsOrderSupplierLink struct {
	OrderID           string `json:"orderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor"`
	Currency          string `json:"currency"`
	Note              string `json:"note"`
	UpdatedAt         string `json:"updatedAt"`
}

// OpsLinkSupplierInput creates or replaces the supplier link for an order.
type OpsLinkSupplierInput struct {
	OrderID           string `json:"orderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus,omitempty"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor,omitempty"`
	Currency          string `json:"currency,omitempty"`
	Note              string `json:"note,omitempty"`
}

// OpsSuppliersService exposes supplier records and order links to Wails.
type OpsSuppliersService struct {
	repo      *supplier.Repository
	orderRepo *order.Repository
	storeRepo *store.Repository
	db        *sql.DB
	now       func() time.Time
}

// OpsSuppliersServiceOptions configures OpsSuppliersService.
type OpsSuppliersServiceOptions struct {
	DB  *sql.DB
	Now func() time.Time
}

// NewOpsSuppliersService creates a suppliers service with default options.
func NewOpsSuppliersService(db *sql.DB) *OpsSuppliersService {
	return NewOpsSuppliersServiceWithOptions(OpsSuppliersServiceOptions{DB: db})
}

// NewOpsSuppliersServiceWithOptions creates a suppliers service.
func NewOpsSuppliersServiceWithOptions(opts OpsSuppliersServiceOptions) *OpsSuppliersService {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &OpsSuppliersService{
		repo:      supplier.New(opts.DB),
		orderRepo: order.New(opts.DB),
		storeRepo: store.New(opts.DB),
		db:        opts.DB,
		now:       now,
	}
}

func opsStringPtr(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func opsToSupplier(s supplier.SupplierRecord) OpsSupplier {
	return OpsSupplier{
		ID:                   s.ID,
		Name:                 s.Name,
		Platform:             s.Platform,
		URL:                  s.URL,
		Country:              s.Country,
		Contact:              s.Contact,
		MinimumOrderQuantity: s.MinimumOrderQuantity,
		LeadTimeDays:         s.LeadTimeDays,
		VerificationStatus:   s.VerificationStatus,
		VerifiedAt:           s.VerifiedAt,
		MetadataJSON:         s.MetadataJSON,
		CreatedAt:            s.CreatedAt,
	}
}

func opsToOrderSupplierLink(link supplier.OrderSupplierLink) OpsOrderSupplierLink {
	return OpsOrderSupplierLink{
		OrderID:           link.OrderID,
		SupplierID:        link.SupplierID,
		PurchaseStatus:    link.PurchaseStatus,
		PurchaseCostMinor: link.PurchaseCostMinor,
		Currency:          link.Currency,
		Note:              link.Note,
		UpdatedAt:         link.UpdatedAt,
	}
}

// ListSuppliers lists suppliers matching the query.
func (s *OpsSuppliersService) ListSuppliers(input OpsListInput) (OpsSupplierListResult, error) {
	if s == nil || s.repo == nil {
		return OpsSupplierListResult{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured")
	}
	if input.Limit < 0 {
		return OpsSupplierListResult{}, invalidInput("limit must be >= 0")
	}
	if input.Offset < 0 {
		return OpsSupplierListResult{}, invalidInput("offset must be >= 0")
	}
	suppliers, err := s.repo.ListSuppliers(context.Background(), input.Query, input.Limit, input.Offset)
	if err != nil {
		return OpsSupplierListResult{}, opsWrapError(err)
	}
	result := OpsSupplierListResult{Suppliers: make([]OpsSupplier, 0, len(suppliers))}
	for _, item := range suppliers {
		result.Suppliers = append(result.Suppliers, opsToSupplier(item))
	}
	return result, nil
}

// SaveSupplier creates or updates a lightweight supplier record.
func (s *OpsSuppliersService) SaveSupplier(input OpsSaveSupplierInput) (OpsSupplier, error) {
	if s == nil || s.repo == nil {
		return OpsSupplier{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured")
	}
	ctx := context.Background()
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return OpsSupplier{}, invalidInput("name is required")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = opsNewID("sup")
	}
	if input.MinimumOrderQuantity != nil && *input.MinimumOrderQuantity < 0 {
		return OpsSupplier{}, invalidInput("minimumOrderQuantity must be >= 0")
	}
	if input.LeadTimeDays != nil && *input.LeadTimeDays < 0 {
		return OpsSupplier{}, invalidInput("leadTimeDays must be >= 0")
	}
	metadata := strings.TrimSpace(input.MetadataJSON)
	if metadata == "" {
		metadata = "{}"
	}
	saved, err := s.repo.UpsertSupplier(ctx, supplier.SupplierRecord{
		ID:                   id,
		Name:                 name,
		Platform:             opsStringPtr(input.Platform),
		URL:                  opsStringPtr(input.URL),
		Country:              opsStringPtr(input.Country),
		Contact:              opsStringPtr(input.Contact),
		MinimumOrderQuantity: input.MinimumOrderQuantity,
		LeadTimeDays:         input.LeadTimeDays,
		VerificationStatus:   strings.TrimSpace(input.VerificationStatus),
		VerifiedAt:           opsStringPtr(input.VerifiedAt),
		MetadataJSON:         metadata,
	})
	if err != nil {
		return OpsSupplier{}, opsWrapError(err)
	}
	if s.storeRepo != nil {
		if err := s.storeRepo.RecordAudit(ctx, store.AuditEvent{
			ID:            opsNewID("audit"),
			Workspace:     "ops",
			AggregateType: "supplier",
			AggregateID:   saved.ID,
			Action:        "supplier.saved",
			PayloadJSON:   opsAuditPayload(map[string]any{"name": saved.Name}),
			CreatedAt:     s.now().UTC().Format(time.RFC3339),
		}); err != nil {
			return OpsSupplier{}, opsWrapError(err)
		}
	}
	return opsToSupplier(*saved), nil
}

// LinkOrderSupplier links an order to a local supplier with lightweight status
// and notes. The order may have at most one supplier link.
func (s *OpsSuppliersService) LinkOrderSupplier(input OpsLinkSupplierInput) (OpsOrderSupplierLink, error) {
	if s == nil || s.repo == nil {
		return OpsOrderSupplierLink{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured")
	}
	ctx := context.Background()
	orderID := strings.TrimSpace(input.OrderID)
	supplierID := strings.TrimSpace(input.SupplierID)
	if orderID == "" {
		return OpsOrderSupplierLink{}, invalidInput("orderId is required")
	}
	if supplierID == "" {
		return OpsOrderSupplierLink{}, invalidInput("supplierId is required")
	}
	if input.PurchaseCostMinor != nil && *input.PurchaseCostMinor < 0 {
		return OpsOrderSupplierLink{}, invalidInput("purchaseCostMinor must be >= 0")
	}
	if _, err := s.orderRepo.GetOrder(ctx, orderID); err != nil {
		if isOpsNotFound(err) {
			return OpsOrderSupplierLink{}, apperr.New(apperr.CodeNotFound, "order not found", apperr.WithContext(map[string]any{"orderId": orderID}))
		}
		return OpsOrderSupplierLink{}, opsWrapError(err)
	}
	if _, err := s.repo.GetSupplier(ctx, supplierID); err != nil {
		if isOpsNotFound(err) {
			return OpsOrderSupplierLink{}, apperr.New(apperr.CodeNotFound, "supplier not found", apperr.WithContext(map[string]any{"supplierId": supplierID}))
		}
		return OpsOrderSupplierLink{}, opsWrapError(err)
	}
	saved, err := s.repo.SetOrderLink(ctx, supplier.OrderSupplierLink{
		OrderID:           orderID,
		SupplierID:        supplierID,
		PurchaseStatus:    strings.TrimSpace(input.PurchaseStatus),
		PurchaseCostMinor: input.PurchaseCostMinor,
		Currency:          strings.TrimSpace(input.Currency),
		Note:              strings.TrimSpace(input.Note),
	})
	if err != nil {
		return OpsOrderSupplierLink{}, opsWrapError(err)
	}
	if s.storeRepo != nil {
		if err := s.storeRepo.RecordAudit(ctx, store.AuditEvent{
			ID:            opsNewID("audit"),
			Workspace:     "ops",
			AggregateType: "order",
			AggregateID:   orderID,
			Action:        "order_supplier_link.saved",
			PayloadJSON: opsAuditPayload(map[string]any{
				"supplierId":     saved.SupplierID,
				"purchaseStatus": saved.PurchaseStatus,
				"currency":       saved.Currency,
			}),
			CreatedAt: s.now().UTC().Format(time.RFC3339),
		}); err != nil {
			return OpsOrderSupplierLink{}, opsWrapError(err)
		}
	}
	return opsToOrderSupplierLink(*saved), nil
}
