package data

import (
	"math"
	"regexp"
	"strings"
	"time"
)

// ObservationIssue describes a field that failed observation validation.
type ObservationIssue struct {
	Field   string `json:"field"`
	Message string `json:"message"`
	Fatal   bool   `json:"fatal"`
}

// BuildResult is the result of an observation build attempt.
type BuildResult[T any] struct {
	Observation *T
	Issues      []ObservationIssue
}

// ListingObservation is an append-only listing metric observation. Missing
// metrics remain nil and are omitted rather than substituted with zero.
type ListingObservation struct {
	ID              string   `json:"id"`
	ListingID       string   `json:"listingId"`
	ObservedAt      string   `json:"observedAt"`
	Price           *float64 `json:"price,omitempty"`
	Currency        string   `json:"currency,omitempty"`
	ReviewCount     *int     `json:"reviewCount,omitempty"`
	Rating          *float64 `json:"rating,omitempty"`
	SalesEstimate   *float64 `json:"salesEstimate,omitempty"`
	RevenueEstimate *float64 `json:"revenueEstimate,omitempty"`
	Rank            *int     `json:"rank,omitempty"`
	StockStatus     string   `json:"stockStatus,omitempty"`
	SourceID        string   `json:"sourceId"`
	EvidenceIDs     []string `json:"evidenceIds,omitempty"`
}

