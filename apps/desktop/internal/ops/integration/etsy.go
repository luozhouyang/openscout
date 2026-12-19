package integration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	etsy "github.com/luozhouyang/etsy-go"
	etsyapi "github.com/luozhouyang/etsy-go/etsyapi"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	etsyPlatform            = "etsy"
	etsyDisplayName         = "Etsy"
	etsyDefaultBaseURL      = "https://openapi.etsy.com"
	etsyDefaultAuthorizeURL = "https://www.etsy.com/oauth/connect"
	etsyDefaultTokenURL     = "https://api.etsy.com/v3/public/oauth/token"
	etsyDefaultPageLimit    = 25
	etsyMaxPageLimit        = 100
	etsyDefaultHTTPTimeout  = 30 * time.Second
	etsyOAuthMethodID       = "oauth2"
	etsyOAuthMethodKind     = "oauth"
	etsyDefaultMarketplace  = "etsy"
)

// etsyOAuthScopes lists the Etsy OAuth scopes requested for a connection.
// shops_r/listings_* are needed for inventory and listing reads/writes;
// transactions_* are needed for receipt detail and shipment tracking write;
// profile_r allows /users/me to resolve the authorized user during shop
// discovery. Production use still requires Etsy app review for these scopes.
var etsyOAuthScopes = []string{
	"shops_r",
	"listings_r",
	"listings_w",
	"transactions_r",
	"transactions_w",
	"profile_r",
}

// EtsyOption configures optional Etsy adapter endpoints.
type EtsyOption func(*EtsyAdapter)

// WithOAuthEndpoints overrides the Etsy OAuth authorization and token endpoints.
// The default endpoints are the official Etsy URLs; tests can point them at an
// httptest server without changing the Open API base URL.
func WithOAuthEndpoints(authorizeURL, tokenURL string) EtsyOption {
	return func(a *EtsyAdapter) {
		if trimmed := strings.TrimSpace(authorizeURL); trimmed != "" {
			a.authorizeURL = trimmed
		}
		if trimmed := strings.TrimSpace(tokenURL); trimmed != "" {
			a.tokenURL = trimmed
		}
	}
}

// EtsyAdapter implements ChannelAdapter against Etsy Open API v3.
type EtsyAdapter struct {
	httpClient   *http.Client
	baseURL      string
	authorizeURL string
	tokenURL     string
}

// NewEtsyAdapter creates an adapter for Etsy Open API v3. If httpClient is nil,
// a default client with a bounded timeout is used. If baseURL is empty, the
// production Etsy API host is used. baseURL is only used for Open API requests.
func NewEtsyAdapter(httpClient *http.Client, baseURL string, opts ...EtsyOption) *EtsyAdapter {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: etsyDefaultHTTPTimeout}
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = etsyDefaultBaseURL
	}
	adapter := &EtsyAdapter{
		httpClient:   httpClient,
		baseURL:      baseURL,
		authorizeURL: etsyDefaultAuthorizeURL,
		tokenURL:     etsyDefaultTokenURL,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(adapter)
		}
	}
	return adapter
}

// Platform implements ChannelAdapter.
func (a *EtsyAdapter) Platform() string { return etsyPlatform }

// DisplayName implements ChannelAdapter.
func (a *EtsyAdapter) DisplayName() string { return etsyDisplayName }

// Capabilities implements ChannelAdapter. Etsy ads support is intentionally
// marked false until verified against the official API.
func (a *EtsyAdapter) Capabilities() Capabilities {
	return Capabilities{
		ProductsRead:     true,
		ProductsWrite:    true,
		ProductsCreate:   true,
		OrdersRead:       true,
		OrdersDetail:     true,
		FulfillmentWrite: true,
		AdsRead:          false,
	}
}

// EffectiveCapabilities implements integration.ScopeCapabilityResolver by
// narrowing capabilities to the OAuth scopes actually granted. Scopes may be
// separated by spaces or commas (OAuth token responses use spaces).
func (a *EtsyAdapter) EffectiveCapabilities(scope string) Capabilities {
	granted := map[string]bool{}
	for _, field := range strings.FieldsFunc(strings.TrimSpace(scope), func(r rune) bool {
		switch r {
		case ' ', ',', '\t', '\n', '\r':
			return true
		default:
			return false
		}
	}) {
		if normalized := strings.ToLower(strings.TrimSpace(field)); normalized != "" {
			granted[normalized] = true
		}
	}
	return Capabilities{
		ProductsRead:     granted["listings_r"],
		ProductsWrite:    granted["listings_w"],
		ProductsCreate:   granted["listings_w"],
		OrdersRead:       granted["transactions_r"],
		OrdersDetail:     granted["transactions_r"],
		FulfillmentWrite: granted["transactions_w"],
		AdsRead:          false,
	}
}

// AuthMethods implements ChannelAdapter.
func (a *EtsyAdapter) AuthMethods() []AuthMethodDescriptor {
	scopes := make([]string, len(etsyOAuthScopes))
	copy(scopes, etsyOAuthScopes)
	return []AuthMethodDescriptor{
		{
			ID:     etsyOAuthMethodID,
			Label:  "Etsy OAuth 2.0",
			Kind:   etsyOAuthMethodKind,
			Scopes: scopes,
			HelpText: "Authorize your Etsy shop in the system browser using OAuth 2.0 with PKCE. " +
				"The backend must have ETSY_API_KEY configured; production transactions scopes require Etsy app approval.",
		},
	}
}

// Readiness implements ChannelAdapter. OAuth flows need the backend Etsy API
// key before the user is sent to the browser.
func (a *EtsyAdapter) Readiness(cfg AuthConfig) (bool, string) {
	if strings.TrimSpace(cfg.APIKey) == "" {
		return false, "ETSY_API_KEY is not configured"
	}
	return true, ""
}

