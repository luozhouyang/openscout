package repositories

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// TrendKeyword mirrors a row in the keywords table.
type TrendKeyword struct {
	ID             string
	Term           string
	NormalizedTerm string
	MarketID       *string
	CreatedAt      string
}

// TrendKeywordObservation mirrors a row in keyword_observations.
type TrendKeywordObservation struct {
	ID           string
	KeywordID    string
	ObservedAt   string
	SearchVolume *int
	TrendIndex   *float64
	SourceID     string
	EvidenceID   *string
	EvidenceIDs  []string
	CreatedAt    string
}

// TrendPointObservation mirrors a row in trend_observations.
type TrendPointObservation struct {
	ID          string
	KeywordID   string
	PeriodStart string
	PeriodEnd   string
	Value       float64
	SourceID    string
	EvidenceID  *string
	EvidenceIDs []string
	CreatedAt   string
}

// TrendListingRecord is the listing subset needed by the trends read models.
type TrendListingRecord struct {
	ID         string
	ProductID  *string
	PlatformID string
	ExternalID string
	Title      *string
}

// TrendListingObservationRecord mirrors a row in product_listing_observations.
type TrendListingObservationRecord struct {
	ID              string
	ListingID       string
	ObservedAt      string
	Price           *float64
	Currency        *string
	ReviewCount     *int
	Rating          *float64
	SalesEstimate   *float64
	RevenueEstimate *float64
	Rank            *int
	StockStatus     *string
	SourceID        string
	EvidenceID      *string
	EvidenceIDs     []string
	CreatedAt       string
}

// TrendEvidenceWrite describes the evidence row persisted alongside an imported
// keyword/trend observation.
type TrendEvidenceWrite struct {
	ID              string
	SourceType      string
	SourceID        *string
	SourceURL       *string
	ObservedAt      *string
	CollectedAt     string
	FieldPath       *string
	RawValue        *string
	NormalizedValue *string
	Methodology     *string
	Confidence      *float64
	MetadataJSON    string
}

// TrendKeywordObservationWrite is one idempotent keyword observation upsert.
type TrendKeywordObservationWrite struct {
	ID           string
	KeywordID    string
	ObservedAt   string
	SearchVolume *int
	TrendIndex   *float64
	SourceID     string
	EvidenceID   string
	CreatedAt    string
	Evidence     TrendEvidenceWrite
}

// TrendPointObservationWrite is one idempotent trend observation upsert.
type TrendPointObservationWrite struct {
	ID          string
	KeywordID   string
	PeriodStart string
	PeriodEnd   string
	Value       float64
	SourceID    string
	EvidenceID  string
	CreatedAt   string
	Evidence    TrendEvidenceWrite
}

// TrendWriteCounts reports insert/update/unchanged outcomes for a batch upsert.
type TrendWriteCounts struct {
	Inserted  int
	Updated   int
	Unchanged int
}

// TrendSourceSummaryRecord aggregates persisted observations by source.
type TrendSourceSummaryRecord struct {
	SourceID     string
	SourceType   string
	Units        []string
	KeywordCount int
	PointCount   int
	EarliestAt   *string
	LatestAt     *string
}

// Trends provides SQL access to keyword/trend observations and listing
// observation series.
type Trends struct {
	db *sql.DB
}

// TrendRepository is an alias kept for callers that prefer the explicit name.
type TrendRepository = Trends

// NewTrends creates a trends repository backed by db.
func NewTrends(db *sql.DB) *Trends {
	return &Trends{db: db}
}

// NewTrendsRepository creates a trends repository backed by db.
func NewTrendsRepository(db *sql.DB) *Trends {
	return NewTrends(db)
}

func trendsNormalizeTerm(term string) string {
	return strings.ToLower(strings.Join(strings.Fields(term), " "))
}

func trendsNormalizeMarketID(marketID string) string {
	return strings.TrimSpace(marketID)
}

const trendKeywordColumns = `id, term, normalized_term, market_id, created_at`

func scanTrendKeyword(scanner rowScanner) (TrendKeyword, error) {
	var (
		keyword  TrendKeyword
		marketID sql.NullString
	)
	if err := scanner.Scan(
		&keyword.ID, &keyword.Term, &keyword.NormalizedTerm, &marketID, &keyword.CreatedAt,
	); err != nil {
		return TrendKeyword{}, err
	}
	keyword.MarketID = nullStringPtr(marketID)
	return keyword, nil
}

