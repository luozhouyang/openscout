package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// SocialPostRecord mirrors a row in social_posts.
type SocialPostRecord struct {
	ID                  string
	PlatformID          string
	ExternalID          string
	Kind                string
	URL                 string
	Title               *string
	Text                *string
	Language            *string
	AuthorExternalID    *string
	AuthorHandle        *string
	AuthorDisplayName   *string
	AuthorFollowerCount *int
	LastIngestRunID     *string
	PublishedAt         *string
	FirstSeenAt         string
	LastSeenAt          string
	ContentHash         *string
	AuthState           *string
	AttributesJSON      string
	QualityFlagsJSON    string
	EvidenceIDs         []string
	DeletedAt           *string
}

// SocialCommentRecord mirrors a row in social_comments.
type SocialCommentRecord struct {
	ID                string
	PostID            string
	PlatformID        string
	ExternalID        string
	ParentID          *string
	AuthorExternalID  *string
	AuthorHandle      *string
	AuthorDisplayName *string
	Text              *string
	Language          *string
	LikeCount         *int
	ReplyCount        *int
	PublishedAt       *string
	CollectedAt       string
	SourceRunID       *string
	EvidenceIDs       []string
	DeletedAt         *string
}

// SocialIngestRunRecord mirrors a row in social_ingest_runs including the
// capture metadata added by later migrations. JSON columns are retained as
// stored text so callers can decide how to project malformed rows.
type SocialIngestRunRecord struct {
	ID               string
	Kind             string
	AccessMethod     string
	Provider         string
	Mode             *string
	TargetJSON       *string
	SubjectJSON      *string
	AdapterVersion   *string
	ExtensionVersion *string
	PostCount        int
	CommentCount     int
	PostIDsJSON      string
	BatchIDsJSON     string
	SourceID         *string
	Query            *string
	PlatformsJSON    string
	WindowFrom       *string
	WindowTo         *string
	WindowDeclared   bool
	Status           string
	FilePath         *string
	FileHash         *string
	RecordCount      int
	ImportedCount    int
	UpdatedCount     int
	SkippedCount     int
	ErrorCount       int
	CostJSON         string
	WarningsJSON     string
	ErrorsJSON       string
	StartedAt        *string
	CompletedAt      *string
	CreatedAt        string
}

// SocialSignalRecord mirrors a row in social_signals.
type SocialSignalRecord struct {
	ID              string
	SubjectType     string
	SubjectID       string
	PlatformID      string
	SignalType      string
	Score           *float64
	Confidence      float64
	SampleSize      int
	WindowFrom      string
	WindowTo        string
	Methodology     string
	Version         string
	ComputedAt      string
	EvidenceIDsJSON string
	CreatedAt       string
}

// SocialTrendPointRecord mirrors a row in social_trend_points.
type SocialTrendPointRecord struct {
	ID          string
	PlatformID  string
	Provider    string
	Term        string
	TermKind    string
	Region      string
	Granularity string
	ObservedAt  string
	Rank        *int
	Value       *float64
	ChangePct   *float64
	SourceRunID *string
	EvidenceIDs []string
	CreatedAt   string
}

// SocialAuthorRecord mirrors a row in social_authors.
type SocialAuthorRecord struct {
	ID             string
	PlatformID     string
	ExternalID     string
	Handle         *string
	DisplayName    *string
	AvatarURL      *string
	Bio            *string
	ProfileURL     *string
	FollowerCount  *int
	FollowingCount *int
	PostCount      *int
	IsVerified     *bool
	JoinedAt       *string
	MetadataJSON   string
	FirstSeenAt    string
	LastSeenAt     string
}

// SocialSignalFilter narrows signal listing. Empty values mean no filter.
type SocialSignalFilter struct {
	SubjectType string
	SubjectID   string
	PlatformID  string
	SignalType  string
	Limit       int
	Offset      int
}

// SocialTrendFilter narrows social trend-point listing.
type SocialTrendFilter struct {
	PlatformID  string
	Provider    string
	Term        string
	Query       string
	TermKind    string
	Region      string
	Granularity string
	From        string
	To          string
	Limit       int
	Offset      int
}

// SocialAuthorFilter narrows author listing.
type SocialAuthorFilter struct {
	PlatformID string
	Query      string
	Limit      int
	Offset     int
}

// Social provides SQL access to the social_* read models and capture runs.
type Social struct {
	db *sql.DB
}

// SocialRepository is an alias kept for callers that prefer the explicit name.
type SocialRepository = Social

// NewSocial creates a social repository backed by db.
func NewSocial(db *sql.DB) *Social {
	return &Social{db: db}
}

// NewSocialRepository creates a social repository backed by db.
func NewSocialRepository(db *sql.DB) *Social {
	return NewSocial(db)
}