// ListListings implements ChannelAdapter using the generated Etsy client.
// Active listings without a keyword query use GetListingsByShop with
// state=active; active keyword search uses FindAllActiveListingsByShop; other
// supported listing states use GetListingsByShop with the matching state.
func (a *EtsyAdapter) ListListings(ctx context.Context, cred ConnectionCredential, q ListingQuery) (ListingPage, error) {
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return ListingPage{}, err
	}
	offset, err := parseEtsyCursor(q.Cursor)
	if err != nil {
		return ListingPage{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	if status == "" {
		status = "active"
	}
	keyword := strings.TrimSpace(q.Query)
	switch status {
	case "active":
	case "inactive", "sold_out", "draft", "expired":
		if keyword != "" {
			return ListingPage{}, apperr.New(
				apperr.CodeInvalidInput,
				"etsy listing search is only supported for active listings",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"status": status}),
			)
		}
	default:
		return ListingPage{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported etsy listing status: "+status,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"status": q.Status}),
		)
	}
	limit := etsyPageLimit(q.Limit)
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return ListingPage{}, err
	}
	limitValue := int64(limit)
	offsetValue := int64(offset)

	if status == "active" && keyword != "" {
		params := &etsyapi.FindAllActiveListingsByShopParams{
			Limit:    &limitValue,
			Offset:   &offsetValue,
			Keywords: &keyword,
		}
		resp, err := client.FindAllActiveListingsByShopWithResponse(ctx, shopID, params)
		if err != nil {
			return ListingPage{}, etsyRequestError(err)
		}
		if resp == nil {
			return ListingPage{}, etsyEmptyResponseError()
		}
		if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
			return ListingPage{}, err
		}
		if resp.JSON200 == nil {
			return ListingPage{}, decodeError("etsy listings", errors.New("empty response body"))
		}
		payload := resp.JSON200
		results := []etsyapi.ShopListings_Results_Item{}
		if payload.Results != nil {
			results = *payload.Results
		}
		listings := make([]Listing, 0, len(results))
		for _, item := range results {
			raw, err := item.AsShopListing()
			if err != nil {
				return ListingPage{}, decodeError("etsy listing", err)
			}
			listing, err := normalizeEtsyListing(raw)
			if err != nil {
				return ListingPage{}, err
			}
			listings = append(listings, listing)
		}
		count := int(etsyDerefInt64(payload.Count))
		return ListingPage{
			Items:      listings,
			NextCursor: etsyNextCursor(decodeEtsyPagination(resp.Body), count, offset, limit, len(results)),
		}, nil
	}

	state := etsyapi.GetListingsByShopParamsState(status)
	params := &etsyapi.GetListingsByShopParams{
		State:  &state,
		Limit:  &limitValue,
		Offset: &offsetValue,
	}
	resp, err := client.GetListingsByShopWithResponse(ctx, shopID, params)
	if err != nil {
		return ListingPage{}, etsyRequestError(err)
	}
	if resp == nil {
		return ListingPage{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
		return ListingPage{}, err
	}
	if resp.JSON200 == nil {
		return ListingPage{}, decodeError("etsy listings", errors.New("empty response body"))
	}
	payload := resp.JSON200
	results := []etsyapi.ShopListingsWithAssociations_Results_Item{}
	if payload.Results != nil {
		results = *payload.Results
	}
	listings := make([]Listing, 0, len(results))
	for _, item := range results {
		raw, err := item.AsShopListingWithAssociations()
		if err != nil {
			return ListingPage{}, decodeError("etsy listing", err)
		}
		listing, err := normalizeEtsyListingWithAssociations(raw)
		if err != nil {
			return ListingPage{}, err
		}
		listings = append(listings, listing)
	}
	count := int(etsyDerefInt64(payload.Count))
	return ListingPage{
		Items:      listings,
		NextCursor: etsyNextCursor(decodeEtsyPagination(resp.Body), count, offset, limit, len(results)),
	}, nil
}

// GetListing implements ChannelAdapter using the generated Etsy client
// operations GetListing and GetListingInventory.
func (a *EtsyAdapter) GetListing(ctx context.Context, cred ConnectionCredential, externalListingID string) (ListingDetail, error) {
	listingID, err := parseEtsyID(externalListingID, "etsy listing id is required")
	if err != nil {
		return ListingDetail{}, err
	}
	if err := validateEtsyAuth(cred); err != nil {
		return ListingDetail{}, err
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return ListingDetail{}, err
	}
	resp, err := client.GetListingWithResponse(ctx, listingID, nil)
	if err != nil {
		return ListingDetail{}, etsyRequestError(err)
	}
	if resp == nil {
		return ListingDetail{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
		return ListingDetail{}, err
	}
	if resp.JSON200 == nil {
		return ListingDetail{}, decodeError("etsy listing", errors.New("empty response body"))
	}
	listing, err := normalizeEtsyListingWithAssociations(*resp.JSON200)
	if err != nil {
		return ListingDetail{}, err
	}
	inventoryResp, err := client.GetListingInventoryWithResponse(ctx, listingID, nil)
	if err != nil {
		return ListingDetail{}, etsyRequestError(err)
	}
	if inventoryResp == nil {
		return ListingDetail{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(inventoryResp.HTTPResponse, inventoryResp.Body); err != nil {
		return ListingDetail{}, err
	}
	if inventoryResp.JSON200 == nil {
		return ListingDetail{}, decodeError("etsy inventory", errors.New("empty response body"))
	}
	items, err := normalizeEtsyInventoryItems(*inventoryResp.JSON200, listing)
	if err != nil {
		return ListingDetail{}, err
	}
	if len(items) == 0 {
		items = append(items, fallbackEtsyListingItem(listing))
	}
	return ListingDetail{Listing: listing, Items: items}, nil
}

// UpdateListing implements ChannelAdapter using the generated Etsy client
// operation UpdateListing
// (PATCH /v3/application/shops/{shop_id}/listings/{listing_id}).
func (a *EtsyAdapter) UpdateListing(ctx context.Context, cred ConnectionCredential, externalListingID string, update ListingUpdate) error {
	listingID, err := parseEtsyID(externalListingID, "etsy listing id is required")
	if err != nil {
		return err
	}
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return err
	}
	form := url.Values{}
	if strings.TrimSpace(update.Title) != "" {
		form.Set("title", update.Title)
	}
	if update.PriceMinor != nil {
		if *update.PriceMinor < 0 {
			return apperr.New(apperr.CodeInvalidInput, "etsy listing price must not be negative", apperr.WithRetryable(false))
		}
		form.Set("price", strconv.FormatFloat(float64(*update.PriceMinor)/100, 'f', -1, 64))
	}
	if len(form) == 0 {
		return apperr.New(apperr.CodeInvalidInput, "etsy listing update has no changes", apperr.WithRetryable(false))
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return err
	}
	// Etsy's official OpenAPI spec describes updateListing's form body but
	// omits the supported `price` field; use the generated WithBody operation
	// with an x-www-form-urlencoded body so both title and price work.
	resp, err := client.UpdateListingWithBodyWithResponse(
		ctx,
		shopID,
		listingID,
		"application/x-www-form-urlencoded",
		strings.NewReader(form.Encode()),
	)
	if err != nil {
		return etsyRequestError(err)
	}
	if resp == nil {
		return etsyEmptyResponseError()
	}
	return ensureEtsyResponse(resp.HTTPResponse, resp.Body)
}

// CreateListing implements ListingCreator using the generated Etsy client
// operation CreateDraftListing
// (POST /v3/application/shops/{shop_id}/listings).
func (a *EtsyAdapter) CreateListing(ctx context.Context, cred ConnectionCredential, input ListingCreate) (Listing, error) {
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return Listing{}, err
	}
	title := strings.TrimSpace(input.Title)
	description := strings.TrimSpace(input.Description)
	if title == "" || description == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing title and description are required", apperr.WithRetryable(false))
	}
	whoMade := strings.TrimSpace(input.WhoMade)
	whenMade := strings.TrimSpace(input.WhenMade)
	if input.PriceMinor <= 0 || input.Quantity <= 0 || input.TaxonomyID <= 0 || whoMade == "" || whenMade == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing requires price, quantity, taxonomyId, whoMade and whenMade", apperr.WithRetryable(false))
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return Listing{}, err
	}
	form := url.Values{}
	form.Set("title", title)
	form.Set("description", description)
	form.Set("price", strconv.FormatFloat(float64(input.PriceMinor)/100, 'f', -1, 64))
	if input.Quantity > 0 {
		form.Set("quantity", strconv.Itoa(input.Quantity))
	}
	if input.TaxonomyID > 0 {
		form.Set("taxonomy_id", strconv.FormatInt(input.TaxonomyID, 10))
	}
	if whoMade != "" {
		form.Set("who_made", whoMade)
	}
	if whenMade != "" {
		form.Set("when_made", whenMade)
	}
	if len(input.Tags) > 0 {
		form.Set("tags", strings.Join(input.Tags, ","))
	}
	if len(input.Materials) > 0 {
		form.Set("materials", strings.Join(input.Materials, ","))
	}
	if input.ShippingProfileID > 0 {
		form.Set("shipping_profile_id", strconv.FormatInt(input.ShippingProfileID, 10))
	}
	if input.ReturnPolicyID > 0 {
		form.Set("return_policy_id", strconv.FormatInt(input.ReturnPolicyID, 10))
	}
	if listingType := strings.TrimSpace(input.Type); listingType != "" {
		form.Set("type", listingType)
	}
	resp, err := client.CreateDraftListingWithBodyWithResponse(ctx, shopID, "application/x-www-form-urlencoded", strings.NewReader(form.Encode()))
	if err != nil {
		return Listing{}, etsyRequestError(err)
	}
	if resp == nil {
		return Listing{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
		return Listing{}, err
	}
	if resp.JSON201 == nil {
		return Listing{}, decodeError("etsy created listing", errors.New("empty response body"))
	}
	return normalizeEtsyListing(*resp.JSON201)
}