// FindKeywordByID returns one keyword or wraps sql.ErrNoRows.
func (r *Trends) FindKeywordByID(ctx context.Context, id string) (*TrendKeyword, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	keyword, err := scanTrendKeyword(r.db.QueryRowContext(ctx,
		`SELECT `+trendKeywordColumns+` FROM keywords WHERE id = ?`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get keyword %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get keyword %q: %w", id, err)
	}
	return &keyword, nil
}

// FindKeywordByTerm looks up a keyword by normalized term and market scope
// without creating it. A blank market matches rows whose market_id IS NULL.
func (r *Trends) FindKeywordByTerm(ctx context.Context, term, marketID string) (*TrendKeyword, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	normalized := trendsNormalizeTerm(term)
	if normalized == "" {
		return nil, nil
	}
	market := trendsNormalizeMarketID(marketID)
	query := `SELECT ` + trendKeywordColumns + ` FROM keywords
		WHERE normalized_term = ? AND `
	var arg any
	if market == "" {
		query += `market_id IS NULL`
	} else {
		query += `market_id = ?`
		arg = market
	}
	query += ` ORDER BY id ASC LIMIT 1`
	args := []any{normalized}
	if arg != nil {
		args = append(args, arg)
	}
	keyword, err := scanTrendKeyword(r.db.QueryRowContext(ctx, query, args...))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("find keyword by term: %w", err)
	}
	return &keyword, nil
}

// EnsureKeyword returns the existing keyword for (normalized term, market) or
// inserts it with a deterministic id. The returned bool reports creation.
func (r *Trends) EnsureKeyword(ctx context.Context, term, marketID, now string) (TrendKeyword, bool, error) {
	if r == nil || r.db == nil {
		return TrendKeyword{}, false, fmt.Errorf("trends repository: database is nil")
	}
	displayTerm := strings.TrimSpace(term)
	normalized := trendsNormalizeTerm(term)
	if normalized == "" {
		return TrendKeyword{}, false, fmt.Errorf("keyword term must not be empty")
	}
	market := trendsNormalizeMarketID(marketID)
	existing, err := r.FindKeywordByTerm(ctx, term, market)
	if err != nil {
		return TrendKeyword{}, false, err
	}
	if existing != nil {
		return *existing, false, nil
	}
	createdAt := now
	if strings.TrimSpace(createdAt) == "" {
		createdAt = trendsRepoNowISO()
	}
	hash := sha256.Sum256([]byte(normalized + "\x00" + market))
	id := "keyword-" + hex.EncodeToString(hash[:])[:32]
	var marketValue any
	if market != "" {
		marketValue = market
	}
	res, err := r.db.ExecContext(ctx, `
		INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT DO NOTHING`, id, displayTerm, normalized, marketValue, createdAt)
	if err != nil {
		return TrendKeyword{}, false, fmt.Errorf("ensure keyword %q: %w", term, err)
	}
	created := false
	if n, err := res.RowsAffected(); err == nil && n > 0 {
		created = true
	}
	keyword, err := r.FindKeywordByTerm(ctx, term, market)
	if err != nil {
		return TrendKeyword{}, false, err
	}
	if keyword == nil {
		return TrendKeyword{}, false, fmt.Errorf("keyword %q could not be ensured", normalized)
	}
	return *keyword, created, nil
}

// ListKeywords returns keywords ordered by normalized_term, id. A blank
// marketID lists every market.
func (r *Trends) ListKeywords(ctx context.Context, marketID string) ([]TrendKeyword, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	market := trendsNormalizeMarketID(marketID)
	query := `SELECT ` + trendKeywordColumns + ` FROM keywords`
	args := make([]any, 0, 1)
	if market != "" {
		query += ` WHERE market_id = ?`
		args = append(args, market)
	}
	query += ` ORDER BY normalized_term ASC, id ASC`
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list keywords: %w", err)
	}
	defer rows.Close()
	out := make([]TrendKeyword, 0)
	for rows.Next() {
		keyword, err := scanTrendKeyword(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword: %w", err)
		}
		out = append(out, keyword)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keywords: %w", err)
	}
	return out, nil
}

// ListKeywordsByIDs returns matching keywords ordered by id ascending.
func (r *Trends) ListKeywordsByIDs(ctx context.Context, ids []string) ([]TrendKeyword, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	unique := trendsUniqueNonEmpty(ids)
	if len(unique) == 0 {
		return []TrendKeyword{}, nil
	}
	placeholders, args := trendsPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+trendKeywordColumns+` FROM keywords WHERE id IN (`+placeholders+`) ORDER BY id ASC`,
		args...)
	if err != nil {
		return nil, fmt.Errorf("list keywords by ids: %w", err)
	}
	defer rows.Close()
	out := make([]TrendKeyword, 0)
	for rows.Next() {
		keyword, err := scanTrendKeyword(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword: %w", err)
		}
		out = append(out, keyword)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keywords by ids: %w", err)
	}
	return out, nil
}

