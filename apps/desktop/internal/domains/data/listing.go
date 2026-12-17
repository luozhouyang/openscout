package data

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
)

// PriceKind identifies how an adapter supplied a raw price.
type PriceKind int

const (
	// PriceKindNone means the adapter did not supply a usable price value.
	PriceKindNone PriceKind = iota
	// PriceKindNumber is a bare JSON number.
	PriceKindNumber
	// PriceKindString is free text such as "$19.99".
	PriceKindString
	// PriceKindObject is an AdapterPrice-shaped object.
	PriceKindObject
	// PriceKindInvalid is a JSON value of an unsupported shape.
	PriceKindInvalid
)

// PriceInput is the flexible adapter price field accepted by AdapterListing.
// It unmarshals JSON numbers, strings, and {amount,currency} objects.
type PriceInput struct {
	Kind        PriceKind
	Number      float64
	Raw         string
	Amount      float64
	Currency    string
	AmountValid bool
}

// NumberPrice constructs a PriceInput from a numeric amount.
func NumberPrice(amount float64) *PriceInput {
	return &PriceInput{Kind: PriceKindNumber, Number: amount}
}

// StringPrice constructs a PriceInput from free-text price input.
func StringPrice(raw string) *PriceInput {
	return &PriceInput{Kind: PriceKindString, Raw: raw}
}

// ObjectPrice constructs a PriceInput from an explicit amount and currency.
func ObjectPrice(amount float64, currency string) *PriceInput {
	return &PriceInput{
		Kind: PriceKindObject, Amount: amount, Currency: currency, AmountValid: true,
	}
}

// UnmarshalJSON accepts numbers, strings, objects, and null.
func (p *PriceInput) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		p.Kind = PriceKindNone
		return nil
	}
	if strings.HasPrefix(trimmed, "\"") {
		var raw string
		if err := json.Unmarshal(data, &raw); err != nil {
			return err
		}
		p.Kind = PriceKindString
		p.Raw = raw
		return nil
	}
	if trimmed[0] == '{' {
		var object map[string]json.RawMessage
		if err := json.Unmarshal(data, &object); err != nil {
			return err
		}
		p.Kind = PriceKindObject
		if amountRaw, ok := object["amount"]; ok {
			var amount float64
			if err := json.Unmarshal(amountRaw, &amount); err == nil {
				p.Amount = amount
				p.AmountValid = true
			}
		}
		if currencyRaw, ok := object["currency"]; ok {
			var currency string
			if err := json.Unmarshal(currencyRaw, &currency); err == nil {
				p.Currency = currency
			}
		}
		return nil
	}
	if trimmed[0] == '-' || (trimmed[0] >= '0' && trimmed[0] <= '9') {
		var number float64
		if err := json.Unmarshal(data, &number); err != nil {
			return err
		}
		p.Kind = PriceKindNumber
		p.Number = number
		return nil
	}
	p.Kind = PriceKindInvalid
	return nil
}

// MarshalJSON round-trips the original adapter representation.
func (p PriceInput) MarshalJSON() ([]byte, error) {
	switch p.Kind {
	case PriceKindNumber:
		return []byte(strconv.FormatFloat(p.Number, 'f', -1, 64)), nil
	case PriceKindString:
		return json.Marshal(p.Raw)
	case PriceKindObject:
		return json.Marshal(struct {
			Amount   float64 `json:"amount"`
			Currency string  `json:"currency"`
		}{p.Amount, p.Currency})
	case PriceKindNone:
		return []byte("null"), nil
	default:
		return []byte("null"), nil
	}
}

// AdapterPrice is the normalized price shape on a NormalizedListing.
type AdapterPrice struct {
	Amount   float64 `json:"amount"`
	Currency string  `json:"currency"`
}

// AdapterSeller is a seller reference extracted by a platform adapter.
type AdapterSeller struct {
	ExternalID string `json:"externalId"`
	Name       string `json:"name,omitempty"`
}

// AdapterSource carries collection provenance from an adapter.
type AdapterSource struct {
	SourceURL        string `json:"sourceUrl,omitempty"`
	CollectedAt      string `json:"collectedAt,omitempty"`
	ExtractionMethod string `json:"extractionMethod,omitempty"`
	AuthState        string `json:"authState,omitempty"`
}

// AdapterListing is the raw shape extracted by a platform adapter or browser
// extension. It mirrors packages/data-engine AdapterListing.
type AdapterListing struct {
	Platform         string         `json:"platform"`
	ExternalID       string         `json:"externalId"`
	Title            string         `json:"title"`
	Description      string         `json:"description,omitempty"`
	URL              string         `json:"url"`
	Price            *PriceInput    `json:"price,omitempty"`
	Currency         string         `json:"currency,omitempty"`
	Rating           *float64       `json:"rating,omitempty"`
	ReviewCount      *int           `json:"reviewCount,omitempty"`
	Seller           *AdapterSeller `json:"seller,omitempty"`
	Images           []string       `json:"images,omitempty"`
	ImageURLs        []string       `json:"imageUrls,omitempty"`
	Category         string         `json:"category,omitempty"`
	SearchPosition   *int           `json:"searchPosition,omitempty"`
	SearchResultType string         `json:"searchResultType,omitempty"`
	RankKind         string         `json:"rankKind,omitempty"`
	Attributes       map[string]any `json:"attributes,omitempty"`
	PlatformFields   map[string]any `json:"platformFields,omitempty"`
	Source           *AdapterSource `json:"source,omitempty"`
}