func socialPostColumnsFor(alias string) string {
	prefix := ""
	if alias != "" {
		prefix = alias + "."
	}
	return prefix + `id, ` + prefix + `platform_id, ` + prefix + `external_id, ` + prefix + `kind, ` +
		prefix + `url, ` + prefix + `title, ` + prefix + `text, ` + prefix + `language, ` +
		prefix + `author_external_id, ` + prefix + `author_handle, ` + prefix + `author_display_name, ` +
		prefix + `author_follower_count, ` + prefix + `last_ingest_run_id, ` + prefix + `published_at, ` +
		prefix + `first_seen_at, ` + prefix + `last_seen_at, ` + prefix + `content_hash, ` +
		prefix + `auth_state, ` + prefix + `attributes_json, ` + prefix + `quality_flags_json, ` +
		`(SELECT GROUP_CONCAT(DISTINCT e.evidence_id) FROM social_post_evidence e WHERE e.post_id = ` + prefix + `id) AS evidence_ids, ` +
		prefix + `deleted_at`
}

func scanSocialPost(scanner rowScanner) (SocialPostRecord, error) {
	var (
		p                                          SocialPostRecord
		title, text, language                      sql.NullString
		authorExternalID, authorHandle, authorName sql.NullString
		lastRun, publishedAt, contentHash          sql.NullString
		authState, evidenceIDs, deletedAt          sql.NullString
		authorFollowerCount                        sql.NullInt64
	)
	if err := scanner.Scan(
		&p.ID, &p.PlatformID, &p.ExternalID, &p.Kind, &p.URL, &title, &text, &language,
		&authorExternalID, &authorHandle, &authorName, &authorFollowerCount,
		&lastRun, &publishedAt, &p.FirstSeenAt, &p.LastSeenAt, &contentHash,
		&authState, &p.AttributesJSON, &p.QualityFlagsJSON, &evidenceIDs, &deletedAt,
	); err != nil {
		return SocialPostRecord{}, err
	}
	p.Title = nullStringPtr(title)
	p.Text = nullStringPtr(text)
	p.Language = nullStringPtr(language)
	p.AuthorExternalID = nullStringPtr(authorExternalID)
	p.AuthorHandle = nullStringPtr(authorHandle)
	p.AuthorDisplayName = nullStringPtr(authorName)
	if authorFollowerCount.Valid {
		v := int(authorFollowerCount.Int64)
		p.AuthorFollowerCount = &v
	}
	p.LastIngestRunID = nullStringPtr(lastRun)
	p.PublishedAt = nullStringPtr(publishedAt)
	p.ContentHash = nullStringPtr(contentHash)
	p.AuthState = nullStringPtr(authState)
	p.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	p.DeletedAt = nullStringPtr(deletedAt)
	return p, nil
}

