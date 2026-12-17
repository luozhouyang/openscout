package data

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

// RawReview is a review record supplied by an adapter chunk.
type RawReview struct {
	ListingExternalID string  `json:"listingExternalId"`
	ExternalID        string  `json:"externalId"`
	Rating            float64 `json:"rating"`
	Content           string  `json:"content"`
	Language          string  `json:"language,omitempty"`
	Country           string  `json:"country,omitempty"`
	CreatedAt         string  `json:"createdAt"`
}

// SellerDetail is one seller-detail record from a platform adapter. Seller
// details are not listings and never become fake products.
type SellerDetail struct {
	ID               string         `json:"id,omitempty"`
	Platform         string         `json:"platform"`
	ExternalID       string         `json:"externalId"`
	Name             string         `json:"name,omitempty"`
	Country          string         `json:"country,omitempty"`
	ShopURL          string         `json:"shopUrl,omitempty"`
	LogoURL          string         `json:"logoUrl,omitempty"`
	BannerURL        string         `json:"bannerUrl,omitempty"`
	Description      string         `json:"description,omitempty"`
	Announcement     string         `json:"announcement,omitempty"`
	Location         string         `json:"location,omitempty"`
	Currency         string         `json:"currency,omitempty"`
	SalesCount       *int           `json:"salesCount,omitempty"`
	ReviewCount      *int           `json:"reviewCount,omitempty"`
	Rating           *float64       `json:"rating,omitempty"`
	FollowerCount    *int           `json:"followerCount,omitempty"`
	ListingCount     *int           `json:"listingCount,omitempty"`
	JoinedYear       *int           `json:"joinedYear,omitempty"`
	ProfileUpdatedAt string         `json:"profileUpdatedAt,omitempty"`
	Metadata         map[string]any `json:"metadata,omitempty"`
}

// PipelineRawInput is one adapter collection chunk.
type PipelineRawInput struct {
	Items       []AdapterListing `json:"items"`
	Reviews     []RawReview      `json:"reviews,omitempty"`
	Sellers     []SellerDetail   `json:"sellers,omitempty"`
	ChunkID     string           `json:"chunkId,omitempty"`
	SourceID    string           `json:"sourceId,omitempty"`
	CollectedAt string           `json:"collectedAt,omitempty"`
}

// PipelineOptions supplies defaults for a pipeline run.
type PipelineOptions struct {
	SourceType string
	SourceID   string
	Now        string
	MarketID   string
}

// NormalizedReview is the canonical review shape produced by the pipeline.
type NormalizedReview struct {
	ID          string  `json:"id"`
	ListingID   string  `json:"listingId"`
	ExternalID  string  `json:"externalId"`
	Rating      float64 `json:"rating"`
	Content     string  `json:"content"`
	Language    string  `json:"language,omitempty"`
	Country     string  `json:"country,omitempty"`
	CreatedAt   string  `json:"createdAt"`
	CollectedAt string  `json:"collectedAt"`
	EvidenceID  string  `json:"evidenceId,omitempty"`
}

// ProductMatch mirrors the contracts ProductMatch schema. The matcher itself
// is a separate domain (entity-resolution) and is not implemented here yet.
type ProductMatch struct {
	ID              string  `json:"id"`
	SourceListingID string  `json:"sourceListingId"`
	TargetListingID string  `json:"targetListingId"`
	MatchType       string  `json:"matchType"`
	Confidence      float64 `json:"confidence"`
	MatchingMethod  string  `json:"matchingMethod"`
	ReviewedAt      string  `json:"reviewedAt,omitempty"`
}

// PipelineQuality pairs a normalized listing identity with its quality score.
type PipelineQuality struct {
	Platform   string      `json:"platform"`
	ExternalID string      `json:"externalId"`
	Quality    DataQuality `json:"quality"`
}

// PipelineCounts summarizes pipeline output counts.
type PipelineCounts struct {
	Listings     int `json:"listings"`
	Sellers      int `json:"sellers"`
	Observations int `json:"observations"`
	Reviews      int `json:"reviews"`
	Evidence     int `json:"evidence"`
	Matches      int `json:"matches"`
}

