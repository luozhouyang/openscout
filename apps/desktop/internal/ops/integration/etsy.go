package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const (
	etsyPlatform           = "etsy"
	etsyDefaultBaseURL     = "https://openapi.etsy.com"
	etsyPageLimit          = 25
	etsyAPIVersionPrefix   = "/v3/application"
	etsyDefaultHTTPTimeout = 30 * time.Second
)

// EtsyAdapter implements ChannelAdapter against Etsy Open API v3.
type EtsyAdapter struct {
	httpClient *http.Client
	baseURL    string
}

// NewEtsyAdapter creates an adapter for Etsy Open API v3. If httpClient is nil,
// a default client with a bounded timeout is used. If baseURL is empty, the
// production Etsy API host is used.
func NewEtsyAdapter(httpClient *http.Client, baseURL string) *EtsyAdapter {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: etsyDefaultHTTPTimeout}
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = etsyDefaultBaseURL
	}
	return &EtsyAdapter{httpClient: httpClient, baseURL: baseURL}
}

// Platform implements ChannelAdapter.
func (a *EtsyAdapter) Platform() string { return etsyPlatform }

// Capabilities implements ChannelAdapter. Etsy ads support is intentionally
// marked false until verified against the official API.
func (a *EtsyAdapter) Capabilities() Capabilities {
	return Capabilities{
		ProductsRead:     true,
		ProductsWrite:    true,
		OrdersRead:       true,
		FulfillmentWrite: true,
		AdsRead:          false,
	}
}

type etsyListingsResponse struct {
	Count      int             `json:"count"`
	Results    []etsyListing   `json:"results"`
	Pagination *etsyPagination `json:"pagination"`
}

type etsyListing struct {
	ListingID    int64      `json:"listing_id"`
	ShopID       int64      `json:"shop_id"`
	Title        string     `json:"title"`
	State        string     `json:"state"`
	Quantity     int        `json:"quantity"`
	URL          string     `json:"url"`
	CurrencyCode string     `json:"currency_code"`
	Price        *etsyMoney `json:"price"`
}

type etsyMoney struct {
	Amount       int64  `json:"amount"`
	Divisor      int64  `json:"divisor"`
	CurrencyCode string `json:"currency_code"`
}

type etsyPagination struct {
	EffectiveLimit  int  `json:"effective_limit"`
	EffectiveOffset int  `json:"effective_offset"`
	EffectivePage   int  `json:"effective_page"`
	NextOffset      *int `json:"next_offset"`
	NextPage        *int `json:"next_page"`
}

type etsyReceiptsResponse struct {
	Count      int             `json:"count"`
	Results    []etsyReceipt   `json:"results"`
	Pagination *etsyPagination `json:"pagination"`
}

type etsyReceipt struct {
	ReceiptID         int64             `json:"receipt_id"`
	Name              string            `json:"name"`
	FirstLine         string            `json:"first_line"`
	SecondLine        string            `json:"second_line"`
	City              string            `json:"city"`
	State             string            `json:"state"`
	Zip               string            `json:"zip"`
	CountryISO        string            `json:"country_iso"`
	Status            string            `json:"status"`
	CreatedTimestamp  int64             `json:"created_timestamp"`
	CurrencyCode      string            `json:"currency_code"`
	Subtotal          *etsyMoney        `json:"subtotal"`
	TotalShippingCost *etsyMoney        `json:"total_shipping_cost"`
	TotalTaxCost      *etsyMoney        `json:"total_tax_cost"`
	TotalPrice        *etsyMoney        `json:"total_price"`
	GrandTotal        *etsyMoney        `json:"grandtotal"`
	Transactions      []etsyTransaction `json:"transactions"`
}

type etsyTransaction struct {
	TransactionID int64      `json:"transaction_id"`
	Title         string     `json:"title"`
	SKU           string     `json:"sku"`
	Quantity      int        `json:"quantity"`
	Price         *etsyMoney `json:"price"`
}

type etsyReceiptShipment struct {
	TrackingCode string `json:"tracking_code"`
	CarrierName  string `json:"carrier_name"`
}

type etsyReceiptDetail struct {
	ReceiptID int64                 `json:"receipt_id"`
	IsShipped bool                  `json:"is_shipped"`
	Status    string                `json:"status"`
	Shipments []etsyReceiptShipment `json:"shipments"`
}

func (r etsyReceiptDetail) alreadyFulfilled(trackingNumber string) bool {
	if r.IsShipped {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(r.Status)) {
	case "shipped", "completed", "delivered":
		return true
	}
	wantTracking := strings.TrimSpace(trackingNumber)
	for _, shipment := range r.Shipments {
		code := strings.TrimSpace(shipment.TrackingCode)
		if code == "" {
			continue
		}
		if wantTracking == "" || strings.EqualFold(code, wantTracking) {
			return true
		}
		return true
	}
	return false
}