// SearchKeywords filters keywords by case-insensitive term substring (or
// lists all when query is blank), returning a page and total count.
func (r *Trends) SearchKeywords(ctx context.Context, query, marketID string, limit, offset int) ([]TrendKeyword, int, error) {
	if r == nil || r.db == nil {
		return nil, 0, fmt.Errorf("trends repository: database is nil")
	}
	conditions := make([]string, 0, 2)
	args := make([]any, 0, 4)
	if market := trendsNormalizeMarketID(marketID); market != "" {
		conditions = append(conditions, "market_id = ?")
		args = append(args, market)
	}
	if q := strings.TrimSpace(query); q != "" {
		like := "%" + trendsEscapeLike(strings.ToLower(q)) + "%"
		conditions = append(conditions,
			`(lower(term) LIKE ? ESCAPE '\' OR lower(normalized_term) LIKE ? ESCAPE '\')`)
		args = append(args, like, like)
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM keywords`+where, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count keywords: %w", err)
	}
	listQuery := `SELECT ` + trendKeywordColumns + ` FROM keywords` + where +
		` ORDER BY normalized_term ASC, id ASC`
	listArgs := append([]any{}, args...)
	if limit > 0 {
		listQuery += ` LIMIT ? OFFSET ?`
		listArgs = append(listArgs, limit, max(offset, 0))
	}
	rows, err := r.db.QueryContext(ctx, listQuery, listArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("search keywords: %w", err)
	}
	defer rows.Close()
	out := make([]TrendKeyword, 0)
	for rows.Next() {
		keyword, err := scanTrendKeyword(rows)
		if err != nil {
			return nil, 0, fmt.Errorf("scan keyword: %w", err)
		}
		out = append(out, keyword)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("search keywords: %w", err)
	}
	return out, total, nil
}

const trendKeywordObservationColumns = `ko.id, ko.keyword_id, ko.observed_at, ko.search_volume,
	ko.trend_index, ko.source_id,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM keyword_observation_evidence e
	  WHERE e.keyword_observation_id = ko.id) AS evidence_ids,
	ko.created_at`

func scanTrendKeywordObservation(scanner rowScanner) (TrendKeywordObservation, error) {
	var (
		obs          TrendKeywordObservation
		searchVolume sql.NullInt64
		trendIndex   sql.NullFloat64
		evidenceIDs  sql.NullString
	)
	if err := scanner.Scan(
		&obs.ID, &obs.KeywordID, &obs.ObservedAt, &searchVolume, &trendIndex,
		&obs.SourceID, &evidenceIDs, &obs.CreatedAt,
	); err != nil {
		return TrendKeywordObservation{}, err
	}
	if searchVolume.Valid {
		v := int(searchVolume.Int64)
		obs.SearchVolume = &v
	}
	if trendIndex.Valid {
		v := trendIndex.Float64
		obs.TrendIndex = &v
	}
	obs.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	obs.EvidenceID = primaryEvidenceLinkID(obs.EvidenceIDs)
	return obs, nil
}

const trendObservationColumns = `t.id, t.keyword_id, t.period_start, t.period_end, t.value,
	t.source_id,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM trend_observation_evidence e
	  WHERE e.trend_observation_id = t.id) AS evidence_ids,
	t.created_at`

func scanTrendPointObservation(scanner rowScanner) (TrendPointObservation, error) {
	var (
		obs         TrendPointObservation
		evidenceIDs sql.NullString
	)
	if err := scanner.Scan(
		&obs.ID, &obs.KeywordID, &obs.PeriodStart, &obs.PeriodEnd, &obs.Value,
		&obs.SourceID, &evidenceIDs, &obs.CreatedAt,
	); err != nil {
		return TrendPointObservation{}, err
	}
	obs.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	obs.EvidenceID = primaryEvidenceLinkID(obs.EvidenceIDs)
	return obs, nil
}

// ListKeywordObservations returns keyword observations ordered observed_at DESC,
// id ASC. Empty keywordIDs means all keywords; non-positive limit is unbounded.
func (r *Trends) ListKeywordObservations(ctx context.Context, keywordIDs []string, limit int) ([]TrendKeywordObservation, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	query := `SELECT ` + trendKeywordObservationColumns + ` FROM keyword_observations ko`
	args := make([]any, 0, len(keywordIDs)+1)
	if ids := trendsUniqueNonEmpty(keywordIDs); len(ids) > 0 {
		placeholders, idArgs := trendsPlaceholders(ids)
		query += ` WHERE ko.keyword_id IN (` + placeholders + `)`
		args = append(args, idArgs...)
	}
	query += ` ORDER BY ko.observed_at DESC, ko.id ASC`
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list keyword observations: %w", err)
	}
	defer rows.Close()
	out := make([]TrendKeywordObservation, 0)
	for rows.Next() {
		obs, err := scanTrendKeywordObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword observation: %w", err)
		}
		out = append(out, obs)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword observations: %w", err)
	}
	return out, nil
}

// ListTrendObservations returns trend points ordered period_start DESC, id ASC.
// Empty keywordIDs means all keywords; non-positive limit is unbounded.
func (r *Trends) ListTrendObservations(ctx context.Context, keywordIDs []string, limit int) ([]TrendPointObservation, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	query := `SELECT ` + trendObservationColumns + ` FROM trend_observations t`
	args := make([]any, 0, len(keywordIDs)+1)
	if ids := trendsUniqueNonEmpty(keywordIDs); len(ids) > 0 {
		placeholders, idArgs := trendsPlaceholders(ids)
		query += ` WHERE t.keyword_id IN (` + placeholders + `)`
		args = append(args, idArgs...)
	}
	query += ` ORDER BY t.period_start DESC, t.id ASC`
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list trend observations: %w", err)
	}
	defer rows.Close()
	out := make([]TrendPointObservation, 0)
	for rows.Next() {
		obs, err := scanTrendPointObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan trend observation: %w", err)
		}
		out = append(out, obs)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list trend observations: %w", err)
	}
	return out, nil
}

func trendsInsertEvidence(ctx context.Context, tx *sql.Tx, write TrendEvidenceWrite, fallbackID string) error {
	id := write.ID
	if strings.TrimSpace(id) == "" {
		id = fallbackID
	}
	sourceType := write.SourceType
	if strings.TrimSpace(sourceType) == "" {
		sourceType = "third_party"
	}
	collectedAt := write.CollectedAt
	if strings.TrimSpace(collectedAt) == "" {
		collectedAt = trendsRepoNowISO()
	}
	metadata := write.MetadataJSON
	if strings.TrimSpace(metadata) == "" {
		metadata = "{}"
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO evidence (
			id, source_type, source_id, source_url, observed_at, collected_at,
			field_path, raw_value, normalized_value, methodology, confidence,
			metadata_json, evidence_key, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`,
		id, sourceType, trendsNullableAny(write.SourceID), trendsNullableAny(write.SourceURL),
		trendsNullableAny(write.ObservedAt), collectedAt, trendsNullableAny(write.FieldPath),
		trendsNullableAny(write.RawValue), trendsNullableAny(write.NormalizedValue),
		trendsNullableAny(write.Methodology), trendsNullableFloat(write.Confidence), metadata,
		id, collectedAt,
	)
	if err != nil {
		return fmt.Errorf("insert evidence %q: %w", id, err)
	}
	return nil
}

