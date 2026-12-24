package repositories

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// DiscoveryRunRecord mirrors a persisted discovery_runs row.
type DiscoveryRunRecord struct {
	RunID        string
	DiscoveredAt string
	ScopeJSON    string
	StatsJSON    string
	WarningsJSON string
	NicheIDsJSON string
}

// DiscoveryNicheSummaryRow aggregates a niche with its memberships and
// opportunity counts for the niche list UI.
type DiscoveryNicheSummaryRow struct {
	ID               string
	Name             string
	Description      *string
	MarketID         *string
	Keywords         []string
	KeywordCount     int
	ProductCount     int
	ListingCount     int
	OpportunityCount int
	Confidence       *float64
	CreatedAt        string
}

// ListingObservationSummary is the subset of a listing observation needed by
// discovery.
type ListingObservationSummary struct {
	ReviewCount *int
	EvidenceID  *string
	EvidenceIDs []string
}

// DiscoveryReviewRecord is a review projection for discovery.
type DiscoveryReviewRecord struct {
	ID          string
	ListingID   string
	Rating      float64
	Content     string
	EvidenceID  *string
	EvidenceIDs []string
}

// DiscoveryKeywordObservation is a persisted keyword observation point.
type DiscoveryKeywordObservation struct {
	Keyword     string
	ObservedAt  string
	Value       float64
	EvidenceID  *string
	EvidenceIDs []string
}

// DiscoveryTrendObservationRecord is a persisted trend observation point.
type DiscoveryTrendObservationRecord struct {
	Keyword     string
	ObservedAt  string
	Value       float64
	EvidenceID  *string
	EvidenceIDs []string
}

// DiscoveryTrendData is the market-scoped trend input for discovery runs.
type DiscoveryTrendData struct {
	KeywordObservations []DiscoveryKeywordObservation
	TrendObservations   []DiscoveryTrendObservationRecord
	Warnings            []string
}

// DiscoveryNicheDraft carries a discovered niche for persistence.
type DiscoveryNicheDraft struct {
	ID          string
	Name        string
	Description *string
	MarketIDs   []string
	Keywords    []string
	ListingIDs  []string
}

// DiscoveryEvidenceLink links one piece of evidence to an opportunity dimension.
type DiscoveryEvidenceLink struct {
	EvidenceID string
	Dimension  string
	Weight     *float64
}

// DiscoveryOpportunityDraft carries an opportunity candidate for persistence.
type DiscoveryOpportunityDraft struct {
	ID            string
	NicheID       *string
	Name          string
	Description   *string
	TargetMarkets []string
	Platforms     []string
	Status        string
	Score         *float64
	Confidence    *float64
	Evidence      []DiscoveryEvidenceLink
}

// Discovery provides persistence and read access for discovery runs, niches
// and opportunity candidates.
type Discovery struct {
	db       *sql.DB
	products *Products
}

// NewDiscovery creates a Discovery repository backed by db.
func NewDiscovery(db *sql.DB) *Discovery {
	return &Discovery{db: db, products: NewProducts(db)}
}

func (r *Discovery) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("discovery repository: database is nil")
	}
	return nil
}

func discoveryRandomID(prefix string) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, len(prefix))
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

// SaveRun persists one discovery run summary. Duplicate ids are ignored.
func (r *Discovery) SaveRun(ctx context.Context, run DiscoveryRunRecord, now string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO discovery_runs
		  (id, discovered_at, scope_json, stats_json, warnings_json, niche_ids_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		run.RunID, run.DiscoveredAt, run.ScopeJSON, run.StatsJSON,
		run.WarningsJSON, run.NicheIDsJSON, now)
	if err != nil {
		return fmt.Errorf("save discovery run: %w", err)
	}
	return nil
}

// FindLatestRun returns the newest discovery run summary, or nil.
func (r *Discovery) FindLatestRun(ctx context.Context) (*DiscoveryRunRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	var row DiscoveryRunRecord
	err := r.db.QueryRowContext(ctx, `
		SELECT id, discovered_at, scope_json, stats_json, warnings_json, niche_ids_json
		  FROM discovery_runs
		 ORDER BY discovered_at DESC, id DESC
		 LIMIT 1`).Scan(
		&row.RunID, &row.DiscoveredAt, &row.ScopeJSON, &row.StatsJSON,
		&row.WarningsJSON, &row.NicheIDsJSON,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("find latest discovery run: %w", err)
	}
	return &row, nil
}