// ListOrders implements ChannelAdapter using the generated Etsy client
// operation GetShopReceipts
// (GET /v3/application/shops/{shop_id}/receipts).
func (a *EtsyAdapter) ListOrders(ctx context.Context, cred ConnectionCredential, q OrderQuery) (OrderPage, error) {
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return OrderPage{}, err
	}
	offset, err := parseEtsyCursor(q.Cursor)
	if err != nil {
		return OrderPage{}, err
	}
	limit := etsyPageLimit(q.Limit)
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return OrderPage{}, err
	}
	limitValue := int64(limit)
	offsetValue := int64(offset)
	params := &etsyapi.GetShopReceiptsParams{
		Limit:  &limitValue,
		Offset: &offsetValue,
	}
	if !q.Since.IsZero() {
		minCreated := q.Since.UTC().Unix()
		params.MinCreated = &minCreated
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	switch status {
	case "":
	case "paid":
		params.WasPaid = boolPtr(true)
	case "shipped":
		params.WasShipped = boolPtr(true)
	case "delivered":
		params.WasDelivered = boolPtr(true)
	case "cancelled", "canceled":
		params.WasCanceled = boolPtr(true)
	default:
		return OrderPage{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported etsy order status: "+status,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"status": q.Status}),
		)
	}
	resp, err := client.GetShopReceiptsWithResponse(ctx, shopID, params)
	if err != nil {
		return OrderPage{}, etsyRequestError(err)
	}
	if resp == nil {
		return OrderPage{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
		return OrderPage{}, err
	}
	if resp.JSON200 == nil {
		return OrderPage{}, decodeError("etsy receipts", errors.New("empty response body"))
	}
	payload := resp.JSON200
	results := []etsyapi.ShopReceipts_Results_Item{}
	if payload.Results != nil {
		results = *payload.Results
	}
	orders := make([]Order, 0, len(results))
	for _, item := range results {
		raw, err := item.AsShopReceipt()
		if err != nil {
			return OrderPage{}, decodeError("etsy receipt", err)
		}
		order, err := normalizeEtsyReceipt(raw)
		if err != nil {
			return OrderPage{}, err
		}
		orders = append(orders, order)
	}
	count := int(etsyDerefInt64(payload.Count))
	return OrderPage{
		Orders:     orders,
		NextCursor: etsyNextCursor(decodeEtsyPagination(resp.Body), count, offset, limit, len(results)),
	}, nil
}

// GetOrder implements ChannelAdapter using the generated Etsy client operation
// GetShopReceipt (GET /v3/application/shops/{shop_id}/receipts/{receipt_id}).
func (a *EtsyAdapter) GetOrder(ctx context.Context, cred ConnectionCredential, externalOrderID string) (OrderDetail, error) {
	orderID, err := parseEtsyID(externalOrderID, "etsy receipt id is required")
	if err != nil {
		return Order{}, err
	}
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return Order{}, err
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return Order{}, err
	}
	resp, err := client.GetShopReceiptWithResponse(ctx, shopID, orderID)
	if err != nil {
		return Order{}, etsyRequestError(err)
	}
	if resp == nil {
		return Order{}, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(resp.HTTPResponse, resp.Body); err != nil {
		return Order{}, err
	}
	if resp.JSON200 == nil {
		return Order{}, decodeError("etsy receipt", errors.New("empty response body"))
	}
	return normalizeEtsyReceipt(*resp.JSON200)
}

// PushFulfillment implements ChannelAdapter. It first reads the current Etsy
// receipt and skips the tracking POST when the receipt is already shipped or
// already carries the same tracking number, making retries idempotent.
func (a *EtsyAdapter) PushFulfillment(ctx context.Context, cred ConnectionCredential, externalOrderID string, input FulfillmentInput) error {
	orderID, err := parseEtsyID(externalOrderID, "etsy receipt id is required")
	if err != nil {
		return err
	}
	if strings.TrimSpace(input.TrackingNumber) == "" {
		return apperr.New(apperr.CodeInvalidInput, "tracking number is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(input.Carrier) == "" {
		return apperr.New(apperr.CodeInvalidInput, "carrier name is required", apperr.WithRetryable(false))
	}
	shopID, err := requireEtsyShopID(cred)
	if err != nil {
		return err
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return err
	}
	receiptResp, err := client.GetShopReceiptWithResponse(ctx, shopID, orderID)
	if err != nil {
		return etsyRequestError(err)
	}
	if receiptResp == nil {
		return etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(receiptResp.HTTPResponse, receiptResp.Body); err != nil {
		return err
	}
	if receiptResp.JSON200 == nil {
		return decodeError("etsy receipt", errors.New("empty response body"))
	}
	receipt := *receiptResp.JSON200
	if etsyReceiptIsShipped(receipt) {
		matched, existing, err := etsyReceiptMatchesFulfillment(receipt, input.TrackingNumber, input.Carrier)
		if err != nil {
			return err
		}
		if matched {
			return nil
		}
		message := "etsy receipt is already shipped with different shipment details"
		if existing != "" {
			message += ": " + existing
		}
		return apperr.New(
			apperr.CodeConflict,
			message,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{
				"receiptId": orderID,
				"existing":  existing,
			}),
		)
	}
	trackingCode := input.TrackingNumber
	carrierName := input.Carrier
	body := etsyapi.CreateReceiptShipmentJSONRequestBody{
		TrackingCode: &trackingCode,
		CarrierName:  &carrierName,
	}
	// Etsy does not document an idempotency header for this endpoint. Forward
	// the shipment idempotency key when present; the receipt check above ensures
	// a retry after a crash or lost response does not duplicate the shipment.
	editor := func(_ context.Context, req *http.Request) error {
		if key := strings.TrimSpace(input.IdempotencyKey); key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		return nil
	}
	resp, err := client.CreateReceiptShipmentWithResponse(ctx, shopID, orderID, body, editor)
	if err != nil {
		return etsyRequestError(err)
	}
	if resp == nil {
		return etsyEmptyResponseError()
	}
	return ensureEtsyResponse(resp.HTTPResponse, resp.Body)
}

// GetAdMetrics implements ChannelAdapter. Etsy ads are not supported by the
// verified official API, so the adapter returns capability_unavailable.
func (a *EtsyAdapter) GetAdMetrics(ctx context.Context, cred ConnectionCredential, q AdMetricsQuery) (AdMetricsResult, error) {
	return AdMetricsResult{}, CapabilityUnavailableError("adsRead")
}

func (a *EtsyAdapter) effectiveBaseURL(cred ConnectionCredential) string {
	if base := strings.TrimRight(strings.TrimSpace(cred.BaseURL), "/"); base != "" {
		return base
	}
	return a.baseURL
}

func (a *EtsyAdapter) newEtsyClient(cred ConnectionCredential) (*etsy.Client, error) {
	if err := validateEtsyAuth(cred); err != nil {
		return nil, err
	}
	client, err := etsy.NewClient(etsy.Config{
		APIKey:      cred.APIKey,
		AccessToken: cred.AccessToken,
		BaseURL:     a.effectiveBaseURL(cred),
		HTTPClient:  a.httpClient,
	})
	if err != nil {
		return nil, apperr.New(apperr.CodeInternal, "build etsy request: "+err.Error())
	}
	return client, nil
}

func etsyRequestError(err error) error {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return apperr.New(
			apperr.CodeInternal,
			"etsy request failed: "+err.Error(),
			apperr.WithRetryable(true),
		)
	}
	return apperr.New(apperr.CodeInternal, "etsy request failed: "+err.Error())
}

func etsyEmptyResponseError() error {
	return apperr.New(apperr.CodeInternal, "etsy response is missing")
}

func ensureEtsyResponse(resp *http.Response, body []byte) error {
	if resp == nil {
		return etsyEmptyResponseError()
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return etsyHTTPError(resp, body)
	}
	return nil
}

func validateEtsyAuth(cred ConnectionCredential) error {
	if strings.TrimSpace(cred.APIKey) == "" {
		return apperr.New(apperr.CodeUnauthorized, "etsy api key is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(cred.AccessToken) == "" {
		return apperr.New(apperr.CodeUnauthorized, "etsy access token is required", apperr.WithRetryable(false))
	}
	return nil
}

func requireEtsyShopID(cred ConnectionCredential) (int64, error) {
	if strings.TrimSpace(cred.ShopID) == "" {
		return 0, apperr.New(apperr.CodeInvalidInput, "etsy shop id is required", apperr.WithRetryable(false))
	}
	if err := validateEtsyAuth(cred); err != nil {
		return 0, err
	}
	shopID, err := strconv.ParseInt(strings.TrimSpace(cred.ShopID), 10, 64)
	if err != nil || shopID <= 0 {
		return 0, apperr.New(
			apperr.CodeInvalidInput,
			"invalid etsy shop id",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"shopId": cred.ShopID}),
		)
	}
	return shopID, nil
}