// UpsertKeywordObservations idempotently inserts/updates observations and
// their evidence rows in one transaction.
func (r *Trends) UpsertKeywordObservations(ctx context.Context, entries []TrendKeywordObservationWrite) (TrendWriteCounts, error) {
	counts := TrendWriteCounts{}
	if r == nil || r.db == nil {
		return counts, fmt.Errorf("trends repository: database is nil")
	}
	if len(entries) == 0 {
		return counts, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return counts, fmt.Errorf("begin keyword observation upsert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, entry := range entries {
		if err := trendsInsertEvidence(ctx, tx, entry.Evidence, entry.ID); err != nil {
			return counts, err
		}
		createdAt := entry.CreatedAt
		if strings.TrimSpace(createdAt) == "" {
			createdAt = trendsRepoNowISO()
		}
		existing, err := scanTrendKeywordObservation(tx.QueryRowContext(ctx,
			`SELECT `+trendKeywordObservationColumns+` FROM keyword_observations ko WHERE ko.id = ?`, entry.ID))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return counts, fmt.Errorf("read keyword observation %q: %w", entry.ID, err)
		}
		if errors.Is(err, sql.ErrNoRows) {
			_, insertErr := tx.ExecContext(ctx, `
				INSERT INTO keyword_observations (
					id, keyword_id, observed_at, search_volume, trend_index,
					source_id, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				entry.ID, entry.KeywordID, entry.ObservedAt, trendsNullableInt(entry.SearchVolume),
				trendsNullableFloat(entry.TrendIndex), entry.SourceID, createdAt)
			if insertErr != nil {
				return counts, fmt.Errorf("insert keyword observation %q: %w", entry.ID, insertErr)
			}
			if err := replaceTrendLinkEvidence(ctx, tx, "keyword_observation_evidence", "keyword_observation_id",
				entry.ID, entry.EvidenceID, trendEvidenceFieldPath(entry.Evidence, "keyword.value"), createdAt); err != nil {
				return counts, err
			}
			counts.Inserted++
			continue
		}
		same := trendsEqualIntPtr(existing.SearchVolume, entry.SearchVolume) &&
			trendsEqualFloatPtr(existing.TrendIndex, entry.TrendIndex) &&
			existing.SourceID == entry.SourceID &&
			trendsEqualStringPtr(existing.EvidenceID, &entry.EvidenceID)
		if same {
			counts.Unchanged++
			continue
		}
		_, updateErr := tx.ExecContext(ctx, `
			UPDATE keyword_observations
			   SET search_volume = ?, trend_index = ?, source_id = ?
			 WHERE id = ?`,
			trendsNullableInt(entry.SearchVolume), trendsNullableFloat(entry.TrendIndex),
			entry.SourceID, entry.ID)
		if updateErr != nil {
			return counts, fmt.Errorf("update keyword observation %q: %w", entry.ID, updateErr)
		}
		if err := replaceTrendLinkEvidence(ctx, tx, "keyword_observation_evidence", "keyword_observation_id",
			entry.ID, entry.EvidenceID, trendEvidenceFieldPath(entry.Evidence, "keyword.value"), createdAt); err != nil {
			return counts, err
		}
		counts.Updated++
	}
	if err := tx.Commit(); err != nil {
		return counts, fmt.Errorf("commit keyword observation upsert: %w", err)
	}
	return counts, nil
}

// UpsertTrendObservations idempotently inserts/updates trend observations and
// their evidence rows in one transaction.
func (r *Trends) UpsertTrendObservations(ctx context.Context, entries []TrendPointObservationWrite) (TrendWriteCounts, error) {
	counts := TrendWriteCounts{}
	if r == nil || r.db == nil {
		return counts, fmt.Errorf("trends repository: database is nil")
	}
	if len(entries) == 0 {
		return counts, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return counts, fmt.Errorf("begin trend observation upsert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, entry := range entries {
		if err := trendsInsertEvidence(ctx, tx, entry.Evidence, entry.ID); err != nil {
			return counts, err
		}
		createdAt := entry.CreatedAt
		if strings.TrimSpace(createdAt) == "" {
			createdAt = trendsRepoNowISO()
		}
		existing, err := scanTrendPointObservation(tx.QueryRowContext(ctx,
			`SELECT `+trendObservationColumns+` FROM trend_observations t WHERE t.id = ?`, entry.ID))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return counts, fmt.Errorf("read trend observation %q: %w", entry.ID, err)
		}
		if errors.Is(err, sql.ErrNoRows) {
			_, insertErr := tx.ExecContext(ctx, `
				INSERT INTO trend_observations (
					id, keyword_id, period_start, period_end, value, source_id,
					created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				entry.ID, entry.KeywordID, entry.PeriodStart, entry.PeriodEnd,
				entry.Value, entry.SourceID, createdAt)
			if insertErr != nil {
				return counts, fmt.Errorf("insert trend observation %q: %w", entry.ID, insertErr)
			}
			if err := replaceTrendLinkEvidence(ctx, tx, "trend_observation_evidence", "trend_observation_id",
				entry.ID, entry.EvidenceID, trendEvidenceFieldPath(entry.Evidence, "trend.value"), createdAt); err != nil {
				return counts, err
			}
			counts.Inserted++
			continue
		}
		same := existing.KeywordID == entry.KeywordID &&
			existing.PeriodStart == entry.PeriodStart &&
			existing.PeriodEnd == entry.PeriodEnd &&
			existing.Value == entry.Value &&
			existing.SourceID == entry.SourceID &&
			trendsEqualStringPtr(existing.EvidenceID, &entry.EvidenceID)
		if same {
			counts.Unchanged++
			continue
		}
		_, updateErr := tx.ExecContext(ctx, `
			UPDATE trend_observations
			   SET period_start = ?, period_end = ?, value = ?, source_id = ?
			 WHERE id = ?`,
			entry.PeriodStart, entry.PeriodEnd, entry.Value, entry.SourceID, entry.ID)
		if updateErr != nil {
			return counts, fmt.Errorf("update trend observation %q: %w", entry.ID, updateErr)
		}
		if err := replaceTrendLinkEvidence(ctx, tx, "trend_observation_evidence", "trend_observation_id",
			entry.ID, entry.EvidenceID, trendEvidenceFieldPath(entry.Evidence, "trend.value"), createdAt); err != nil {
			return counts, err
		}
		counts.Updated++
	}
	if err := tx.Commit(); err != nil {
		return counts, fmt.Errorf("commit trend observation upsert: %w", err)
	}
	return counts, nil
}

// FindEvidenceSourceTypes maps evidence id to its stored source_type.
func (r *Trends) FindEvidenceSourceTypes(ctx context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if r == nil || r.db == nil {
		return out, fmt.Errorf("trends repository: database is nil")
	}
	unique := trendsUniqueNonEmpty(ids)
	if len(unique) == 0 {
		return out, nil
	}
	placeholders, args := trendsPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		`SELECT id, source_type FROM evidence WHERE id IN (`+placeholders+`)`, args...)
	if err != nil {
		return nil, fmt.Errorf("find evidence source types: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, sourceType string
		if err := rows.Scan(&id, &sourceType); err != nil {
			return nil, fmt.Errorf("scan evidence source type: %w", err)
		}
		out[id] = sourceType
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("find evidence source types: %w", err)
	}
	return out, nil
}

// FindEvidenceMetadata maps evidence id to its parsed metadata JSON object.
// Invalid or missing metadata is represented as an empty object.
func (r *Trends) FindEvidenceMetadata(ctx context.Context, ids []string) (map[string]map[string]any, error) {
	out := map[string]map[string]any{}
	if r == nil || r.db == nil {
		return out, fmt.Errorf("trends repository: database is nil")
	}
	unique := trendsUniqueNonEmpty(ids)
	if len(unique) == 0 {
		return out, nil
	}
	placeholders, args := trendsPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		`SELECT id, metadata_json FROM evidence WHERE id IN (`+placeholders+`)`, args...)
	if err != nil {
		return nil, fmt.Errorf("find evidence metadata: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, fmt.Errorf("scan evidence metadata: %w", err)
		}
		metadata := map[string]any{}
		if strings.TrimSpace(raw) != "" {
			if err := json.Unmarshal([]byte(raw), &metadata); err != nil || metadata == nil {
				metadata = map[string]any{}
			}
		}
		out[id] = metadata
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("find evidence metadata: %w", err)
	}
	return out, nil
}

