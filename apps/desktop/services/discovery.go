package services

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/discovery"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/market"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/opportunity"
)

const (
	discoveryISO              = "2006-01-02T15:04:05.000Z"
	discoveryDefaultMaxList   = 500
	discoveryReviewLimit      = 1000
	discoveryWarningLocal     = "local_corpus_only"
	discoveryWarningNoTrend   = "keyword_and_trend_observations_missing"
	discoveryWarningReviews   = "reviews_unavailable"
	discoveryWarningNoEvid    = "n_listings_without_evidence"
	discoveryWarningNoMatch   = "no_matching_listings"
	discoveryWarningNoCluster = "no_clusters_formed"
	discoveryWarningTruncated = "listings_truncated"
	discoveryWarningUngrouped = "listings_without_product"
	discoveryWarningNeedMkt   = "market_scope_required_for_trends"
	discoveryWarningBadMkt    = "market_scope_unresolved"
)

// DiscoverNichesInput mirrors DiscoveryRunInputSchema.
type DiscoverNichesInput struct {
	PlatformID          string   `json:"platformId,omitempty"`
	Query               string   `json:"query,omitempty"`
	MarketID            string   `json:"marketId,omitempty"`
	MinClusterSize      *int     `json:"minClusterSize,omitempty"`
	SimilarityThreshold *float64 `json:"similarityThreshold,omitempty"`
	MaxListings         *int     `json:"maxListings,omitempty"`
}

// DiscoveryRunScope mirrors DiscoveryRunScopeSchema.
type DiscoveryRunScope struct {
	PlatformID       string  `json:"platformId,omitempty"`
	Query            string  `json:"query,omitempty"`
	MarketID         string  `json:"marketId,omitempty"`
	ListingCount     int     `json:"listingCount"`
	EvidenceCoverage float64 `json:"evidenceCoverage"`
	LocalCorpusOnly  bool    `json:"localCorpusOnly"`
}

// DiscoveryRunStats mirrors DiscoveryRunStatsSchema.
type DiscoveryRunStats struct {
	ListingsScanned      int `json:"listingsScanned"`
	ListingsWithEvidence int `json:"listingsWithEvidence"`
	Clusters             int `json:"clusters"`
	ProductLinksAdded    int `json:"productLinksAdded"`
}

// DiscoveryNiche mirrors DiscoveryNicheSchema.
type DiscoveryNiche struct {
	ID                    string   `json:"id"`
	Name                  string   `json:"name"`
	Description           *string  `json:"description,omitempty"`
	Keywords              []string `json:"keywords"`
	ListingIDs            []string `json:"listingIds"`
	ProductIDs            []string `json:"productIds"`
	TrendDirection        string   `json:"trendDirection"`
	OpportunityHypothesis string   `json:"opportunityHypothesis"`
	Confidence            float64  `json:"confidence"`
	EvidenceIDs           []string `json:"evidenceIds"`
	OpportunityID         string   `json:"opportunityId"`
	OpportunityScore      *float64 `json:"opportunityScore,omitempty"`
	ScoreStatus           string   `json:"scoreStatus,omitempty"`
	MissingData           []string `json:"missingData"`
}

// DiscoveryRunResult mirrors DiscoveryRunResultSchema.
type DiscoveryRunResult struct {
	RunID        string            `json:"runId"`
	DiscoveredAt string            `json:"discoveredAt"`
	Scope        DiscoveryRunScope `json:"scope"`
	Niches       []DiscoveryNiche  `json:"niches"`
	Warnings     []string          `json:"warnings"`
	Stats        DiscoveryRunStats `json:"stats"`
}

// DiscoveryRunSummary mirrors DiscoveryRunSummarySchema.
type DiscoveryRunSummary struct {
	RunID        string            `json:"runId"`
	DiscoveredAt string            `json:"discoveredAt"`
	Scope        DiscoveryRunScope `json:"scope"`
	Warnings     []string          `json:"warnings"`
	Stats        DiscoveryRunStats `json:"stats"`
	NicheIDs     []string          `json:"nicheIds"`
}