func (r *Social) scanSocialPosts(rows *sql.Rows) ([]SocialPostRecord, error) {
	defer rows.Close()
	out := make([]SocialPostRecord, 0)
	for rows.Next() {
		p, err := scanSocialPost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ListPostsByPlatform returns non-deleted posts for one platform ordered by
// published_at DESC, id ASC. A non-positive limit means unbounded.
func (r *Social) ListPostsByPlatform(ctx context.Context, platform string, limit int) ([]SocialPostRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT ` + socialPostColumnsFor("p") + ` FROM social_posts p
		WHERE p.platform_id = ? AND p.deleted_at IS NULL
		ORDER BY p.published_at DESC, p.id ASC`
	args := []any{platform}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social posts by platform: %w", err)
	}
	out, err := r.scanSocialPosts(rows)
	if err != nil {
		return nil, fmt.Errorf("list social posts by platform: %w", err)
	}
	return out, nil
}

// SearchPosts searches social_post_fts over title and text. Results are
// ordered by FTS rank (best match first), then id ASC for stability.
func (r *Social) SearchPosts(ctx context.Context, query string, limit int, platform string) ([]SocialPostRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	escaped := socialEscapeFTSQuery(query)
	if escaped == "" {
		return []SocialPostRecord{}, nil
	}
	platformPredicate := ""
	args := []any{escaped}
	if platform != "" {
		platformPredicate = " AND p.platform_id = ?"
		args = append(args, platform)
	}
	if limit > 0 {
		args = append(args, limit)
	}
	limitSQL := ""
	if limit > 0 {
		limitSQL = " LIMIT ?"
	}
	sqlQuery := `SELECT ` + socialPostColumnsFor("p") + `
		FROM social_post_fts
		JOIN social_posts AS p ON p.rowid = social_post_fts.rowid
		WHERE social_post_fts MATCH ? AND p.deleted_at IS NULL` + platformPredicate + `
		ORDER BY bm25(social_post_fts), p.id ASC` + limitSQL
	rows, err := r.db.QueryContext(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("search social posts: %w", err)
	}
	return r.scanSocialPosts(rows)
}

// FindPostsByIDs returns posts matching ids, including tombstones, in no
// particular order. Unknown ids are omitted.
func (r *Social) FindPostsByIDs(ctx context.Context, ids []string) ([]SocialPostRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	unique := socialUniqueNonEmpty(ids)
	if len(unique) == 0 {
		return []SocialPostRecord{}, nil
	}
	placeholders, args := socialPlaceholders(unique)
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+socialPostColumnsFor("p")+` FROM social_posts p WHERE p.id IN (`+placeholders+`)`, args...)
	if err != nil {
		return nil, fmt.Errorf("find social posts: %w", err)
	}
	return r.scanSocialPosts(rows)
}

// ListPostsByProduct returns non-deleted posts linked through
// social_post_listings to any listing of productID. Filters are applied before
// ordering so callers can paginate the complete matching set.
func (r *Social) ListPostsByProduct(ctx context.Context, productID, platform, query string) ([]SocialPostRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	conditions := []string{"p.deleted_at IS NULL", "l.product_id = ?"}
	args := []any{productID}
	if platform != "" {
		conditions = append(conditions, "p.platform_id = ?")
		args = append(args, platform)
	}
	trimmedQuery := strings.TrimSpace(query)
	if trimmedQuery != "" {
		like := "%" + socialEscapeLike(strings.ToLower(trimmedQuery)) + "%"
		conditions = append(conditions,
			`(lower(coalesce(p.title, '')) LIKE ? ESCAPE '\' OR lower(coalesce(p.text, '')) LIKE ? ESCAPE '\')`)
		args = append(args, like, like)
	}
	sqlQuery := `SELECT ` + socialPostColumnsFor("p") + `
		FROM social_posts AS p
		JOIN social_post_listings AS spl ON spl.post_id = p.id
		JOIN product_listings AS l ON l.id = spl.listing_id
		WHERE ` + strings.Join(conditions, " AND ") + `
		GROUP BY p.id
		ORDER BY p.last_seen_at DESC, p.id ASC`
	rows, err := r.db.QueryContext(ctx, sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("list social posts by product: %w", err)
	}
	return r.scanSocialPosts(rows)
}

// ListPostsByRun returns non-deleted posts whose last_ingest_run_id is runID,
// newest seen first. A non-positive limit means unbounded.
func (r *Social) ListPostsByRun(ctx context.Context, runID string, limit int) ([]SocialPostRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT ` + socialPostColumnsFor("p") + ` FROM social_posts p
		WHERE p.last_ingest_run_id = ? AND p.deleted_at IS NULL
		ORDER BY p.last_seen_at DESC, p.id ASC`
	args := []any{runID}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social posts by run: %w", err)
	}
	return r.scanSocialPosts(rows)
}

const socialCommentColumns = `id, post_id, platform_id, external_id, parent_id,
	author_external_id, author_handle, author_display_name, text, language,
	like_count, reply_count, published_at, collected_at, source_run_id,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM social_comment_evidence e
	  WHERE e.comment_id = social_comments.id) AS evidence_ids,
	deleted_at`

func scanSocialComment(scanner rowScanner) (SocialCommentRecord, error) {
	var (
		c                                              SocialCommentRecord
		parentID, authorExternal, authorHandle         sql.NullString
		authorDisplayName, text, language              sql.NullString
		publishedAt, sourceRunID, evidenceIDs, deleted sql.NullString
		likeCount, replyCount                          sql.NullInt64
	)
	if err := scanner.Scan(
		&c.ID, &c.PostID, &c.PlatformID, &c.ExternalID, &parentID,
		&authorExternal, &authorHandle, &authorDisplayName, &text, &language,
		&likeCount, &replyCount, &publishedAt, &c.CollectedAt, &sourceRunID,
		&evidenceIDs, &deleted,
	); err != nil {
		return SocialCommentRecord{}, err
	}
	c.ParentID = nullStringPtr(parentID)
	c.AuthorExternalID = nullStringPtr(authorExternal)
	c.AuthorHandle = nullStringPtr(authorHandle)
	c.AuthorDisplayName = nullStringPtr(authorDisplayName)
	c.Text = nullStringPtr(text)
	c.Language = nullStringPtr(language)
	if likeCount.Valid {
		v := int(likeCount.Int64)
		c.LikeCount = &v
	}
	if replyCount.Valid {
		v := int(replyCount.Int64)
		c.ReplyCount = &v
	}
	c.PublishedAt = nullStringPtr(publishedAt)
	c.SourceRunID = nullStringPtr(sourceRunID)
	c.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	c.DeletedAt = nullStringPtr(deleted)
	return c, nil
}

func (r *Social) scanSocialComments(rows *sql.Rows) ([]SocialCommentRecord, error) {
	defer rows.Close()
	out := make([]SocialCommentRecord, 0)
	for rows.Next() {
		c, err := scanSocialComment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ListCommentsByPost returns non-deleted comments for a post, newest published
// first then id ascending. A non-positive limit means unbounded.
func (r *Social) ListCommentsByPost(ctx context.Context, postID string, limit int) ([]SocialCommentRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT ` + socialCommentColumns + ` FROM social_comments
		WHERE post_id = ? AND deleted_at IS NULL
		ORDER BY published_at DESC, id ASC`
	args := []any{postID}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social comments by post: %w", err)
	}
	return r.scanSocialComments(rows)
}

