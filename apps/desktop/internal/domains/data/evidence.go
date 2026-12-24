package data

import (
	"encoding/json"
	"strconv"
	"strings"
)

// Evidence is an auditable field-level observation keeping raw, normalized and
// methodology representations.
type Evidence struct {
	ID               string         `json:"id"`
	SourceType       string         `json:"sourceType"`
	SourceID         string         `json:"sourceId,omitempty"`
	SourceURL        string         `json:"sourceUrl,omitempty"`
	ObservedAt       string         `json:"observedAt,omitempty"`
	CollectedAt      string         `json:"collectedAt"`
	FieldPath        string         `json:"fieldPath,omitempty"`
	RawValue         string         `json:"rawValue,omitempty"`
	NormalizedValue  string         `json:"normalizedValue,omitempty"`
	Methodology      string         `json:"methodology,omitempty"`
	Confidence       float64        `json:"confidence,omitempty"`
	Metadata         map[string]any `json:"metadata"`
	Platform         string         `json:"platform,omitempty"`
	ExecutionID      string         `json:"executionId,omitempty"`
	BatchID          string         `json:"batchId,omitempty"`
	RawRecordID      string         `json:"rawRecordId,omitempty"`
	CollectorVersion string         `json:"collectorVersion,omitempty"`
	SchemaVersion    string         `json:"schemaVersion,omitempty"`
	EvidenceKey      string         `json:"evidenceKey,omitempty"`
}

// EvidenceGenerationInput controls evidence generation for one listing.
type EvidenceGenerationInput struct {
	Listing          NormalizedListing
	Raw              *AdapterListing
	SourceType       string
	SourceID         string
	SourceURL        string
	ObservedAt       string
	CollectedAt      string
	FieldConfidences map[string]float64
	Fields           []string
	Metadata         map[string]any
	ExecutionID      string
	BatchID          string
	RawRecordID      string
	CollectorVersion string
	SchemaVersion    string
}

func evidenceKeyFor(input EvidenceGenerationInput, id, fieldPath string) string {
	batchID := strings.TrimSpace(input.BatchID)
	rawRecordID := strings.TrimSpace(input.RawRecordID)
	if batchID == "" || rawRecordID == "" {
		return id
	}
	return sha256Hex(batchID + "\u0000" + rawRecordID + "\u0000" + fieldPath + "\u0000" + strings.TrimSpace(input.SchemaVersion))
}

var defaultEvidenceFields = []string{
	"title", "url", "price", "rating", "reviewCount", "rank", "seller", "images", "category",
}

var evidenceMethodology = map[string]string{
	"title":       "title whitespace collapsed and trimmed",
	"url":         "URL canonicalized (tracking parameters and fragment removed)",
	"price":       "price parsed with locale-aware normalization and ISO-4217 currency upper-casing",
	"rating":      "direct numeric observation within 0..5",
	"reviewCount": "direct non-negative integer observation",
	"rank":        "direct positive integer rank observation",
	"seller":      "seller reference trimmed and normalized",
	"images":      "image URLs canonicalized and de-duplicated",
	"category":    "category label trimmed",
}