// PipelineResult is the pure output of a pipeline run. It mirrors the TS
// PipelineResult shape, plus the concrete Observations slice for callers that
// persist observations themselves.
type PipelineResult struct {
	ChunkID      string               `json:"chunkId"`
	Skipped      bool                 `json:"skipped"`
	Listings     []NormalizedListing  `json:"listings"`
	Reviews      []NormalizedReview   `json:"reviews"`
	Evidence     []Evidence           `json:"evidence"`
	Observations []ListingObservation `json:"observations"`
	Quality      []PipelineQuality    `json:"quality"`
	Matches      []ProductMatch       `json:"matches"`
	Warnings     []string             `json:"warnings"`
	Counts       PipelineCounts       `json:"counts"`
}

func rawKey(raw AdapterListing) string {
	platform := strings.ToLower(strings.TrimSpace(raw.Platform))
	externalID := strings.TrimSpace(raw.ExternalID)
	if externalID == "" {
		externalID = SyntheticExternalID(raw)
	}
	return platform + "\u0000" + externalID
}

func pipelineListingKey(listing NormalizedListing) string {
	return listing.Platform + "\u0000" + strings.TrimSpace(listing.ExternalID)
}

// ListingRecordID derives a deterministic surrogate id for a normalized
// listing in the pure pipeline (callers with a database can replace it with
// their own persisted id).
func ListingRecordID(listing NormalizedListing) string {
	return "listing-" + sha256Hex(listing.Platform + "\u0000" + strings.TrimSpace(listing.ExternalID))[:32]
}

func defaultChunkID(raw PipelineRawInput) string {
	items := raw.Items
	if items == nil {
		items = []AdapterListing{}
	}
	reviews := raw.Reviews
	if reviews == nil {
		reviews = []RawReview{}
	}
	sellers := raw.Sellers
	if sellers == nil {
		sellers = []SellerDetail{}
	}
	payload := struct {
		Items   []AdapterListing `json:"items"`
		Reviews []RawReview      `json:"reviews"`
		Sellers []SellerDetail   `json:"sellers"`
	}{items, reviews, sellers}
	data, err := json.Marshal(payload)
	if err != nil {
		return sha256Hex(fmt.Sprintf("%v", payload))
	}
	return sha256Hex(string(data))
}

func validateSellerDetails(details []SellerDetail, warnings *[]string) int {
	if len(details) == 0 {
		return 0
	}
	seen := make(map[string]struct{}, len(details))
	for _, detail := range details {
		platform := strings.ToLower(strings.TrimSpace(detail.Platform))
		externalID := strings.TrimSpace(detail.ExternalID)
		platformLabel := platform
		if platformLabel == "" {
			platformLabel = "unknown"
		}
		externalLabel := externalID
		if externalLabel == "" {
			externalLabel = "unknown"
		}
		label := platformLabel + ":" + externalLabel
		if platform == "" || externalID == "" {
			missing := "platform"
			if platform != "" {
				missing = "externalId"
			}
			*warnings = append(*warnings, fmt.Sprintf("seller detail skipped: missing %s (%s)", missing, label))
			continue
		}
		type countCheck struct {
			name  string
			value *int
		}
		invalid := false
		for _, check := range []countCheck{
			{"listingCount", detail.ListingCount},
			{"salesCount", detail.SalesCount},
			{"reviewCount", detail.ReviewCount},
			{"followerCount", detail.FollowerCount},
		} {
			if check.value != nil && *check.value < 0 {
				*warnings = append(*warnings, fmt.Sprintf("seller detail skipped: invalid %s (%s)", check.name, label))
				invalid = true
				break
			}
		}
		if invalid {
			continue
		}
		if detail.JoinedYear != nil && (*detail.JoinedYear < 1990 || *detail.JoinedYear > 2100) {
			*warnings = append(*warnings, fmt.Sprintf("seller detail skipped: invalid joinedYear (%s)", label))
			continue
		}
		if detail.Rating != nil {
			rating := *detail.Rating
			if math.IsNaN(rating) || math.IsInf(rating, 0) || rating < 0 || rating > 5 {
				*warnings = append(*warnings, fmt.Sprintf("seller detail skipped: invalid rating (%s)", label))
				continue
			}
		}
		key := platform + "\u0000" + externalID
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
	}
	return len(seen)
}

