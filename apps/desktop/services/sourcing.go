package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// SourcingListSuppliersInput mirrors SourcingListSuppliersInputSchema.
type SourcingListSuppliersInput struct {
	Query    string `json:"query,omitempty"`
	Platform string `json:"platform,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// SourcingGetQuotesInput mirrors SourcingGetQuotesInputSchema.
type SourcingGetQuotesInput struct {
	SupplierID *string `json:"supplierId,omitempty"`
	ProductID  *string `json:"productId,omitempty"`
}

// SourcingIDInput carries a single supplier or quote id.
type SourcingIDInput struct {
	ID string `json:"id"`
}

// SourcingDeleteOutput mirrors { deleted: boolean }.
type SourcingDeleteOutput struct {
	Deleted bool `json:"deleted"`
}

// Supplier mirrors SupplierSchema.
type Supplier struct {
	ID                   string         `json:"id"`
	Name                 string         `json:"name"`
	Platform             *string        `json:"platform,omitempty"`
	URL                  *string        `json:"url,omitempty"`
	Country              *string        `json:"country,omitempty"`
	Contact              *string        `json:"contact,omitempty"`
	MinimumOrderQuantity *int           `json:"minimumOrderQuantity,omitempty"`
	LeadTimeDays         *int           `json:"leadTimeDays,omitempty"`
	VerificationStatus   string         `json:"verificationStatus"`
	VerifiedAt           *string        `json:"verifiedAt,omitempty"`
	Metadata             map[string]any `json:"metadata"`
}

// SourcingSaveSupplierInput mirrors SupplierUpsertSchema.
type SourcingSaveSupplierInput struct {
	ID                   string         `json:"id,omitempty"`
	Name                 string         `json:"name"`
	Platform             *string        `json:"platform,omitempty"`
	URL                  *string        `json:"url,omitempty"`
	Country              *string        `json:"country,omitempty"`
	Contact              *string        `json:"contact,omitempty"`
	MinimumOrderQuantity *int           `json:"minimumOrderQuantity,omitempty"`
	LeadTimeDays         *int           `json:"leadTimeDays,omitempty"`
	VerificationStatus   string         `json:"verificationStatus,omitempty"`
	VerifiedAt           *string        `json:"verifiedAt,omitempty"`
	Metadata             map[string]any `json:"metadata,omitempty"`
}

// SupplierQuote mirrors SupplierQuoteSchema.
type SupplierQuote struct {
	ID                   string  `json:"id"`
	SupplierID           string  `json:"supplierId"`
	ProductID            *string `json:"productId,omitempty"`
	UnitPrice            float64 `json:"unitPrice"`
	Currency             string  `json:"currency"`
	MinimumOrderQuantity int     `json:"minimumOrderQuantity"`
	LeadTimeDays         *int    `json:"leadTimeDays,omitempty"`
	SourceURL            *string `json:"sourceUrl,omitempty"`
	VerifiedAt           *string `json:"verifiedAt,omitempty"`
	EvidenceID           *string `json:"evidenceId,omitempty"`
}

// SourcingSaveQuoteInput mirrors SupplierQuoteUpsertSchema.
type SourcingSaveQuoteInput struct {
	ID                   string  `json:"id,omitempty"`
	SupplierID           string  `json:"supplierId"`
	ProductID            *string `json:"productId,omitempty"`
	UnitPrice            float64 `json:"unitPrice"`
	Currency             string  `json:"currency"`
	MinimumOrderQuantity int     `json:"minimumOrderQuantity"`
	LeadTimeDays         *int    `json:"leadTimeDays,omitempty"`
	SourceURL            *string `json:"sourceUrl,omitempty"`
	VerifiedAt           *string `json:"verifiedAt,omitempty"`
	EvidenceID           *string `json:"evidenceId,omitempty"`
}

// SourcingService exposes sourcing bindings to the frontend.
type SourcingService struct {
	db    *sql.DB
	repo  *repositories.Sourcing
	now   func() string
	newID func(prefix string) string
}

// NewSourcingService creates a SourcingService backed by db.
func NewSourcingService(db *sql.DB) *SourcingService {
	return &SourcingService{
		db:    db,
		repo:  repositories.NewSourcing(db),
		now:   nowISO,
		newID: sourcingNewID,
	}
}

func sourcingNewID(prefix string) string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(buf)
}

var sourcingVerificationStatuses = map[string]bool{
	"unverified": true,
	"verified":   true,
	"stale":      true,
}

func sourcingValidateURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	return parsed.Scheme != "" && (parsed.Host != "" || parsed.Opaque != "")
}

func sourcingParseMetadata(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func sourcingSupplierFromRepo(r repositories.Supplier) Supplier {
	return Supplier{
		ID:                   r.ID,
		Name:                 r.Name,
		Platform:             r.Platform,
		URL:                  r.URL,
		Country:              r.Country,
		Contact:              r.Contact,
		MinimumOrderQuantity: r.MinimumOrderQuantity,
		LeadTimeDays:         r.LeadTimeDays,
		VerificationStatus:   r.VerificationStatus,
		VerifiedAt:           r.VerifiedAt,
		Metadata:             sourcingParseMetadata(r.MetadataJSON),
	}
}

func sourcingQuoteFromRepo(r repositories.SupplierQuote) SupplierQuote {
	return SupplierQuote{
		ID:                   r.ID,
		SupplierID:           r.SupplierID,
		ProductID:            r.ProductID,
		UnitPrice:            r.UnitPrice,
		Currency:             r.Currency,
		MinimumOrderQuantity: r.MinimumOrderQuantity,
		LeadTimeDays:         r.LeadTimeDays,
		SourceURL:            r.SourceURL,
		VerifiedAt:           r.VerifiedAt,
		EvidenceID:           r.EvidenceID,
	}
}

// ListSuppliers returns filtered suppliers, newest first.
func (s *SourcingService) ListSuppliers(input SourcingListSuppliersInput) ([]Supplier, error) {
	if input.Limit < 0 || input.Limit > 200 {
		return nil, invalidInput("limit must be between 1 and 200")
	}
	if input.Offset < 0 {
		return nil, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	rows, err := s.repo.ListSuppliers(context.Background(), repositories.SupplierFilter{
		Query:    input.Query,
		Platform: input.Platform,
		Limit:    limit,
		Offset:   input.Offset,
	})
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]Supplier, 0, len(rows))
	for _, row := range rows {
		out = append(out, sourcingSupplierFromRepo(row))
	}
	return out, nil
}

// GetQuotes returns quotes filtered by supplier and/or product.
func (s *SourcingService) GetQuotes(input SourcingGetQuotesInput) ([]SupplierQuote, error) {
	rows, err := s.repo.ListQuotes(context.Background(), repositories.QuoteFilter{
		SupplierID: input.SupplierID,
		ProductID:  input.ProductID,
	})
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]SupplierQuote, 0, len(rows))
	for _, row := range rows {
		out = append(out, sourcingQuoteFromRepo(row))
	}
	return out, nil
}

// SaveSupplier creates or updates a supplier.
func (s *SourcingService) SaveSupplier(input SourcingSaveSupplierInput) (Supplier, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return Supplier{}, invalidInput("supplier name must not be blank")
	}
	status := strings.TrimSpace(input.VerificationStatus)
	if status == "" {
		status = "unverified"
	}
	if !sourcingVerificationStatuses[status] {
		return Supplier{}, invalidInput("invalid supplier verification status: " + status)
	}
	if input.MinimumOrderQuantity != nil && *input.MinimumOrderQuantity <= 0 {
		return Supplier{}, invalidInput("minimumOrderQuantity must be a positive integer")
	}
	if input.LeadTimeDays != nil && *input.LeadTimeDays < 0 {
		return Supplier{}, invalidInput("leadTimeDays must not be negative")
	}
	if input.URL != nil && !sourcingValidateURL(*input.URL) {
		return Supplier{}, invalidInput("supplier url must be a valid URL")
	}
	metadata := input.Metadata
	if metadata == nil {
		metadata = map[string]any{}
	}
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return Supplier{}, invalidInput("supplier metadata must be a JSON object")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = s.newID("supplier")
	}
	row, err := s.repo.UpsertSupplier(context.Background(), repositories.Supplier{
		ID:                   id,
		Name:                 name,
		Platform:             input.Platform,
		URL:                  input.URL,
		Country:              input.Country,
		Contact:              input.Contact,
		MinimumOrderQuantity: input.MinimumOrderQuantity,
		LeadTimeDays:         input.LeadTimeDays,
		VerificationStatus:   status,
		VerifiedAt:           input.VerifiedAt,
		MetadataJSON:         string(metadataJSON),
		CreatedAt:            s.now(),
	})
	if err != nil {
		return Supplier{}, internalError(err)
	}
	return sourcingSupplierFromRepo(*row), nil
}

// DeleteSupplier deletes a supplier and its quotes, reporting whether it existed.
func (s *SourcingService) DeleteSupplier(input SourcingIDInput) (SourcingDeleteOutput, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return SourcingDeleteOutput{}, invalidInput("supplier id is required")
	}
	deleted, err := s.repo.DeleteSupplier(context.Background(), id)
	if err != nil {
		return SourcingDeleteOutput{}, internalError(err)
	}
	return SourcingDeleteOutput{Deleted: deleted}, nil
}

// SaveQuote creates or updates a quote for an existing supplier.
func (s *SourcingService) SaveQuote(input SourcingSaveQuoteInput) (SupplierQuote, error) {
	supplierID := strings.TrimSpace(input.SupplierID)
	if supplierID == "" {
		return SupplierQuote{}, invalidInput("supplierId is required")
	}
	if _, err := s.repo.GetSupplier(context.Background(), supplierID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SupplierQuote{}, apperr.New(
				apperr.CodeInvalidInput,
				"supplier not found: "+supplierID,
				apperr.WithContext(map[string]any{
					"reason":     "supplier_not_found",
					"supplierId": supplierID,
				}),
			)
		}
		return SupplierQuote{}, internalError(err)
	}
	if math.IsNaN(input.UnitPrice) || math.IsInf(input.UnitPrice, 0) || input.UnitPrice < 0 {
		return SupplierQuote{}, invalidInput("unitPrice must be a non-negative number")
	}
	currency := strings.ToUpper(strings.TrimSpace(input.Currency))
	if len(currency) != 3 {
		return SupplierQuote{}, invalidInput("currency must be a 3-letter code")
	}
	if input.MinimumOrderQuantity <= 0 {
		return SupplierQuote{}, invalidInput("minimumOrderQuantity must be a positive integer")
	}
	if input.LeadTimeDays != nil && *input.LeadTimeDays < 0 {
		return SupplierQuote{}, invalidInput("leadTimeDays must not be negative")
	}
	if input.SourceURL != nil && !sourcingValidateURL(*input.SourceURL) {
		return SupplierQuote{}, invalidInput("sourceUrl must be a valid URL")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = s.newID("quote")
	}
	row, err := s.repo.UpsertQuote(context.Background(), repositories.SupplierQuote{
		ID:                   id,
		SupplierID:           supplierID,
		ProductID:            input.ProductID,
		UnitPrice:            input.UnitPrice,
		Currency:             currency,
		MinimumOrderQuantity: input.MinimumOrderQuantity,
		LeadTimeDays:         input.LeadTimeDays,
		SourceURL:            input.SourceURL,
		VerifiedAt:           input.VerifiedAt,
		EvidenceID:           input.EvidenceID,
		CreatedAt:            s.now(),
	})
	if err != nil {
		return SupplierQuote{}, internalError(err)
	}
	return sourcingQuoteFromRepo(*row), nil
}

// DeleteQuote deletes one quote, reporting whether it existed.
func (s *SourcingService) DeleteQuote(input SourcingIDInput) (SourcingDeleteOutput, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return SourcingDeleteOutput{}, invalidInput("quote id is required")
	}
	deleted, err := s.repo.DeleteQuote(context.Background(), id)
	if err != nil {
		return SourcingDeleteOutput{}, internalError(err)
	}
	return SourcingDeleteOutput{Deleted: deleted}, nil
}