func formatNumber(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

func adapterRawField(raw *AdapterListing, field string) (any, bool) {
	if raw == nil {
		return nil, false
	}
	switch field {
	case "title":
		return raw.Title, true
	case "url":
		return raw.URL, true
	case "price":
		if raw.Price == nil {
			return nil, false
		}
		switch raw.Price.Kind {
		case PriceKindNumber:
			return raw.Price.Number, true
		case PriceKindString:
			return raw.Price.Raw, true
		case PriceKindObject:
			return AdapterPrice{Amount: raw.Price.Amount, Currency: raw.Price.Currency}, true
		default:
			return nil, false
		}
	case "rating":
		if raw.Rating == nil {
			return nil, false
		}
		return *raw.Rating, true
	case "reviewCount":
		if raw.ReviewCount == nil {
			return nil, false
		}
		return *raw.ReviewCount, true
	case "rank":
		if raw.SearchPosition == nil {
			return nil, false
		}
		return *raw.SearchPosition, true
	case "seller":
		if raw.Seller == nil {
			return nil, false
		}
		return raw.Seller, true
	case "images":
		if raw.Images != nil {
			return raw.Images, true
		}
		if raw.ImageURLs != nil {
			return raw.ImageURLs, true
		}
		return nil, false
	case "category":
		if raw.Category == "" {
			return nil, false
		}
		return raw.Category, true
	default:
		return nil, false
	}
}

func formatRawValue(value any) (string, bool) {
	if value == nil {
		return "", false
	}
	switch typed := value.(type) {
	case string:
		return typed, true
	case float64:
		return formatNumber(typed), true
	case float32:
		return formatNumber(float64(typed)), true
	case int:
		return strconv.Itoa(typed), true
	case int64:
		return strconv.FormatInt(typed, 10), true
	case bool:
		return strconv.FormatBool(typed), true
	default:
		data, err := json.Marshal(typed)
		if err != nil {
			return "", false
		}
		return string(data), true
	}
}

func normalizedFieldValue(listing NormalizedListing, field string) (string, bool) {
	switch field {
	case "title":
		return listing.Title, true
	case "url":
		return listing.URL, true
	case "price":
		if listing.Price == nil {
			return "", false
		}
		return formatNumber(listing.Price.Amount) + " " + listing.Price.Currency, true
	case "rating":
		if listing.Rating == nil {
			return "", false
		}
		return formatNumber(*listing.Rating), true
	case "reviewCount":
		if listing.ReviewCount == nil {
			return "", false
		}
		return strconv.Itoa(*listing.ReviewCount), true
	case "rank":
		if listing.SearchPosition == nil {
			return "", false
		}
		return strconv.Itoa(*listing.SearchPosition), true
	case "seller":
		if listing.Seller == nil {
			return "", false
		}
		if listing.Seller.Name == "" {
			return listing.Seller.ExternalID, true
		}
		return listing.Seller.ExternalID + " (" + listing.Seller.Name + ")", true
	case "images":
		if len(listing.Images) == 0 {
			return "", false
		}
		return strings.Join(listing.Images, ", "), true
	case "category":
		if listing.Category == "" {
			return "", false
		}
		return listing.Category, true
	default:
		return "", false
	}
}

func normalizedFallbackRaw(listing NormalizedListing, field string) (string, bool) {
	switch field {
	case "price":
		return normalizedFieldValue(listing, field)
	case "seller":
		if listing.Seller == nil {
			return "", false
		}
		data, err := json.Marshal(listing.Seller)
		if err != nil {
			return "", false
		}
		return string(data), true
	case "images":
		if len(listing.Images) == 0 {
			return "", false
		}
		data, err := json.Marshal(listing.Images)
		if err != nil {
			return "", false
		}
		return string(data), true
	default:
		return normalizedFieldValue(listing, field)
	}
}

func evidenceID(listing NormalizedListing, field, observedAt string) string {
	hash := sha256Hex(listing.Platform + "\u0000" + listing.ExternalID + "\u0000" + field + "\u0000" + observedAt)
	return "evidence-" + hash[:32]
}

// GenerateEvidence builds one evidence entry per present key field, preserving
// raw values, normalized values, methodology, confidence and provenance.
func GenerateEvidence(input EvidenceGenerationInput) []Evidence {
	listing := input.Listing
	fields := input.Fields
	if fields == nil {
		fields = defaultEvidenceFields
	}
	collectedAt := input.CollectedAt
	if collectedAt == "" {
		collectedAt = listing.Source.CollectedAt
	}
	sourceType := input.SourceType
	if sourceType == "" {
		sourceType = "marketplace"
	}
	observedAtID := input.ObservedAt
	if observedAtID == "" {
		observedAtID = collectedAt
	}
	evidence := make([]Evidence, 0, len(fields))
	for _, field := range fields {
		normalized, ok := normalizedFieldValue(listing, field)
		if !ok {
			continue
		}
		rawValue := ""
		hasRawValue := false
		if rawAny, present := adapterRawField(input.Raw, field); present {
			rawValue, hasRawValue = formatRawValue(rawAny)
		}
		if !hasRawValue {
			if fallback, ok := normalizedFallbackRaw(listing, field); ok {
				rawValue = fallback
			}
		}
		methodology, ok := evidenceMethodology[field]
		if !ok {
			methodology = "normalized by the data pipeline"
		}
		confidence := 0.8
		if input.FieldConfidences != nil {
			if value, exists := input.FieldConfidences[field]; exists {
				confidence = value
			}
		}
		metadata := map[string]any{
			"platform":         listing.Platform,
			"externalId":       listing.ExternalID,
			"extractionMethod": listing.Source.ExtractionMethod,
		}
		if listing.Source.AuthState != "" {
			metadata["authState"] = listing.Source.AuthState
		}
		for key, value := range input.Metadata {
			metadata[key] = value
		}
		sourceURL := input.SourceURL
		if sourceURL == "" {
			sourceURL = listing.Source.SourceURL
		}
		id := evidenceID(listing, field, observedAtID)
		entry := Evidence{
			ID:               id,
			SourceType:       sourceType,
			SourceID:         input.SourceID,
			SourceURL:        sourceURL,
			ObservedAt:       input.ObservedAt,
			CollectedAt:      collectedAt,
			FieldPath:        field,
			RawValue:         rawValue,
			NormalizedValue:  normalized,
			Methodology:      methodology,
			Confidence:       confidence,
			Metadata:         metadata,
			Platform:         listing.Platform,
			ExecutionID:      input.ExecutionID,
			BatchID:          input.BatchID,
			RawRecordID:      input.RawRecordID,
			CollectorVersion: input.CollectorVersion,
			SchemaVersion:    input.SchemaVersion,
			EvidenceKey:      evidenceKeyFor(input, id, field),
		}
		evidence = append(evidence, entry)
	}
	return evidence
}