// ListCommentsByRun returns non-deleted comments captured by a run, newest
// published first then id ascending. A non-positive limit means unbounded.
func (r *Social) ListCommentsByRun(ctx context.Context, runID string, limit int) ([]SocialCommentRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT ` + socialCommentColumns + ` FROM social_comments
		WHERE source_run_id = ? AND deleted_at IS NULL
		ORDER BY published_at DESC, id ASC`
	args := []any{runID}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social comments by run: %w", err)
	}
	return r.scanSocialComments(rows)
}

// SocialPostMetricRecord mirrors a row in social_post_metrics.
type SocialPostMetricRecord struct {
	ID           string
	PostID       string
	ObservedAt   string
	CollectedAt  string
	ViewCount    *int
	LikeCount    *int
	CommentCount *int
	ShareCount   *int
	SaveCount    *int
	RepostCount  *int
	QuoteCount   *int
	Score        *int
	UpvoteRatio  *float64
	SourceRunID  *string
	EvidenceIDs  []string
}

// ListPostMetrics returns metric snapshots for a post ordered by observed_at DESC.
func (r *Social) ListPostMetrics(ctx context.Context, postID string, limit int) ([]SocialPostMetricRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT m.id, m.post_id, m.observed_at, m.collected_at, m.view_count, m.like_count,
		m.comment_count, m.share_count, m.save_count, m.repost_count, m.quote_count, m.score,
		m.upvote_ratio, m.source_run_id,
		(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
		   FROM social_post_metric_evidence e
		  WHERE e.metric_id = m.id) AS evidence_ids
		FROM social_post_metrics m WHERE m.post_id = ? ORDER BY m.observed_at DESC, m.id ASC`
	args := []any{postID}
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social post metrics: %w", err)
	}
	defer rows.Close()
	out := make([]SocialPostMetricRecord, 0)
	for rows.Next() {
		var (
			m                                                      SocialPostMetricRecord
			views, likes, comments, shares, saves, reposts, quotes sql.NullInt64
			score                                                  sql.NullInt64
			ratio                                                  sql.NullFloat64
			sourceRunID, evidenceIDs                               sql.NullString
		)
		if err := rows.Scan(
			&m.ID, &m.PostID, &m.ObservedAt, &m.CollectedAt, &views, &likes,
			&comments, &shares, &saves, &reposts, &quotes, &score,
			&ratio, &sourceRunID, &evidenceIDs,
		); err != nil {
			return nil, fmt.Errorf("scan social post metric: %w", err)
		}
		m.SourceRunID = nullStringPtr(sourceRunID)
		m.ViewCount = socialIntPtr(views)
		m.LikeCount = socialIntPtr(likes)
		m.CommentCount = socialIntPtr(comments)
		m.ShareCount = socialIntPtr(shares)
		m.SaveCount = socialIntPtr(saves)
		m.RepostCount = socialIntPtr(reposts)
		m.QuoteCount = socialIntPtr(quotes)
		m.Score = socialIntPtr(score)
		if ratio.Valid {
			v := ratio.Float64
			m.UpvoteRatio = &v
		}
		m.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list social post metrics: %w", err)
	}
	return out, nil
}

const socialRunColumns = `id, kind, access_method, provider, mode, target_json,
	subject_json, adapter_version, extension_version, post_count, comment_count,
	post_ids_json, batch_ids_json, source_id, query, platforms_json, window_from,
	window_to, window_declared, status, file_path, file_hash, record_count,
	imported_count, updated_count, skipped_count, error_count, cost_json,
	warnings_json, errors_json, started_at, completed_at, created_at`

