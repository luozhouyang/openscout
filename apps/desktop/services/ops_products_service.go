package services

import (
	"context"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// OpsIdentifier is a platform-native identifier attached to an item or order
// line (listing_id, variation_id, sku, asin, fnsku, ...).
type OpsIdentifier struct {
	Type  string `json:"type"`
	Value string `json:"value"`
}

// OpsListing is the platform-native listing view returned by live APIs.
type OpsListing struct {
	ExternalListingID string         `json:"externalListingId"`
	Title             string         `json:"title"`
	Status            string         `json:"status"`
	PriceMinor        int64          `json:"priceMinor"`
	Currency          string         `json:"currency"`
	URL               string         `json:"url"`
	Attributes        map[string]any `json:"attributes"`
}

// OpsListingItem is one sellable item/variation beneath a listing.
type OpsListingItem struct {
	ExternalItemID string          `json:"externalItemId"`
	ParentItemID   string          `json:"parentItemId"`
	ItemType       string          `json:"itemType"`
	Title          string          `json:"title"`
	SellerSKU      string          `json:"sellerSku"`
	Identifiers    []OpsIdentifier `json:"identifiers"`
	PriceMinor     int64           `json:"priceMinor"`
	Currency       string          `json:"currency"`
	Status         string          `json:"status"`
	Attributes     map[string]any  `json:"attributes"`
}

// OpsListingDetail is a listing with its native item hierarchy.
type OpsListingDetail struct {
	Listing OpsListing       `json:"listing"`
	Items   []OpsListingItem `json:"items"`
}

// OpsListingPage is one page of live listings for a connection.
type OpsListingPage struct {
	ConnectionID string       `json:"connectionId"`
	Platform     string       `json:"platform"`
	Items        []OpsListing `json:"items"`
	NextCursor   string       `json:"nextCursor"`
}

// OpsGetListingInput identifies a listing on a connection.
type OpsGetListingInput struct {
	ConnectionID      string `json:"connectionId"`
	ExternalListingID string `json:"externalListingId"`
}

// OpsUpdateListingInput describes a partial live listing update.
type OpsUpdateListingInput struct {
	ConnectionID      string `json:"connectionId"`
	ExternalListingID string `json:"externalListingId"`
	Title             string `json:"title,omitempty"`
	PriceMinor        *int64 `json:"priceMinor,omitempty"`
}

// OpsCreateListingInput describes a new listing created on a connection.
type OpsCreateListingInput struct {
	ConnectionID      string         `json:"connectionId"`
	Title             string         `json:"title"`
	Description       string         `json:"description,omitempty"`
	PriceMinor        int64          `json:"priceMinor"`
	Currency          string         `json:"currency,omitempty"`
	Quantity          int            `json:"quantity,omitempty"`
	Tags              []string       `json:"tags,omitempty"`
	Materials         []string       `json:"materials,omitempty"`
	TaxonomyID        int64          `json:"taxonomyId,omitempty"`
	WhoMade           string         `json:"whoMade,omitempty"`
	WhenMade          string         `json:"whenMade,omitempty"`
	ShippingProfileID int64          `json:"shippingProfileId,omitempty"`
	ReturnPolicyID    int64          `json:"returnPolicyId,omitempty"`
	Type              string         `json:"type,omitempty"`
	SKU               string         `json:"sku,omitempty"`
	ProductType       string         `json:"productType,omitempty"`
	Attributes        map[string]any `json:"attributes,omitempty"`
}

// OpsCreateListingResult reports a listing created on a connection.
type OpsCreateListingResult struct {
	ConnectionID string     `json:"connectionId"`
	Platform     string     `json:"platform"`
	Listing      OpsListing `json:"listing"`
}

// OpsListingUpdateResult reports a successful upstream listing update.
type OpsListingUpdateResult struct {
	Synced            bool   `json:"synced"`
	ConnectionID      string `json:"connectionId"`
	ExternalListingID string `json:"externalListingId"`
}

// OpsListingQueryInput carries live listing list filters and pagination.
type OpsListingQueryInput struct {
	ConnectionID string `json:"connectionId"`
	Query        string `json:"query,omitempty"`
	Status       string `json:"status,omitempty"`
	Cursor       string `json:"cursor,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

// OpsProductsServiceOptions configures the live products service.
type OpsProductsServiceOptions struct {
	OpsChannelOptions
}

// OpsProductsService reads and updates listings through official platform APIs.
type OpsProductsService struct {
	rt *opsRuntime
}

// NewOpsProductsServiceWithOptions creates a live products service.
func NewOpsProductsServiceWithOptions(opts OpsProductsServiceOptions) *OpsProductsService {
	return &OpsProductsService{rt: newOpsRuntime(opts.OpsChannelOptions)}
}

// ListListings lists live listings for a connection.
func (s *OpsProductsService) ListListings(input OpsListingQueryInput) (OpsListingPage, error) {
	ctx := context.Background()
	return opsRTRead(ctx, s.runtime(), input.ConnectionID, "products", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsListingPage, error) {
		if !opsRTConnectionCapability(conn, "productsRead") {
			return OpsListingPage{}, integration.CapabilityUnavailableError("productsRead")
		}
		page, err := adapter.ListListings(callCtx, cred, integration.ListingQuery{
			Query:  input.Query,
			Status: input.Status,
			Cursor: input.Cursor,
			Limit:  input.Limit,
		})
		if err != nil {
			return OpsListingPage{}, err
		}
		items := make([]OpsListing, 0, len(page.Items))
		for _, item := range page.Items {
			items = append(items, opsRTToListing(item))
		}
		platform := conn.Platform
		if strings.TrimSpace(platform) == "" {
			platform = adapter.Platform()
		}
		return OpsListingPage{
			ConnectionID: conn.ID,
			Platform:     platform,
			Items:        items,
			NextCursor:   page.NextCursor,
		}, nil
	})
}

// GetListing fetches one live listing and its native items.
func (s *OpsProductsService) GetListing(input OpsGetListingInput) (OpsListingDetail, error) {
	externalID := strings.TrimSpace(input.ExternalListingID)
	if externalID == "" {
		return OpsListingDetail{}, apperr.New(apperr.CodeInvalidInput, "externalListingId is required", apperr.WithRetryable(false))
	}
	ctx := context.Background()
	return opsRTRead(ctx, s.runtime(), input.ConnectionID, "products", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsListingDetail, error) {
		if !opsRTConnectionCapability(conn, "productsRead") {
			return OpsListingDetail{}, integration.CapabilityUnavailableError("productsRead")
		}
		detail, err := adapter.GetListing(callCtx, cred, externalID)
		if err != nil {
			return OpsListingDetail{}, err
		}
		items := make([]OpsListingItem, 0, len(detail.Items))
		for _, item := range detail.Items {
			items = append(items, opsRTToListingItem(item))
		}
		return OpsListingDetail{
			Listing: opsRTToListing(detail.Listing),
			Items:   items,
		}, nil
	})
}

// UpdateListing updates supported listing fields directly on the platform.
func (s *OpsProductsService) UpdateListing(input OpsUpdateListingInput) (OpsListingUpdateResult, error) {
	externalID := strings.TrimSpace(input.ExternalListingID)
	if externalID == "" {
		return OpsListingUpdateResult{}, apperr.New(apperr.CodeInvalidInput, "externalListingId is required", apperr.WithRetryable(false))
	}
	title := strings.TrimSpace(input.Title)
	if title == "" && input.PriceMinor == nil {
		return OpsListingUpdateResult{}, apperr.New(apperr.CodeInvalidInput, "title or priceMinor is required", apperr.WithRetryable(false))
	}
	if input.PriceMinor != nil && *input.PriceMinor < 0 {
		return OpsListingUpdateResult{}, apperr.New(apperr.CodeInvalidInput, "priceMinor must be >= 0", apperr.WithRetryable(false))
	}
	ctx := context.Background()
	return opsRTWrite(ctx, s.runtime(), input.ConnectionID, "products", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsListingUpdateResult, error) {
		if !opsRTConnectionCapability(conn, "productsWrite") {
			return OpsListingUpdateResult{}, integration.CapabilityUnavailableError("productsWrite")
		}
		update := integration.ListingUpdate{Title: title, PriceMinor: input.PriceMinor}
		if err := adapter.UpdateListing(callCtx, cred, externalID, update); err != nil {
			return OpsListingUpdateResult{}, err
		}
		return OpsListingUpdateResult{
			Synced:            true,
			ConnectionID:      conn.ID,
			ExternalListingID: externalID,
		}, nil
	})
}

// CreateListing creates a new listing through the platform API.
func (s *OpsProductsService) CreateListing(input OpsCreateListingInput) (OpsCreateListingResult, error) {
	connectionID := strings.TrimSpace(input.ConnectionID)
	if connectionID == "" {
		return OpsCreateListingResult{}, apperr.New(apperr.CodeInvalidInput, "connectionId is required", apperr.WithRetryable(false))
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return OpsCreateListingResult{}, apperr.New(apperr.CodeInvalidInput, "title is required", apperr.WithRetryable(false))
	}
	if input.PriceMinor <= 0 {
		return OpsCreateListingResult{}, apperr.New(apperr.CodeInvalidInput, "priceMinor must be > 0", apperr.WithRetryable(false))
	}
	if input.Quantity <= 0 {
		return OpsCreateListingResult{}, apperr.New(apperr.CodeInvalidInput, "quantity must be > 0", apperr.WithRetryable(false))
	}
	ctx := context.Background()
	return opsRTWrite(ctx, s.runtime(), connectionID, "products", func(callCtx context.Context, conn *store.Connection, adapter integration.ChannelAdapter, cred integration.ConnectionCredential) (OpsCreateListingResult, error) {
		if !opsRTConnectionCapability(conn, "productsCreate") {
			return OpsCreateListingResult{}, integration.CapabilityUnavailableError("productsCreate")
		}
		creator, ok := adapter.(integration.ListingCreator)
		if !ok {
			return OpsCreateListingResult{}, integration.CapabilityUnavailableError("productsCreate")
		}
		listing, err := creator.CreateListing(callCtx, cred, integration.ListingCreate{
			Title:             title,
			Description:       input.Description,
			PriceMinor:        input.PriceMinor,
			Currency:          input.Currency,
			Quantity:          input.Quantity,
			Tags:              input.Tags,
			Materials:         input.Materials,
			TaxonomyID:        input.TaxonomyID,
			WhoMade:           input.WhoMade,
			WhenMade:          input.WhenMade,
			ShippingProfileID: input.ShippingProfileID,
			ReturnPolicyID:    input.ReturnPolicyID,
			Type:              input.Type,
			SKU:               input.SKU,
			ProductType:       input.ProductType,
			Attributes:        input.Attributes,
		})
		if err != nil {
			return OpsCreateListingResult{}, err
		}
		platform := conn.Platform
		if strings.TrimSpace(platform) == "" {
			platform = adapter.Platform()
		}
		return OpsCreateListingResult{
			ConnectionID: conn.ID,
			Platform:     platform,
			Listing:      opsRTToListing(listing),
		}, nil
	})
}

func (s *OpsProductsService) runtime() *opsRuntime {
	if s == nil {
		return nil
	}
	return s.rt
}

func opsRTToListing(item integration.Listing) OpsListing {
	attrs := item.Attributes
	if attrs == nil {
		attrs = map[string]any{}
	}
	return OpsListing{
		ExternalListingID: item.ExternalListingID,
		Title:             item.Title,
		Status:            item.Status,
		PriceMinor:        item.PriceMinor,
		Currency:          item.Currency,
		URL:               item.URL,
		Attributes:        attrs,
	}
}

func opsRTToListingItem(item integration.ListingItem) OpsListingItem {
	identifiers := make([]OpsIdentifier, 0, len(item.Identifiers))
	for _, id := range item.Identifiers {
		identifiers = append(identifiers, OpsIdentifier{Type: id.Type, Value: id.Value})
	}
	attrs := item.Attributes
	if attrs == nil {
		attrs = map[string]any{}
	}
	return OpsListingItem{
		ExternalItemID: item.ExternalItemID,
		ParentItemID:   item.ParentItemID,
		ItemType:       item.ItemType,
		Title:          item.Title,
		SellerSKU:      item.SellerSKU,
		Identifiers:    identifiers,
		PriceMinor:     item.PriceMinor,
		Currency:       item.Currency,
		Status:         item.Status,
		Attributes:     attrs,
	}
}