// NormalizeOptions controls time defaults during listing normalization.
type NormalizeOptions struct {
	// Now is the fallback collection timestamp (ISO-8601). When empty the
	// current UTC time is formatted with millisecond precision.
	Now string
}

// ListingSellerRef is the normalized seller reference.
type ListingSellerRef struct {
	ExternalID string `json:"externalId"`
	Name       string `json:"name,omitempty"`
}

// ListingSource is normalized collection provenance.
type ListingSource struct {
	SourceURL        string `json:"sourceUrl"`
	CollectedAt      string `json:"collectedAt"`
	ExtractionMethod string `json:"extractionMethod"`
	AuthState        string `json:"authState,omitempty"`
}

// NormalizedListing is the canonical listing shape produced by the data
// engine. Optional fields are zero-valued/omitted when absent; missing data is
// never replaced with a fabricated zero.
type NormalizedListing struct {
	Platform         string            `json:"platform"`
	ExternalID       string            `json:"externalId"`
	Title            string            `json:"title"`
	Description      string            `json:"description,omitempty"`
	URL              string            `json:"url"`
	Price            *ListingPrice     `json:"price,omitempty"`
	Rating           *float64          `json:"rating,omitempty"`
	ReviewCount      *int              `json:"reviewCount,omitempty"`
	Seller           *ListingSellerRef `json:"seller,omitempty"`
	Images           []string          `json:"images"`
	Category         string            `json:"category,omitempty"`
	SearchPosition   *int              `json:"searchPosition,omitempty"`
	SearchResultType string            `json:"searchResultType,omitempty"`
	RankKind         string            `json:"rankKind,omitempty"`
	Attributes       map[string]any    `json:"attributes"`
	Source           ListingSource     `json:"source"`
}

// ListingPrice is a normalized amount + ISO-4217 currency pair.
type ListingPrice struct {
	Amount   float64 `json:"amount"`
	Currency string  `json:"currency"`
}

