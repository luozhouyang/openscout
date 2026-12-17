package data

import (
	"strconv"
	"strings"
)

func hashParts(parts []string) string {
	return sha256Hex(strings.Join(parts, "\u0001"))
}

// ListingContentHash hashes the stable listing identity fields in the fixed
// canonical order (platform, lower-cased trimmed title, URL, seller external
// id). Price and observation fields are deliberately excluded.
func ListingContentHash(listing NormalizedListing) string {
	sellerID := ""
	if listing.Seller != nil {
		sellerID = listing.Seller.ExternalID
	}
	return hashParts([]string{
		listing.Platform,
		strings.ToLower(strings.TrimSpace(listing.Title)),
		listing.URL,
		sellerID,
	})
}

func listingDedupeKey(listing NormalizedListing) string {
	externalID := strings.TrimSpace(listing.ExternalID)
	if externalID != "" {
		return strings.ToLower(listing.Platform) + "\u0000" + externalID
	}
	return "content\u0000" + ListingContentHash(listing)
}

func cloneNormalizedListing(listing NormalizedListing) NormalizedListing {
	cloned := listing
	if listing.Price != nil {
		price := *listing.Price
		cloned.Price = &price
	}
	if listing.Rating != nil {
		rating := *listing.Rating
		cloned.Rating = &rating
	}
	if listing.ReviewCount != nil {
		count := *listing.ReviewCount
		cloned.ReviewCount = &count
	}
	if listing.Seller != nil {
		seller := *listing.Seller
		cloned.Seller = &seller
	}
	if listing.SearchPosition != nil {
		position := *listing.SearchPosition
		cloned.SearchPosition = &position
	}
	cloned.Images = append([]string(nil), listing.Images...)
	if cloned.Images == nil {
		cloned.Images = []string{}
	}
	cloned.Attributes = make(map[string]any, len(listing.Attributes))
	for key, value := range listing.Attributes {
		cloned.Attributes[key] = value
	}
	return cloned
}

func mergeListings(base, duplicate NormalizedListing) NormalizedListing {
	merged := cloneNormalizedListing(base)

	images := make([]string, 0, len(base.Images)+len(duplicate.Images))
	seen := make(map[string]struct{}, len(base.Images)+len(duplicate.Images))
	for _, image := range base.Images {
		if _, ok := seen[image]; !ok {
			seen[image] = struct{}{}
			images = append(images, image)
		}
	}
	for _, image := range duplicate.Images {
		if _, ok := seen[image]; !ok {
			seen[image] = struct{}{}
			images = append(images, image)
		}
	}
	merged.Images = images

	if merged.Description == "" {
		merged.Description = duplicate.Description
	}
	if merged.Price == nil && duplicate.Price != nil {
		price := *duplicate.Price
		merged.Price = &price
	}
	if merged.Rating == nil && duplicate.Rating != nil {
		rating := *duplicate.Rating
		merged.Rating = &rating
	}
	if merged.ReviewCount == nil && duplicate.ReviewCount != nil {
		count := *duplicate.ReviewCount
		merged.ReviewCount = &count
	}
	if merged.Seller == nil && duplicate.Seller != nil {
		seller := *duplicate.Seller
		merged.Seller = &seller
	}
	if merged.Category == "" {
		merged.Category = duplicate.Category
	}
	if merged.SearchPosition == nil && duplicate.SearchPosition != nil {
		position := *duplicate.SearchPosition
		merged.SearchPosition = &position
	}
	if merged.SearchResultType == "" {
		merged.SearchResultType = duplicate.SearchResultType
	}
	if merged.RankKind == "" {
		merged.RankKind = duplicate.RankKind
	}

	attributes := make(map[string]any, len(duplicate.Attributes)+len(base.Attributes))
	for key, value := range duplicate.Attributes {
		attributes[key] = value
	}
	for key, value := range base.Attributes {
		attributes[key] = value
	}
	merged.Attributes = attributes
	return merged
}

// DeduplicateListings collapses listings by (platform, externalId), or by a
// content hash when externalId is blank. First-seen order wins, gaps are filled
// from later duplicates, images are unioned, and base attributes win on
// conflicts.
func DeduplicateListings(items []NormalizedListing) []NormalizedListing {
	order := make([]string, 0, len(items))
	byKey := make(map[string]NormalizedListing, len(items))
	for _, item := range items {
		key := listingDedupeKey(item)
		existing, ok := byKey[key]
		if !ok {
			order = append(order, key)
			byKey[key] = cloneNormalizedListing(item)
			continue
		}
		byKey[key] = mergeListings(existing, item)
	}
	result := make([]NormalizedListing, 0, len(order))
	for _, key := range order {
		result = append(result, byKey[key])
	}
	return result
}

// ReviewLike is a review-shaped record accepted by the review deduplicator.
type ReviewLike struct {
	ListingID  string   `json:"listingId"`
	ExternalID string   `json:"externalId,omitempty"`
	Rating     *float64 `json:"rating,omitempty"`
	Content    string   `json:"content,omitempty"`
	CreatedAt  string   `json:"createdAt,omitempty"`
}

func ratingPart(rating *float64) string {
	if rating == nil {
		return ""
	}
	return strconv.FormatFloat(*rating, 'f', -1, 64)
}

// ReviewContentHash hashes the stable review content fields in the fixed order
// (listingId, rating, lower-cased trimmed content, createdAt).
func ReviewContentHash(review ReviewLike) string {
	return hashParts([]string{
		review.ListingID,
		ratingPart(review.Rating),
		strings.ToLower(strings.TrimSpace(review.Content)),
		review.CreatedAt,
	})
}

// DeduplicateReviews removes duplicate reviews by (listingId, externalId) or by
// content hash when externalId is blank, preserving first-seen order.
func DeduplicateReviews(items []ReviewLike) []ReviewLike {
	seen := make(map[string]struct{}, len(items))
	result := make([]ReviewLike, 0, len(items))
	for _, item := range items {
		externalID := strings.TrimSpace(item.ExternalID)
		var key string
		if externalID != "" {
			key = item.ListingID + "\u0000" + externalID
		} else {
			key = item.ListingID + "\u0000" + ReviewContentHash(item)
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		result = append(result, item)
	}
	return result
}

// DeduplicateNormalizedReviews removes duplicate normalized reviews using the
// same key rules as DeduplicateReviews.
func DeduplicateNormalizedReviews(items []NormalizedReview) []NormalizedReview {
	seen := make(map[string]struct{}, len(items))
	result := make([]NormalizedReview, 0, len(items))
	for _, item := range items {
		externalID := strings.TrimSpace(item.ExternalID)
		var key string
		if externalID != "" {
			key = item.ListingID + "\u0000" + externalID
		} else {
			rating := item.Rating
			hash := ReviewContentHash(ReviewLike{
				ListingID: item.ListingID,
				Rating:    &rating,
				Content:   item.Content,
				CreatedAt: item.CreatedAt,
			})
			key = item.ListingID + "\u0000" + hash
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		result = append(result, item)
	}
	return result
}