func parseEtsyID(raw, missingMessage string) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, apperr.New(apperr.CodeInvalidInput, missingMessage, apperr.WithRetryable(false))
	}
	value, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil || value <= 0 {
		return 0, apperr.New(
			apperr.CodeInvalidInput,
			"invalid etsy identifier",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"id": raw}),
		)
	}
	return value, nil
}

func parseEtsyCursor(cursor string) (int, error) {
	cursor = strings.TrimSpace(cursor)
	if cursor == "" {
		return 0, nil
	}
	offset, err := strconv.Atoi(cursor)
	if err != nil || offset < 0 {
		return 0, apperr.New(
			apperr.CodeInvalidInput,
			"invalid etsy cursor",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"cursor": cursor}),
		)
	}
	return offset, nil
}

func etsyPageLimit(limit int) int {
	if limit <= 0 {
		return etsyDefaultPageLimit
	}
	if limit > etsyMaxPageLimit {
		return etsyMaxPageLimit
	}
	return limit
}

type etsyPagination struct {
	EffectiveLimit  int  `json:"effective_limit"`
	EffectiveOffset int  `json:"effective_offset"`
	EffectivePage   int  `json:"effective_page"`
	NextOffset      *int `json:"next_offset"`
	NextPage        *int `json:"next_page"`
}