func normalizeEvidenceIDs(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

// ListingObservationInput is the raw input for building a listing observation.
type ListingObservationInput struct {
	ID              string
	ListingID       string
	ObservedAt      string
	Price           *float64
	Currency        string
	ReviewCount     *int
	Rating          *float64
	SalesEstimate   *float64
	RevenueEstimate *float64
	Rank            *int
	StockStatus     *string
	SourceID        string
	EvidenceIDs     []string
}

// SellerObservation is an append-only seller metric observation.
type SellerObservation struct {
	ID               string   `json:"id"`
	SellerID         string   `json:"sellerId"`
	ObservedAt       string   `json:"observedAt"`
	ListingCount     int      `json:"listingCount"`
	TotalReviewCount int      `json:"totalReviewCount"`
	AverageRating    float64  `json:"averageRating"`
	SourceID         string   `json:"sourceId"`
	EvidenceIDs      []string `json:"evidenceIds,omitempty"`
}

// SellerObservationInput is the raw input for building a seller observation.
type SellerObservationInput struct {
	ID               string
	SellerID         string
	ObservedAt       string
	ListingCount     int
	TotalReviewCount int
	AverageRating    float64
	SourceID         string
	EvidenceIDs      []string
}

var isoDateTimePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$`)

// TruncateToSecond validates an ISO timestamp and truncates it to whole-second
// UTC precision in the JS toISOString format. Invalid values return "".
func TruncateToSecond(value string) string {
	if !isoDateTimePattern.MatchString(value) {
		return ""
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return ""
	}
	return parsed.UTC().Truncate(time.Second).Format("2006-01-02T15:04:05.000Z")
}

func derivedObservationID(prefix string, parts ...string) string {
	hash := sha256Hex(strings.Join(parts, "\u0000"))
	return prefix + "-" + hash[:32]
}

func isNonNegative(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0
}

func isNonNegativeInt(value int) bool {
	return value >= 0
}

func requiredIdentity(field, value string, issues *[]ObservationIssue) {
	if strings.TrimSpace(value) == "" {
		*issues = append(*issues, ObservationIssue{Field: field, Message: "identity field is required", Fatal: true})
	}
}

// TryBuildListingObservation validates and builds a listing observation,
// dropping invalid non-fatal fields with issues and returning a nil
// observation when identity/timestamp validation fails.
func TryBuildListingObservation(input ListingObservationInput) BuildResult[ListingObservation] {
	issues := make([]ObservationIssue, 0)
	requiredIdentity("listingId", input.ListingID, &issues)
	requiredIdentity("sourceId", input.SourceID, &issues)
	observedAt := TruncateToSecond(input.ObservedAt)
	if observedAt == "" {
		issues = append(issues, ObservationIssue{Field: "observedAt", Message: "must be an ISO timestamp", Fatal: true})
	}
	hasFatal := false
	for _, issue := range issues {
		if issue.Fatal {
			hasFatal = true
			break
		}
	}
	if hasFatal {
		return BuildResult[ListingObservation]{Issues: issues}
	}

	listingID := strings.TrimSpace(input.ListingID)
	sourceID := strings.TrimSpace(input.SourceID)

	var price *float64
	currency := ""
	if input.Price != nil {
		if isNonNegative(*input.Price) {
			value := *input.Price
			price = &value
		} else {
			issues = append(issues, ObservationIssue{Field: "price", Message: "must be a non-negative number"})
		}
	}
	if input.Currency != "" {
		trimmed := strings.TrimSpace(input.Currency)
		if isValidCurrencyCode(trimmed) {
			currency = strings.ToUpper(trimmed)
		} else {
			issues = append(issues, ObservationIssue{Field: "currency", Message: "must be a 3-letter code"})
		}
	}
	var reviewCount *int
	if input.ReviewCount != nil {
		if isNonNegativeInt(*input.ReviewCount) {
			value := *input.ReviewCount
			reviewCount = &value
		} else {
			issues = append(issues, ObservationIssue{Field: "reviewCount", Message: "must be a non-negative integer"})
		}
	}
	var rating *float64
	if input.Rating != nil {
		value := *input.Rating
		if !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0 && value <= 5 {
			rating = &value
		} else {
			issues = append(issues, ObservationIssue{Field: "rating", Message: "must be between 0 and 5"})
		}
	}
	validateNonNegative := func(field string, value *float64) *float64 {
		if value == nil {
			return nil
		}
		if isNonNegative(*value) {
			copied := *value
			return &copied
		}
		issues = append(issues, ObservationIssue{Field: field, Message: "must be a non-negative number"})
		return nil
	}
	salesEstimate := validateNonNegative("salesEstimate", input.SalesEstimate)
	revenueEstimate := validateNonNegative("revenueEstimate", input.RevenueEstimate)

	var rank *int
	if input.Rank != nil {
		if *input.Rank > 0 {
			value := *input.Rank
			rank = &value
		} else {
			issues = append(issues, ObservationIssue{Field: "rank", Message: "must be a positive integer"})
		}
	}
	stockStatus := ""
	if input.StockStatus != nil {
		trimmed := strings.TrimSpace(*input.StockStatus)
		if trimmed == "" {
			issues = append(issues, ObservationIssue{Field: "stockStatus", Message: "must not be blank"})
		} else {
			stockStatus = trimmed
		}
	}

	id := derivedObservationID("listing-observation", listingID, observedAt)
	if trimmedID := strings.TrimSpace(input.ID); trimmedID != "" {
		id = trimmedID
	}
	evidenceIDs := normalizeEvidenceIDs(input.EvidenceIDs)
	return BuildResult[ListingObservation]{
		Observation: &ListingObservation{
			ID:              id,
			ListingID:       listingID,
			ObservedAt:      observedAt,
			Price:           price,
			Currency:        currency,
			ReviewCount:     reviewCount,
			Rating:          rating,
			SalesEstimate:   salesEstimate,
			RevenueEstimate: revenueEstimate,
			Rank:            rank,
			StockStatus:     stockStatus,
			SourceID:        sourceID,
			EvidenceIDs:     evidenceIDs,
		},
		Issues: issues,
	}
}

// TryBuildSellerObservation validates and builds a seller observation.
func TryBuildSellerObservation(input SellerObservationInput) BuildResult[SellerObservation] {
	issues := make([]ObservationIssue, 0)
	requiredIdentity("sellerId", input.SellerID, &issues)
	requiredIdentity("sourceId", input.SourceID, &issues)
	observedAt := TruncateToSecond(input.ObservedAt)
	if observedAt == "" {
		issues = append(issues, ObservationIssue{Field: "observedAt", Message: "must be an ISO timestamp", Fatal: true})
	}
	if !isNonNegativeInt(input.ListingCount) {
		issues = append(issues, ObservationIssue{Field: "listingCount", Message: "must be a non-negative integer", Fatal: true})
	}
	if !isNonNegativeInt(input.TotalReviewCount) {
		issues = append(issues, ObservationIssue{Field: "totalReviewCount", Message: "must be a non-negative integer", Fatal: true})
	}
	if !(!math.IsNaN(input.AverageRating) && !math.IsInf(input.AverageRating, 0) && input.AverageRating >= 0 && input.AverageRating <= 5) {
		issues = append(issues, ObservationIssue{Field: "averageRating", Message: "must be between 0 and 5", Fatal: true})
	}
	for _, issue := range issues {
		if issue.Fatal {
			return BuildResult[SellerObservation]{Issues: issues}
		}
	}
	sellerID := strings.TrimSpace(input.SellerID)
	id := derivedObservationID("seller-observation", sellerID, observedAt)
	if trimmedID := strings.TrimSpace(input.ID); trimmedID != "" {
		id = trimmedID
	}
	evidenceIDs := normalizeEvidenceIDs(input.EvidenceIDs)
	return BuildResult[SellerObservation]{
		Observation: &SellerObservation{
			ID:               id,
			SellerID:         sellerID,
			ObservedAt:       observedAt,
			ListingCount:     input.ListingCount,
			TotalReviewCount: input.TotalReviewCount,
			AverageRating:    input.AverageRating,
			SourceID:         strings.TrimSpace(input.SourceID),
			EvidenceIDs:      evidenceIDs,
		},
		Issues: issues,
	}
}