func scanSocialRun(scanner rowScanner) (SocialIngestRunRecord, error) {
	var (
		run                                                       SocialIngestRunRecord
		mode, target, subject, adapterVersion, extensionVersion   sql.NullString
		sourceID, query, windowFrom, windowTo, filePath, fileHash sql.NullString
		startedAt, completedAt                                    sql.NullString
		windowDeclared                                            int
	)
	if err := scanner.Scan(
		&run.ID, &run.Kind, &run.AccessMethod, &run.Provider, &mode, &target,
		&subject, &adapterVersion, &extensionVersion, &run.PostCount, &run.CommentCount,
		&run.PostIDsJSON, &run.BatchIDsJSON, &sourceID, &query, &run.PlatformsJSON,
		&windowFrom, &windowTo, &windowDeclared, &run.Status, &filePath, &fileHash,
		&run.RecordCount, &run.ImportedCount, &run.UpdatedCount, &run.SkippedCount,
		&run.ErrorCount, &run.CostJSON, &run.WarningsJSON, &run.ErrorsJSON,
		&startedAt, &completedAt, &run.CreatedAt,
	); err != nil {
		return SocialIngestRunRecord{}, err
	}
	run.Mode = nullStringPtr(mode)
	run.TargetJSON = nullStringPtr(target)
	run.SubjectJSON = nullStringPtr(subject)
	run.AdapterVersion = nullStringPtr(adapterVersion)
	run.ExtensionVersion = nullStringPtr(extensionVersion)
	run.SourceID = nullStringPtr(sourceID)
	run.Query = nullStringPtr(query)
	run.WindowFrom = nullStringPtr(windowFrom)
	run.WindowTo = nullStringPtr(windowTo)
	run.WindowDeclared = windowDeclared != 0
	run.FilePath = nullStringPtr(filePath)
	run.FileHash = nullStringPtr(fileHash)
	run.StartedAt = nullStringPtr(startedAt)
	run.CompletedAt = nullStringPtr(completedAt)
	return run, nil
}

// GetRun returns one ingest/capture run or wraps sql.ErrNoRows.
func (r *Social) GetRun(ctx context.Context, id string) (*SocialIngestRunRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	run, err := scanSocialRun(r.db.QueryRowContext(ctx,
		`SELECT `+socialRunColumns+` FROM social_ingest_runs WHERE id = ?`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get social ingest run %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get social ingest run %q: %w", id, err)
	}
	return &run, nil
}

// ListRuns returns runs newest created first then id ascending. Empty status
// means no status filter; a non-positive limit means unbounded.
func (r *Social) ListRuns(ctx context.Context, status string, limit int) ([]SocialIngestRunRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	query := `SELECT ` + socialRunColumns + ` FROM social_ingest_runs`
	args := make([]any, 0, 2)
	if strings.TrimSpace(status) != "" {
		query += ` WHERE status = ?`
		args = append(args, status)
	}
	query += ` ORDER BY created_at DESC, id ASC`
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social ingest runs: %w", err)
	}
	defer rows.Close()
	out := make([]SocialIngestRunRecord, 0)
	for rows.Next() {
		run, err := scanSocialRun(rows)
		if err != nil {
			return nil, fmt.Errorf("scan social ingest run: %w", err)
		}
		out = append(out, run)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list social ingest runs: %w", err)
	}
	return out, nil
}

// CreateRun inserts a capture/ingest run. Empty JSON columns receive their
// schema defaults rather than NULL so later readers always see valid JSON.
func (r *Social) CreateRun(ctx context.Context, run SocialIngestRunRecord) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("social repository: database is nil")
	}
	postIDs := run.PostIDsJSON
	if strings.TrimSpace(postIDs) == "" {
		postIDs = "[]"
	}
	batchIDs := run.BatchIDsJSON
	if strings.TrimSpace(batchIDs) == "" {
		batchIDs = "[]"
	}
	platforms := run.PlatformsJSON
	if strings.TrimSpace(platforms) == "" {
		platforms = "[]"
	}
	cost := run.CostJSON
	if strings.TrimSpace(cost) == "" {
		cost = "{}"
	}
	warnings := run.WarningsJSON
	if strings.TrimSpace(warnings) == "" {
		warnings = "[]"
	}
	errorsJSON := run.ErrorsJSON
	if strings.TrimSpace(errorsJSON) == "" {
		errorsJSON = "[]"
	}
	windowDeclared := 0
	if run.WindowDeclared {
		windowDeclared = 1
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO social_ingest_runs (
			id, kind, access_method, provider, mode, target_json, subject_json,
			adapter_version, extension_version, post_count, comment_count,
			post_ids_json, batch_ids_json, source_id, query, platforms_json,
			window_from, window_to, window_declared, status, cost_json,
			warnings_json, errors_json, started_at, completed_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		run.ID, run.Kind, run.AccessMethod, run.Provider, socialNullableString(run.Mode),
		socialNullableString(run.TargetJSON), socialNullableString(run.SubjectJSON),
		socialNullableString(run.AdapterVersion), socialNullableString(run.ExtensionVersion),
		run.PostCount, run.CommentCount, postIDs, batchIDs,
		socialNullableString(run.SourceID), socialNullableString(run.Query), platforms,
		socialNullableString(run.WindowFrom), socialNullableString(run.WindowTo),
		windowDeclared, run.Status, cost, warnings, errorsJSON,
		socialNullableString(run.StartedAt), socialNullableString(run.CompletedAt),
		run.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("create social ingest run %q: %w", run.ID, err)
	}
	return nil
}

