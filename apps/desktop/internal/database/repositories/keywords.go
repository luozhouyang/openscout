package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// KeywordRecord mirrors a persisted keyword row.
type KeywordRecord struct {
	ID             string
	Term           string
	NormalizedTerm string
	MarketID       *string
}

// KeywordObservationRecord mirrors a keyword_observations row.
type KeywordObservationRecord struct {
	ID           string
	KeywordID    string
	ObservedAt   string
	SearchVolume *int
	TrendIndex   *float64
	SourceID     string
	EvidenceID   *string
	EvidenceIDs  []string
}

// TrendObservationRecord mirrors a trend_observations row.
type TrendObservationRecord struct {
	ID          string
	KeywordID   string
	PeriodStart string
	PeriodEnd   string
	Value       float64
	SourceID    string
	EvidenceID  *string
	EvidenceIDs []string
}

// KeywordEstimateRecord mirrors a keyword_metric_estimates row.
type KeywordEstimateRecord struct {
	ID          string
	KeywordID   string
	PlatformID  *string
	MarketID    *string
	Metric      string
	Value       float64
	Unit        *string
	PeriodStart *string
	PeriodEnd   *string
	ObservedAt  *string
	SourceID    string
	Method      string
	Confidence  *float64
	EvidenceID  *string
	EvidenceIDs []string
	CreatedAt   string
}

// KeywordSerpResultRecord mirrors a keyword_serp_results row.
type KeywordSerpResultRecord struct {
	ID                string
	SnapshotID        string
	Position          int
	Page              *int
	ResultType        string
	ListingID         *string
	Platform          string
	ListingExternalID string
	Title             *string
	URL               *string
	Price             *float64
	Currency          *string
	Rating            *float64
	ReviewCount       *int
	EvidenceID        *string
	EvidenceIDs       []string
}

// KeywordSerpSnapshotRecord mirrors a keyword_serp_snapshots row with results.
type KeywordSerpSnapshotRecord struct {
	ID           string
	KeywordID    string
	PlatformID   string
	MarketID     *string
	QueryText    string
	ObservedAt   string
	SourceTaskID *string
	PageIndex    *int
	EvidenceID   *string
	EvidenceIDs  []string
	CreatedAt    string
	Results      []KeywordSerpResultRecord
}

// KeywordSummaryRow is a keyword library row before metric enrichment.
type KeywordSummaryRow struct {
	ID               string
	Term             string
	NormalizedTerm   string
	MarketID         *string
	SnapshotCount    int
	ResultCount      int
	ProductCount     int
	LatestObservedAt *string
	Platforms        []string
	BestRank         *int
}

// KeywordSummaryPage is one page of keyword summary rows.
type KeywordSummaryPage struct {
	Items []KeywordSummaryRow
	Total int
}

// KeywordCooccurrenceRecord aggregates shared product and listing
// co-occurrence between two keywords.
type KeywordCooccurrenceRecord struct {
	KeywordID      string
	Term           string
	MarketID       *string
	SharedProducts int
	SharedListings int
}

// KeywordProductRankRecord aggregates a product's rank under one keyword.
type KeywordProductRankRecord struct {
	ProductID            string
	ProductName          string
	BestRank             int
	LatestRank           int
	Appearances          int
	SponsoredAppearances int
	LastSeenAt           string
	Platforms            []string
}

// ProductObservedKeywordRecord aggregates one keyword observed for a product.
type ProductObservedKeywordRecord struct {
	KeywordID            string
	Term                 string
	MarketID             *string
	BestRank             int
	LatestRank           int
	Appearances          int
	SponsoredAppearances int
	LastSeenAt           string
	Platforms            []string
	LatestEvidenceID     *string
}

// KeywordEvidenceRecord is the evidence row inserted for an imported metric.
type KeywordEvidenceRecord struct {
	ID              string
	SourceType      string
	SourceID        string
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

// KeywordListQuery filters the keyword library listing.
type KeywordListQuery struct {
	Query      string
	MarketID   string
	PlatformID string
	Limit      int
	Offset     int
}

// Keywords provides SQL access to keyword, SERP, observation and metric tables.
type Keywords struct {
	db *sql.DB
}

// NewKeywords creates a Keywords repository backed by db.
func NewKeywords(db *sql.DB) *Keywords {
	return &Keywords{db: db}
}

func (r *Keywords) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("keywords repository: database is nil")
	}
	return nil
}

func keywordNullInt(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
	return &n
}

func keywordNullFloat(v sql.NullFloat64) *float64 {
	if !v.Valid {
		return nil
	}
	f := v.Float64
	return &f
}

