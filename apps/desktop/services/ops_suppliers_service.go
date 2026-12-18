package services

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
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

// OpsSupplierListInput filters and paginates the supplier directory.
type OpsSupplierListInput struct {
	Query  string `json:"query,omitempty"`
	Limit  int    `json:"limit,omitempty"`
	Offset int    `json:"offset,omitempty"`
}

// OpsSaveSupplierInput creates or updates a supplier directory record.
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

// OpsOrderSupplierLink is the minimal local supplier overlay for a platform
// order identified by connectionId + externalOrderId.
type OpsOrderSupplierLink struct {
	ConnectionID      string `json:"connectionId"`
	ExternalOrderID   string `json:"externalOrderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor"`
	Currency          string `json:"currency"`
	Note              string `json:"note"`
	UpdatedAt         string `json:"updatedAt"`
}

// OpsOrderSupplierLinkInput identifies an external platform order.
type OpsOrderSupplierLinkInput struct {
	ConnectionID    string `json:"connectionId"`
	ExternalOrderID string `json:"externalOrderId"`
}

// OpsLinkSupplierInput creates or replaces the supplier overlay for an order.
type OpsLinkSupplierInput struct {
	ConnectionID      string `json:"connectionId"`
	ExternalOrderID   string `json:"externalOrderId"`
	SupplierID        string `json:"supplierId"`
	PurchaseStatus    string `json:"purchaseStatus,omitempty"`
	PurchaseCostMinor *int64 `json:"purchaseCostMinor,omitempty"`
	Currency          string `json:"currency,omitempty"`
	Note              string `json:"note,omitempty"`
}

// OpsSuppliersServiceOptions configures the supplier overlay service.
type OpsSuppliersServiceOptions struct {
	DB *sql.DB
}

// OpsSuppliersService exposes the local supplier directory and order overlay.
type OpsSuppliersService struct {
	repo *supplier.Repository
}

// NewOpsSuppliersService creates a supplier overlay service.
func NewOpsSuppliersService(db *sql.DB) *OpsSuppliersService {
	return NewOpsSuppliersServiceWithOptions(OpsSuppliersServiceOptions{DB: db})
}

// NewOpsSuppliersServiceWithOptions creates a supplier overlay service.
func NewOpsSuppliersServiceWithOptions(opts OpsSuppliersServiceOptions) *OpsSuppliersService {
	return &OpsSuppliersService{repo: supplier.New(opts.DB)}
}

