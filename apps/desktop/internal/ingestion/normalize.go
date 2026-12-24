package ingestion

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/data"
)

// NormalizedObservation is the canonical observation projected by a normalizer.
type NormalizedObservation struct {
	Metric      string   `json:"metric"`
	Value       any      `json:"value"`
	ValueType   string   `json:"valueType"`
	ObservedAt  string   `json:"observedAt"`
	EvidenceIDs []string `json:"evidenceIds,omitempty"`
}

// NormalizedRecord is the canonical output of the normalization stage. It is
// pure data; persistence is performed by the pipeline writer layer.
type NormalizedRecord struct {
	Platform         string                  `json:"platform"`
	EntityType       string                  `json:"entityType"`
	PlatformEntityID string                  `json:"platformEntityId"`
	Data             map[string]any          `json:"data"`
	Observations     []NormalizedObservation `json:"observations"`
	Evidence         []data.Evidence         `json:"evidence"`
}

type recordKind string

const (
	recordKindListing recordKind = "listing"
	recordKindReview  recordKind = "review"
	recordKindSeller  recordKind = "seller"
)

type SellerInput struct {
	ExternalID       string
	Name             string
	Country          string
	ShopURL          string
	LogoURL          string
	BannerURL        string
	Description      string
	Announcement     string
	Location         string
	Currency         string
	SalesCount       *int
	ReviewCount      *int
	Rating           *float64
	FollowerCount    *int
	ListingCount     *int
	JoinedYear       *int
	ProfileUpdatedAt string
	Metadata         map[string]any
}

type preparedRecord struct {
	raw                RawRecord
	kind               recordKind
	rawMap             map[string]any
	adapter            data.AdapterListing
	listing            *data.NormalizedListing
	canonicalListing   *data.NormalizedListing
	review             *data.NormalizedReview
	canonicalReview    *data.NormalizedReview
	seller             *SellerInput
	ratingDistribution any
	recordErr          *RecordError
}

func (p *preparedRecord) fail(code, field, message string) {
	label := message
	if field != "" {
		label = field + ": " + message
	}
	p.recordErr = &RecordError{
		RecordIndex: p.raw.RecordIndex,
		Code:        code,
		Message:     label,
	}
}

type parseContext struct {
	platform    string
	pageURL     string
	observedAt  string
	collectedAt string
}

func kindForAction(action string) recordKind {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "reviews":
		return recordKindReview
	case "seller_detail", "sellers", "seller":
		return recordKindSeller
	default:
		return recordKindListing
	}
}

func stringField(record map[string]any, keys ...string) string {
	for _, key := range keys {
		value, ok := record[key]
		if !ok || value == nil {
			continue
		}
		switch typed := value.(type) {
		case string:
			return strings.TrimSpace(typed)
		case float64:
			return strconv.FormatFloat(typed, 'f', -1, 64)
		case json.Number:
			return typed.String()
		}
	}
	return ""
}

func numberField(record map[string]any, keys ...string) (float64, bool) {
	for _, key := range keys {
		value, ok := record[key]
		if !ok || value == nil {
			continue
		}
		if parsed, ok := numberOf(value); ok {
			return parsed, true
		}
	}
	return 0, false
}

func numberOf(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) {
			return 0, false
		}
		return typed, true
	case float32:
		v := float64(typed)
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case int:
		return float64(typed), true
	case int64:
		return float64(typed), true
	case json.Number:
		v, err := typed.Float64()
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case string:
		v, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	default:
		return 0, false
	}
}

func optionalIntField(record map[string]any, keys ...string) (*int, bool) {
	value, ok := numberField(record, keys...)
	if !ok {
		return nil, true
	}
	if math.Trunc(value) != value {
		return nil, false
	}
	converted := int(value)
	return &converted, true
}

func optionalFloatField(record map[string]any, keys ...string) (*float64, bool) {
	value, ok := numberField(record, keys...)
	if !ok {
		return nil, true
	}
	return &value, true
}

// ratingDistributionJSON validates an optional platform-declared 1-5 star
// histogram and returns a canonical JSON string, or nil when absent/invalid.
func ratingDistributionJSON(record map[string]any) any {
	raw, ok := record["ratingDistribution"].([]any)
	if !ok || len(raw) == 0 {
		return nil
	}
	byRating := map[int]map[string]any{}
	for _, item := range raw {
		bucket, ok := item.(map[string]any)
		if !ok {
			continue
		}
		ratingValue, ok := numberOf(bucket["rating"])
		if !ok {
			continue
		}
		rating := int(ratingValue)
		if float64(rating) != ratingValue || rating < 1 || rating > 5 {
			continue
		}
		if _, duplicate := byRating[rating]; duplicate {
			continue
		}
		entry := map[string]any{"rating": rating}
		if ratio, ok := numberOf(bucket["ratio"]); ok && ratio >= 0 && ratio <= 1 {
			entry["ratio"] = ratio
		}
		if count, ok := numberOf(bucket["count"]); ok && count >= 0 && count == float64(int(count)) {
			entry["count"] = int(count)
		}
		if _, hasRatio := entry["ratio"]; !hasRatio {
			if _, hasCount := entry["count"]; !hasCount {
				continue
			}
		}
		byRating[rating] = entry
	}
	if len(byRating) == 0 {
		return nil
	}
	ordered := make([]map[string]any, 0, len(byRating))
	for rating := 5; rating >= 1; rating-- {
		if bucket, ok := byRating[rating]; ok {
			ordered = append(ordered, bucket)
		}
	}
	encoded, err := json.Marshal(ordered)
	if err != nil {
		return nil
	}
	return string(encoded)
}