func kwStringArg(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func kwIntArg(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}

func kwFloatArg(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func stringPtrEqual(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func floatPtrEqual(a, b *float64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func escapeKeywordLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}

func splitKeywordPlatforms(value sql.NullString) []string {
	if !value.Valid || value.String == "" {
		return make([]string, 0)
	}
	seen := map[string]struct{}{}
	out := make([]string, 0)
	for _, part := range strings.Split(value.String, ",") {
		if part == "" {
			continue
		}
		if _, ok := seen[part]; ok {
			continue
		}
		seen[part] = struct{}{}
		out = append(out, part)
	}
	sort.Strings(out)
	return out
}

const keywordColumns = `id, term, normalized_term, market_id`

func scanKeywordRecord(scanner interface{ Scan(...any) error }) (KeywordRecord, error) {
	var (
		record   KeywordRecord
		marketID sql.NullString
	)
	if err := scanner.Scan(&record.ID, &record.Term, &record.NormalizedTerm, &marketID); err != nil {
		return KeywordRecord{}, err
	}
	record.MarketID = nullStringPtr(marketID)
	return record, nil
}

// FindKeywordByID returns a keyword by primary key.
func (r *Keywords) FindKeywordByID(ctx context.Context, id string) (*KeywordRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	record, err := scanKeywordRecord(r.db.QueryRowContext(ctx,
		`SELECT `+keywordColumns+` FROM keywords WHERE id = ?`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find keyword %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("find keyword %q: %w", id, err)
	}
	return &record, nil
}

// ListKeywordsByIDs returns keywords by id ordered by id ascending.
func (r *Keywords) ListKeywordsByIDs(ctx context.Context, ids []string) ([]KeywordRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	unique := make([]string, 0, len(ids))
	seen := map[string]struct{}{}
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		unique = append(unique, trimmed)
	}
	if len(unique) == 0 {
		return make([]KeywordRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+keywordColumns+` FROM keywords WHERE id IN (`+placeholders+`) ORDER BY id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list keywords by ids: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordRecord, 0, len(unique))
	for rows.Next() {
		record, err := scanKeywordRecord(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keywords by ids: %w", err)
	}
	return out, nil
}

// ListSummaryPage returns the filtered, paginated keyword library rows.
func (r *Keywords) ListSummaryPage(ctx context.Context, input KeywordListQuery) (KeywordSummaryPage, error) {
	if err := r.requireDB(); err != nil {
		return KeywordSummaryPage{}, err
	}
	clauses := make([]string, 0, 3)
	params := make([]any, 0, 5)
	if text := strings.TrimSpace(input.Query); text != "" {
		pattern := "%" + escapeKeywordLike(text) + "%"
		clauses = append(clauses, `(k.term LIKE ? ESCAPE '\' OR k.normalized_term LIKE ? ESCAPE '\')`)
		params = append(params, pattern, pattern)
	}
	if input.MarketID != "" {
		clauses = append(clauses, `k.market_id = ?`)
		params = append(params, input.MarketID)
	}
	if input.PlatformID != "" {
		clauses = append(clauses, `EXISTS (
			SELECT 1 FROM keyword_serp_snapshots sx
			 WHERE sx.keyword_id = k.id AND sx.platform_id = ?
		)`)
		params = append(params, input.PlatformID)
	}
	where := ""
	if len(clauses) > 0 {
		where = " WHERE " + strings.Join(clauses, " AND ")
	}
	limit := input.Limit
	if limit <= 0 {
		limit = 50
	}
	offset := input.Offset
	if offset < 0 {
		offset = 0
	}

	rows, err := r.db.QueryContext(ctx, `
		SELECT k.id,
		       k.term,
		       k.normalized_term,
		       k.market_id,
		       COUNT(DISTINCT s.id) AS snapshot_count,
		       COUNT(r.id) AS result_count,
		       COUNT(DISTINCT pl.product_id) AS product_count,
		       MAX(s.observed_at) AS latest_observed_at,
		       GROUP_CONCAT(DISTINCT s.platform_id) AS platforms,
		       MIN(r.position) AS best_rank
		  FROM keywords k
		  LEFT JOIN keyword_serp_snapshots s ON s.keyword_id = k.id
		  LEFT JOIN keyword_serp_results r ON r.snapshot_id = s.id
		  LEFT JOIN product_listings pl ON pl.id = r.listing_id
		  `+where+`
		 GROUP BY k.id, k.term, k.normalized_term, k.market_id
		 ORDER BY CASE WHEN MAX(s.observed_at) IS NULL THEN 1 ELSE 0 END ASC,
		          MAX(s.observed_at) DESC,
		          k.term ASC,
		          k.id ASC
		 LIMIT ? OFFSET ?`, append(params, limit, offset)...)
	if err != nil {
		return KeywordSummaryPage{}, fmt.Errorf("list keyword summaries: %w", err)
	}
	defer rows.Close()

	items := make([]KeywordSummaryRow, 0)
	for rows.Next() {
		var (
			row       KeywordSummaryRow
			marketID  sql.NullString
			latest    sql.NullString
			platforms sql.NullString
			bestRank  sql.NullInt64
		)
		if err := rows.Scan(
			&row.ID, &row.Term, &row.NormalizedTerm, &marketID,
			&row.SnapshotCount, &row.ResultCount, &row.ProductCount,
			&latest, &platforms, &bestRank,
		); err != nil {
			return KeywordSummaryPage{}, fmt.Errorf("scan keyword summary: %w", err)
		}
		row.MarketID = nullStringPtr(marketID)
		row.LatestObservedAt = nullStringPtr(latest)
		row.Platforms = splitKeywordPlatforms(platforms)
		row.BestRank = keywordNullInt(bestRank)
		items = append(items, row)
	}
	if err := rows.Err(); err != nil {
		return KeywordSummaryPage{}, fmt.Errorf("list keyword summaries: %w", err)
	}

	var total int
	if err := r.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM keywords k `+where, params...).Scan(&total); err != nil {
		return KeywordSummaryPage{}, fmt.Errorf("count keyword summaries: %w", err)
	}
	return KeywordSummaryPage{Items: items, Total: total}, nil
}

const keywordObservationSelect = `ko.id, ko.keyword_id, ko.observed_at, ko.search_volume,
	ko.trend_index, ko.source_id,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM keyword_observation_evidence e
	  WHERE e.keyword_observation_id = ko.id) AS evidence_ids`

func scanKeywordObservation(scanner interface{ Scan(...any) error }) (KeywordObservationRecord, error) {
	var (
		record       KeywordObservationRecord
		searchVolume sql.NullInt64
		trendIndex   sql.NullFloat64
		evidenceIDs  sql.NullString
	)
	if err := scanner.Scan(
		&record.ID, &record.KeywordID, &record.ObservedAt, &searchVolume,
		&trendIndex, &record.SourceID, &evidenceIDs,
	); err != nil {
		return KeywordObservationRecord{}, err
	}
	record.SearchVolume = keywordNullInt(searchVolume)
	record.TrendIndex = keywordNullFloat(trendIndex)
	record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
	return record, nil
}

// LatestObservations returns the latest observation per keyword that carries
// the requested metric field ("searchVolume" or "trendIndex").
func (r *Keywords) LatestObservations(ctx context.Context, ids []string, field string) ([]KeywordObservationRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	unique := make([]string, 0, len(ids))
	seen := map[string]struct{}{}
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		unique = append(unique, trimmed)
	}
	if len(unique) == 0 {
		return make([]KeywordObservationRecord, 0), nil
	}
	column := "search_volume"
	if field == "trendIndex" {
		column = "trend_index"
	} else if field != "searchVolume" {
		return nil, fmt.Errorf("latest observations: unsupported field %q", field)
	}
	placeholders, args := stringPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+keywordObservationSelect+`
		  FROM keyword_observations ko
		 WHERE ko.keyword_id IN (`+placeholders+`)
		   AND ko.`+column+` IS NOT NULL
		   AND ko.id = (
		     SELECT ko2.id FROM keyword_observations ko2
		      WHERE ko2.keyword_id = ko.keyword_id AND ko2.`+column+` IS NOT NULL
		      ORDER BY ko2.observed_at DESC, ko2.id DESC
		      LIMIT 1
		   )
		 ORDER BY ko.keyword_id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("latest keyword observations: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordObservationRecord, 0)
	for rows.Next() {
		record, err := scanKeywordObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword observation: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("latest keyword observations: %w", err)
	}
	return out, nil
}

// ListObservations returns observations for optional keyword ids, newest first.
func (r *Keywords) ListObservations(ctx context.Context, keywordIDs []string, limit int) ([]KeywordObservationRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	query := `SELECT ` + keywordObservationSelect + ` FROM keyword_observations ko`
	args := make([]any, 0, len(keywordIDs)+1)
	if len(keywordIDs) > 0 {
		placeholders, idArgs := stringPlaceholders(keywordIDs)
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
	out := make([]KeywordObservationRecord, 0)
	for rows.Next() {
		record, err := scanKeywordObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword observation: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword observations: %w", err)
	}
	return out, nil
}

// ListTrends returns trend observations for optional keyword ids.
func (r *Keywords) ListTrends(ctx context.Context, keywordIDs []string, limit int) ([]TrendObservationRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	query := `SELECT t.id, t.keyword_id, t.period_start, t.period_end, t.value, t.source_id,
		(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		   FROM trend_observation_evidence e
		  WHERE e.trend_observation_id = t.id) AS evidence_ids
		FROM trend_observations t`
	args := make([]any, 0, len(keywordIDs)+1)
	if len(keywordIDs) > 0 {
		placeholders, idArgs := stringPlaceholders(keywordIDs)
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
	out := make([]TrendObservationRecord, 0)
	for rows.Next() {
		var (
			record      TrendObservationRecord
			evidenceIDs sql.NullString
		)
		if err := rows.Scan(
			&record.ID, &record.KeywordID, &record.PeriodStart, &record.PeriodEnd,
			&record.Value, &record.SourceID, &evidenceIDs,
		); err != nil {
			return nil, fmt.Errorf("scan trend observation: %w", err)
		}
		record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list trend observations: %w", err)
	}
	return out, nil
}

const keywordEstimateSelect = `e.id, e.keyword_id, e.platform_id, e.market_id, e.metric,
	e.value, e.unit, e.period_start, e.period_end, e.observed_at, e.source_id,
	e.method, e.confidence,
	(SELECT GROUP_CONCAT(DISTINCT l.evidence_id)
	   FROM keyword_metric_estimate_evidence l
	  WHERE l.estimate_id = e.id) AS evidence_ids,
	e.created_at`

func scanKeywordEstimate(scanner interface{ Scan(...any) error }) (KeywordEstimateRecord, error) {
	var (
		record                        KeywordEstimateRecord
		platform, market, unit        sql.NullString
		periodStart, periodEnd, obsAt sql.NullString
		confidence                    sql.NullFloat64
		evidenceIDs                   sql.NullString
	)
	if err := scanner.Scan(
		&record.ID, &record.KeywordID, &platform, &market, &record.Metric,
		&record.Value, &unit, &periodStart, &periodEnd, &obsAt,
		&record.SourceID, &record.Method, &confidence, &evidenceIDs, &record.CreatedAt,
	); err != nil {
		return KeywordEstimateRecord{}, err
	}
	record.PlatformID = nullStringPtr(platform)
	record.MarketID = nullStringPtr(market)
	record.Unit = nullStringPtr(unit)
	record.PeriodStart = nullStringPtr(periodStart)
	record.PeriodEnd = nullStringPtr(periodEnd)
	record.ObservedAt = nullStringPtr(obsAt)
	record.Confidence = keywordNullFloat(confidence)
	record.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	record.EvidenceID = primaryEvidenceLinkID(record.EvidenceIDs)
	return record, nil
}

// ListEstimatesByKeyword returns metric estimates for one keyword.
func (r *Keywords) ListEstimatesByKeyword(ctx context.Context, keywordID string, limit int) ([]KeywordEstimateRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+keywordEstimateSelect+`
		  FROM keyword_metric_estimates e
		 WHERE e.keyword_id = ?
		 ORDER BY COALESCE(e.observed_at, e.period_end, e.period_start, e.created_at) DESC,
		          e.created_at DESC,
		          e.id ASC
		 LIMIT ?`, keywordID, limit)
	if err != nil {
		return nil, fmt.Errorf("list keyword estimates: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordEstimateRecord, 0)
	for rows.Next() {
		record, err := scanKeywordEstimate(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword estimate: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword estimates: %w", err)
	}
	return out, nil
}

// LatestEstimatesByKeywordIDs returns the latest estimate per keyword and metric.
func (r *Keywords) LatestEstimatesByKeywordIDs(ctx context.Context, keywordIDs []string) ([]KeywordEstimateRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	unique := make([]string, 0, len(keywordIDs))
	seen := map[string]struct{}{}
	for _, id := range keywordIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		unique = append(unique, trimmed)
	}
	if len(unique) == 0 {
		return make([]KeywordEstimateRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+keywordEstimateSelect+`
		  FROM keyword_metric_estimates e
		 WHERE e.keyword_id IN (`+placeholders+`)
		   AND e.id = (
		     SELECT e2.id FROM keyword_metric_estimates e2
		      WHERE e2.keyword_id = e.keyword_id AND e2.metric = e.metric
		      ORDER BY COALESCE(e2.observed_at, e2.period_end, e2.period_start, e2.created_at) DESC,
		               e2.created_at DESC,
		               e2.id DESC
		      LIMIT 1
		   )
		 ORDER BY e.keyword_id ASC, e.metric ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("latest keyword estimates: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordEstimateRecord, 0)
	for rows.Next() {
		record, err := scanKeywordEstimate(rows)
		if err != nil {
			return nil, fmt.Errorf("scan keyword estimate: %w", err)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("latest keyword estimates: %w", err)
	}
	return out, nil
}

// ListSnapshots returns newest snapshots for a keyword with ordered results.
func (r *Keywords) ListSnapshots(ctx context.Context, keywordID string, limit int) ([]KeywordSerpSnapshotRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 20
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT s.id, s.keyword_id, s.platform_id, s.market_id, s.query_text, s.observed_at,
		       s.source_task_id, s.page_index,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM keyword_serp_snapshot_evidence e
		         WHERE e.snapshot_id = s.id) AS evidence_ids,
		       s.created_at
		  FROM keyword_serp_snapshots s
		 WHERE s.keyword_id = ?
		 ORDER BY s.observed_at DESC, s.created_at DESC, s.id ASC
		 LIMIT ?`, keywordID, limit)
	if err != nil {
		return nil, fmt.Errorf("list keyword snapshots: %w", err)
	}
	snapshots := make([]KeywordSerpSnapshotRecord, 0)
	snapshotIDs := make([]string, 0)
	for rows.Next() {
		var (
			snapshot             KeywordSerpSnapshotRecord
			marketID, sourceTask sql.NullString
			evidenceIDs          sql.NullString
			pageIndex            sql.NullInt64
		)
		if err := rows.Scan(
			&snapshot.ID, &snapshot.KeywordID, &snapshot.PlatformID, &marketID,
			&snapshot.QueryText, &snapshot.ObservedAt, &sourceTask, &pageIndex,
			&evidenceIDs, &snapshot.CreatedAt,
		); err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan keyword snapshot: %w", err)
		}
		snapshot.MarketID = nullStringPtr(marketID)
		snapshot.SourceTaskID = nullStringPtr(sourceTask)
		snapshot.PageIndex = keywordNullInt(pageIndex)
		snapshot.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		snapshot.EvidenceID = primaryEvidenceLinkID(snapshot.EvidenceIDs)
		snapshot.Results = make([]KeywordSerpResultRecord, 0)
		snapshots = append(snapshots, snapshot)
		snapshotIDs = append(snapshotIDs, snapshot.ID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("list keyword snapshots: %w", err)
	}
	rows.Close()
	if len(snapshots) == 0 {
		return snapshots, nil
	}

	placeholders, args := stringPlaceholders(snapshotIDs)
	resultRows, err := r.db.QueryContext(ctx, `
		SELECT r.id, r.snapshot_id, r.position, r.page, r.result_type, r.listing_id, r.platform,
		       r.listing_external_id, r.title, r.url, r.price, r.currency, r.rating, r.review_count,
		       (SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		          FROM keyword_serp_result_evidence e
		         WHERE e.result_id = r.id) AS evidence_ids
		  FROM keyword_serp_results r
		 WHERE r.snapshot_id IN (`+placeholders+`)
		 ORDER BY r.snapshot_id ASC, r.page ASC, r.position ASC, r.id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list keyword snapshot results: %w", err)
	}
	defer resultRows.Close()

	bySnapshot := make(map[string][]KeywordSerpResultRecord, len(snapshots))
	for resultRows.Next() {
		var (
			result                          KeywordSerpResultRecord
			page, reviewCount               sql.NullInt64
			listingID, title, url, currency sql.NullString
			evidenceIDs                     sql.NullString
			price, rating                   sql.NullFloat64
		)
		if err := resultRows.Scan(
			&result.ID, &result.SnapshotID, &result.Position, &page,
			&result.ResultType, &listingID, &result.Platform,
			&result.ListingExternalID, &title, &url, &price, &currency,
			&rating, &reviewCount, &evidenceIDs,
		); err != nil {
			return nil, fmt.Errorf("scan keyword snapshot result: %w", err)
		}
		result.Page = keywordNullInt(page)
		result.ListingID = nullStringPtr(listingID)
		result.Title = nullStringPtr(title)
		result.URL = nullStringPtr(url)
		result.Price = keywordNullFloat(price)
		result.Currency = nullStringPtr(currency)
		result.Rating = keywordNullFloat(rating)
		result.ReviewCount = keywordNullInt(reviewCount)
		result.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		result.EvidenceID = primaryEvidenceLinkID(result.EvidenceIDs)
		bySnapshot[result.SnapshotID] = append(bySnapshot[result.SnapshotID], result)
	}
	if err := resultRows.Err(); err != nil {
		return nil, fmt.Errorf("list keyword snapshot results: %w", err)
	}
	for i := range snapshots {
		if results, ok := bySnapshot[snapshots[i].ID]; ok {
			snapshots[i].Results = results
		}
	}
	return snapshots, nil
}

// ListCooccurrenceForKeyword returns keywords sharing products or SERP
// listings with the selected keyword. Counts come from persisted links only.
func (r *Keywords) ListCooccurrenceForKeyword(ctx context.Context, keywordID string, limit int) ([]KeywordCooccurrenceRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 20
	}
	type pair struct {
		keywordID string
		term      string
		marketID  *string
		products  int
		listings  int
	}
	byID := map[string]*pair{}
	ensure := func(row KeywordCooccurrenceRecord) *pair {
		existing, ok := byID[row.KeywordID]
		if !ok {
			existing = &pair{
				keywordID: row.KeywordID,
				term:      row.Term,
				marketID:  row.MarketID,
			}
			byID[row.KeywordID] = existing
		}
		return existing
	}

	productRows, err := r.db.QueryContext(ctx, `
		SELECT k.id, k.term, k.market_id, COUNT(DISTINCT pk2.product_id) AS shared_products
		  FROM product_keywords pk1
		  JOIN product_keywords pk2
		    ON pk2.product_id = pk1.product_id
		   AND pk2.keyword_id != pk1.keyword_id
		   AND pk2.status != 'ignored'
		  JOIN keywords k ON k.id = pk2.keyword_id
		 WHERE pk1.keyword_id = ?
		   AND pk1.status != 'ignored'
		 GROUP BY k.id, k.term, k.market_id
		 ORDER BY shared_products DESC, k.term ASC, k.id ASC
		 LIMIT ?`, keywordID, limit)
	if err != nil {
		return nil, fmt.Errorf("list product co-occurrence for keyword: %w", err)
	}
	for productRows.Next() {
		var (
			row      KeywordCooccurrenceRecord
			marketID sql.NullString
		)
		if err := productRows.Scan(&row.KeywordID, &row.Term, &marketID, &row.SharedProducts); err != nil {
			_ = productRows.Close()
			return nil, fmt.Errorf("scan product co-occurrence: %w", err)
		}
		row.MarketID = nullStringPtr(marketID)
		entry := ensure(row)
		entry.products = row.SharedProducts
	}
	if err := productRows.Close(); err != nil {
		return nil, fmt.Errorf("close product co-occurrence rows: %w", err)
	}
	if err := productRows.Err(); err != nil {
		return nil, fmt.Errorf("list product co-occurrence for keyword: %w", err)
	}

	listingRows, err := r.db.QueryContext(ctx, `
		SELECT k.id, k.term, k.market_id, COUNT(DISTINCT r2.listing_id) AS shared_listings
		  FROM keyword_serp_results r1
		  JOIN keyword_serp_snapshots s1 ON s1.id = r1.snapshot_id
		  JOIN keyword_serp_results r2
		    ON r2.listing_id = r1.listing_id
		   AND r2.id != r1.id
		  JOIN keyword_serp_snapshots s2
		    ON s2.id = r2.snapshot_id
		   AND s2.keyword_id != s1.keyword_id
		  JOIN keywords k ON k.id = s2.keyword_id
		 WHERE s1.keyword_id = ?
		   AND r1.listing_id IS NOT NULL
		 GROUP BY k.id, k.term, k.market_id
		 ORDER BY shared_listings DESC, k.term ASC, k.id ASC
		 LIMIT ?`, keywordID, limit)
	if err != nil {
		return nil, fmt.Errorf("list listing co-occurrence for keyword: %w", err)
	}
	for listingRows.Next() {
		var (
			row      KeywordCooccurrenceRecord
			marketID sql.NullString
		)
		if err := listingRows.Scan(&row.KeywordID, &row.Term, &marketID, &row.SharedListings); err != nil {
			_ = listingRows.Close()
			return nil, fmt.Errorf("scan listing co-occurrence: %w", err)
		}
		row.MarketID = nullStringPtr(marketID)
		entry := ensure(row)
		entry.listings = row.SharedListings
	}
	if err := listingRows.Close(); err != nil {
		return nil, fmt.Errorf("close listing co-occurrence rows: %w", err)
	}
	if err := listingRows.Err(); err != nil {
		return nil, fmt.Errorf("list listing co-occurrence for keyword: %w", err)
	}

	entries := make([]*pair, 0, len(byID))
	for _, entry := range byID {
		if entry.products == 0 && entry.listings == 0 {
			continue
		}
		entries = append(entries, entry)
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].products != entries[j].products {
			return entries[i].products > entries[j].products
		}
		if entries[i].listings != entries[j].listings {
			return entries[i].listings > entries[j].listings
		}
		if entries[i].term != entries[j].term {
			return entries[i].term < entries[j].term
		}
		return entries[i].keywordID < entries[j].keywordID
	})
	if len(entries) > limit {
		entries = entries[:limit]
	}
	out := make([]KeywordCooccurrenceRecord, 0, len(entries))
	for _, entry := range entries {
		out = append(out, KeywordCooccurrenceRecord{
			KeywordID:      entry.keywordID,
			Term:           entry.term,
			MarketID:       entry.marketID,
			SharedProducts: entry.products,
			SharedListings: entry.listings,
		})
	}
	return out, nil
}

// ListProductsForKeyword aggregates products observed under one keyword.
func (r *Keywords) ListProductsForKeyword(ctx context.Context, keywordID string, limit int) ([]KeywordProductRankRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT pl.product_id AS product_id,
		       p.canonical_name AS product_name,
		       MIN(r.position) AS best_rank,
		       (SELECT r2.position
		          FROM keyword_serp_results r2
		          JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
		         WHERE r2.listing_id = pl.id AND s2.keyword_id = ?
		         ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
		         LIMIT 1) AS latest_rank,
		       COUNT(DISTINCT r.snapshot_id) AS appearances,
		       COUNT(DISTINCT CASE WHEN r.result_type = 'sponsored' THEN r.snapshot_id END) AS sponsored_appearances,
		       MAX(s.observed_at) AS last_seen_at,
		       GROUP_CONCAT(DISTINCT r.platform) AS platforms
		  FROM keyword_serp_results r
		  JOIN keyword_serp_snapshots s ON s.id = r.snapshot_id
		  JOIN product_listings pl ON pl.id = r.listing_id
		  JOIN products p ON p.id = pl.product_id
		 WHERE s.keyword_id = ?
		 GROUP BY pl.product_id, p.canonical_name
		 ORDER BY best_rank ASC, last_seen_at DESC, pl.product_id ASC
		 LIMIT ?`, keywordID, keywordID, limit)
	if err != nil {
		return nil, fmt.Errorf("list products for keyword: %w", err)
	}
	defer rows.Close()
	out := make([]KeywordProductRankRecord, 0)
	for rows.Next() {
		var (
			row        KeywordProductRankRecord
			latestRank sql.NullInt64
			platforms  sql.NullString
		)
		if err := rows.Scan(
			&row.ProductID, &row.ProductName, &row.BestRank, &latestRank,
			&row.Appearances, &row.SponsoredAppearances, &row.LastSeenAt, &platforms,
		); err != nil {
			return nil, fmt.Errorf("scan keyword product rank: %w", err)
		}
		if latestRank.Valid {
			row.LatestRank = int(latestRank.Int64)
		} else {
			row.LatestRank = row.BestRank
		}
		row.Platforms = splitKeywordPlatforms(platforms)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list products for keyword: %w", err)
	}
	return out, nil
}

// ListObservedForProduct aggregates keywords a product was observed ranking under.
func (r *Keywords) ListObservedForProduct(ctx context.Context, productID string) ([]ProductObservedKeywordRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT s.keyword_id AS keyword_id,
		       k.term AS term,
		       k.market_id AS market_id,
		       MIN(r.position) AS best_rank,
		       (SELECT r2.position
		          FROM keyword_serp_results r2
		          JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
		         WHERE r2.listing_id = r.listing_id AND s2.keyword_id = s.keyword_id
		         ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
		         LIMIT 1) AS latest_rank,
		       COUNT(DISTINCT r.snapshot_id) AS appearances,
		       COUNT(DISTINCT CASE WHEN r.result_type = 'sponsored' THEN r.snapshot_id END) AS sponsored_appearances,
		       MAX(s.observed_at) AS last_seen_at,
		       GROUP_CONCAT(DISTINCT r.platform) AS platforms,
		       (SELECT (SELECT e.evidence_id
		                  FROM keyword_serp_snapshot_evidence e
		                 WHERE e.snapshot_id = s2.id
		                 ORDER BY e.evidence_id ASC, e.field_path ASC
		                 LIMIT 1)
		          FROM keyword_serp_results r2
		          JOIN keyword_serp_snapshots s2 ON s2.id = r2.snapshot_id
		         WHERE r2.listing_id = r.listing_id AND s2.keyword_id = s.keyword_id
		         ORDER BY s2.observed_at DESC, s2.id DESC, r2.position ASC
		         LIMIT 1) AS latest_evidence_id
		  FROM keyword_serp_results r
		  JOIN keyword_serp_snapshots s ON s.id = r.snapshot_id
		  JOIN keywords k ON k.id = s.keyword_id
		  JOIN product_listings pl ON pl.id = r.listing_id
		 WHERE pl.product_id = ?
		 GROUP BY s.keyword_id, k.term, k.market_id
		 ORDER BY best_rank ASC, last_seen_at DESC, s.keyword_id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list observed keywords for product: %w", err)
	}
	defer rows.Close()
	out := make([]ProductObservedKeywordRecord, 0)
	for rows.Next() {
		var (
			row            ProductObservedKeywordRecord
			marketID       sql.NullString
			latestRank     sql.NullInt64
			platforms      sql.NullString
			latestEvidence sql.NullString
		)
		if err := rows.Scan(
			&row.KeywordID, &row.Term, &marketID, &row.BestRank, &latestRank,
			&row.Appearances, &row.SponsoredAppearances, &row.LastSeenAt,
			&platforms, &latestEvidence,
		); err != nil {
			return nil, fmt.Errorf("scan observed keyword: %w", err)
		}
		row.MarketID = nullStringPtr(marketID)
		if latestRank.Valid {
			row.LatestRank = int(latestRank.Int64)
		} else {
			row.LatestRank = row.BestRank
		}
		row.Platforms = splitKeywordPlatforms(platforms)
		row.LatestEvidenceID = nullStringPtr(latestEvidence)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list observed keywords for product: %w", err)
	}
	return out, nil
}

// ListProductKeywordLinks returns all keyword links for a product, including
// confirmed and ignored links, ordered by created_at then keyword_id.
func (r *Keywords) ListProductKeywordLinks(ctx context.Context, productID string) ([]ProductKeywordLinkRecord, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT pk.product_id, pk.keyword_id, k.term, pk.origin, pk.status,
		       pk.source_kind, pk.confidence
		  FROM product_keywords pk
		  LEFT JOIN keywords k ON k.id = pk.keyword_id
		 WHERE pk.product_id = ?
		 ORDER BY pk.created_at ASC, pk.keyword_id ASC`, productID)
	if err != nil {
		return nil, fmt.Errorf("list product keyword links: %w", err)
	}
	defer rows.Close()
	out := make([]ProductKeywordLinkRecord, 0)
	for rows.Next() {
		var (
			link       ProductKeywordLinkRecord
			term       sql.NullString
			sourceKind sql.NullString
			confidence sql.NullFloat64
		)
		if err := rows.Scan(
			&link.ProductID, &link.KeywordID, &term, &link.Origin, &link.Status,
			&sourceKind, &confidence,
		); err != nil {
			return nil, fmt.Errorf("scan product keyword link: %w", err)
		}
		link.Term = term.String
		link.SourceKind = sourceKind.String
		if link.SourceKind == "" {
			link.SourceKind = "search_query"
		}
		link.Confidence = keywordNullFloat(confidence)
		out = append(out, link)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list product keyword links: %w", err)
	}
	return out, nil
}

// SaveMetricImportRow inserts evidence if missing and upserts one metric
// estimate, reporting "inserted", "updated" or "unchanged".
func (r *Keywords) SaveMetricImportRow(ctx context.Context, evidence KeywordEvidenceRecord, estimate KeywordEstimateRecord) (string, error) {
	if err := r.requireDB(); err != nil {
		return "", err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("save keyword metric: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var evidenceExists int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM evidence WHERE id = ?`, evidence.ID).Scan(&evidenceExists)
	if errors.Is(err, sql.ErrNoRows) {
		metadata := evidence.MetadataJSON
		if strings.TrimSpace(metadata) == "" {
			metadata = "{}"
		}
		createdAt := evidence.CollectedAt
		if strings.TrimSpace(createdAt) == "" {
			createdAt = estimate.CreatedAt
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO evidence (
				id, source_type, source_id, source_url, observed_at, collected_at,
				field_path, raw_value, normalized_value, methodology, confidence,
				metadata_json, evidence_key, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			evidence.ID, evidence.SourceType, evidence.SourceID,
			kwStringArg(evidence.SourceURL), kwStringArg(evidence.ObservedAt),
			evidence.CollectedAt, kwStringArg(evidence.FieldPath),
			kwStringArg(evidence.RawValue), kwStringArg(evidence.NormalizedValue),
			kwStringArg(evidence.Methodology), kwFloatArg(evidence.Confidence), metadata,
			evidence.ID, createdAt,
		); err != nil {
			return "", fmt.Errorf("insert keyword metric evidence: %w", err)
		}
	} else if err != nil {
		return "", fmt.Errorf("check keyword metric evidence: %w", err)
	}

	existing, err := scanKeywordEstimate(tx.QueryRowContext(ctx,
		`SELECT `+keywordEstimateSelect+` FROM keyword_metric_estimates e WHERE e.id = ?`, estimate.ID))
	if errors.Is(err, sql.ErrNoRows) {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO keyword_metric_estimates (
				id, keyword_id, platform_id, market_id, metric, value, unit,
				period_start, period_end, observed_at, source_id, method,
				confidence, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			estimate.ID, estimate.KeywordID, kwStringArg(estimate.PlatformID),
			kwStringArg(estimate.MarketID), estimate.Metric, estimate.Value,
			kwStringArg(estimate.Unit), kwStringArg(estimate.PeriodStart),
			kwStringArg(estimate.PeriodEnd), kwStringArg(estimate.ObservedAt),
			estimate.SourceID, estimate.Method, kwFloatArg(estimate.Confidence),
			estimate.CreatedAt,
		); err != nil {
			return "", fmt.Errorf("insert keyword metric estimate: %w", err)
		}
		if err := replaceKeywordEstimateEvidence(ctx, tx, estimate, evidence); err != nil {
			return "", err
		}
		if err := tx.Commit(); err != nil {
			return "", fmt.Errorf("save keyword metric: commit: %w", err)
		}
		return "inserted", nil
	}
	if err != nil {
		return "", fmt.Errorf("read existing keyword metric estimate: %w", err)
	}

	// TS preserves the existing row's createdAt across value updates.
	createdAt := existing.CreatedAt
	if createdAt == "" {
		createdAt = estimate.CreatedAt
	}
	same := existing.KeywordID == estimate.KeywordID &&
		stringPtrEqual(existing.PlatformID, estimate.PlatformID) &&
		stringPtrEqual(existing.MarketID, estimate.MarketID) &&
		existing.Metric == estimate.Metric &&
		existing.Value == estimate.Value &&
		stringPtrEqual(existing.Unit, estimate.Unit) &&
		stringPtrEqual(existing.PeriodStart, estimate.PeriodStart) &&
		stringPtrEqual(existing.PeriodEnd, estimate.PeriodEnd) &&
		stringPtrEqual(existing.ObservedAt, estimate.ObservedAt) &&
		existing.SourceID == estimate.SourceID &&
		existing.Method == estimate.Method &&
		floatPtrEqual(existing.Confidence, estimate.Confidence) &&
		stringPtrEqual(existing.EvidenceID, estimate.EvidenceID) &&
		existing.CreatedAt == createdAt
	if same {
		if err := tx.Commit(); err != nil {
			return "", fmt.Errorf("save keyword metric: commit: %w", err)
		}
		return "unchanged", nil
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE keyword_metric_estimates
		   SET keyword_id = ?, platform_id = ?, market_id = ?, metric = ?, value = ?,
		       unit = ?, period_start = ?, period_end = ?, observed_at = ?,
		       source_id = ?, method = ?, confidence = ?, created_at = ?
		 WHERE id = ?`,
		estimate.KeywordID, kwStringArg(estimate.PlatformID), kwStringArg(estimate.MarketID),
		estimate.Metric, estimate.Value, kwStringArg(estimate.Unit),
		kwStringArg(estimate.PeriodStart), kwStringArg(estimate.PeriodEnd),
		kwStringArg(estimate.ObservedAt), estimate.SourceID, estimate.Method,
		kwFloatArg(estimate.Confidence), createdAt, estimate.ID,
	); err != nil {
		return "", fmt.Errorf("update keyword metric estimate: %w", err)
	}
	if err := replaceKeywordEstimateEvidence(ctx, tx, estimate, evidence); err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("save keyword metric: commit: %w", err)
	}
	return "updated", nil
}

func replaceKeywordEstimateEvidence(ctx context.Context, tx *sql.Tx, estimate KeywordEstimateRecord, evidence KeywordEvidenceRecord) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM keyword_metric_estimate_evidence WHERE estimate_id = ?`, estimate.ID); err != nil {
		return fmt.Errorf("clear keyword metric evidence link: %w", err)
	}
	if estimate.EvidenceID == nil || strings.TrimSpace(*estimate.EvidenceID) == "" {
		return nil
	}
	fieldPath := "keyword.metric"
	if evidence.FieldPath != nil && strings.TrimSpace(*evidence.FieldPath) != "" {
		fieldPath = strings.TrimSpace(*evidence.FieldPath)
	}
	createdAt := estimate.CreatedAt
	if strings.TrimSpace(createdAt) == "" {
		createdAt = evidence.CollectedAt
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO keyword_metric_estimate_evidence (estimate_id, evidence_id, field_path, created_at)
		VALUES (?, ?, ?, ?)`,
		estimate.ID, strings.TrimSpace(*estimate.EvidenceID), fieldPath, createdAt,
	); err != nil {
		return fmt.Errorf("insert keyword metric evidence link: %w", err)
	}
	return nil
}