// DeleteRuns permanently deletes capture run rows while keeping captured posts,
// comments, metrics and other social data. Missing run ids are ignored.
func (r *Social) DeleteRuns(ctx context.Context, ids []string) (int, error) {
	if r == nil || r.db == nil {
		return 0, fmt.Errorf("social repository: database is nil")
	}
	if len(ids) == 0 {
		return 0, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("delete social ingest runs: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	deleted := 0
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		res, err := tx.ExecContext(ctx, "DELETE FROM social_ingest_runs WHERE id = ?", id)
		if err != nil {
			return 0, fmt.Errorf("delete social ingest run %q: %w", id, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("delete social ingest run %q: %w", id, err)
		}
		deleted += int(affected)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("delete social ingest runs: %w", err)
	}
	return deleted, nil
}

// UpdateRunStatus updates a run's lifecycle status and optional completion time.
func (r *Social) UpdateRunStatus(ctx context.Context, id, status, completedAt string) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("social repository: database is nil")
	}
	query := `UPDATE social_ingest_runs SET status = ?`
	args := []any{status}
	if strings.TrimSpace(completedAt) != "" {
		query += `, completed_at = ?`
		args = append(args, completedAt)
	}
	query += ` WHERE id = ?`
	args = append(args, id)
	res, err := r.db.ExecContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("update social ingest run %q status: %w", id, err)
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return fmt.Errorf("update social ingest run %q status: %w", id, sql.ErrNoRows)
	}
	return nil
}

// FailRun marks a run failed with a completion timestamp and error diagnostics.
func (r *Social) FailRun(ctx context.Context, id, completedAt, errorsJSON string, errorCount int) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("social repository: database is nil")
	}
	if strings.TrimSpace(errorsJSON) == "" {
		errorsJSON = "[]"
	}
	res, err := r.db.ExecContext(ctx, `
		UPDATE social_ingest_runs
		   SET status = 'failed', completed_at = ?, error_count = ?, errors_json = ?
		 WHERE id = ?`, completedAt, errorCount, errorsJSON, id)
	if err != nil {
		return fmt.Errorf("fail social ingest run %q: %w", id, err)
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return fmt.Errorf("fail social ingest run %q: %w", id, sql.ErrNoRows)
	}
	return nil
}

// UpdateRunCounts updates post/comment counts and optional error diagnostics.
func (r *Social) UpdateRunCounts(ctx context.Context, id string, postCount, commentCount, errorCount int, warningsJSON, errorsJSON string) error {
	if r == nil || r.db == nil {
		return fmt.Errorf("social repository: database is nil")
	}
	warnings := warningsJSON
	if strings.TrimSpace(warnings) == "" {
		warnings = "[]"
	}
	errorsValue := errorsJSON
	if strings.TrimSpace(errorsValue) == "" {
		errorsValue = "[]"
	}
	res, err := r.db.ExecContext(ctx, `
		UPDATE social_ingest_runs
		   SET post_count = ?, comment_count = ?, error_count = ?, warnings_json = ?, errors_json = ?
		 WHERE id = ?`, postCount, commentCount, errorCount, warnings, errorsValue, id)
	if err != nil {
		return fmt.Errorf("update social ingest run %q counts: %w", id, err)
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return fmt.Errorf("update social ingest run %q counts: %w", id, sql.ErrNoRows)
	}
	return nil
}

const socialSignalColumns = `id, subject_type, subject_id, platform_id, signal_type,
	score, confidence, sample_size, window_from, window_to, methodology, version,
	computed_at, evidence_ids_json, created_at`

func (r *Social) signalWhere(filter SocialSignalFilter) (string, []any) {
	conditions := make([]string, 0, 4)
	args := make([]any, 0, 4)
	if filter.SubjectType != "" {
		conditions = append(conditions, "subject_type = ?")
		args = append(args, filter.SubjectType)
	}
	if filter.SubjectID != "" {
		conditions = append(conditions, "subject_id = ?")
		args = append(args, filter.SubjectID)
	}
	if filter.PlatformID != "" {
		conditions = append(conditions, "platform_id = ?")
		args = append(args, filter.PlatformID)
	}
	if filter.SignalType != "" {
		conditions = append(conditions, "signal_type = ?")
		args = append(args, filter.SignalType)
	}
	if len(conditions) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conditions, " AND "), args
}