// SummarizeTrendSources aggregates keyword and trend observations by source.
// Rows are ordered by source_id ascending.
func (r *Trends) SummarizeTrendSources(ctx context.Context) ([]TrendSourceSummaryRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	type accumulator struct {
		summary  TrendSourceSummaryRecord
		units    map[string]bool
		keywords map[string]struct{}
	}
	bySource := map[string]*accumulator{}
	order := make([]string, 0)
	get := func(sourceID string) *accumulator {
		if existing, ok := bySource[sourceID]; ok {
			return existing
		}
		acc := &accumulator{
			summary:  TrendSourceSummaryRecord{SourceID: sourceID, Units: make([]string, 0)},
			units:    map[string]bool{},
			keywords: map[string]struct{}{},
		}
		bySource[sourceID] = acc
		order = append(order, sourceID)
		return acc
	}
	observe := func(sourceID, sourceType, unit, at string) {
		acc := get(sourceID)
		if acc.summary.SourceType == "" && sourceType != "" {
			acc.summary.SourceType = sourceType
		}
		if !acc.units[unit] {
			acc.units[unit] = true
			acc.summary.Units = append(acc.summary.Units, unit)
		}
		acc.summary.PointCount++
		if acc.summary.EarliestAt == nil || at < *acc.summary.EarliestAt {
			value := at
			acc.summary.EarliestAt = &value
		}
		if acc.summary.LatestAt == nil || at > *acc.summary.LatestAt {
			value := at
			acc.summary.LatestAt = &value
		}
	}
	addKeyword := func(sourceID, keywordID string) {
		get(sourceID).keywords[keywordID] = struct{}{}
	}

	keywordRows, err := r.db.QueryContext(ctx, `
		SELECT ko.keyword_id, ko.observed_at, ko.source_id, ko.search_volume,
		       ko.trend_index,
		       (SELECT e.source_type
		          FROM keyword_observation_evidence l
		          JOIN evidence e ON e.id = l.evidence_id
		         WHERE l.keyword_observation_id = ko.id
		         ORDER BY l.evidence_id ASC, l.field_path ASC
		         LIMIT 1) AS source_type
		  FROM keyword_observations AS ko
		 ORDER BY ko.source_id ASC, ko.observed_at ASC, ko.id ASC`)
	if err != nil {
		return nil, fmt.Errorf("summarize keyword trend sources: %w", err)
	}
	for keywordRows.Next() {
		var (
			keywordID, observedAt, sourceID string
			searchVolume                    sql.NullInt64
			trendIndex                      sql.NullFloat64
			sourceType                      sql.NullString
		)
		if err := keywordRows.Scan(&keywordID, &observedAt, &sourceID, &searchVolume, &trendIndex, &sourceType); err != nil {
			keywordRows.Close()
			return nil, fmt.Errorf("scan keyword trend source: %w", err)
		}
		sourceTypeValue := ""
		if sourceType.Valid {
			sourceTypeValue = sourceType.String
		}
		if searchVolume.Valid {
			observe(sourceID, sourceTypeValue, "searchVolume", observedAt)
		}
		if trendIndex.Valid {
			observe(sourceID, sourceTypeValue, "trendIndex", observedAt)
		}
		addKeyword(sourceID, keywordID)
	}
	if err := keywordRows.Err(); err != nil {
		keywordRows.Close()
		return nil, fmt.Errorf("summarize keyword trend sources: %w", err)
	}
	_ = keywordRows.Close()

	trendRows, err := r.db.QueryContext(ctx, `
		SELECT t.keyword_id, t.period_start, t.source_id,
		       (SELECT e.source_type
		          FROM trend_observation_evidence l
		          JOIN evidence e ON e.id = l.evidence_id
		         WHERE l.trend_observation_id = t.id
		         ORDER BY l.evidence_id ASC, l.field_path ASC
		         LIMIT 1) AS source_type
		  FROM trend_observations AS t
		 ORDER BY t.source_id ASC, t.period_start ASC, t.id ASC`)
	if err != nil {
		return nil, fmt.Errorf("summarize trend observation sources: %w", err)
	}
	for trendRows.Next() {
		var (
			keywordID, periodStart, sourceID string
			sourceType                       sql.NullString
		)
		if err := trendRows.Scan(&keywordID, &periodStart, &sourceID, &sourceType); err != nil {
			trendRows.Close()
			return nil, fmt.Errorf("scan trend observation source: %w", err)
		}
		sourceTypeValue := ""
		if sourceType.Valid {
			sourceTypeValue = sourceType.String
		}
		observe(sourceID, sourceTypeValue, "trendIndex", periodStart)
		addKeyword(sourceID, keywordID)
	}
	if err := trendRows.Err(); err != nil {
		trendRows.Close()
		return nil, fmt.Errorf("summarize trend observation sources: %w", err)
	}
	_ = trendRows.Close()

	out := make([]TrendSourceSummaryRecord, 0, len(order))
	for _, sourceID := range order {
		acc := bySource[sourceID]
		acc.summary.KeywordCount = len(acc.keywords)
		out = append(out, acc.summary)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SourceID < out[j].SourceID })
	return out, nil
}

