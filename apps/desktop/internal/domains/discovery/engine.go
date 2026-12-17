package discovery

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/keywords"
)

// EvidenceReference identifies one evidence row and the field it supports.
type EvidenceReference struct {
	EvidenceID string   `json:"evidenceId"`
	FieldPath  string   `json:"fieldPath"`
	Confidence *float64 `json:"confidence,omitempty"`
}

// KeywordObservation is a persisted keyword observation relevant to discovery.
type KeywordObservation struct {
	Keyword           string   `json:"keyword"`
	ObservedAt        string   `json:"observedAt"`
	Value             float64  `json:"value"`
	EvidenceID        string   `json:"evidenceId,omitempty"`
	SourceReliability *float64 `json:"sourceReliability,omitempty"`
}

// DiscoveryTrendObservation is a persisted trend observation for discovery.
type DiscoveryTrendObservation struct {
	Keyword           string   `json:"keyword"`
	ObservedAt        string   `json:"observedAt"`
	Value             float64  `json:"value"`
	EvidenceID        string   `json:"evidenceId,omitempty"`
	SourceReliability *float64 `json:"sourceReliability,omitempty"`
}

// DiscoveryListing is the listing projection consumed by the discovery engine.
type DiscoveryListing struct {
	ID                string   `json:"id"`
	Title             string   `json:"title"`
	Keyword           string   `json:"keyword,omitempty"`
	ReviewCount       *float64 `json:"reviewCount,omitempty"`
	EvidenceID        string   `json:"evidenceId,omitempty"`
	SourceReliability *float64 `json:"sourceReliability,omitempty"`
}

// DiscoveryReview is a review projection consumed by the discovery engine.
type DiscoveryReview struct {
	ID                string   `json:"id"`
	ListingID         string   `json:"listingId"`
	Rating            *float64 `json:"rating,omitempty"`
	Content           string   `json:"content,omitempty"`
	EvidenceID        string   `json:"evidenceId,omitempty"`
	SourceReliability *float64 `json:"sourceReliability,omitempty"`
}

// DiscoveryOptions tunes clustering and keyword limits.
type DiscoveryOptions struct {
	SimilarityThreshold *float64
	MinClusterSize      *int
	MaxRelatedProducts  *int
	MaxKeywords         *int
}

// DiscoveryInput is the complete deterministic discovery input.
type DiscoveryInput struct {
	KeywordObservations []KeywordObservation
	TrendObservations   []DiscoveryTrendObservation
	Listings            []DiscoveryListing
	Reviews             []DiscoveryReview
	Options             DiscoveryOptions
}

// DiscoveryResult is one candidate niche/opportunity hypothesis.
type DiscoveryResult struct {
	NicheID               string
	NicheName             string
	Keywords              []string
	RelatedProducts       []string
	ListingIDs            []string
	TrendDirection        string
	DemandSignals         []EvidenceReference
	OpportunityHypothesis string
	Confidence            float64
}

const (
	defaultMinClusterSize    = 2
	defaultMaxRelated        = 12
	defaultMaxKeywords       = 8
	defaultSourceReliability = 0.5
	sampleSizeTarget         = 10
)

func clamp01(value float64) float64 {
	if !finite(value) {
		return 0
	}
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
}

func roundToTwo(value float64) float64 {
	return math.Round(value*100) / 100
}

func finiteIntegerOption(value *int, fallback, minimum int) int {
	if value == nil {
		return fallback
	}
	v := *value
	if v < minimum {
		return minimum
	}
	return v
}