func sha256Hex(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

// StableHash returns the full lowercase SHA-256 hex digest of value.
func StableHash(value string) string {
	return sha256Hex(value)
}

func round2(value float64) float64 {
	return math.Round(value*100) / 100
}

func formatAdaptorTimestamp(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

// SyntheticExternalID derives a stable identity for adapters that omit an
// external id. Only stable identity fields are hashed (platform, canonical URL,
// title and seller) so a price change does not create a new record.
func SyntheticExternalID(raw AdapterListing) string {
	sellerID := ""
	if raw.Seller != nil {
		sellerID = CollapseWhitespace(raw.Seller.ExternalID)
	}
	identity := strings.Join([]string{
		strings.ToLower(CollapseWhitespace(raw.Platform)),
		CanonicalizeURL(raw.URL),
		strings.ToLower(CollapseWhitespace(raw.Title)),
		sellerID,
	}, "\u0001")
	return "synth-" + sha256Hex(identity)[:32]
}

func rawCurrencyHint(value string) string {
	trimmed := strings.TrimSpace(value)
	if !isValidCurrencyCode(trimmed) {
		return ""
	}
	return strings.ToUpper(trimmed)
}

func normalizePrice(raw AdapterListing) *ListingPrice {
	hint := rawCurrencyHint(raw.Currency)
	if raw.Price == nil || raw.Price.Kind == PriceKindNone || raw.Price.Kind == PriceKindInvalid {
		return nil
	}
	switch raw.Price.Kind {
	case PriceKindNumber:
		amount := raw.Price.Number
		if math.IsNaN(amount) || math.IsInf(amount, 0) || amount < 0 {
			return nil
		}
		currency := hint
		if currency == "" {
			currency = "USD"
		}
		return &ListingPrice{Amount: round2(amount), Currency: currency}
	case PriceKindObject:
		if !raw.Price.AmountValid {
			return nil
		}
		amount := raw.Price.Amount
		if math.IsNaN(amount) || math.IsInf(amount, 0) || amount < 0 {
			return nil
		}
		currency := strings.ToUpper(raw.Price.Currency)
		if len(currency) != 3 {
			return nil
		}
		for i := 0; i < 3; i++ {
			if currency[i] < 'A' || currency[i] > 'Z' {
				return nil
			}
		}
		return &ListingPrice{Amount: round2(amount), Currency: currency}
	case PriceKindString:
		parsed, ok := ParsePrice(raw.Price.Raw, hint)
		if !ok {
			return nil
		}
		return &ListingPrice{Amount: parsed.Amount, Currency: parsed.Currency}
	default:
		return nil
	}
}

func normalizeImages(raw AdapterListing) []string {
	candidates := make([]string, 0, len(raw.Images)+len(raw.ImageURLs))
	candidates = append(candidates, raw.Images...)
	candidates = append(candidates, raw.ImageURLs...)
	seen := make(map[string]struct{}, len(candidates))
	images := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		if !IsHTTPURL(candidate) {
			continue
		}
		canonical := CanonicalizeURL(candidate)
		if _, ok := seen[canonical]; ok {
			continue
		}
		seen[canonical] = struct{}{}
		images = append(images, canonical)
	}
	return images
}

func normalizeAttributes(raw AdapterListing) map[string]any {
	merged := make(map[string]any, len(raw.PlatformFields)+len(raw.Attributes))
	for key, value := range raw.PlatformFields {
		merged[key] = value
	}
	for key, value := range raw.Attributes {
		merged[key] = value
	}
	if len(merged) == 0 {
		return map[string]any{}
	}
	data, err := json.Marshal(merged)
	if err != nil {
		return map[string]any{}
	}
	var parsed any
	if err := json.Unmarshal(data, &parsed); err != nil {
		return map[string]any{}
	}
	object, ok := parsed.(map[string]any)
	if !ok || object == nil {
		return map[string]any{}
	}
	return object
}

func normalizeSeller(raw AdapterListing) *ListingSellerRef {
	if raw.Seller == nil {
		return nil
	}
	externalID := CollapseWhitespace(raw.Seller.ExternalID)
	if externalID == "" {
		return nil
	}
	name := optionalCollapsed(raw.Seller.Name)
	return &ListingSellerRef{ExternalID: externalID, Name: name}
}

var allowedRankKinds = map[string]bool{
	"search_position": true,
	"bestseller_rank": true,
	"category_rank":   true,
}

func normalizeRankKind(raw AdapterListing) string {
	value := CollapseWhitespace(raw.RankKind)
	if allowedRankKinds[value] {
		return value
	}
	return ""
}

// NormalizeListing converts an adapter payload into the canonical listing
// shape: trimmed/normalized identity, canonical URL, parsed price, filtered
// images, merged attributes and provenance.
func NormalizeListing(raw AdapterListing, options NormalizeOptions) NormalizedListing {
	platform := strings.ToLower(CollapseWhitespace(raw.Platform))
	suppliedExternalID := CollapseWhitespace(raw.ExternalID)
	externalID := suppliedExternalID
	if externalID == "" {
		externalID = SyntheticExternalID(raw)
	}
	title := CollapseWhitespace(raw.Title)
	if title == "" {
		title = externalID
	}
	if title == "" {
		title = "Untitled"
	}
	url := CanonicalizeURL(raw.URL)
	description := optionalCollapsed(raw.Description)
	category := optionalCollapsed(raw.Category)
	price := normalizePrice(raw)
	seller := normalizeSeller(raw)

	var rating *float64
	if raw.Rating != nil {
		value := *raw.Rating
		if !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0 && value <= 5 {
			rating = &value
		}
	}
	var reviewCount *int
	if raw.ReviewCount != nil && *raw.ReviewCount >= 0 {
		value := *raw.ReviewCount
		reviewCount = &value
	}
	var searchPosition *int
	if raw.SearchPosition != nil && *raw.SearchPosition > 0 {
		value := *raw.SearchPosition
		searchPosition = &value
	}
	searchResultType := ""
	switch raw.SearchResultType {
	case "organic", "sponsored", "unknown":
		searchResultType = raw.SearchResultType
	}
	rankKind := normalizeRankKind(raw)

	sourceURL := canonicalizeSourceURL(raw, url)
	collectedAt := ""
	if raw.Source != nil && raw.Source.CollectedAt != "" {
		collectedAt = raw.Source.CollectedAt
	} else if options.Now != "" {
		collectedAt = options.Now
	} else {
		collectedAt = formatAdaptorTimestamp(time.Now())
	}
	extractionMethod := "adapter"
	if raw.Source != nil {
		if value := optionalCollapsed(raw.Source.ExtractionMethod); value != "" {
			extractionMethod = value
		}
	}
	authState := ""
	if raw.Source != nil && raw.Source.AuthState != "" {
		authState = raw.Source.AuthState
	}

	listing := NormalizedListing{
		Platform:         platform,
		ExternalID:       externalID,
		Title:            title,
		Description:      description,
		URL:              url,
		Price:            price,
		Rating:           rating,
		ReviewCount:      reviewCount,
		Seller:           seller,
		Images:           normalizeImages(raw),
		Category:         category,
		SearchPosition:   searchPosition,
		SearchResultType: searchResultType,
		RankKind:         rankKind,
		Attributes:       normalizeAttributes(raw),
		Source: ListingSource{
			SourceURL:        sourceURL,
			CollectedAt:      collectedAt,
			ExtractionMethod: extractionMethod,
			AuthState:        authState,
		},
	}
	return listing
}

func canonicalizeSourceURL(raw AdapterListing, fallback string) string {
	if raw.Source != nil && raw.Source.SourceURL != "" {
		return CanonicalizeURL(raw.Source.SourceURL)
	}
	return fallback
}