// FindListingByID returns one listing or wraps sql.ErrNoRows.
func (r *Trends) FindListingByID(ctx context.Context, id string) (*TrendListingRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	var (
		listing   TrendListingRecord
		productID sql.NullString
		title     sql.NullString
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT id, product_id, platform_id, external_id, title
		  FROM product_listings WHERE id = ?`, id,
	).Scan(&listing.ID, &productID, &listing.PlatformID, &listing.ExternalID, &title)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get listing %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get listing %q: %w", id, err)
	}
	listing.ProductID = nullStringPtr(productID)
	listing.Title = nullStringPtr(title)
	return &listing, nil
}

// ListListingsByProduct returns a product's listings newest seen first.
func (r *Trends) ListListingsByProduct(ctx context.Context, productID string) ([]TrendListingRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, product_id, platform_id, external_id, title
		  FROM product_listings
		 WHERE product_id = ?
		 ORDER BY last_seen_at DESC, id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list listings for product %q: %w", productID, err)
	}
	defer rows.Close()
	out := make([]TrendListingRecord, 0)
	for rows.Next() {
		var (
			listing TrendListingRecord
			product sql.NullString
			title   sql.NullString
		)
		if err := rows.Scan(&listing.ID, &product, &listing.PlatformID, &listing.ExternalID, &title); err != nil {
			return nil, fmt.Errorf("scan listing: %w", err)
		}
		listing.ProductID = nullStringPtr(product)
		listing.Title = nullStringPtr(title)
		out = append(out, listing)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list listings for product %q: %w", productID, err)
	}
	return out, nil
}

// ListListingObservations returns observations for one listing ordered
// observed_at ASC. Optional from/to filters are applied verbatim.
func (r *Trends) ListListingObservations(ctx context.Context, listingID, from, to string) ([]TrendListingObservationRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	conditions := []string{"o.listing_id = ?"}
	args := []any{listingID}
	if from != "" {
		conditions = append(conditions, "o.observed_at >= ?")
		args = append(args, from)
	}
	if to != "" {
		conditions = append(conditions, "o.observed_at <= ?")
		args = append(args, to)
	}
	query := `SELECT o.id, o.listing_id, o.observed_at, o.price, o.currency, o.review_count,
		o.rating, o.sales_estimate, o.revenue_estimate, o.rank, o.stock_status, o.source_id,
		(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		   FROM product_listing_observation_evidence e
		  WHERE e.observation_id = o.id) AS evidence_ids,
		o.created_at
		FROM product_listing_observations o WHERE ` + strings.Join(conditions, " AND ") + `
		ORDER BY o.observed_at ASC, o.id ASC`
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list listing observations: %w", err)
	}
	defer rows.Close()
	out := make([]TrendListingObservationRecord, 0)
	for rows.Next() {
		var (
			obs                           TrendListingObservationRecord
			price, rating, sales, revenue sql.NullFloat64
			currency, stock, evidenceIDs  sql.NullString
			reviewCount, rank             sql.NullInt64
		)
		if err := rows.Scan(
			&obs.ID, &obs.ListingID, &obs.ObservedAt, &price, &currency, &reviewCount,
			&rating, &sales, &revenue, &rank, &stock, &obs.SourceID, &evidenceIDs, &obs.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan listing observation: %w", err)
		}
		obs.Price = trendsFloatPtr(price)
		obs.Currency = nullStringPtr(currency)
		obs.ReviewCount = trendsIntPtr(reviewCount)
		obs.Rating = trendsFloatPtr(rating)
		obs.SalesEstimate = trendsFloatPtr(sales)
		obs.RevenueEstimate = trendsFloatPtr(revenue)
		obs.Rank = trendsIntPtr(rank)
		obs.StockStatus = nullStringPtr(stock)
		obs.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		obs.EvidenceID = primaryEvidenceLinkID(obs.EvidenceIDs)
		out = append(out, obs)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list listing observations: %w", err)
	}
	return out, nil
}

// ListEnabledPlatforms returns enabled platform ids ordered by id.
func (r *Trends) ListEnabledPlatforms(ctx context.Context) ([]string, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("trends repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx, `SELECT id FROM platforms WHERE enabled = 1 ORDER BY id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list enabled platforms: %w", err)
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan enabled platform: %w", err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list enabled platforms: %w", err)
	}
	return out, nil
}