func decodeEtsyPagination(body []byte) *etsyPagination {
	var envelope struct {
		Pagination *etsyPagination `json:"pagination"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil
	}
	return envelope.Pagination
}

func etsyNextCursor(pagination *etsyPagination, count, offset, limit, resultLen int) string {
	if pagination != nil {
		if pagination.NextOffset != nil {
			if *pagination.NextOffset > offset {
				return strconv.Itoa(*pagination.NextOffset)
			}
			return ""
		}
		if pagination.NextPage != nil {
			effectiveLimit := limit
			if pagination.EffectiveLimit > 0 {
				effectiveLimit = pagination.EffectiveLimit
			}
			if *pagination.NextPage > 0 {
				next := (*pagination.NextPage - 1) * effectiveLimit
				if next > offset {
					return strconv.Itoa(next)
				}
			}
			return ""
		}
	}
	if resultLen > 0 && count > offset+resultLen {
		return strconv.Itoa(offset + resultLen)
	}
	return ""
}

func boolPtr(value bool) *bool {
	return &value
}

func etsyStringsPtr(values []string) *[]string {
	if len(values) == 0 {
		return nil
	}
	copied := make([]string, len(values))
	copy(copied, values)
	return &copied
}

func etsyInt64Ptr(value int64) *int64 {
	if value <= 0 {
		return nil
	}
	return &value
}

func etsyDerefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func etsyDerefInt64(value *int64) int64 {
	if value == nil {
		return 0
	}
	return *value
}

func etsyDerefBool(value *bool) bool {
	if value == nil {
		return false
	}
	return *value
}

func etsyDerefStrings(value *[]string) []string {
	if value == nil {
		return nil
	}
	return *value
}

func normalizeEtsyListing(raw etsyapi.ShopListing) (Listing, error) {
	listingID := etsyDerefInt64(raw.ListingId)
	if listingID == 0 {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing is missing listing_id", apperr.WithRetryable(false))
	}
	if raw.Price == nil {
		return Listing{}, apperr.New(
			apperr.CodeInvalidInput,
			"etsy listing is missing price",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"listingId": listingID}),
		)
	}
	priceMinor, currency, err := normalizeEtsyMoney(raw.Price, "listing price")
	if err != nil {
		return Listing{}, err
	}
	state := ""
	if raw.State != nil {
		state = string(*raw.State)
	}
	whoMade := ""
	if raw.WhoMade != nil {
		whoMade = string(*raw.WhoMade)
	}
	whenMade := ""
	if raw.WhenMade != nil {
		whenMade = string(*raw.WhenMade)
	}
	return finalizeEtsyListing(
		listingID,
		etsyDerefString(raw.Title),
		etsyDerefString(raw.Description),
		etsyDerefString(raw.Url),
		state,
		etsyDerefInt64(raw.Quantity),
		priceMinor,
		currency,
		etsyDerefInt64(raw.ShopId),
		etsyDerefInt64(raw.TaxonomyId),
		etsyDerefStrings(raw.Tags),
		etsyDerefStrings(raw.Materials),
		whoMade,
		whenMade,
	)
}

func normalizeEtsyListingWithAssociations(raw etsyapi.ShopListingWithAssociations) (Listing, error) {
	listingID := etsyDerefInt64(raw.ListingId)
	if listingID == 0 {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing is missing listing_id", apperr.WithRetryable(false))
	}
	if raw.Price == nil {
		return Listing{}, apperr.New(
			apperr.CodeInvalidInput,
			"etsy listing is missing price",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"listingId": listingID}),
		)
	}
	priceMinor, currency, err := normalizeEtsyMoney(raw.Price, "listing price")
	if err != nil {
		return Listing{}, err
	}
	state := ""
	if raw.State != nil {
		state = string(*raw.State)
	}
	whoMade := ""
	if raw.WhoMade != nil {
		whoMade = string(*raw.WhoMade)
	}
	whenMade := ""
	if raw.WhenMade != nil {
		whenMade = string(*raw.WhenMade)
	}
	return finalizeEtsyListing(
		listingID,
		etsyDerefString(raw.Title),
		etsyDerefString(raw.Description),
		etsyDerefString(raw.Url),
		state,
		etsyDerefInt64(raw.Quantity),
		priceMinor,
		currency,
		etsyDerefInt64(raw.ShopId),
		etsyDerefInt64(raw.TaxonomyId),
		etsyDerefStrings(raw.Tags),
		etsyDerefStrings(raw.Materials),
		whoMade,
		whenMade,
	)
}

func finalizeEtsyListing(
	listingID int64,
	title, description, rawURL, state string,
	quantity int64,
	priceMinor int64,
	currency string,
	shopID, taxonomyID int64,
	tags, materials []string,
	whoMade, whenMade string,
) (Listing, error) {
	if strings.TrimSpace(currency) == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing is missing currency", apperr.WithRetryable(false))
	}
	status := strings.TrimSpace(state)
	if status == "" {
		status = "active"
	}
	attributes := map[string]any{
		"quantity": quantity,
	}
	if shopID != 0 {
		attributes["shop_id"] = strconv.FormatInt(shopID, 10)
	}
	if description != "" {
		attributes["description"] = description
	}
	if len(tags) > 0 {
		attributes["tags"] = tags
	}
	if len(materials) > 0 {
		attributes["materials"] = materials
	}
	if taxonomyID != 0 {
		attributes["taxonomy_id"] = taxonomyID
	}
	if whoMade != "" {
		attributes["who_made"] = whoMade
	}
	if whenMade != "" {
		attributes["when_made"] = whenMade
	}
	return Listing{
		ExternalListingID: strconv.FormatInt(listingID, 10),
		Title:             title,
		Status:            status,
		PriceMinor:        priceMinor,
		Currency:          strings.TrimSpace(currency),
		URL:               rawURL,
		Attributes:        attributes,
	}, nil
}

func normalizeEtsyInventoryItems(inventory etsyapi.ListingInventoryWithAssociations, listing Listing) ([]ListingItem, error) {
	if inventory.Products == nil {
		return []ListingItem{}, nil
	}
	rawProducts := *inventory.Products
	items := make([]ListingItem, 0, len(rawProducts))
	for _, item := range rawProducts {
		product, err := item.AsListingInventoryProduct()
		if err != nil {
			return nil, decodeError("etsy inventory product", err)
		}
		mapped, err := normalizeEtsyInventoryProduct(product, listing)
		if err != nil {
			return nil, err
		}
		items = append(items, mapped)
	}
	return items, nil
}

func normalizeEtsyInventoryProduct(product etsyapi.ListingInventoryProduct, listing Listing) (ListingItem, error) {
	priceMinor := listing.PriceMinor
	currency := listing.Currency
	totalQuantity := 0
	firstOfferingID := int64(0)
	hasEnabledPrice := false
	hasAnyPrice := false

	var offerings []etsyapi.ListingInventoryProductOffering
	if product.Offerings != nil {
		for _, item := range *product.Offerings {
			offering, err := item.AsListingInventoryProductOffering()
			if err != nil {
				return ListingItem{}, decodeError("etsy offering", err)
			}
			offerings = append(offerings, offering)
		}
	}
	for _, offering := range offerings {
		if etsyDerefBool(offering.IsDeleted) {
			continue
		}
		totalQuantity += int(etsyDerefInt64(offering.Quantity))
		offeringID := etsyDerefInt64(offering.OfferingId)
		if firstOfferingID == 0 && offeringID != 0 {
			firstOfferingID = offeringID
		}
		if offering.Price == nil {
			continue
		}
		offeringPrice, offeringCurrency, err := normalizeEtsyMoney(offering.Price, "offering price")
		if err != nil {
			return ListingItem{}, err
		}
		if strings.TrimSpace(offeringCurrency) == "" {
			offeringCurrency = currency
		}
		if strings.TrimSpace(offeringCurrency) == "" {
			return ListingItem{}, apperr.New(apperr.CodeInvalidInput, "etsy offering is missing currency", apperr.WithRetryable(false))
		}
		if !hasAnyPrice {
			priceMinor = offeringPrice
			currency = offeringCurrency
			hasAnyPrice = true
		}
		if etsyDerefBool(offering.IsEnabled) && !hasEnabledPrice {
			priceMinor = offeringPrice
			currency = offeringCurrency
			hasEnabledPrice = true
		}
	}

	var properties []etsyapi.ListingPropertyValue
	if product.PropertyValues != nil {
		for _, item := range *product.PropertyValues {
			property, err := item.AsListingPropertyValue()
			if err != nil {
				return ListingItem{}, decodeError("etsy listing property", err)
			}
			properties = append(properties, property)
		}
	}

	productID := etsyDerefInt64(product.ProductId)
	sku := etsyDerefString(product.Sku)
	externalItemID := ""
	if productID != 0 {
		externalItemID = strconv.FormatInt(productID, 10)
	} else {
		externalItemID = listing.ExternalListingID
	}

	identifiers := make([]Identifier, 0, 4+len(properties))
	if listing.ExternalListingID != "" {
		identifiers = append(identifiers, Identifier{Type: "listing_id", Value: listing.ExternalListingID})
	}
	if productID != 0 {
		identifiers = append(identifiers, Identifier{Type: "product_id", Value: strconv.FormatInt(productID, 10)})
	}
	if sku != "" {
		identifiers = append(identifiers, Identifier{Type: "sku", Value: sku})
	}
	identifiers = append(identifiers, etsyVariationIdentifiers(properties)...)

	itemType := "simple"
	if len(properties) > 0 {
		itemType = "variation"
	}
	status := listing.Status
	if status == "" {
		status = "active"
	}
	attributes := map[string]any{
		"quantity": totalQuantity,
	}
	if productID != 0 {
		attributes["product_id"] = strconv.FormatInt(productID, 10)
	}
	if sku != "" {
		attributes["sku"] = sku
	}
	if firstOfferingID != 0 {
		attributes["offering_id"] = strconv.FormatInt(firstOfferingID, 10)
	}
	if len(properties) > 0 {
		attributes["property_values"] = etsyPropertyValuesToAttributes(properties)
	}

	return ListingItem{
		ExternalItemID: externalItemID,
		ItemType:       itemType,
		Title:          listing.Title,
		SellerSKU:      sku,
		Identifiers:    identifiers,
		PriceMinor:     priceMinor,
		Currency:       currency,
		Status:         status,
		Attributes:     attributes,
	}, nil
}

func fallbackEtsyListingItem(listing Listing) ListingItem {
	identifiers := make([]Identifier, 0, 1)
	if listing.ExternalListingID != "" {
		identifiers = append(identifiers, Identifier{Type: "listing_id", Value: listing.ExternalListingID})
	}
	return ListingItem{
		ExternalItemID: listing.ExternalListingID,
		ItemType:       "simple",
		Title:          listing.Title,
		Identifiers:    identifiers,
		PriceMinor:     listing.PriceMinor,
		Currency:       listing.Currency,
		Status:         listing.Status,
		Attributes:     map[string]any{},
	}
}

func etsyVariationIdentifiers(properties []etsyapi.ListingPropertyValue) []Identifier {
	ids := make([]Identifier, 0, len(properties))
	for _, property := range properties {
		name := strings.TrimSpace(etsyDerefString(property.PropertyName))
		values := etsyPropertyValues(property)
		if len(values) == 0 {
			continue
		}
		value := strings.Join(values, ",")
		if name != "" {
			value = name + "=" + value
		}
		ids = append(ids, Identifier{Type: "variation", Value: value})
	}
	return ids
}

func etsyPropertyValues(property etsyapi.ListingPropertyValue) []string {
	if property.Values == nil {
		return nil
	}
	return *property.Values
}

func etsyPropertyValuesToAttributes(properties []etsyapi.ListingPropertyValue) []map[string]any {
	result := make([]map[string]any, 0, len(properties))
	for _, property := range properties {
		entry := map[string]any{
			"property_id":   etsyDerefInt64(property.PropertyId),
			"property_name": etsyDerefString(property.PropertyName),
			"values":        etsyPropertyValues(property),
		}
		if scaleName := etsyDerefString(property.ScaleName); scaleName != "" {
			entry["scale_name"] = scaleName
		}
		result = append(result, entry)
	}
	return result
}

func etsyTransactionVariationIdentifiers(variations []etsyapi.TransactionVariations) []Identifier {
	ids := make([]Identifier, 0, len(variations))
	for _, variation := range variations {
		name := strings.TrimSpace(etsyDerefString(variation.FormattedName))
		value := strings.TrimSpace(etsyDerefString(variation.FormattedValue))
		if value == "" {
			continue
		}
		if name != "" {
			value = name + "=" + value
		}
		ids = append(ids, Identifier{Type: "variation", Value: value})
	}
	return ids
}

func etsyTransactionVariationsToAttributes(variations []etsyapi.TransactionVariations) []map[string]any {
	result := make([]map[string]any, 0, len(variations))
	for _, variation := range variations {
		entry := map[string]any{
			"property_id":   etsyDerefInt64(variation.PropertyId),
			"property_name": etsyDerefString(variation.FormattedName),
			"values":        []string{etsyDerefString(variation.FormattedValue)},
		}
		if valueID := etsyDerefInt64(variation.ValueId); valueID != 0 {
			entry["value_id"] = valueID
		}
		result = append(result, entry)
	}
	return result
}

func etsyReceiptIsShipped(receipt etsyapi.ShopReceipt) bool {
	if etsyDerefBool(receipt.IsShipped) {
		return true
	}
	if receipt.Status != nil {
		switch strings.ToLower(strings.TrimSpace(string(*receipt.Status))) {
		case "shipped", "completed", "delivered":
			return true
		}
	}
	return false
}

func normalizeEtsyCarrier(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(value)), " "))
}

// etsyReceiptMatchesFulfillment compares the requested shipment with the
// receipt's existing ShopReceiptShipment records. It returns the matching
// status and a redacted human-readable summary of existing tracking/carrier
// values for conflict errors.
func etsyReceiptMatchesFulfillment(receipt etsyapi.ShopReceipt, trackingNumber, carrier string) (bool, string, error) {
	wantTracking := strings.TrimSpace(trackingNumber)
	wantCarrier := normalizeEtsyCarrier(carrier)
	if wantTracking == "" {
		return false, "", apperr.New(apperr.CodeInvalidInput, "tracking number is required", apperr.WithRetryable(false))
	}
	if receipt.Shipments == nil || len(*receipt.Shipments) == 0 {
		return false, "no existing shipment tracking is available", nil
	}
	parts := make([]string, 0, len(*receipt.Shipments))
	for _, item := range *receipt.Shipments {
		shipment, err := item.AsShopReceiptShipment()
		if err != nil {
			continue
		}
		code := strings.TrimSpace(etsyDerefString(shipment.TrackingCode))
		carrierName := strings.TrimSpace(etsyDerefString(shipment.CarrierName))
		if code == "" && carrierName == "" {
			continue
		}
		parts = append(parts, "tracking="+code+" carrier="+carrierName)
		if code == "" || !strings.EqualFold(code, wantTracking) {
			continue
		}
		platformCarrier := normalizeEtsyCarrier(carrierName)
		if platformCarrier != "" && platformCarrier != wantCarrier {
			continue
		}
		return true, "", nil
	}
	if len(parts) == 0 {
		return false, "no existing shipment tracking is available", nil
	}
	return false, strings.Join(parts, "; "), nil
}

func normalizeEtsyReceipt(raw etsyapi.ShopReceipt) (Order, error) {
	receiptID := etsyDerefInt64(raw.ReceiptId)
	if receiptID == 0 {
		return Order{}, apperr.New(apperr.CodeInvalidInput, "etsy receipt is missing receipt_id", apperr.WithRetryable(false))
	}
	var totalMoney interface {
		AsMoney() (etsyapi.Money, error)
	}
	if raw.Grandtotal != nil {
		totalMoney = *raw.Grandtotal
	} else if raw.TotalPrice != nil {
		totalMoney = *raw.TotalPrice
	}
	if totalMoney == nil {
		return Order{}, apperr.New(
			apperr.CodeInvalidInput,
			"etsy receipt is missing total",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"receiptId": receiptID}),
		)
	}
	totalMinor, currency, err := normalizeEtsyMoneyValue(totalMoney, "receipt total")
	if err != nil {
		return Order{}, err
	}
	if strings.TrimSpace(currency) == "" {
		return Order{}, apperr.New(apperr.CodeInvalidInput, "etsy receipt is missing currency", apperr.WithRetryable(false))
	}
	var subtotalMinor, shippingMinor, taxMinor int64
	if raw.Subtotal != nil {
		if subtotalMinor, _, err = normalizeEtsyMoney(raw.Subtotal, "receipt subtotal"); err != nil {
			return Order{}, err
		}
	}
	if raw.TotalShippingCost != nil {
		if shippingMinor, _, err = normalizeEtsyMoney(raw.TotalShippingCost, "receipt shipping"); err != nil {
			return Order{}, err
		}
	}
	if raw.TotalTaxCost != nil {
		if taxMinor, _, err = normalizeEtsyMoney(raw.TotalTaxCost, "receipt tax"); err != nil {
			return Order{}, err
		}
	}

	var rawTransactions []etsyapi.ShopReceipt_Transactions_Item
	if raw.Transactions != nil {
		rawTransactions = *raw.Transactions
	}
	items := make([]OrderItem, 0, len(rawTransactions))
	for _, transactionItem := range rawTransactions {
		tx, err := transactionItem.AsShopReceiptTransaction()
		if err != nil {
			return Order{}, decodeError("etsy receipt transaction", err)
		}
		transactionID := etsyDerefInt64(tx.TransactionId)
		if transactionID == 0 {
			return Order{}, apperr.New(apperr.CodeInvalidInput, "etsy transaction is missing transaction_id", apperr.WithRetryable(false))
		}
		if tx.Price == nil {
			return Order{}, apperr.New(
				apperr.CodeInvalidInput,
				"etsy transaction is missing price",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"transactionId": transactionID}),
			)
		}
		unitMinor, txCurrency, err := normalizeEtsyMoney(tx.Price, "transaction price")
		if err != nil {
			return Order{}, err
		}
		if strings.TrimSpace(txCurrency) == "" {
			txCurrency = currency
		}
		quantity := int(etsyDerefInt64(tx.Quantity))
		if quantity <= 0 {
			quantity = 1
		}
		externalListingID := ""
		externalItemID := ""
		identifiers := make([]Identifier, 0, 6)
		if listingID := etsyDerefInt64(tx.ListingId); listingID != 0 {
			externalListingID = strconv.FormatInt(listingID, 10)
			identifiers = append(identifiers, Identifier{Type: "listing_id", Value: externalListingID})
		}
		if productID := etsyDerefInt64(tx.ProductId); productID != 0 {
			externalItemID = strconv.FormatInt(productID, 10)
			identifiers = append(identifiers, Identifier{Type: "product_id", Value: externalItemID})
		}
		if sku := etsyDerefString(tx.Sku); sku != "" {
			identifiers = append(identifiers, Identifier{Type: "sku", Value: sku})
		}
		var variations []etsyapi.TransactionVariations
		if tx.Variations != nil {
			for _, variationItem := range *tx.Variations {
				variation, err := variationItem.AsTransactionVariations()
				if err != nil {
					return Order{}, decodeError("etsy transaction variation", err)
				}
				variations = append(variations, variation)
			}
		}
		identifiers = append(identifiers, etsyTransactionVariationIdentifiers(variations)...)
		attributes := map[string]any{}
		if len(variations) > 0 {
			attributes["variations"] = etsyTransactionVariationsToAttributes(variations)
		}
		items = append(items, OrderItem{
			ExternalLineID:    strconv.FormatInt(transactionID, 10),
			ExternalListingID: externalListingID,
			ExternalItemID:    externalItemID,
			Title:             etsyDerefString(tx.Title),
			SellerSKU:         etsyDerefString(tx.Sku),
			Identifiers:       identifiers,
			Quantity:          quantity,
			UnitPriceMinor:    unitMinor,
			Currency:          strings.TrimSpace(txCurrency),
			Attributes:        attributes,
		})
	}

	placedAt := ""
	createdTimestamp := etsyDerefInt64(raw.CreatedTimestamp)
	if createdTimestamp == 0 {
		createdTimestamp = etsyDerefInt64(raw.CreateTimestamp)
	}
	if createdTimestamp > 0 {
		placedAt = time.Unix(createdTimestamp, 0).UTC().Format(time.RFC3339)
	}
	status := ""
	if raw.Status != nil {
		status = string(*raw.Status)
	}
	name := etsyDerefString(raw.Name)
	receiptIDString := strconv.FormatInt(receiptID, 10)
	return Order{
		ID:              receiptIDString,
		ExternalOrderID: receiptIDString,
		Status:          status,
		Currency:        strings.TrimSpace(currency),
		SubtotalMinor:   subtotalMinor,
		ShippingMinor:   shippingMinor,
		TaxMinor:        taxMinor,
		TotalMinor:      totalMinor,
		BuyerName:       name,
		ShippingAddress: ShippingAddress{
			Name:       name,
			Line1:      etsyDerefString(raw.FirstLine),
			Line2:      etsyDerefString(raw.SecondLine),
			City:       etsyDerefString(raw.City),
			State:      etsyDerefString(raw.State),
			PostalCode: etsyDerefString(raw.Zip),
			Country:    etsyDerefString(raw.CountryIso),
		},
		PlacedAt: placedAt,
		Items:    items,
	}, nil
}

type etsyMoneyUnion interface {
	AsMoney() (etsyapi.Money, error)
}

func normalizeEtsyMoney[T etsyMoneyUnion](money *T, field string) (int64, string, error) {
	if money == nil {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" is missing", apperr.WithRetryable(false))
	}
	value := *money
	return normalizeEtsyMoneyValue(value, field)
}

func normalizeEtsyMoneyValue(money interface {
	AsMoney() (etsyapi.Money, error)
}, field string) (int64, string, error) {
	if money == nil {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" is missing", apperr.WithRetryable(false))
	}
	value, err := money.AsMoney()
	if err != nil {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" is invalid: "+err.Error(), apperr.WithRetryable(false))
	}
	return normalizeEtsyMoneyFields(value, field)
}

func normalizeEtsyMoneyFields(money etsyapi.Money, field string) (int64, string, error) {
	divisor := etsyDerefInt64(money.Divisor)
	if divisor <= 0 {
		return 0, "", apperr.New(
			apperr.CodeInvalidInput,
			"etsy "+field+" has invalid divisor",
			apperr.WithRetryable(false),
		)
	}
	amount := etsyDerefInt64(money.Amount)
	if amount < 0 {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" has negative amount", apperr.WithRetryable(false))
	}
	minor := (amount*100 + divisor/2) / divisor
	return minor, strings.TrimSpace(etsyDerefString(money.CurrencyCode)), nil
}

func etsyHTTPError(resp *http.Response, body []byte) error {
	detail := parseEtsyErrorDetail(body)
	message := fmt.Sprintf("etsy request failed with status %d", resp.StatusCode)
	if detail != "" {
		message += ": " + detail
	}
	context := map[string]any{"status": resp.StatusCode}
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return apperr.New(apperr.CodeUnauthorized, message, apperr.WithRetryable(false), apperr.WithContext(context))
	case resp.StatusCode == http.StatusForbidden:
		return apperr.New(CodeCapabilityUnavailable, message, apperr.WithRetryable(false), apperr.WithContext(context))
	case resp.StatusCode == http.StatusTooManyRequests:
		if retryAfter := parseEtsyRetryAfter(resp.Header.Get("Retry-After")); retryAfter > 0 {
			context["retryAfter"] = retryAfter
		}
		return apperr.New(apperr.CodeRateLimited, message, apperr.WithRetryable(true), apperr.WithContext(context))
	case resp.StatusCode >= http.StatusInternalServerError:
		return apperr.New(apperr.CodeInternal, message, apperr.WithRetryable(true), apperr.WithContext(context))
	default:
		return apperr.New(apperr.CodeInvalidInput, message, apperr.WithRetryable(false), apperr.WithContext(context))
	}
}

// parseEtsyRetryAfter parses Retry-After as either delta-seconds or an
// HTTP-date into a positive duration.
func parseEtsyRetryAfter(raw string) time.Duration {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0
	}
	if seconds, err := strconv.ParseFloat(trimmed, 64); err == nil {
		if seconds <= 0 {
			return 0
		}
		return time.Duration(seconds * float64(time.Second))
	}
	if at, err := http.ParseTime(trimmed); err == nil {
		if wait := time.Until(at); wait > 0 {
			return wait
		}
	}
	return 0
}

func parseEtsyErrorDetail(body []byte) string {
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return strings.TrimSpace(string(body))
	}
	parts := make([]string, 0, 2)
	for _, key := range []string{"error", "error_description", "message"} {
		if value, ok := payload[key].(string); ok && strings.TrimSpace(value) != "" {
			parts = append(parts, strings.TrimSpace(value))
		}
	}
	return strings.Join(parts, ": ")
}

func decodeError(resource string, err error) error {
	return apperr.New(apperr.CodeInternal, "decode "+resource+" response: "+err.Error())
}