// ListNiches returns persisted niches ordered by created_at then id ascending.
func (r *Discovery) ListNiches(ctx context.Context) ([]DiscoveryNicheSummaryRow, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, name, description, market_id, created_at
		  FROM niches
		 ORDER BY created_at ASC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list niches: %w", err)
	}
	defer rows.Close()

	result := make([]DiscoveryNicheSummaryRow, 0)
	for rows.Next() {
		var (
			item                     DiscoveryNicheSummaryRow
			description, marketIDArg sql.NullString
		)
		if err := rows.Scan(&item.ID, &item.Name, &description, &marketIDArg, &item.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan niche: %w", err)
		}
		item.Description = nullStringPtr(description)
		item.MarketID = nullStringPtr(marketIDArg)
		item.Keywords = make([]string, 0)
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list niches: %w", err)
	}

	for i := range result {
		niche := &result[i]
		keywordRows, err := r.db.QueryContext(ctx, `
			SELECT nk.keyword_id, k.term
			  FROM niche_keywords AS nk
			  LEFT JOIN keywords AS k ON k.id = nk.keyword_id
			 WHERE nk.niche_id = ?
			 ORDER BY nk.keyword_id ASC`, niche.ID)
		if err != nil {
			return nil, fmt.Errorf("list niche keywords: %w", err)
		}
		keywordIDs := make([]string, 0)
		terms := make([]string, 0)
		for keywordRows.Next() {
			var (
				keywordID string
				term      sql.NullString
			)
			if err := keywordRows.Scan(&keywordID, &term); err != nil {
				keywordRows.Close()
				return nil, fmt.Errorf("scan niche keyword: %w", err)
			}
			keywordIDs = append(keywordIDs, keywordID)
			if term.Valid && term.String != "" {
				terms = append(terms, term.String)
			}
		}
		if err := keywordRows.Err(); err != nil {
			keywordRows.Close()
			return nil, fmt.Errorf("list niche keywords: %w", err)
		}
		keywordRows.Close()
		niche.Keywords = terms
		niche.KeywordCount = len(keywordIDs)

		listingRows, err := r.db.QueryContext(ctx,
			"SELECT listing_id FROM niche_listings WHERE niche_id = ? ORDER BY listing_id ASC", niche.ID)
		if err != nil {
			return nil, fmt.Errorf("list niche listings: %w", err)
		}
		listingIDs := make([]string, 0)
		for listingRows.Next() {
			var listingID string
			if err := listingRows.Scan(&listingID); err != nil {
				listingRows.Close()
				return nil, fmt.Errorf("scan niche listing: %w", err)
			}
			listingIDs = append(listingIDs, listingID)
		}
		if err := listingRows.Err(); err != nil {
			listingRows.Close()
			return nil, fmt.Errorf("list niche listings: %w", err)
		}
		listingRows.Close()
		niche.ListingCount = len(listingIDs)

		productRows, err := r.db.QueryContext(ctx, `
			SELECT l.product_id
			  FROM niche_listings AS nl
			  JOIN product_listings AS l ON l.id = nl.listing_id
			 WHERE nl.niche_id = ? AND l.product_id IS NOT NULL
			 ORDER BY nl.listing_id ASC`, niche.ID)
		if err != nil {
			return nil, fmt.Errorf("list niche products: %w", err)
		}
		seenProducts := map[string]struct{}{}
		for productRows.Next() {
			var productID sql.NullString
			if err := productRows.Scan(&productID); err != nil {
				productRows.Close()
				return nil, fmt.Errorf("scan niche product: %w", err)
			}
			if !productID.Valid || productID.String == "" {
				continue
			}
			if _, ok := seenProducts[productID.String]; ok {
				continue
			}
			seenProducts[productID.String] = struct{}{}
		}
		if err := productRows.Err(); err != nil {
			productRows.Close()
			return nil, fmt.Errorf("list niche products: %w", err)
		}
		productRows.Close()
		niche.ProductCount = len(seenProducts)

		var (
			opportunityCount int
			confidence       sql.NullFloat64
		)
		if err := r.db.QueryRowContext(ctx,
			"SELECT COUNT(*), MAX(confidence) FROM opportunities WHERE niche_id = ?", niche.ID,
		).Scan(&opportunityCount, &confidence); err != nil {
			return nil, fmt.Errorf("aggregate niche opportunities: %w", err)
		}
		niche.OpportunityCount = opportunityCount
		niche.Confidence = nullFloat64Ptr(confidence)
	}
	return result, nil
}