func trendEvidenceFieldPath(write TrendEvidenceWrite, fallback string) string {
	if write.FieldPath != nil && strings.TrimSpace(*write.FieldPath) != "" {
		return strings.TrimSpace(*write.FieldPath)
	}
	return fallback
}

func replaceTrendLinkEvidence(ctx context.Context, tx *sql.Tx, table, column, observationID, evidenceID, fieldPath, createdAt string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE "+column+" = ?", observationID); err != nil {
		return fmt.Errorf("clear %s for %s: %w", table, observationID, err)
	}
	if strings.TrimSpace(evidenceID) == "" {
		return nil
	}
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO "+table+" ("+column+", evidence_id, field_path, created_at) VALUES (?, ?, ?, ?)",
		observationID, strings.TrimSpace(evidenceID), fieldPath, createdAt,
	); err != nil {
		return fmt.Errorf("insert %s for %s: %w", table, observationID, err)
	}
	return nil
}

func trendsRepoNowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func trendsNullableAny(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func trendsNullableInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

func trendsNullableFloat(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}

func trendsFloatPtr(v sql.NullFloat64) *float64 {
	if !v.Valid {
		return nil
	}
	n := v.Float64
	return &n
}

func trendsIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
	return &n
}

func trendsEqualIntPtr(left, right *int) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func trendsEqualFloatPtr(left, right *float64) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func trendsEqualStringPtr(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func trendsUniqueNonEmpty(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		if strings.TrimSpace(value) == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func trendsPlaceholders(values []string) (string, []any) {
	placeholders := make([]string, len(values))
	args := make([]any, len(values))
	for i, value := range values {
		placeholders[i] = "?"
		args[i] = value
	}
	return strings.Join(placeholders, ", "), args
}

func trendsEscapeLike(input string) string {
	replacer := strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_")
	return replacer.Replace(input)
}