type etsyErrorBody struct {
	Error            string `json:"error"`
	ErrorDescription string `json:"error_description"`
	Message          string `json:"message"`
}

// ListListings implements ChannelAdapter using
// GET /v3/application/shops/{shop_id}/listings/active.
func (a *EtsyAdapter) ListListings(ctx context.Context, cred ConnectionCredential, cursor string) (ListingPage, error) {
	offset, err := parseEtsyCursor(cursor)
	if err != nil {
		return ListingPage{}, err
	}
	path := etsyAPIVersionPrefix + "/shops/" + url.PathEscape(cred.ShopID) + "/listings/active"
	query := etsyPageQuery(offset)
	body, err := a.do(ctx, cred, http.MethodGet, path, query, nil, nil)
	if err != nil {
		return ListingPage{}, err
	}
	var payload etsyListingsResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return ListingPage{}, decodeError("etsy listings", err)
	}
	listings := make([]Listing, 0, len(payload.Results))
	for _, raw := range payload.Results {
		listing, err := normalizeEtsyListing(raw)
		if err != nil {
			return ListingPage{}, err
		}
		listings = append(listings, listing)
	}
	return ListingPage{
		Listings:   listings,
		NextCursor: etsyNextCursor(payload.Pagination, payload.Count, offset, etsyPageLimit, len(payload.Results)),
	}, nil
}

// UpdateListing implements ChannelAdapter using
// PATCH /v3/application/shops/{shop_id}/listings/{listing_id}.
func (a *EtsyAdapter) UpdateListing(ctx context.Context, cred ConnectionCredential, update ListingUpdate) error {
	if strings.TrimSpace(update.ExternalID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "etsy listing id is required", apperr.WithRetryable(false))
	}
	payload := make(map[string]any)
	if update.Title != "" {
		payload["title"] = update.Title
	}
	if update.Description != "" {
		payload["description"] = update.Description
	}
	if update.Status != "" {
		payload["state"] = update.Status
	}
	if update.PriceMinor > 0 {
		currency := strings.TrimSpace(update.Currency)
		if currency == "" {
			return apperr.New(apperr.CodeInvalidInput, "etsy listing price currency is required", apperr.WithRetryable(false))
		}
		payload["price"] = map[string]any{
			"amount":        update.PriceMinor,
			"divisor":       100,
			"currency_code": currency,
		}
	}
	if update.Quantity > 0 {
		payload["quantity"] = update.Quantity
	}
	if len(payload) == 0 {
		return apperr.New(apperr.CodeInvalidInput, "etsy listing update has no changes", apperr.WithRetryable(false))
	}
	path := etsyAPIVersionPrefix + "/shops/" + url.PathEscape(cred.ShopID) + "/listings/" + url.PathEscape(update.ExternalID)
	_, err := a.do(ctx, cred, http.MethodPatch, path, nil, payload, nil)
	return err
}

// ListOrders implements ChannelAdapter using
// GET /v3/application/shops/{shop_id}/receipts.
func (a *EtsyAdapter) ListOrders(ctx context.Context, cred ConnectionCredential, since time.Time, cursor string) (OrderPage, error) {
	offset, err := parseEtsyCursor(cursor)
	if err != nil {
		return OrderPage{}, err
	}
	path := etsyAPIVersionPrefix + "/shops/" + url.PathEscape(cred.ShopID) + "/receipts"
	query := etsyPageQuery(offset)
	if !since.IsZero() {
		query.Set("min_created", strconv.FormatInt(since.UTC().Unix(), 10))
	}
	body, err := a.do(ctx, cred, http.MethodGet, path, query, nil, nil)
	if err != nil {
		return OrderPage{}, err
	}
	var payload etsyReceiptsResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return OrderPage{}, decodeError("etsy receipts", err)
	}
	orders := make([]Order, 0, len(payload.Results))
	for _, raw := range payload.Results {
		order, err := normalizeEtsyReceipt(raw)
		if err != nil {
			return OrderPage{}, err
		}
		orders = append(orders, order)
	}
	return OrderPage{
		Orders:     orders,
		NextCursor: etsyNextCursor(payload.Pagination, payload.Count, offset, etsyPageLimit, len(payload.Results)),
	}, nil
}