// LatestListingObservation returns the newest observation for a listing, or nil.
func (r *Discovery) LatestListingObservation(ctx context.Context, listingID string) (*ListingObservationSummary, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	var (
		reviewCount sql.NullInt64
		evidenceIDs sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT o.review_count,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM product_listing_observation_evidence e
		         WHERE e.observation_id = o.id) AS evidence_ids
		  FROM product_listing_observations o
		 WHERE o.listing_id = ?
		 ORDER BY o.observed_at DESC, o.id ASC
		 LIMIT 1`, listingID).Scan(&reviewCount, &evidenceIDs)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("latest listing observation: %w", err)
	}
	ids := parseEvidenceLinkIDs(evidenceIDs.String)
	return &ListingObservationSummary{
		ReviewCount: nullIntPtr(reviewCount),
		EvidenceID:  primaryEvidenceLinkID(ids),
		EvidenceIDs: ids,
	}, nil
}

// ListDiscoveryReviews returns newest reviews first, bounded by limit.
func (r *Discovery) ListDiscoveryReviews(ctx context.Context, limit int) ([]DiscoveryReviewRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 1000
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT r.id, r.listing_id, r.rating, r.content,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM review_evidence e
		         WHERE e.review_id = r.id) AS evidence_ids
		  FROM reviews r
		 ORDER BY r.created_at DESC, r.id ASC
		 LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list discovery reviews: %w", err)
	}
	defer rows.Close()
	out := make([]DiscoveryReviewRecord, 0)
	for rows.Next() {
		var (
			record      DiscoveryReviewRecord
			evidenceIDs sql.NullString
		)
		if err := rows.Scan(&record.ID, &record.ListingID, &record.Rating, &record.Content, &evidenceIDs); err != nil {
			return nil, fmt.Errorf("scan discovery review: %w", err)
		}
		record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list discovery reviews: %w", err)
	}
	return out, nil
}

// DiscoveryTrendInput loads market-scoped keyword and trend observations for
// discovery runs.
func (r *Discovery) DiscoveryTrendInput(ctx context.Context, marketID string) (DiscoveryTrendData, error) {
	if err := r.requireDB(); err != nil {
		return DiscoveryTrendData{}, err
	}
	data := DiscoveryTrendData{
		KeywordObservations: make([]DiscoveryKeywordObservation, 0),
		TrendObservations:   make([]DiscoveryTrendObservationRecord, 0),
		Warnings:            make([]string, 0),
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, term
		  FROM keywords
		 WHERE market_id = ?
		 ORDER BY normalized_term ASC, id ASC`, marketID)
	if err != nil {
		return DiscoveryTrendData{}, fmt.Errorf("list market keywords: %w", err)
	}
	type keywordRow struct{ id, term string }
	keywords := make([]keywordRow, 0)
	for rows.Next() {
		var kw keywordRow
		if err := rows.Scan(&kw.id, &kw.term); err != nil {
			rows.Close()
			return DiscoveryTrendData{}, fmt.Errorf("scan market keyword: %w", err)
		}
		keywords = append(keywords, kw)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return DiscoveryTrendData{}, fmt.Errorf("list market keywords: %w", err)
	}
	rows.Close()
	if len(keywords) == 0 {
		data.Warnings = append(data.Warnings, "no keywords tagged with this market")
		return data, nil
	}

	for _, kw := range keywords {
		obsRows, err := r.db.QueryContext(ctx, `
			SELECT ko.observed_at, ko.search_volume, ko.trend_index,
			       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
			          FROM keyword_observation_evidence e
			         WHERE e.keyword_observation_id = ko.id) AS evidence_ids
			  FROM keyword_observations ko
			 WHERE ko.keyword_id = ?
			 ORDER BY ko.observed_at DESC, ko.id ASC`, kw.id)
		if err != nil {
			return DiscoveryTrendData{}, fmt.Errorf("list keyword observations: %w", err)
		}
		for obsRows.Next() {
			var (
				observedAt   string
				searchVolume sql.NullInt64
				trendIndex   sql.NullFloat64
				evidenceIDs  sql.NullString
			)
			if err := obsRows.Scan(&observedAt, &searchVolume, &trendIndex, &evidenceIDs); err != nil {
				obsRows.Close()
				return DiscoveryTrendData{}, fmt.Errorf("scan keyword observation: %w", err)
			}
			var value *float64
			if searchVolume.Valid {
				v := float64(searchVolume.Int64)
				value = &v
			} else if trendIndex.Valid {
				v := trendIndex.Float64
				value = &v
			}
			ids := parseEvidenceLinkIDs(evidenceIDs.String)
			if value == nil || len(ids) == 0 {
				continue
			}
			data.KeywordObservations = append(data.KeywordObservations, DiscoveryKeywordObservation{
				Keyword:     kw.term,
				ObservedAt:  observedAt,
				Value:       *value,
				EvidenceID:  primaryEvidenceLinkID(ids),
				EvidenceIDs: ids,
			})
		}
		if err := obsRows.Err(); err != nil {
			obsRows.Close()
			return DiscoveryTrendData{}, fmt.Errorf("list keyword observations: %w", err)
		}
		obsRows.Close()

		trendRows, err := r.db.QueryContext(ctx, `
			SELECT t.period_start, t.value,
			       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
			          FROM trend_observation_evidence e
			         WHERE e.trend_observation_id = t.id) AS evidence_ids
			  FROM trend_observations t
			 WHERE t.keyword_id = ?
			 ORDER BY t.period_start DESC, t.id ASC`, kw.id)
		if err != nil {
			return DiscoveryTrendData{}, fmt.Errorf("list trend observations: %w", err)
		}
		for trendRows.Next() {
			var (
				periodStart string
				value       float64
				evidenceIDs sql.NullString
			)
			if err := trendRows.Scan(&periodStart, &value, &evidenceIDs); err != nil {
				trendRows.Close()
				return DiscoveryTrendData{}, fmt.Errorf("scan trend observation: %w", err)
			}
			ids := parseEvidenceLinkIDs(evidenceIDs.String)
			if len(ids) == 0 {
				continue
			}
			data.TrendObservations = append(data.TrendObservations, DiscoveryTrendObservationRecord{
				Keyword:     kw.term,
				ObservedAt:  periodStart,
				Value:       value,
				EvidenceID:  primaryEvidenceLinkID(ids),
				EvidenceIDs: ids,
			})
		}
		if err := trendRows.Err(); err != nil {
			trendRows.Close()
			return DiscoveryTrendData{}, fmt.Errorf("list trend observations: %w", err)
		}
		trendRows.Close()
	}
	return data, nil
}