// ListSignals returns signals ordered by computed_at DESC, id ASC.
func (r *Social) ListSignals(ctx context.Context, filter SocialSignalFilter) ([]SocialSignalRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.signalWhere(filter)
	query := `SELECT ` + socialSignalColumns + ` FROM social_signals` + where +
		` ORDER BY computed_at DESC, id ASC`
	if filter.Limit > 0 {
		query += ` LIMIT ?`
		args = append(args, filter.Limit)
		if filter.Offset > 0 {
			query += ` OFFSET ?`
			args = append(args, filter.Offset)
		}
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social signals: %w", err)
	}
	defer rows.Close()
	out := make([]SocialSignalRecord, 0)
	for rows.Next() {
		var (
			s     SocialSignalRecord
			score sql.NullFloat64
		)
		if err := rows.Scan(
			&s.ID, &s.SubjectType, &s.SubjectID, &s.PlatformID, &s.SignalType,
			&score, &s.Confidence, &s.SampleSize, &s.WindowFrom, &s.WindowTo,
			&s.Methodology, &s.Version, &s.ComputedAt, &s.EvidenceIDsJSON, &s.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan social signal: %w", err)
		}
		if score.Valid {
			v := score.Float64
			s.Score = &v
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list social signals: %w", err)
	}
	return out, nil
}

// CountSignals counts signals matching filter (limit/offset ignored).
func (r *Social) CountSignals(ctx context.Context, filter SocialSignalFilter) (int, error) {
	if r == nil || r.db == nil {
		return 0, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.signalWhere(filter)
	var total int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM social_signals`+where, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("count social signals: %w", err)
	}
	return total, nil
}

const socialTrendPointColumns = `id, platform_id, provider, term, term_kind, region,
	granularity, observed_at, rank, value, change_pct, source_run_id,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM social_trend_point_evidence e
	  WHERE e.trend_point_id = social_trend_points.id) AS evidence_ids,
	created_at`

func (r *Social) trendPointWhere(filter SocialTrendFilter) (string, []any) {
	conditions := make([]string, 0, 10)
	args := make([]any, 0, 10)
	add := func(column, value string) {
		if value != "" {
			conditions = append(conditions, column+" = ?")
			args = append(args, value)
		}
	}
	add("platform_id", filter.PlatformID)
	add("provider", filter.Provider)
	add("term", filter.Term)
	add("term_kind", filter.TermKind)
	add("region", filter.Region)
	add("granularity", filter.Granularity)
	if q := strings.TrimSpace(filter.Query); q != "" {
		like := "%" + socialEscapeLike(strings.ToLower(q)) + "%"
		conditions = append(conditions, `lower(term) LIKE ? ESCAPE '\'`)
		args = append(args, like)
	}
	if filter.From != "" {
		conditions = append(conditions, "observed_at >= ?")
		args = append(args, filter.From)
	}
	if filter.To != "" {
		conditions = append(conditions, "observed_at <= ?")
		args = append(args, filter.To)
	}
	if len(conditions) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conditions, " AND "), args
}

// ListTrendPoints returns social trend points ordered by observed_at DESC, id ASC.
func (r *Social) ListTrendPoints(ctx context.Context, filter SocialTrendFilter) ([]SocialTrendPointRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.trendPointWhere(filter)
	query := `SELECT ` + socialTrendPointColumns + ` FROM social_trend_points` + where +
		` ORDER BY observed_at DESC, id ASC`
	if filter.Limit > 0 {
		query += ` LIMIT ?`
		args = append(args, filter.Limit)
		if filter.Offset > 0 {
			query += ` OFFSET ?`
			args = append(args, filter.Offset)
		}
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social trend points: %w", err)
	}
	defer rows.Close()
	out := make([]SocialTrendPointRecord, 0)
	for rows.Next() {
		var (
			p                        SocialTrendPointRecord
			rank                     sql.NullInt64
			value, changePct         sql.NullFloat64
			sourceRunID, evidenceIDs sql.NullString
		)
		if err := rows.Scan(
			&p.ID, &p.PlatformID, &p.Provider, &p.Term, &p.TermKind, &p.Region,
			&p.Granularity, &p.ObservedAt, &rank, &value, &changePct,
			&sourceRunID, &evidenceIDs, &p.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan social trend point: %w", err)
		}
		if rank.Valid {
			v := int(rank.Int64)
			p.Rank = &v
		}
		if value.Valid {
			v := value.Float64
			p.Value = &v
		}
		if changePct.Valid {
			v := changePct.Float64
			p.ChangePct = &v
		}
		p.SourceRunID = nullStringPtr(sourceRunID)
		p.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list social trend points: %w", err)
	}
	return out, nil
}