func uniqueCaseInsensitive(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		key := strings.ToLower(trimmed)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func keywordMatchesCluster(clusterTokens map[string]struct{}, tokens []string) bool {
	if len(tokens) == 0 {
		return false
	}
	matches := 0
	for _, token := range tokens {
		if _, ok := clusterTokens[token]; ok {
			matches++
		}
	}
	return matches == len(tokens) || float64(matches)/float64(len(tokens)) >= 0.75
}

func hasEvidenceID(evidenceID string) bool {
	return strings.TrimSpace(evidenceID) != ""
}

func isUsableKeywordObservation(observation KeywordObservation) bool {
	return hasEvidenceID(observation.EvidenceID) && finite(observation.Value) && validTimestamp(observation.ObservedAt)
}

func isUsableTrendObservation(observation DiscoveryTrendObservation) bool {
	return hasEvidenceID(observation.EvidenceID) && finite(observation.Value) && validTimestamp(observation.ObservedAt)
}

func keywordGroupKey(keyword string) string {
	tokens := keywords.KeywordTokens(keyword)
	if len(tokens) > 0 {
		copyTokens := append([]string(nil), tokens...)
		sort.Strings(copyTokens)
		return strings.Join(copyTokens, " ")
	}
	return strings.ToLower(strings.TrimSpace(keyword))
}

type keywordTrendSeries struct {
	keyword string
	points  []TrendPoint
}

func buildKeywordTrendSeries(observations []DiscoveryTrendObservation) []keywordTrendSeries {
	type group struct {
		keyword string
		buckets map[int64][]float64
	}
	order := make([]string, 0)
	groups := map[string]*group{}
	for _, observation := range observations {
		epoch, ok := parseTimestamp(observation.ObservedAt)
		if !ok {
			continue
		}
		key := keywordGroupKey(observation.Keyword)
		existing, okExisting := groups[key]
		if !okExisting {
			existing = &group{keyword: observation.Keyword, buckets: map[int64][]float64{}}
			groups[key] = existing
			order = append(order, key)
		}
		existing.buckets[epoch] = append(existing.buckets[epoch], observation.Value)
	}
	series := make([]keywordTrendSeries, 0, len(order))
	for _, key := range order {
		group := groups[key]
		if len(group.buckets) < 2 {
			continue
		}
		epochs := make([]int64, 0, len(group.buckets))
		for epoch := range group.buckets {
			epochs = append(epochs, epoch)
		}
		sort.Slice(epochs, func(i, j int) bool { return epochs[i] < epochs[j] })
		points := make([]TrendPoint, 0, len(epochs))
		for _, epoch := range epochs {
			values := group.buckets[epoch]
			sum := 0.0
			for _, value := range values {
				sum += value
			}
			points = append(points, TrendPoint{
				ObservedAt: time.UnixMilli(epoch).UTC().Format("2006-01-02T15:04:05.000Z"),
				Value:      sum / float64(len(values)),
			})
		}
		series = append(series, keywordTrendSeries{keyword: group.keyword, points: points})
	}
	return series
}

type aggregatedTrend struct {
	direction  string
	pointCount int
}

func aggregateTrendDirections(seriesList []keywordTrendSeries) aggregatedTrend {
	counts := map[string]int{}
	total := 0
	pointCount := 0
	for _, series := range seriesList {
		direction := ClassifyTrend(series.points)
		if direction == "unknown" {
			continue
		}
		total++
		counts[direction]++
		pointCount += len(series.points)
	}
	if total == 0 {
		return aggregatedTrend{direction: "unknown", pointCount: 0}
	}
	majority := float64(total) / 2
	for _, direction := range []string{"rising", "stable", "declining"} {
		if float64(counts[direction]) > majority {
			return aggregatedTrend{direction: direction, pointCount: pointCount}
		}
	}
	return aggregatedTrend{direction: "unknown", pointCount: pointCount}
}

func averageReliability(values []*float64) float64 {
	sum := 0.0
	defined := 0
	for _, value := range values {
		if value != nil && finite(*value) {
			sum += clamp01(*value)
			defined++
		}
	}
	if defined == 0 {
		return defaultSourceReliability
	}
	return sum / float64(defined)
}

func computeConfidence(listingCount, listingsWithEvidence int, reliabilityValues []*float64, trendPointCount int) float64 {
	sampleScore := math.Min(1, math.Log2(1+float64(listingCount))/math.Log2(1+sampleSizeTarget))
	coverageScore := 0.0
	if listingCount > 0 {
		coverageScore = float64(listingsWithEvidence) / float64(listingCount)
	}
	reliabilityScore := averageReliability(reliabilityValues)
	trendScore := 0.0
	if trendPointCount >= 2 {
		trendScore = 1
	}
	score := 0.3*sampleScore + 0.3*coverageScore + 0.25*reliabilityScore + 0.15*trendScore
	return roundToTwo(clamp01(score))
}

func hypothesisFor(nicheName, trendDirection string) string {
	switch trendDirection {
	case "rising":
		return fmt.Sprintf("Demand for %q is rising in the observed data; validate differentiation and price positioning before sourcing inventory.", nicheName)
	case "declining":
		return fmt.Sprintf("Demand for %q is declining in the observed data; avoid inventory-heavy commitments unless a differentiated angle is proven.", nicheName)
	case "stable":
		return fmt.Sprintf("Demand for %q is stable in the observed data; compete on differentiation, bundle design, and retail margin.", nicheName)
	default:
		return fmt.Sprintf("Trend evidence for %q is insufficient to classify; collect more observations before committing inventory.", nicheName)
	}
}

type demandSignalCollector struct {
	signals []EvidenceReference
	seen    map[string]struct{}
}

func newDemandSignalCollector() *demandSignalCollector {
	return &demandSignalCollector{signals: []EvidenceReference{}, seen: map[string]struct{}{}}
}

func (c *demandSignalCollector) add(evidenceID, fieldPath string, reliability *float64) {
	if !hasEvidenceID(evidenceID) {
		return
	}
	key := evidenceID + "|" + fieldPath
	if _, ok := c.seen[key]; ok {
		return
	}
	c.seen[key] = struct{}{}
	reference := EvidenceReference{EvidenceID: evidenceID, FieldPath: fieldPath}
	if reliability != nil && finite(*reliability) {
		v := clamp01(*reliability)
		reference.Confidence = &v
	}
	c.signals = append(c.signals, reference)
}

// DiscoverProductOpportunities ports the deterministic discovery engine.
func DiscoverProductOpportunities(input DiscoveryInput) []DiscoveryResult {
	keywordObservations := input.KeywordObservations
	trendObservations := input.TrendObservations
	reviews := input.Reviews

	listings := make([]DiscoveryListing, 0, len(input.Listings))
	seenListings := map[string]struct{}{}
	for _, listing := range input.Listings {
		if _, exists := seenListings[listing.ID]; exists {
			continue
		}
		seenListings[listing.ID] = struct{}{}
		listings = append(listings, listing)
	}
	if len(listings) == 0 {
		return []DiscoveryResult{}
	}

	options := input.Options
	minClusterSize := finiteIntegerOption(options.MinClusterSize, defaultMinClusterSize, defaultMinClusterSize)
	maxRelatedProducts := finiteIntegerOption(options.MaxRelatedProducts, defaultMaxRelated, 1)
	maxKeywords := finiteIntegerOption(options.MaxKeywords, defaultMaxKeywords, 1)

	clusterInputs := make([]ClusterableListing, len(listings))
	for i, listing := range listings {
		clusterInputs[i] = ClusterableListing{ID: listing.ID, Title: listing.Title}
	}
	clusters := ClusterListings(clusterInputs, ClusterListingsOptions{
		Threshold:      options.SimilarityThreshold,
		MinClusterSize: &minClusterSize,
	})
	listingsByID := make(map[string]DiscoveryListing, len(listings))
	for _, listing := range listings {
		listingsByID[listing.ID] = listing
	}

	results := make([]DiscoveryResult, 0)
	usedNicheIDs := map[string]int{}
	for _, cluster := range clusters {
		clusterListings := make([]DiscoveryListing, 0, len(cluster.ListingIDs))
		for _, listingID := range cluster.ListingIDs {
			if listing, ok := listingsByID[listingID]; ok {
				clusterListings = append(clusterListings, listing)
			}
		}
		if len(clusterListings) < minClusterSize {
			continue
		}

		clusterMatchTokens := map[string]struct{}{}
		for _, keyword := range cluster.Keywords {
			clusterMatchTokens[keyword] = struct{}{}
		}
		for _, listing := range clusterListings {
			if listing.Keyword == "" {
				continue
			}
			for _, token := range keywords.KeywordTokens(listing.Keyword) {
				clusterMatchTokens[token] = struct{}{}
			}
		}

		matchedKeywords := make([]KeywordObservation, 0)
		for _, observation := range keywordObservations {
			if !isUsableKeywordObservation(observation) {
				continue
			}
			if keywordMatchesCluster(clusterMatchTokens, keywords.KeywordTokens(observation.Keyword)) {
				matchedKeywords = append(matchedKeywords, observation)
			}
		}
		matchedTrends := make([]DiscoveryTrendObservation, 0)
		for _, observation := range trendObservations {
			if !isUsableTrendObservation(observation) {
				continue
			}
			if keywordMatchesCluster(clusterMatchTokens, keywords.KeywordTokens(observation.Keyword)) {
				matchedTrends = append(matchedTrends, observation)
			}
		}
		clusterListingIDs := map[string]struct{}{}
		for _, listing := range clusterListings {
			clusterListingIDs[listing.ID] = struct{}{}
		}
		matchedReviews := make([]DiscoveryReview, 0)
		for _, review := range reviews {
			if !hasEvidenceID(review.EvidenceID) {
				continue
			}
			if _, ok := clusterListingIDs[review.ListingID]; ok {
				matchedReviews = append(matchedReviews, review)
			}
		}

		demandSignals := newDemandSignalCollector()
		for _, listing := range clusterListings {
			demandSignals.add(listing.EvidenceID, "listing.title", listing.SourceReliability)
		}
		for _, review := range matchedReviews {
			demandSignals.add(review.EvidenceID, "review.content", review.SourceReliability)
		}
		for _, observation := range matchedKeywords {
			demandSignals.add(observation.EvidenceID, "keyword.value", observation.SourceReliability)
		}
		for _, observation := range matchedTrends {
			demandSignals.add(observation.EvidenceID, "trend.value", observation.SourceReliability)
		}
		if len(demandSignals.signals) == 0 {
			continue
		}

		trend := aggregateTrendDirections(buildKeywordTrendSeries(matchedTrends))

		relatedProducts := uniqueCaseInsensitive(func() []string {
			titles := make([]string, len(clusterListings))
			for i, listing := range clusterListings {
				titles[i] = listing.Title
			}
			return titles
		}())
		if len(relatedProducts) > maxRelatedProducts {
			relatedProducts = relatedProducts[:maxRelatedProducts]
		}
		if relatedProducts == nil {
			relatedProducts = []string{}
		}

		explicitKeywords := make([]string, len(matchedKeywords))
		for i, observation := range matchedKeywords {
			explicitKeywords[i] = observation.Keyword
		}
		combinedKeywords := append(explicitKeywords, cluster.Keywords...)
		nicheKeywords := uniqueCaseInsensitive(combinedKeywords)
		if len(nicheKeywords) > maxKeywords {
			nicheKeywords = nicheKeywords[:maxKeywords]
		}
		if nicheKeywords == nil {
			nicheKeywords = []string{}
		}

		nicheName := cluster.Label
		if nicheName == "" {
			nicheName = cluster.ID
		}
		baseNicheID := "niche:" + slugify(nicheName, "niche")
		usedNicheIDs[baseNicheID]++
		occurrence := usedNicheIDs[baseNicheID]
		nicheID := baseNicheID
		if occurrence > 1 {
			nicheID = baseNicheID + "-" + itoa(occurrence)
		}

		reliabilities := make([]*float64, 0, len(clusterListings)+len(matchedKeywords)+len(matchedTrends)+len(matchedReviews))
		for _, listing := range clusterListings {
			reliabilities = append(reliabilities, listing.SourceReliability)
		}
		for _, observation := range matchedKeywords {
			reliabilities = append(reliabilities, observation.SourceReliability)
		}
		for _, observation := range matchedTrends {
			reliabilities = append(reliabilities, observation.SourceReliability)
		}
		for _, review := range matchedReviews {
			reliabilities = append(reliabilities, review.SourceReliability)
		}

		listingIDs := make([]string, len(clusterListings))
		listingsWithEvidence := 0
		for i, listing := range clusterListings {
			listingIDs[i] = listing.ID
			if listing.EvidenceID != "" {
				listingsWithEvidence++
			}
		}

		results = append(results, DiscoveryResult{
			NicheID:               nicheID,
			NicheName:             nicheName,
			Keywords:              nicheKeywords,
			RelatedProducts:       relatedProducts,
			ListingIDs:            listingIDs,
			TrendDirection:        trend.direction,
			DemandSignals:         demandSignals.signals,
			OpportunityHypothesis: hypothesisFor(nicheName, trend.direction),
			Confidence: computeConfidence(
				len(clusterListings),
				listingsWithEvidence,
				reliabilities,
				trend.pointCount,
			),
		})
	}
	return results
}