// PersistNiche upserts a niche and replaces its keyword and listing memberships.
func (r *Discovery) PersistNiche(ctx context.Context, draft DiscoveryNicheDraft, now string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	if r.products == nil {
		r.products = NewProducts(r.db)
	}
	marketScopes := draft.MarketIDs
	if len(marketScopes) == 0 {
		marketScopes = []string{""}
	}
	keywordIDs := make([]string, 0)
	for _, marketID := range marketScopes {
		for _, term := range draft.Keywords {
			keywordID, err := r.products.EnsureKeyword(ctx, term, marketID, now)
			if err != nil {
				return err
			}
			keywordIDs = append(keywordIDs, keywordID)
		}
	}

	var marketIDArg any
	if len(draft.MarketIDs) > 0 && strings.TrimSpace(draft.MarketIDs[0]) != "" {
		marketIDArg = draft.MarketIDs[0]
	}
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO niches (id, name, market_id, description, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
		  name = excluded.name,
		  market_id = excluded.market_id,
		  description = excluded.description`,
		draft.ID, draft.Name, marketIDArg, nullStringValue(draft.Description), now); err != nil {
		return fmt.Errorf("upsert niche %q: %w", draft.ID, err)
	}

	if err := r.replaceNicheKeywords(ctx, draft.ID, keywordIDs); err != nil {
		return err
	}
	if err := r.replaceNicheListings(ctx, draft.ID, draft.ListingIDs, now); err != nil {
		return err
	}
	return nil
}

func uniqueNonEmptyStrings(values []string) []string {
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

func (r *Discovery) replaceNicheKeywords(ctx context.Context, nicheID string, keywordIDs []string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("replace niche keywords: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "DELETE FROM niche_keywords WHERE niche_id = ?", nicheID); err != nil {
		return fmt.Errorf("clear niche keywords: %w", err)
	}
	for _, keywordID := range uniqueNonEmptyStrings(keywordIDs) {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO niche_keywords (niche_id, keyword_id, weight) VALUES (?, ?, 1)",
			nicheID, keywordID); err != nil {
			return fmt.Errorf("insert niche keyword: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit niche keywords: %w", err)
	}
	return nil
}

func (r *Discovery) replaceNicheListings(ctx context.Context, nicheID string, listingIDs []string, now string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("replace niche listings: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "DELETE FROM niche_listings WHERE niche_id = ?", nicheID); err != nil {
		return fmt.Errorf("clear niche listings: %w", err)
	}
	for _, listingID := range uniqueNonEmptyStrings(listingIDs) {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO niche_listings (niche_id, listing_id, created_at) VALUES (?, ?, ?)",
			nicheID, listingID, now); err != nil {
			return fmt.Errorf("insert niche listing: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit niche listings: %w", err)
	}
	return nil
}

func encodeStringArray(values []string) string {
	if values == nil {
		values = []string{}
	}
	data, err := json.Marshal(values)
	if err != nil {
		return "[]"
	}
	return string(data)
}

// UpsertOpportunity upserts an opportunity candidate and appends its evidence
// links. Confidence never becomes a score on its own.
func (r *Discovery) UpsertOpportunity(ctx context.Context, draft DiscoveryOpportunityDraft, now string) error {
	if err := r.requireDB(); err != nil {
		return err
	}
	status := draft.Status
	if status == "" {
		status = "candidate"
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO opportunities
		  (id, niche_id, name, description, target_markets_json, platforms_json,
		   status, score, confidence, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
		  niche_id = excluded.niche_id,
		  name = excluded.name,
		  description = excluded.description,
		  target_markets_json = excluded.target_markets_json,
		  platforms_json = excluded.platforms_json,
		  status = excluded.status,
		  score = excluded.score,
		  confidence = excluded.confidence`,
		draft.ID, nullStringValue(draft.NicheID), draft.Name, nullStringValue(draft.Description),
		encodeStringArray(draft.TargetMarkets), encodeStringArray(draft.Platforms),
		status, nullableFloat(draft.Score), nullableFloat(draft.Confidence), now)
	if err != nil {
		return fmt.Errorf("upsert opportunity %q: %w", draft.ID, err)
	}
	for _, link := range draft.Evidence {
		weight := 1.0
		if link.Weight != nil {
			weight = *link.Weight
		}
		if _, err := r.db.ExecContext(ctx, `
			INSERT INTO opportunity_evidence (opportunity_id, evidence_id, dimension, weight)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(opportunity_id, evidence_id, dimension) DO NOTHING`,
			draft.ID, link.EvidenceID, link.Dimension, weight); err != nil {
			return fmt.Errorf("insert opportunity evidence: %w", err)
		}
	}
	return nil
}