// PushFulfillment implements ChannelAdapter. It first reads the current Etsy
// receipt and skips the tracking POST when the receipt is already fulfilled or
// already carries the same tracking number, making retries idempotent.
func (a *EtsyAdapter) PushFulfillment(ctx context.Context, cred ConnectionCredential, order ExternalOrderRef, shipment Shipment) error {
	if strings.TrimSpace(order.ExternalOrderID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "etsy receipt id is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(shipment.TrackingNumber) == "" {
		return apperr.New(apperr.CodeInvalidInput, "tracking number is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(shipment.Carrier) == "" {
		return apperr.New(apperr.CodeInvalidInput, "carrier name is required", apperr.WithRetryable(false))
	}
	receiptPath := etsyAPIVersionPrefix + "/shops/" + url.PathEscape(cred.ShopID) + "/receipts/" + url.PathEscape(order.ExternalOrderID)
	body, err := a.do(ctx, cred, http.MethodGet, receiptPath, nil, nil, nil)
	if err != nil {
		return err
	}
	var receipt etsyReceiptDetail
	if err := json.Unmarshal(body, &receipt); err != nil {
		return decodeError("etsy receipt", err)
	}
	if receipt.alreadyFulfilled(shipment.TrackingNumber) {
		return nil
	}
	payload := map[string]any{
		"tracking_code": shipment.TrackingNumber,
		"carrier_name":  shipment.Carrier,
	}
	// Etsy does not document an idempotency header for this endpoint. Forward
	// the shipment idempotency key when present; the receipt check above ensures
	// a retry after a crash or lost response does not duplicate the shipment.
	headers := make(map[string]string)
	if key := strings.TrimSpace(shipment.IdempotencyKey); key != "" {
		headers["Idempotency-Key"] = key
	}
	trackingPath := receiptPath + "/tracking"
	_, err = a.do(ctx, cred, http.MethodPost, trackingPath, nil, payload, headers)
	return err
}

func (a *EtsyAdapter) do(ctx context.Context, cred ConnectionCredential, method, path string, query url.Values, payload any, headers map[string]string) ([]byte, error) {
	if err := validateEtsyCredential(cred); err != nil {
		return nil, err
	}
	var bodyReader io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, apperr.New(apperr.CodeInternal, "encode etsy request: "+err.Error())
		}
		bodyReader = bytes.NewReader(data)
	}
	rawURL := a.baseURL + path
	if len(query) > 0 {
		rawURL += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, rawURL, bodyReader)
	if err != nil {
		return nil, apperr.New(apperr.CodeInternal, "build etsy request: "+err.Error())
	}
	req.Header.Set("x-api-key", cred.APIKey)
	req.Header.Set("Authorization", "Bearer "+cred.AccessToken)
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}

	resp, err := a.httpClient.Do(req)
	if err != nil {
		return nil, apperr.New(
			apperr.CodeInternal,
			"etsy request failed: "+err.Error(),
			apperr.WithRetryable(true),
		)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, apperr.New(
			apperr.CodeInternal,
			"read etsy response: "+err.Error(),
			apperr.WithRetryable(true),
		)
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, etsyHTTPError(resp, body)
	}
	return body, nil
}

func validateEtsyCredential(cred ConnectionCredential) error {
	if strings.TrimSpace(cred.ShopID) == "" {
		return apperr.New(apperr.CodeInvalidInput, "etsy shop id is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(cred.APIKey) == "" {
		return apperr.New(apperr.CodeUnauthorized, "etsy api key is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(cred.AccessToken) == "" {
		return apperr.New(apperr.CodeUnauthorized, "etsy access token is required", apperr.WithRetryable(false))
	}
	return nil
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

func etsyPageQuery(offset int) url.Values {
	query := url.Values{}
	query.Set("limit", strconv.Itoa(etsyPageLimit))
	query.Set("offset", strconv.Itoa(offset))
	return query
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

func normalizeEtsyListing(raw etsyListing) (Listing, error) {
	if raw.ListingID == 0 {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing is missing listing_id", apperr.WithRetryable(false))
	}
	if raw.Price == nil {
		return Listing{}, apperr.New(
			apperr.CodeInvalidInput,
			"etsy listing is missing price",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"listingId": raw.ListingID}),
		)
	}
	priceMinor, currency, err := normalizeEtsyMoney(raw.Price, "listing price")
	if err != nil {
		return Listing{}, err
	}
	if currency == "" {
		currency = strings.TrimSpace(raw.CurrencyCode)
	}
	if currency == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "etsy listing is missing currency", apperr.WithRetryable(false))
	}
	status := strings.TrimSpace(raw.State)
	if status == "" {
		status = "active"
	}
	listing := Listing{
		ExternalID: strconv.FormatInt(raw.ListingID, 10),
		Title:      raw.Title,
		Status:     status,
		PriceMinor: priceMinor,
		Currency:   currency,
		URL:        raw.URL,
		Quantity:   raw.Quantity,
	}
	if raw.ShopID != 0 {
		listing.ShopID = strconv.FormatInt(raw.ShopID, 10)
	}
	return listing, nil
}