func parsePreparedRecord(raw RawRecord, pctx parseContext) *preparedRecord {
	prepared := &preparedRecord{raw: raw, kind: kindForAction(raw.Action)}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(raw.RawDataJSON), &decoded); err != nil || decoded == nil {
		prepared.fail(CodeInvalidRecord, "record", "raw record is not a JSON object")
		return prepared
	}
	prepared.rawMap = decoded

	switch prepared.kind {
	case recordKindReview:
		parseReviewRecord(prepared, pctx)
	case recordKindSeller:
		parseSellerRecord(prepared)
	default:
		parseListingRecord(prepared, pctx)
	}
	return prepared
}

func parseListingRecord(prepared *preparedRecord, pctx parseContext) {
	var adapter data.AdapterListing
	if err := json.Unmarshal([]byte(prepared.raw.RawDataJSON), &adapter); err != nil {
		prepared.fail(CodeInvalidRecord, "record", "invalid listing record shape")
		return
	}
	adapter.ExternalID = strings.TrimSpace(adapter.ExternalID)
	adapter.Title = strings.TrimSpace(adapter.Title)
	if strings.TrimSpace(adapter.Platform) == "" {
		adapter.Platform = pctx.platform
	}
	if adapter.ExternalID == "" {
		prepared.fail(CodeInvalidRecord, "externalId", "externalId is required")
		return
	}
	if adapter.Title == "" {
		prepared.fail(CodeInvalidRecord, "title", "title is required")
		return
	}
	if strings.TrimSpace(adapter.URL) == "" {
		adapter.URL = pctx.pageURL
	}
	if adapter.Rating != nil && (*adapter.Rating < 0 || *adapter.Rating > 5 || math.IsNaN(*adapter.Rating)) {
		prepared.fail(CodeInvalidRecord, "rating", "rating must be between 0 and 5")
		return
	}
	if adapter.ReviewCount != nil && *adapter.ReviewCount < 0 {
		prepared.fail(CodeInvalidRecord, "reviewCount", "reviewCount must be non-negative")
		return
	}
	if adapter.SearchPosition != nil && *adapter.SearchPosition < 0 {
		prepared.fail(CodeInvalidRecord, "searchPosition", "searchPosition must be non-negative")
		return
	}
	normalized := data.NormalizeListing(adapter, data.NormalizeOptions{Now: pctx.observedAt})
	prepared.adapter = adapter
	prepared.listing = &normalized
	prepared.ratingDistribution = ratingDistributionJSON(prepared.rawMap)
}

func parseReviewRecord(prepared *preparedRecord, pctx parseContext) {
	listingExternalID := stringField(prepared.rawMap, "listingId", "listingExternalId")
	externalID := stringField(prepared.rawMap, "externalId")
	content := stringField(prepared.rawMap, "content")
	createdAt := stringField(prepared.rawMap, "createdAt")
	ratingValue, hasRating := numberField(prepared.rawMap, "rating")
	if listingExternalID == "" {
		prepared.fail(CodeInvalidRecord, "listingId", "listingId is required")
		return
	}
	if externalID == "" {
		prepared.fail(CodeInvalidRecord, "externalId", "externalId is required")
		return
	}
	if content == "" {
		prepared.fail(CodeInvalidRecord, "content", "content is required")
		return
	}
	if createdAt == "" {
		prepared.fail(CodeInvalidRecord, "createdAt", "createdAt is required")
		return
	}
	if !hasRating || ratingValue < 0 || ratingValue > 5 {
		prepared.fail(CodeInvalidRecord, "rating", "rating must be between 0 and 5")
		return
	}
	collectedAt := pctx.collectedAt
	if collectedAt == "" {
		collectedAt = pctx.observedAt
	}
	prepared.review = &data.NormalizedReview{
		ListingID:   listingExternalID,
		ExternalID:  externalID,
		Rating:      ratingValue,
		Content:     content,
		Language:    stringField(prepared.rawMap, "language"),
		Country:     stringField(prepared.rawMap, "country"),
		CreatedAt:   createdAt,
		CollectedAt: collectedAt,
	}
}