func nullableFloat(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

// LinkDerivedOpportunity links a product to a derived opportunity, returning
// true only when a new link was inserted.
func (r *Discovery) LinkDerivedOpportunity(ctx context.Context, productID, opportunityID, now string) (bool, error) {
	if err := r.requireDB(); err != nil {
		return false, err
	}
	var (
		status   string
		decision string
	)
	err := r.db.QueryRowContext(ctx,
		"SELECT status, decision FROM products WHERE id = ?", productID).Scan(&status, &decision)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("find product %q: %w", productID, err)
	}
	if status == "archived" || decision == "reject" {
		return false, nil
	}
	var exists int
	err = r.db.QueryRowContext(ctx,
		"SELECT 1 FROM opportunities WHERE id = ?", opportunityID).Scan(&exists)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, fmt.Errorf("opportunity not found: %s", opportunityID)
		}
		return false, fmt.Errorf("find opportunity %q: %w", opportunityID, err)
	}
	result, err := r.db.ExecContext(ctx, `
		INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
		VALUES (?, ?, 'derived', ?)
		ON CONFLICT(product_id, opportunity_id) DO NOTHING`,
		productID, opportunityID, now)
	if err != nil {
		return false, fmt.Errorf("link derived opportunity: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("link derived opportunity: %w", err)
	}
	return affected > 0, nil
}