func normalizeEtsyReceipt(raw etsyReceipt) (Order, error) {
	if raw.ReceiptID == 0 {
		return Order{}, apperr.New(apperr.CodeInvalidInput, "etsy receipt is missing receipt_id", apperr.WithRetryable(false))
	}
	totalMoney := raw.GrandTotal
	if totalMoney == nil {
		totalMoney = raw.TotalPrice
	}
	if totalMoney == nil {
		return Order{}, apperr.New(
			apperr.CodeInvalidInput,
			"etsy receipt is missing total",
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"receiptId": raw.ReceiptID}),
		)
	}
	totalMinor, currency, err := normalizeEtsyMoney(totalMoney, "receipt total")
	if err != nil {
		return Order{}, err
	}
	if currency == "" {
		currency = strings.TrimSpace(raw.CurrencyCode)
	}
	if currency == "" {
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
	items := make([]OrderItem, 0, len(raw.Transactions))
	for _, tx := range raw.Transactions {
		if tx.TransactionID == 0 {
			return Order{}, apperr.New(apperr.CodeInvalidInput, "etsy transaction is missing transaction_id", apperr.WithRetryable(false))
		}
		if tx.Price == nil {
			return Order{}, apperr.New(
				apperr.CodeInvalidInput,
				"etsy transaction is missing price",
				apperr.WithRetryable(false),
				apperr.WithContext(map[string]any{"transactionId": tx.TransactionID}),
			)
		}
		unitMinor, _, err := normalizeEtsyMoney(tx.Price, "transaction price")
		if err != nil {
			return Order{}, err
		}
		quantity := tx.Quantity
		if quantity <= 0 {
			quantity = 1
		}
		items = append(items, OrderItem{
			ExternalLineID: strconv.FormatInt(tx.TransactionID, 10),
			Title:          tx.Title,
			SKU:            tx.SKU,
			Quantity:       quantity,
			UnitPriceMinor: unitMinor,
		})
	}
	placedAt := ""
	if raw.CreatedTimestamp > 0 {
		placedAt = time.Unix(raw.CreatedTimestamp, 0).UTC().Format(time.RFC3339)
	}
	return Order{
		ExternalID:    strconv.FormatInt(raw.ReceiptID, 10),
		Status:        raw.Status,
		Currency:      currency,
		SubtotalMinor: subtotalMinor,
		ShippingMinor: shippingMinor,
		TaxMinor:      taxMinor,
		TotalMinor:    totalMinor,
		BuyerName:     raw.Name,
		ShippingAddress: ShippingAddress{
			Name:       raw.Name,
			Line1:      raw.FirstLine,
			Line2:      raw.SecondLine,
			City:       raw.City,
			State:      raw.State,
			PostalCode: raw.Zip,
			Country:    raw.CountryISO,
		},
		PlacedAt: placedAt,
		Items:    items,
	}, nil
}

func normalizeEtsyMoney(money *etsyMoney, field string) (int64, string, error) {
	if money == nil {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" is missing", apperr.WithRetryable(false))
	}
	if money.Divisor <= 0 {
		return 0, "", apperr.New(
			apperr.CodeInvalidInput,
			"etsy "+field+" has invalid divisor",
			apperr.WithRetryable(false),
		)
	}
	if money.Amount < 0 {
		return 0, "", apperr.New(apperr.CodeInvalidInput, "etsy "+field+" has negative amount", apperr.WithRetryable(false))
	}
	minor := (money.Amount*100 + money.Divisor/2) / money.Divisor
	return minor, strings.TrimSpace(money.CurrencyCode), nil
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
		if retryAfter := strings.TrimSpace(resp.Header.Get("Retry-After")); retryAfter != "" {
			context["retryAfter"] = retryAfter
		}
		return apperr.New(apperr.CodeRateLimited, message, apperr.WithRetryable(true), apperr.WithContext(context))
	case resp.StatusCode >= http.StatusInternalServerError:
		return apperr.New(apperr.CodeInternal, message, apperr.WithRetryable(true), apperr.WithContext(context))
	default:
		return apperr.New(apperr.CodeInvalidInput, message, apperr.WithRetryable(false), apperr.WithContext(context))
	}
}

func parseEtsyErrorDetail(body []byte) string {
	var payload etsyErrorBody
	if err := json.Unmarshal(body, &payload); err != nil {
		return strings.TrimSpace(string(body))
	}
	parts := make([]string, 0, 2)
	if payload.Error != "" {
		parts = append(parts, payload.Error)
	}
	if payload.ErrorDescription != "" {
		parts = append(parts, payload.ErrorDescription)
	}
	if payload.Message != "" {
		parts = append(parts, payload.Message)
	}
	return strings.Join(parts, ": ")
}

func decodeError(resource string, err error) error {
	return apperr.New(apperr.CodeInternal, "decode "+resource+" response: "+err.Error())
}