// DiscoveryNicheSummary mirrors NicheSummarySchema.
type DiscoveryNicheSummary struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	Description      *string  `json:"description,omitempty"`
	MarketID         *string  `json:"marketId,omitempty"`
	Keywords         []string `json:"keywords"`
	ProductCount     int      `json:"productCount"`
	KeywordCount     int      `json:"keywordCount"`
	ListingCount     int      `json:"listingCount"`
	OpportunityCount int      `json:"opportunityCount"`
	Confidence       *float64 `json:"confidence,omitempty"`
	CreatedAt        string   `json:"createdAt"`
}

// DiscoveryServiceOptions configures a DiscoveryService.
type DiscoveryServiceOptions struct {
	DB       *sql.DB
	Listings *repositories.Listings
	Store    *repositories.Discovery
	Now      func() time.Time
	NewID    func() string
}

// DiscoveryService exposes deterministic local discovery bindings.
type DiscoveryService struct {
	db       *sql.DB
	listings *repositories.Listings
	store    *repositories.Discovery
	now      func() time.Time
	newID    func() string
}

// NewDiscoveryService creates a DiscoveryService backed by db.
func NewDiscoveryService(db *sql.DB) *DiscoveryService {
	return NewDiscoveryServiceWithOptions(DiscoveryServiceOptions{DB: db})
}