func parseSellerRecord(prepared *preparedRecord) {
	externalID := stringField(prepared.rawMap, "externalId")
	if externalID == "" {
		prepared.fail(CodeInvalidRecord, "externalId", "externalId is required")
		return
	}
	seller := &SellerInput{
		ExternalID:       externalID,
		Name:             stringField(prepared.rawMap, "name"),
		Country:          stringField(prepared.rawMap, "country"),
		ShopURL:          stringField(prepared.rawMap, "shopUrl", "shop_url"),
		LogoURL:          stringField(prepared.rawMap, "logoUrl", "logo_url"),
		BannerURL:        stringField(prepared.rawMap, "bannerUrl", "banner_url"),
		Description:      stringField(prepared.rawMap, "description"),
		Announcement:     stringField(prepared.rawMap, "announcement"),
		Location:         stringField(prepared.rawMap, "location"),
		Currency:         stringField(prepared.rawMap, "currency"),
		ProfileUpdatedAt: stringField(prepared.rawMap, "profileUpdatedAt", "profile_updated_at"),
		Metadata:         map[string]any{},
	}
	if metadata, ok := prepared.rawMap["metadata"].(map[string]any); ok {
		seller.Metadata = metadata
	}
	var ok bool
	if seller.SalesCount, ok = optionalIntField(prepared.rawMap, "salesCount"); !ok || (seller.SalesCount != nil && *seller.SalesCount < 0) {
		prepared.fail(CodeInvalidRecord, "salesCount", "salesCount must be a non-negative integer")
		return
	}
	if seller.ReviewCount, ok = optionalIntField(prepared.rawMap, "reviewCount"); !ok || (seller.ReviewCount != nil && *seller.ReviewCount < 0) {
		prepared.fail(CodeInvalidRecord, "reviewCount", "reviewCount must be a non-negative integer")
		return
	}
	if seller.FollowerCount, ok = optionalIntField(prepared.rawMap, "followerCount"); !ok || (seller.FollowerCount != nil && *seller.FollowerCount < 0) {
		prepared.fail(CodeInvalidRecord, "followerCount", "followerCount must be a non-negative integer")
		return
	}
	if seller.ListingCount, ok = optionalIntField(prepared.rawMap, "listingCount"); !ok || (seller.ListingCount != nil && *seller.ListingCount < 0) {
		prepared.fail(CodeInvalidRecord, "listingCount", "listingCount must be a non-negative integer")
		return
	}
	if seller.JoinedYear, ok = optionalIntField(prepared.rawMap, "joinedYear"); !ok || (seller.JoinedYear != nil && (*seller.JoinedYear < 1990 || *seller.JoinedYear > 2100)) {
		prepared.fail(CodeInvalidRecord, "joinedYear", "joinedYear is invalid")
		return
	}
	if seller.Rating, ok = optionalFloatField(prepared.rawMap, "rating"); !ok || (seller.Rating != nil && (*seller.Rating < 0 || *seller.Rating > 5)) {
		prepared.fail(CodeInvalidRecord, "rating", "rating must be between 0 and 5")
		return
	}
	prepared.seller = seller
}

func listingDedupeKey(listing data.NormalizedListing) string {
	externalID := strings.TrimSpace(listing.ExternalID)
	if externalID != "" {
		return strings.ToLower(listing.Platform) + "\x00" + externalID
	}
	return "content\x00" + data.ListingContentHash(listing)
}

func reviewDedupeKey(review data.NormalizedReview) string {
	return strings.TrimSpace(review.ListingID) + "\x00" + strings.TrimSpace(review.ExternalID)
}

// attachDeduplicatedCanonical computes the canonical deduplicated listing and
// review values using the pure domains/data functions while preserving each
// RawRecord for independent evidence generation.
func attachDeduplicatedCanonical(records []*preparedRecord) {
	listings := make([]data.NormalizedListing, 0)
	for _, record := range records {
		if record.recordErr == nil && record.listing != nil {
			listings = append(listings, *record.listing)
		}
	}
	canonicalListings := map[string]data.NormalizedListing{}
	if len(listings) > 0 {
		for _, listing := range data.DeduplicateListings(listings) {
			canonicalListings[listingDedupeKey(listing)] = listing
		}
	}

	reviews := make([]data.NormalizedReview, 0)
	for _, record := range records {
		if record.recordErr == nil && record.review != nil {
			reviews = append(reviews, *record.review)
		}
	}
	canonicalReviews := map[string]data.NormalizedReview{}
	if len(reviews) > 0 {
		for _, review := range data.DeduplicateNormalizedReviews(reviews) {
			canonicalReviews[reviewDedupeKey(review)] = review
		}
	}

	for _, record := range records {
		if record.recordErr != nil {
			continue
		}
		if record.listing != nil {
			if canonical, ok := canonicalListings[listingDedupeKey(*record.listing)]; ok {
				copied := canonical
				record.canonicalListing = &copied
			} else {
				copied := *record.listing
				record.canonicalListing = &copied
			}
		}
		if record.review != nil {
			if canonical, ok := canonicalReviews[reviewDedupeKey(*record.review)]; ok {
				copied := canonical
				record.canonicalReview = &copied
			} else {
				copied := *record.review
				record.canonicalReview = &copied
			}
		}
	}
}