func copyIntPointer(value *int) *int {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

// RunPipeline normalizes, deduplicates and enriches one raw adapter chunk
// without touching storage. It produces normalized listings, quality scores,
// field-level evidence, observations, deduplicated reviews, seller-detail
// validation warnings and counts. Replay protection is the caller's job.
func RunPipeline(raw PipelineRawInput, options PipelineOptions) PipelineResult {
	collectedAt := raw.CollectedAt
	if collectedAt == "" {
		collectedAt = options.Now
	}
	if collectedAt == "" {
		collectedAt = formatAdaptorTimestamp(time.Now())
	}
	chunkID := raw.ChunkID
	if chunkID == "" {
		chunkID = defaultChunkID(raw)
	}
	sourceID := raw.SourceID
	if sourceID == "" {
		sourceID = options.SourceID
	}
	sourceType := options.SourceType
	if sourceType == "" {
		sourceType = "marketplace"
	}

	warnings := make([]string, 0)
	sellerDetailCount := validateSellerDetails(raw.Sellers, &warnings)

	normalized := make([]NormalizedListing, 0, len(raw.Items))
	for _, item := range raw.Items {
		normalized = append(normalized, NormalizeListing(item, NormalizeOptions{Now: collectedAt}))
	}
	deduplicated := DeduplicateListings(normalized)

	rawByKey := make(map[string]*AdapterListing, len(raw.Items))
	for i := range raw.Items {
		key := rawKey(raw.Items[i])
		if _, exists := rawByKey[key]; !exists {
			item := raw.Items[i]
			rawByKey[key] = &item
		}
	}

	type persistedListing struct {
		Listing NormalizedListing
		ID      string
	}
	persisted := make([]persistedListing, 0, len(deduplicated))
	allEvidence := make([]Evidence, 0)
	allObservations := make([]ListingObservation, 0)
	quality := make([]PipelineQuality, 0, len(deduplicated))

	for _, listing := range deduplicated {
		adapterRaw := rawByKey[pipelineListingKey(listing)]
		evidenceInput := EvidenceGenerationInput{
			Listing:     listing,
			Raw:         adapterRaw,
			SourceType:  sourceType,
			SourceID:    sourceID,
			ObservedAt:  collectedAt,
			CollectedAt: collectedAt,
		}
		if listing.RankKind != "" {
			evidenceInput.Metadata = map[string]any{"rankKind": listing.RankKind}
		}
		listingEvidence := GenerateEvidence(evidenceInput)
		recordID := ListingRecordID(listing)
		persisted = append(persisted, persistedListing{Listing: listing, ID: recordID})
		allEvidence = append(allEvidence, listingEvidence...)

		presentFields := []string{"title", "url"}
		if listing.Price != nil {
			presentFields = append(presentFields, "price")
		}
		if listing.Description != "" {
			presentFields = append(presentFields, "description")
		}
		if listing.Rating != nil {
			presentFields = append(presentFields, "rating")
		}
		if listing.ReviewCount != nil {
			presentFields = append(presentFields, "reviewCount")
		}
		if listing.Seller != nil {
			presentFields = append(presentFields, "seller")
		}
		if len(listing.Images) > 0 {
			presentFields = append(presentFields, "images")
		}
		if listing.Category != "" {
			presentFields = append(presentFields, "category")
		}
		fieldConfidences := make(map[string]float64, len(listingEvidence))
		for _, entry := range listingEvidence {
			if entry.FieldPath != "" {
				fieldConfidences[entry.FieldPath] = entry.Confidence
			}
		}
		lastUpdated := collectedAt
		now := collectedAt
		quality = append(quality, PipelineQuality{
			Platform:   listing.Platform,
			ExternalID: listing.ExternalID,
			Quality: AssessQuality(QualityAssessmentInput{
				RequiredFields:   []string{"title", "price", "url"},
				PresentFields:    presentFields,
				FieldConfidences: fieldConfidences,
				SourceType:       sourceType,
				LastUpdatedAt:    &lastUpdated,
				Now:              &now,
			}),
		})

		var observationEvidenceID string
		for _, field := range []string{"price", "rating", "reviewCount", "rank"} {
			matched := false
			for _, entry := range listingEvidence {
				if entry.FieldPath == field {
					observationEvidenceID = entry.ID
					matched = true
					break
				}
			}
			if matched {
				break
			}
		}
		obsSourceID := sourceID
		if obsSourceID == "" {
			obsSourceID = listing.Platform
		}
		observationInput := ListingObservationInput{
			ListingID:   recordID,
			ObservedAt:  collectedAt,
			ReviewCount: copyIntPointer(listing.ReviewCount),
			Rating:      listing.Rating,
			Rank:        copyIntPointer(listing.SearchPosition),
			SourceID:    obsSourceID,
			EvidenceID:  observationEvidenceID,
		}
		if listing.Price != nil {
			amount := listing.Price.Amount
			observationInput.Price = &amount
			observationInput.Currency = listing.Price.Currency
		}
		builtObservation := TryBuildListingObservation(observationInput)
		if builtObservation.Observation == nil {
			fields := make([]string, 0, len(builtObservation.Issues))
			for _, issue := range builtObservation.Issues {
				fields = append(fields, issue.Field)
			}
			warnings = append(warnings, fmt.Sprintf(
				"observation skipped: %s (%s:%s)",
				strings.Join(fields, ", "), listing.Platform, listing.ExternalID,
			))
		} else {
			for _, issue := range builtObservation.Issues {
				warnings = append(warnings, fmt.Sprintf("observation %s dropped (%s)", issue.Field, issue.Message))
			}
			allObservations = append(allObservations, *builtObservation.Observation)
		}
	}

	listingsByExternalID := make(map[string]string, len(persisted))
	listingsByPlatformExternalID := make(map[string]string, len(persisted))
	for _, entry := range persisted {
		if _, ok := listingsByExternalID[entry.Listing.ExternalID]; !ok {
			listingsByExternalID[entry.Listing.ExternalID] = entry.ID
		}
		listingsByPlatformExternalID[entry.Listing.Platform+"\u0000"+entry.Listing.ExternalID] = entry.ID
	}
	reviewPlatform := raw.SourceID
	if reviewPlatform == "" {
		reviewPlatform = options.SourceID
	}
	allReviews := make([]NormalizedReview, 0, len(raw.Reviews))
	for _, review := range raw.Reviews {
		targetID, ok := listingsByExternalID[review.ListingExternalID]
		if !ok && reviewPlatform != "" {
			targetID, ok = listingsByPlatformExternalID[strings.ToLower(strings.TrimSpace(reviewPlatform))+"\u0000"+review.ListingExternalID]
		}
		if !ok {
			warnings = append(warnings, fmt.Sprintf("review skipped: listing not found (%s)", review.ListingExternalID))
			continue
		}
		if math.IsNaN(review.Rating) || math.IsInf(review.Rating, 0) || review.Rating < 0 || review.Rating > 5 {
			warnings = append(warnings, fmt.Sprintf("review skipped: invalid rating (%s)", review.ExternalID))
			continue
		}
		allReviews = append(allReviews, NormalizedReview{
			ID:          "review-" + sha256Hex(targetID + "\u0000" + review.ExternalID)[:32],
			ListingID:   targetID,
			ExternalID:  review.ExternalID,
			Rating:      review.Rating,
			Content:     review.Content,
			Language:    review.Language,
			Country:     review.Country,
			CreatedAt:   review.CreatedAt,
			CollectedAt: collectedAt,
		})
	}
	uniqueReviews := DeduplicateNormalizedReviews(allReviews)

	return PipelineResult{
		ChunkID:      chunkID,
		Skipped:      false,
		Listings:     deduplicated,
		Reviews:      uniqueReviews,
		Evidence:     allEvidence,
		Observations: allObservations,
		Quality:      quality,
		Matches:      []ProductMatch{},
		Warnings:     warnings,
		Counts: PipelineCounts{
			Listings:     len(deduplicated),
			Sellers:      sellerDetailCount,
			Observations: len(allObservations),
			Reviews:      len(uniqueReviews),
			Evidence:     len(allEvidence),
			Matches:      0,
		},
	}
}