// ListSuppliers lists supplier directory records matching a query.
func (s *OpsSuppliersService) ListSuppliers(input OpsSupplierListInput) (OpsSupplierListResult, error) {
	if s == nil || s.repo == nil {
		return OpsSupplierListResult{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured", apperr.WithRetryable(false))
	}
	if input.Limit < 0 {
		return OpsSupplierListResult{}, opsRTInvalidInput("limit must be >= 0")
	}
	if input.Offset < 0 {
		return OpsSupplierListResult{}, opsRTInvalidInput("offset must be >= 0")
	}
	records, err := s.repo.ListSuppliers(context.Background(), input.Query, input.Limit, input.Offset)
	if err != nil {
		return OpsSupplierListResult{}, opsRTWrapError(err)
	}
	result := OpsSupplierListResult{Suppliers: make([]OpsSupplier, 0, len(records))}
	for _, record := range records {
		result.Suppliers = append(result.Suppliers, opsRTToSupplier(record))
	}
	return result, nil
}

// SaveSupplier creates or updates a supplier directory record.
func (s *OpsSuppliersService) SaveSupplier(input OpsSaveSupplierInput) (OpsSupplier, error) {
	if s == nil || s.repo == nil {
		return OpsSupplier{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured", apperr.WithRetryable(false))
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return OpsSupplier{}, opsRTInvalidInput("name is required")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = opsRTNewID("sup")
	}
	if input.MinimumOrderQuantity != nil && *input.MinimumOrderQuantity < 0 {
		return OpsSupplier{}, opsRTInvalidInput("minimumOrderQuantity must be >= 0")
	}
	if input.LeadTimeDays != nil && *input.LeadTimeDays < 0 {
		return OpsSupplier{}, opsRTInvalidInput("leadTimeDays must be >= 0")
	}
	metadata := strings.TrimSpace(input.MetadataJSON)
	if metadata == "" {
		metadata = "{}"
	}
	saved, err := s.repo.UpsertSupplier(context.Background(), supplier.SupplierRecord{
		ID:                   id,
		Name:                 name,
		Platform:             opsRTStringPtr(input.Platform),
		URL:                  opsRTStringPtr(input.URL),
		Country:              opsRTStringPtr(input.Country),
		Contact:              opsRTStringPtr(input.Contact),
		MinimumOrderQuantity: input.MinimumOrderQuantity,
		LeadTimeDays:         input.LeadTimeDays,
		VerificationStatus:   strings.TrimSpace(input.VerificationStatus),
		VerifiedAt:           opsRTStringPtr(input.VerifiedAt),
		MetadataJSON:         metadata,
	})
	if err != nil {
		return OpsSupplier{}, opsRTWrapError(err)
	}
	return opsRTToSupplier(*saved), nil
}

// GetOrderSupplierLink returns the optional local supplier annotation for an
// external platform order, or (nil, nil) when no link exists.
func (s *OpsSuppliersService) GetOrderSupplierLink(input OpsOrderSupplierLinkInput) (*OpsOrderSupplierLink, error) {
	if s == nil || s.repo == nil {
		return nil, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured", apperr.WithRetryable(false))
	}
	connectionID := strings.TrimSpace(input.ConnectionID)
	if connectionID == "" {
		return nil, opsRTInvalidInput("connectionId is required")
	}
	externalOrderID := strings.TrimSpace(input.ExternalOrderID)
	if externalOrderID == "" {
		return nil, opsRTInvalidInput("externalOrderId is required")
	}
	link, err := s.repo.GetOrderLink(context.Background(), connectionID, externalOrderID)
	if err != nil {
		return nil, opsRTWrapError(err)
	}
	if link == nil {
		return nil, nil
	}
	mapped := opsRTToOrderSupplierLink(*link)
	return &mapped, nil
}

// LinkOrderSupplier creates or replaces the supplier overlay for a platform
// order. It validates the local supplier and never copies platform order data.
func (s *OpsSuppliersService) LinkOrderSupplier(input OpsLinkSupplierInput) (OpsOrderSupplierLink, error) {
	if s == nil || s.repo == nil {
		return OpsOrderSupplierLink{}, apperr.New(apperr.CodeInternal, "ops suppliers service is not configured", apperr.WithRetryable(false))
	}
	ctx := context.Background()
	connectionID := strings.TrimSpace(input.ConnectionID)
	if connectionID == "" {
		return OpsOrderSupplierLink{}, opsRTInvalidInput("connectionId is required")
	}
	externalOrderID := strings.TrimSpace(input.ExternalOrderID)
	if externalOrderID == "" {
		return OpsOrderSupplierLink{}, opsRTInvalidInput("externalOrderId is required")
	}
	supplierID := strings.TrimSpace(input.SupplierID)
	if supplierID == "" {
		return OpsOrderSupplierLink{}, opsRTInvalidInput("supplierId is required")
	}
	if input.PurchaseCostMinor != nil && *input.PurchaseCostMinor < 0 {
		return OpsOrderSupplierLink{}, opsRTInvalidInput("purchaseCostMinor must be >= 0")
	}
	if _, err := s.repo.GetSupplier(ctx, supplierID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return OpsOrderSupplierLink{}, apperr.New(
				apperr.CodeNotFound,
				"supplier not found",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"supplierId": supplierID}),
			)
		}
		return OpsOrderSupplierLink{}, opsRTWrapError(err)
	}
	status := strings.TrimSpace(input.PurchaseStatus)
	if status == "" {
		status = "pending"
	}
	currency := strings.TrimSpace(input.Currency)
	if currency == "" {
		currency = "USD"
	}
	saved, err := s.repo.SetOrderLink(ctx, supplier.OrderSupplierLink{
		ConnectionID:      connectionID,
		ExternalOrderID:   externalOrderID,
		SupplierID:        supplierID,
		PurchaseStatus:    status,
		PurchaseCostMinor: input.PurchaseCostMinor,
		Currency:          currency,
		Note:              strings.TrimSpace(input.Note),
	})
	if err != nil {
		return OpsOrderSupplierLink{}, opsRTWrapError(err)
	}
	return opsRTToOrderSupplierLink(*saved), nil
}

func opsRTToSupplier(record supplier.SupplierRecord) OpsSupplier {
	return OpsSupplier{
		ID:                   record.ID,
		Name:                 record.Name,
		Platform:             record.Platform,
		URL:                  record.URL,
		Country:              record.Country,
		Contact:              record.Contact,
		MinimumOrderQuantity: record.MinimumOrderQuantity,
		LeadTimeDays:         record.LeadTimeDays,
		VerificationStatus:   record.VerificationStatus,
		VerifiedAt:           record.VerifiedAt,
		MetadataJSON:         record.MetadataJSON,
		CreatedAt:            record.CreatedAt,
	}
}

func opsRTToOrderSupplierLink(link supplier.OrderSupplierLink) OpsOrderSupplierLink {
	return OpsOrderSupplierLink{
		ConnectionID:      link.ConnectionID,
		ExternalOrderID:   link.ExternalOrderID,
		SupplierID:        link.SupplierID,
		PurchaseStatus:    link.PurchaseStatus,
		PurchaseCostMinor: link.PurchaseCostMinor,
		Currency:          link.Currency,
		Note:              link.Note,
		UpdatedAt:         link.UpdatedAt,
	}
}