// NewDiscoveryServiceWithOptions creates a DiscoveryService with injectable
// clock/id/repository seams.
func NewDiscoveryServiceWithOptions(opts DiscoveryServiceOptions) *DiscoveryService {
	db := opts.DB
	listings := opts.Listings
	if listings == nil {
		listings = repositories.NewListings(db)
	}
	store := opts.Store
	if store == nil {
		store = repositories.NewDiscovery(db)
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	newID := opts.NewID
	if newID == nil {
		newID = randomDiscoveryRunID
	}
	return &DiscoveryService{db: db, listings: listings, store: store, now: now, newID: newID}
}

func randomDiscoveryRunID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("run-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func (s *DiscoveryService) requireStore() error {
	if s == nil || s.db == nil || s.listings == nil || s.store == nil {
		return internalError(sql.ErrConnDone)
	}
	return nil
}

func (s *DiscoveryService) timestamp() string {
	now := time.Now
	if s != nil && s.now != nil {
		now = s.now
	}
	return now().UTC().Format(discoveryISO)
}

func uniqueTrimmedDiscoveryStrings(values []string) []string {
	seen := map[string]struct{}{}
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

func cleanDiscoveryKeywords(values []string) []string {
	unique := uniqueTrimmedDiscoveryStrings(values)
	out := make([]string, 0, len(unique))
	for _, term := range unique {
		if len([]rune(term)) < 3 {
			continue
		}
		allDigits := true
		for _, r := range term {
			if r < '0' || r > '9' {
				allDigits = false
				break
			}
		}
		if allDigits {
			continue
		}
		out = append(out, term)
	}
	return out
}

func deterministicDiscoveryID(prefix, identityKey, name string) string {
	sum := sha256.Sum256([]byte(identityKey + "\x00" + name))
	return prefix + "-" + hex.EncodeToString(sum[:])[:16]
}

func discoveryValidationError(message string) error {
	return invalidInput(message)
}

func validateDiscoverInput(input DiscoverNichesInput) error {
	platform := strings.TrimSpace(input.PlatformID)
	if len(platform) > 64 {
		return discoveryValidationError("platformId must be at most 64 characters")
	}
	query := strings.TrimSpace(input.Query)
	if len(query) > 200 {
		return discoveryValidationError("query must be at most 200 characters")
	}
	marketID := strings.TrimSpace(input.MarketID)
	if len(marketID) > 16 {
		return discoveryValidationError("marketId must be at most 16 characters")
	}
	if input.MinClusterSize != nil {
		v := *input.MinClusterSize
		if v < 2 || v > 50 {
			return discoveryValidationError("minClusterSize must be between 2 and 50")
		}
	}
	if input.SimilarityThreshold != nil {
		v := *input.SimilarityThreshold
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0.05 || v > 0.95 {
			return discoveryValidationError("similarityThreshold must be between 0.05 and 0.95")
		}
	}
	if input.MaxListings != nil {
		v := *input.MaxListings
		if v < 2 || v > 2000 {
			return discoveryValidationError("maxListings must be between 2 and 2000")
		}
	}
	return nil
}

type preparedDiscoveryNiche struct {
	result         discovery.DiscoveryResult
	nicheID        string
	opportunityID  string
	keywords       []string
	demandEvidence []string
	listingIDs     []string
	productIDs     []string
	resultMarkets  []string
	score          *float64
	scoreStatus    string
	missingData    []string
}

func addResolvedMarket(markets []market.Definition, candidate market.Definition) []market.Definition {
	for _, existing := range markets {
		if market.MatchesListing(market.Listing{MarketID: candidate.ID, Currency: candidate.Currency}, existing) == market.MatchMatched {
			return markets
		}
	}
	return append(markets, candidate)
}

// DiscoverNiches runs deterministic niche discovery over the local listing
// corpus and persists niches/opportunity candidates.
func (s *DiscoveryService) DiscoverNiches(input DiscoverNichesInput) (DiscoveryRunResult, error) {
	if err := s.requireStore(); err != nil {
		return DiscoveryRunResult{}, err
	}
	if err := validateDiscoverInput(input); err != nil {
		return DiscoveryRunResult{}, err
	}
	ctx := context.Background()
	now := s.timestamp()
	runID := s.newID()

	allRecords, err := s.listings.ListAll(ctx)
	if err != nil {
		return DiscoveryRunResult{}, internalError(err)
	}

	platformRaw := strings.TrimSpace(input.PlatformID)
	platformFilter := strings.ToLower(platformRaw)
	queryRaw := strings.TrimSpace(input.Query)
	queryFilter := strings.ToLower(queryRaw)
	marketRaw := strings.TrimSpace(input.MarketID)

	filtered := make([]repositories.ListingRecord, 0, len(allRecords))
	for _, record := range allRecords {
		if platformFilter != "" && strings.ToLower(record.PlatformID) != platformFilter {
			continue
		}
		if queryFilter != "" && !strings.Contains(strings.ToLower(record.Title), queryFilter) {
			continue
		}
		filtered = append(filtered, record)
	}
	limit := discoveryDefaultMaxList
	if input.MaxListings != nil {
		limit = *input.MaxListings
	}
	listings := filtered
	if len(listings) > limit {
		listings = listings[:limit]
	}

	warnings := []string{discoveryWarningLocal}
	if len(filtered) > len(listings) {
		warnings = append(warnings, discoveryWarningTruncated)
	}
	scope := DiscoveryRunScope{
		PlatformID:      platformRaw,
		Query:           queryRaw,
		MarketID:        marketRaw,
		ListingCount:    len(listings),
		LocalCorpusOnly: true,
	}

	if len(listings) == 0 {
		warnings = append(warnings, discoveryWarningNoMatch)
		result := DiscoveryRunResult{
			RunID:        runID,
			DiscoveredAt: now,
			Scope:        scope,
			Niches:       []DiscoveryNiche{},
			Warnings:     warnings,
			Stats:        DiscoveryRunStats{},
		}
		if err := s.saveRun(ctx, result, now); err != nil {
			return DiscoveryRunResult{}, err
		}
		return result, nil
	}

	listingByID := make(map[string]repositories.ListingRecord, len(listings))
	for _, record := range listings {
		listingByID[record.ID] = record
	}
	listingsWithEvidence := 0
	discoveryListings := make([]discovery.DiscoveryListing, 0, len(listings))
	for _, record := range listings {
		latest, err := s.store.LatestListingObservation(ctx, record.ID)
		if err != nil {
			return DiscoveryRunResult{}, internalError(err)
		}
		evidenceID := ""
		var reviewCount *float64
		if latest != nil {
			if latest.EvidenceID != nil {
				evidenceID = strings.TrimSpace(*latest.EvidenceID)
			}
			if latest.ReviewCount != nil {
				v := float64(*latest.ReviewCount)
				reviewCount = &v
			}
		}
		if evidenceID != "" {
			listingsWithEvidence++
		}
		dl := discovery.DiscoveryListing{
			ID:          record.ID,
			Title:       record.Title,
			Keyword:     queryRaw,
			ReviewCount: reviewCount,
			EvidenceID:  evidenceID,
		}
		discoveryListings = append(discoveryListings, dl)
	}
	scope.EvidenceCoverage = float64(listingsWithEvidence) / float64(len(listings))

	reviewRows, err := s.store.ListDiscoveryReviews(ctx, discoveryReviewLimit)
	if err != nil {
		return DiscoveryRunResult{}, internalError(err)
	}
	reviews := make([]discovery.DiscoveryReview, 0)
	for _, row := range reviewRows {
		if _, ok := listingByID[row.ListingID]; !ok {
			continue
		}
		evidenceID := ""
		if row.EvidenceID != nil {
			evidenceID = *row.EvidenceID
		}
		rating := row.Rating
		reviews = append(reviews, discovery.DiscoveryReview{
			ID:         row.ID,
			ListingID:  row.ListingID,
			Rating:     &rating,
			Content:    row.Content,
			EvidenceID: evidenceID,
		})
	}
	if len(reviews) == 0 {
		warnings = append(warnings, discoveryWarningReviews)
	}
	if listingsWithEvidence < len(listings) {
		warnings = append(warnings, discoveryWarningNoEvid)
	}

	var (
		keywordObservations []discovery.KeywordObservation
		trendObservations   []discovery.DiscoveryTrendObservation
		explicitMarket      *market.Definition
	)
	if marketRaw != "" {
		def, ok := market.Resolve(marketRaw)
		if !ok {
			warnings = append(warnings, discoveryWarningBadMkt)
		} else {
			explicitMarket = &def
			trendData, err := s.store.DiscoveryTrendInput(ctx, def.ID)
			if err != nil {
				return DiscoveryRunResult{}, internalError(err)
			}
			keywordObservations = make([]discovery.KeywordObservation, 0, len(trendData.KeywordObservations))
			for _, obs := range trendData.KeywordObservations {
				evidenceID := ""
				if obs.EvidenceID != nil {
					evidenceID = *obs.EvidenceID
				}
				keywordObservations = append(keywordObservations, discovery.KeywordObservation{
					Keyword:    obs.Keyword,
					ObservedAt: obs.ObservedAt,
					Value:      obs.Value,
					EvidenceID: evidenceID,
				})
			}
			trendObservations = make([]discovery.DiscoveryTrendObservation, 0, len(trendData.TrendObservations))
			for _, obs := range trendData.TrendObservations {
				evidenceID := ""
				if obs.EvidenceID != nil {
					evidenceID = *obs.EvidenceID
				}
				trendObservations = append(trendObservations, discovery.DiscoveryTrendObservation{
					Keyword:    obs.Keyword,
					ObservedAt: obs.ObservedAt,
					Value:      obs.Value,
					EvidenceID: evidenceID,
				})
			}
			warnings = append(warnings, trendData.Warnings...)
			if len(keywordObservations) == 0 && len(trendObservations) == 0 {
				warnings = append(warnings, discoveryWarningNoTrend)
			}
		}
	} else {
		warnings = append(warnings, discoveryWarningNeedMkt)
	}

	results := discovery.DiscoverProductOpportunities(discovery.DiscoveryInput{
		KeywordObservations: keywordObservations,
		TrendObservations:   trendObservations,
		Listings:            discoveryListings,
		Reviews:             reviews,
		Options: discovery.DiscoveryOptions{
			SimilarityThreshold: input.SimilarityThreshold,
			MinClusterSize:      input.MinClusterSize,
		},
	})
	if len(results) == 0 {
		warnings = append(warnings, discoveryWarningNoCluster)
	}

	platforms := make([]string, 0)
	seenPlatforms := map[string]struct{}{}
	for _, record := range listings {
		if _, ok := seenPlatforms[record.PlatformID]; ok {
			continue
		}
		seenPlatforms[record.PlatformID] = struct{}{}
		platforms = append(platforms, record.PlatformID)
	}
	platforms = uniqueTrimmedDiscoveryStrings(platforms)

	prepared := make([]preparedDiscoveryNiche, 0, len(results))
	for _, result := range results {
		normalizedName := strings.ToLower(strings.TrimSpace(result.NicheName))
		nichePlatforms := make([]string, 0)
		for _, listingID := range result.ListingIDs {
			if record, ok := listingByID[listingID]; ok {
				nichePlatforms = append(nichePlatforms, record.PlatformID)
			}
		}
		nichePlatforms = uniqueTrimmedDiscoveryStrings(nichePlatforms)
		sort.Strings(nichePlatforms)
		identityKey := "*"
		if len(nichePlatforms) > 0 {
			identityKey = strings.Join(nichePlatforms, "+")
		} else if platformFilter != "" {
			identityKey = platformFilter
		}
		nicheID := deterministicDiscoveryID("niche", identityKey, normalizedName)
		opportunityID := deterministicDiscoveryID("opportunity", identityKey, normalizedName)

		keywords := cleanDiscoveryKeywords(result.Keywords)
		demandEvidence := make([]string, 0, len(result.DemandSignals))
		for _, signal := range result.DemandSignals {
			demandEvidence = append(demandEvidence, signal.EvidenceID)
		}
		demandEvidence = uniqueTrimmedDiscoveryStrings(demandEvidence)

		scored, err := opportunity.ScoreOpportunity(opportunity.ScoreInput{
			OpportunityID:      opportunityID,
			Dimensions:         opportunity.Scores{},
			EvidenceConfidence: result.Confidence,
		})
		if err != nil {
			return DiscoveryRunResult{}, internalError(err)
		}
		var score *float64
		if scored.Status != "insufficient_data" && scored.TotalScore != nil {
			v := *scored.TotalScore
			score = &v
		}
		missingData := scored.MissingData
		if missingData == nil {
			missingData = []string{}
		}

		listingIDs := uniqueTrimmedDiscoveryStrings(result.ListingIDs)
		productIDs := make([]string, 0)
		for _, listingID := range listingIDs {
			if record, ok := listingByID[listingID]; ok && record.ProductID != nil {
				productIDs = append(productIDs, *record.ProductID)
			}
		}
		productIDs = uniqueTrimmedDiscoveryStrings(productIDs)
		if productIDs == nil {
			productIDs = []string{}
		}
		if listingIDs == nil {
			listingIDs = []string{}
		}

		resolvedMarkets := make([]market.Definition, 0)
		if explicitMarket != nil {
			resolvedMarkets = addResolvedMarket(resolvedMarkets, *explicitMarket)
		}
		for _, listingID := range listingIDs {
			record, ok := listingByID[listingID]
			if !ok || record.MarketID == nil {
				continue
			}
			def, ok := market.Resolve(*record.MarketID)
			if !ok {
				continue
			}
			resolvedMarkets = addResolvedMarket(resolvedMarkets, def)
		}
		resultMarkets := make([]string, 0, len(resolvedMarkets))
		for _, def := range resolvedMarkets {
			if def.ID != "" {
				resultMarkets = append(resultMarkets, def.ID)
			}
		}
		resultMarkets = uniqueTrimmedDiscoveryStrings(resultMarkets)

		prepared = append(prepared, preparedDiscoveryNiche{
			result:         result,
			nicheID:        nicheID,
			opportunityID:  opportunityID,
			keywords:       keywords,
			demandEvidence: demandEvidence,
			listingIDs:     listingIDs,
			productIDs:     productIDs,
			resultMarkets:  resultMarkets,
			score:          score,
			scoreStatus:    scored.Status,
			missingData:    missingData,
		})
	}

	if len(prepared) > 0 {
		for _, entry := range prepared {
			description := entry.result.OpportunityHypothesis
			var descriptionPtr *string
			if description != "" {
				descriptionPtr = &description
			}
			if err := s.store.PersistNiche(ctx, repositories.DiscoveryNicheDraft{
				ID:          entry.nicheID,
				Name:        entry.result.NicheName,
				Description: descriptionPtr,
				MarketIDs:   entry.resultMarkets,
				Keywords:    entry.keywords,
				ListingIDs:  entry.listingIDs,
			}, now); err != nil {
				return DiscoveryRunResult{}, internalError(err)
			}
			confidence := entry.result.Confidence
			evidenceLinks := make([]repositories.DiscoveryEvidenceLink, 0, len(entry.demandEvidence))
			for _, evidenceID := range entry.demandEvidence {
				evidenceLinks = append(evidenceLinks, repositories.DiscoveryEvidenceLink{
					EvidenceID: evidenceID,
					Dimension:  opportunity.DimensionDemand,
				})
			}
			nicheID := entry.nicheID
			if err := s.store.UpsertOpportunity(ctx, repositories.DiscoveryOpportunityDraft{
				ID:            entry.opportunityID,
				NicheID:       &nicheID,
				Name:          entry.result.NicheName,
				Description:   descriptionPtr,
				TargetMarkets: entry.resultMarkets,
				Platforms:     platforms,
				Status:        "candidate",
				Score:         entry.score,
				Confidence:    &confidence,
				Evidence:      evidenceLinks,
			}, now); err != nil {
				return DiscoveryRunResult{}, internalError(err)
			}
		}
	}

	ungrouped := 0
	for _, record := range listings {
		if record.ProductID == nil {
			ungrouped++
		}
	}
	if ungrouped > 0 {
		warnings = append(warnings, discoveryWarningUngrouped)
	}

	productLinksAdded := 0
	for _, entry := range prepared {
		for _, productID := range entry.productIDs {
			linked, err := s.store.LinkDerivedOpportunity(ctx, productID, entry.opportunityID, now)
			if err != nil {
				return DiscoveryRunResult{}, internalError(err)
			}
			if linked {
				productLinksAdded++
			}
		}
	}

	niches := make([]DiscoveryNiche, 0, len(prepared))
	for _, entry := range prepared {
		var descriptionPtr *string
		if entry.result.OpportunityHypothesis != "" {
			hypothesis := entry.result.OpportunityHypothesis
			descriptionPtr = &hypothesis
		}
		keywords := entry.keywords
		if keywords == nil {
			keywords = []string{}
		}
		evidenceIDs := entry.demandEvidence
		if evidenceIDs == nil {
			evidenceIDs = []string{}
		}
		missingData := entry.missingData
		if missingData == nil {
			missingData = []string{}
		}
		niches = append(niches, DiscoveryNiche{
			ID:                    entry.nicheID,
			Name:                  entry.result.NicheName,
			Description:           descriptionPtr,
			Keywords:              keywords,
			ListingIDs:            entry.listingIDs,
			ProductIDs:            entry.productIDs,
			TrendDirection:        entry.result.TrendDirection,
			OpportunityHypothesis: entry.result.OpportunityHypothesis,
			Confidence:            entry.result.Confidence,
			EvidenceIDs:           evidenceIDs,
			OpportunityID:         entry.opportunityID,
			OpportunityScore:      entry.score,
			ScoreStatus:           entry.scoreStatus,
			MissingData:           missingData,
		})
	}

	result := DiscoveryRunResult{
		RunID:        runID,
		DiscoveredAt: now,
		Scope:        scope,
		Niches:       niches,
		Warnings:     warnings,
		Stats: DiscoveryRunStats{
			ListingsScanned:      len(listings),
			ListingsWithEvidence: listingsWithEvidence,
			Clusters:             len(prepared),
			ProductLinksAdded:    productLinksAdded,
		},
	}
	if err := s.saveRun(ctx, result, now); err != nil {
		return DiscoveryRunResult{}, err
	}
	return result, nil
}

func (s *DiscoveryService) saveRun(ctx context.Context, result DiscoveryRunResult, now string) error {
	scopeJSON, err := json.Marshal(result.Scope)
	if err != nil {
		return internalError(err)
	}
	statsJSON, err := json.Marshal(result.Stats)
	if err != nil {
		return internalError(err)
	}
	warningsJSON, err := json.Marshal(result.Warnings)
	if err != nil {
		return internalError(err)
	}
	nicheIDs := make([]string, 0, len(result.Niches))
	for _, niche := range result.Niches {
		nicheIDs = append(nicheIDs, niche.ID)
	}
	nicheIDsJSON, err := json.Marshal(nicheIDs)
	if err != nil {
		return internalError(err)
	}
	err = s.store.SaveRun(ctx, repositories.DiscoveryRunRecord{
		RunID:        result.RunID,
		DiscoveredAt: result.DiscoveredAt,
		ScopeJSON:    string(scopeJSON),
		StatsJSON:    string(statsJSON),
		WarningsJSON: string(warningsJSON),
		NicheIDsJSON: string(nicheIDsJSON),
	}, now)
	if err != nil {
		return internalError(err)
	}
	return nil
}

// GetLastRun returns the latest discovery run summary, or nil when no run exists.
func (s *DiscoveryService) GetLastRun() (*DiscoveryRunSummary, error) {
	if err := s.requireStore(); err != nil {
		return nil, err
	}
	row, err := s.store.FindLatestRun(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	if row == nil {
		return nil, nil
	}
	scope := DiscoveryRunScope{LocalCorpusOnly: true}
	if strings.TrimSpace(row.ScopeJSON) != "" {
		if err := json.Unmarshal([]byte(row.ScopeJSON), &scope); err != nil {
			scope = DiscoveryRunScope{LocalCorpusOnly: true}
		}
	}
	stats := DiscoveryRunStats{}
	if strings.TrimSpace(row.StatsJSON) != "" {
		if err := json.Unmarshal([]byte(row.StatsJSON), &stats); err != nil {
			stats = DiscoveryRunStats{}
		}
	}
	warnings := []string{}
	if strings.TrimSpace(row.WarningsJSON) != "" {
		if err := json.Unmarshal([]byte(row.WarningsJSON), &warnings); err != nil || warnings == nil {
			warnings = []string{}
		}
	}
	nicheIDs := []string{}
	if strings.TrimSpace(row.NicheIDsJSON) != "" {
		if err := json.Unmarshal([]byte(row.NicheIDsJSON), &nicheIDs); err != nil || nicheIDs == nil {
			nicheIDs = []string{}
		}
	}
	return &DiscoveryRunSummary{
		RunID:        row.RunID,
		DiscoveredAt: row.DiscoveredAt,
		Scope:        scope,
		Warnings:     warnings,
		Stats:        stats,
		NicheIDs:     nicheIDs,
	}, nil
}

// GetNiches lists persisted niches with membership counts.
func (s *DiscoveryService) GetNiches() ([]DiscoveryNicheSummary, error) {
	if err := s.requireStore(); err != nil {
		return nil, err
	}
	rows, err := s.store.ListNiches(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]DiscoveryNicheSummary, 0, len(rows))
	for _, row := range rows {
		keywords := row.Keywords
		if keywords == nil {
			keywords = []string{}
		}
		out = append(out, DiscoveryNicheSummary{
			ID:               row.ID,
			Name:             row.Name,
			Description:      row.Description,
			MarketID:         row.MarketID,
			Keywords:         keywords,
			ProductCount:     row.ProductCount,
			KeywordCount:     row.KeywordCount,
			ListingCount:     row.ListingCount,
			OpportunityCount: row.OpportunityCount,
			Confidence:       row.Confidence,
			CreatedAt:        row.CreatedAt,
		})
	}
	return out, nil
}