// CountTrendPoints counts social trend points matching filter.
func (r *Social) CountTrendPoints(ctx context.Context, filter SocialTrendFilter) (int, error) {
	if r == nil || r.db == nil {
		return 0, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.trendPointWhere(filter)
	var total int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM social_trend_points`+where, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("count social trend points: %w", err)
	}
	return total, nil
}

const socialAuthorColumns = `id, platform_id, external_id, handle, display_name,
	avatar_url, bio, profile_url, follower_count, following_count, post_count,
	is_verified, joined_at, metadata_json, first_seen_at, last_seen_at`

func (r *Social) authorWhere(filter SocialAuthorFilter) (string, []any) {
	conditions := make([]string, 0, 2)
	args := make([]any, 0, 3)
	if filter.PlatformID != "" {
		conditions = append(conditions, "platform_id = ?")
		args = append(args, filter.PlatformID)
	}
	if q := strings.TrimSpace(filter.Query); q != "" {
		like := "%" + socialEscapeLike(strings.ToLower(q)) + "%"
		conditions = append(conditions,
			`(lower(coalesce(handle, '')) LIKE ? ESCAPE '\' OR lower(coalesce(display_name, '')) LIKE ? ESCAPE '\' OR lower(external_id) LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	if len(conditions) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conditions, " AND "), args
}

// ListAuthors returns authors ordered by last_seen_at DESC, id ASC.
func (r *Social) ListAuthors(ctx context.Context, filter SocialAuthorFilter) ([]SocialAuthorRecord, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.authorWhere(filter)
	query := `SELECT ` + socialAuthorColumns + ` FROM social_authors` + where +
		` ORDER BY last_seen_at DESC, id ASC`
	if filter.Limit > 0 {
		query += ` LIMIT ?`
		args = append(args, filter.Limit)
		if filter.Offset > 0 {
			query += ` OFFSET ?`
			args = append(args, filter.Offset)
		}
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list social authors: %w", err)
	}
	defer rows.Close()
	out := make([]SocialAuthorRecord, 0)
	for rows.Next() {
		var (
			a                                        SocialAuthorRecord
			handle, displayName, avatarURL, bio      sql.NullString
			profileURL, joinedAt                     sql.NullString
			followerCount, followingCount, postCount sql.NullInt64
			isVerified                               sql.NullInt64
		)
		if err := rows.Scan(
			&a.ID, &a.PlatformID, &a.ExternalID, &handle, &displayName, &avatarURL,
			&bio, &profileURL, &followerCount, &followingCount, &postCount,
			&isVerified, &joinedAt, &a.MetadataJSON, &a.FirstSeenAt, &a.LastSeenAt,
		); err != nil {
			return nil, fmt.Errorf("scan social author: %w", err)
		}
		a.Handle = nullStringPtr(handle)
		a.DisplayName = nullStringPtr(displayName)
		a.AvatarURL = nullStringPtr(avatarURL)
		a.Bio = nullStringPtr(bio)
		a.ProfileURL = nullStringPtr(profileURL)
		a.FollowerCount = socialIntPtr(followerCount)
		a.FollowingCount = socialIntPtr(followingCount)
		a.PostCount = socialIntPtr(postCount)
		if isVerified.Valid {
			v := isVerified.Int64 != 0
			a.IsVerified = &v
		}
		a.JoinedAt = nullStringPtr(joinedAt)
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list social authors: %w", err)
	}
	return out, nil
}

// CountAuthors counts authors matching filter.
func (r *Social) CountAuthors(ctx context.Context, filter SocialAuthorFilter) (int, error) {
	if r == nil || r.db == nil {
		return 0, fmt.Errorf("social repository: database is nil")
	}
	where, args := r.authorWhere(filter)
	var total int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM social_authors`+where, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("count social authors: %w", err)
	}
	return total, nil
}

func socialNullableString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func socialIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
	return &n
}

func socialUniqueNonEmpty(values []string) []string {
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

func socialPlaceholders(values []string) (string, []any) {
	placeholders := make([]string, len(values))
	args := make([]any, len(values))
	for i, value := range values {
		placeholders[i] = "?"
		args[i] = value
	}
	return strings.Join(placeholders, ", "), args
}

func socialEscapeLike(input string) string {
	replacer := strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_")
	return replacer.Replace(input)
}

// socialEscapeFTSQuery turns free-form input into a safe FTS5 query. Each token
// is quoted (implicit AND), so FTS operators and punctuation cannot be
// interpreted as syntax. Matches the TypeScript escapeFtsQuery helper.
func socialEscapeFTSQuery(input string) string {
	tokens := make([]string, 0)
	var current strings.Builder
	quoted := false
	flush := func() {
		if current.Len() == 0 {
			return
		}
		bare := strings.Trim(current.String(), "\"")
		bare = strings.ReplaceAll(bare, "\"", "\"\"")
		bare = strings.TrimSpace(bare)
		if bare != "" {
			tokens = append(tokens, "\""+bare+"\"")
		}
		current.Reset()
	}
	for i := 0; i < len(input); i++ {
		ch := input[i]
		if quoted {
			if ch == '"' {
				quoted = false
			}
			current.WriteByte(ch)
			continue
		}
		switch ch {
		case '"':
			quoted = true
			if current.Len() == 0 {
				// Preserve opening quote so trimming only removes outer quotes.
				current.WriteByte('"')
			}
		case ' ', '\t', '\n', '\r':
			flush()
		default:
			current.WriteByte(ch)
		}
	}
	if quoted {
		current.WriteByte('"')
	}
	flush()
	return strings.Join(tokens, " ")
}
